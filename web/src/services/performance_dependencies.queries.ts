// Copyright 2026 OpenObserve Inc.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.

import { queryOptions } from "@tanstack/vue-query";
import { z } from "zod";
import { MEDIUM_STALE_TIME } from "@/composables/query/cachePolicy";
import { orgKey } from "@/composables/query/keys";
import { failedSpanCondition, SERVER_SPAN_KIND } from "@/plugins/traces/serviceEndpoints";
import {
  regressionFields,
  traceSqlOperands,
  type RegressionRow,
  type RegressionWindows,
  type RegressionMetrics,
} from "./performance_regression.queries";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";

export const DEPENDENCY_LIMIT = 100;
const CLIENT_SPAN_KIND = "3";

export interface DependencyMetrics {
  calls: number;
  p95: number;
  errorRate: number;
  slowTraces: number;
  otherTraces: number;
}

export interface DependencyRow {
  name: string;
  system: string;
  current: DependencyMetrics | null;
  previous: DependencyMetrics | null;
  p95Change: number | null;
  trace: { id: string; startUs: number; endUs: number } | null;
}

interface DependencyResult {
  rows: DependencyRow[];
  unsupported: boolean;
  truncated: boolean;
}

interface DependencyGroup {
  name: string;
  system: string;
  metrics: DependencyMetrics;
  trace: DependencyRow["trace"];
}

const NAME_PATTERN = /^[\p{L}\p{N}_.-]+(:[0-9]{1,5})?$/u;
const SYSTEM_PATTERN = /^[\p{L}\p{N}_.-]{0,80}$/u;
const TRACE_PATTERN = /^[a-fA-F0-9]{32}$/;
const ZERO_TRACE = "0".repeat(32);

class DependencyLimitExceeded extends Error {}

const aggregate = z
  .object({
    dep_name: z.string().max(255).regex(NAME_PATTERN),
    dep_system: z.string().regex(SYSTEM_PATTERN),
    calls: z.number().int().positive(),
    errors: z.number().int().nonnegative(),
    p95: z.number().nonnegative(),
    slow_traces: z.number().int().nonnegative(),
    other_traces: z.number().int().nonnegative(),
    sample_trace: z.string().nullish(),
  })
  .refine(
    (hit) =>
      hit.errors <= hit.calls &&
      hit.slow_traces + hit.other_traces > 0 &&
      hit.slow_traces + hit.other_traces <= hit.calls,
  );

function endpointFilter(
  stream: string,
  row: RegressionRow,
  fields: ReadonlySet<string>,
  placeholder?: string,
) {
  const { literal, field } = traceSqlOperands(placeholder);
  const endpoint = fields.has("datadog_resource")
    ? "coalesce(datadog_resource, operation_name)"
    : field("operation_name");
  return {
    literal,
    field,
    validTrace: `regexp_like(trace_id, '${TRACE_PATTERN.source}') AND ${field("trace_id")} <> ${literal(ZERO_TRACE)}`,
    source: `FROM "${stream.replace(/"/g, '""')}" WHERE ${field("service_name")} = ${literal(row.service)}`,
    match: `${endpoint} = ${literal(row.endpoint)}`,
  };
}

function dependencySql(
  stream: string,
  row: RegressionRow,
  fields: ReadonlySet<string>,
  placeholder?: string,
) {
  const identity = ["infer_service_name", "infer_service_system"]
    .filter((name) => fields.has(name))
    .map((name) => `nullif(trim(${name}), '')`);
  if (
    !identity.length ||
    !["service_name", "operation_name", "trace_id", "duration", "span_kind", "span_status"].every(
      (name) => fields.has(name),
    )
  )
    return null;
  const name = identity.length === 1 ? identity[0] : `coalesce(${identity.join(", ")})`;
  const system = fields.has("infer_service_system")
    ? "coalesce(trim(infer_service_system), '')"
    : "''";
  const { source, match, validTrace, literal, field } = endpointFilter(
    stream,
    row,
    fields,
    placeholder,
  );
  const clients =
    `SELECT trace_id, CASE WHEN ${validTrace} THEN trace_id END AS sample_id, ` +
    `duration AS call_duration, ${failedSpanCondition(fields, literal, field)} AS failed, ` +
    `${name} AS dep_name, ${system} AS dep_system ` +
    `${source} AND ${field("span_kind")} = ${literal(CLIENT_SPAN_KIND)} AND trim(trace_id) <> ${literal("")} AND duration IS NOT NULL`;
  const duration = `max(CASE WHEN ${match} THEN duration END)`;
  const servers =
    `SELECT trace_id, ${duration} AS server_duration, count(*) OVER () AS eligible_count ` +
    `${source} AND ${field("span_kind")} = ${literal(SERVER_SPAN_KIND)} AND trim(trace_id) <> ${literal("")} ` +
    `GROUP BY trace_id HAVING count(*) = 1 AND ${duration} IS NOT NULL`;
  const serverDuration = field("s.server_duration");
  // An explicit limit avoids the backend join cap. RIGHT JOIN preserves overflow even without clients.
  return (threshold: number, limit: number) =>
    `SELECT CASE WHEN length(c.dep_name) <= 255 AND regexp_like(c.dep_name, '${NAME_PATTERN.source}') ` +
    `THEN c.dep_name ELSE '' END AS dep_name, ` +
    `CASE WHEN regexp_like(c.dep_system, '${SYSTEM_PATTERN.source}') THEN c.dep_system ELSE NULL END AS dep_system, ` +
    `max(s.eligible_count) AS eligible_count, count(*) AS calls, count(*) FILTER (WHERE c.failed) AS errors, ` +
    `approx_percentile_cont(c.call_duration, 0.95) AS p95, ` +
    `count(DISTINCT c.trace_id) FILTER (WHERE ${serverDuration} >= ${threshold}) AS slow_traces, ` +
    `count(DISTINCT c.trace_id) FILTER (WHERE ${serverDuration} < ${threshold}) AS other_traces, ` +
    `coalesce(min(c.sample_id) FILTER (WHERE ${serverDuration} >= ${threshold}), min(c.sample_id)) AS sample_trace ` +
    `FROM (${clients}) c RIGHT JOIN (${servers} LIMIT ${limit}) s ON ${field("s.trace_id")} = ${field("c.trace_id")} ` +
    `WHERE c.dep_name IS NOT NULL OR ${field("s.eligible_count")} > ${limit} ` +
    `GROUP BY c.dep_name, c.dep_system LIMIT ${DEPENDENCY_LIMIT + 1}`;
}

async function dependencyPeriod(
  org: string,
  sql: (threshold: number, limit: number) => string,
  period: RegressionMetrics,
  startUs: number,
  endUs: number,
  signal: AbortSignal,
) {
  const groups = new Map<string, DependencyGroup>();
  if (!period.requests || startUs === endUs) return groups;
  if (period.p95 === null || !Number.isFinite(period.p95) || period.p95 < 0)
    throw new Error("Missing endpoint p95");
  // Late spans can arrive between the endpoint snapshot and expansion, even for sparse endpoints.
  const limit = Math.max(1024, period.requests * 2);
  if (!Number.isSafeInteger(limit) || !Number.isInteger(period.requests) || period.requests < 1)
    throw new Error("Invalid endpoint request count");
  signal.throwIfAborted();
  const { data } = await searchService.search({
    org_identifier: org,
    page_type: "traces",
    signal,
    query: {
      query: {
        sql: sql(period.p95, limit),
        start_time: startUs,
        end_time: endUs,
        from: 0,
        size: DEPENDENCY_LIMIT + 1,
      },
    },
  });
  if (!Array.isArray(data?.hits) || isIncompleteSearch(data, startUs, endUs))
    throw new Error("Incomplete dependency search");
  const counts = z.object({ eligible_count: z.number().int().positive() }).array().parse(data.hits);
  if (counts.some(({ eligible_count }) => eligible_count > limit))
    throw new Error("Endpoint request count changed");
  if (data.hits.length > DEPENDENCY_LIMIT || data.total > data.hits.length)
    throw new DependencyLimitExceeded();
  const parsed = aggregate.array().safeParse(data.hits);
  if (!parsed.success) throw new Error("Invalid dependency aggregate");
  for (const hit of parsed.data) {
    const { dep_name: name, dep_system: system, sample_trace: id } = hit;
    const key = JSON.stringify([name, system]);
    if (groups.has(key)) throw new Error("Duplicate dependency aggregate");
    groups.set(key, {
      name,
      system,
      metrics: {
        calls: hit.calls,
        p95: hit.p95,
        errorRate: (100 * hit.errors) / hit.calls,
        slowTraces: hit.slow_traces,
        otherTraces: hit.other_traces,
      },
      trace: id && TRACE_PATTERN.test(id) && id !== ZERO_TRACE ? { id, startUs, endUs } : null,
    });
  }
  return groups;
}

function dependencyRows(
  current: Map<string, DependencyGroup>,
  previous: Map<string, DependencyGroup>,
): DependencyRow[] {
  const groups = new Map([...previous, ...current]);
  if (groups.size > DEPENDENCY_LIMIT) throw new DependencyLimitExceeded();
  return Array.from(groups, ([key, { name, system }]) => {
    const now = current.get(key);
    const before = previous.get(key);
    const delta =
      now && before?.metrics.p95
        ? (100 * (now.metrics.p95 - before.metrics.p95)) / before.metrics.p95
        : null;
    return {
      name,
      system,
      current: now?.metrics ?? null,
      previous: before?.metrics ?? null,
      p95Change: Number.isFinite(delta) ? delta : null,
      trace: now?.trace ?? before?.trace ?? null,
    };
  }).sort(
    (a, b) =>
      (b.p95Change ?? -Infinity) - (a.p95Change ?? -Infinity) ||
      (b.current?.p95 ?? -Infinity) - (a.current?.p95 ?? -Infinity) ||
      a.name.localeCompare(b.name) ||
      a.system.localeCompare(b.system),
  );
}

export function dependencyQuery(
  org: string,
  stream: string,
  row: RegressionRow,
  windows: RegressionWindows | null,
  active = true,
  placeholder?: string,
) {
  const { service, endpoint, current, previous } = row;
  const enabled =
    active &&
    !!org &&
    !!stream &&
    !!service &&
    !!endpoint &&
    !!windows &&
    (current.requests > 0 || previous.requests > 0);
  return queryOptions({
    queryKey: orgKey(
      org,
      "performanceRegression",
      "dependencies",
      stream,
      service,
      endpoint,
      windows,
      current.requests,
      current.p95,
      previous.requests,
      previous.p95,
      enabled,
      placeholder,
    ),
    enabled,
    retry: false,
    staleTime: MEDIUM_STALE_TIME,
    queryFn: async ({ client, signal }): Promise<DependencyResult> => {
      if (!enabled || !windows) return { rows: [], unsupported: false, truncated: false };
      const fields = await regressionFields(client, org, stream);
      signal.throwIfAborted();
      const sql = dependencySql(stream, row, fields, placeholder);
      if (!sql) return { rows: [], unsupported: true, truncated: false };
      const { startUs, previousEndUs, splitUs, endUs } = windows;
      try {
        const now = await dependencyPeriod(org, sql, current, splitUs, endUs, signal);
        const before = await dependencyPeriod(org, sql, previous, startUs, previousEndUs, signal);
        return { rows: dependencyRows(now, before), unsupported: false, truncated: false };
      } catch (error) {
        if (error instanceof DependencyLimitExceeded) {
          return { rows: [], unsupported: false, truncated: true };
        }
        throw error;
      }
    },
  });
}

export function endpointTraceQuery(
  org: string,
  stream: string,
  row: RegressionRow,
  windows: RegressionWindows | null,
  placeholder?: string,
) {
  const current = row.current.requests > 0;
  return queryOptions({
    queryKey: orgKey(
      org,
      "performanceRegression",
      "endpointTrace",
      stream,
      row.service,
      row.endpoint,
      windows,
      current,
      placeholder,
    ),
    enabled: false,
    retry: false,
    queryFn: async ({ client, signal }): Promise<DependencyRow["trace"]> => {
      if (
        !org ||
        !stream ||
        !row.service ||
        !row.endpoint ||
        !windows ||
        (!current && !row.previous.requests)
      )
        return null;
      const startUs = current ? windows.splitUs : windows.startUs;
      const endUs = current ? windows.endUs : windows.previousEndUs;
      if (startUs === endUs) return null;
      const fields = await regressionFields(client, org, stream);
      signal.throwIfAborted();
      const { source, match, validTrace, literal, field } = endpointFilter(
        stream,
        row,
        fields,
        placeholder,
      );
      // The backend adds raw span metadata to simple projections.
      const sql =
        `SELECT trace_id FROM (SELECT trace_id ${source} AND ${field("span_kind")} = ${literal(SERVER_SPAN_KIND)} ` +
        `AND ${match} AND duration IS NOT NULL AND ${validTrace} ORDER BY duration DESC LIMIT 1) slowest`;
      const { data } = await searchService.search({
        org_identifier: org,
        page_type: "traces",
        signal,
        query: { query: { sql, start_time: startUs, end_time: endUs, from: 0, size: 1 } },
      });
      if (!Array.isArray(data?.hits) || isIncompleteSearch(data, startUs, endUs))
        throw new Error("Incomplete endpoint trace search");
      if (!data.hits.length) return null;
      const id = data.hits[0]?.trace_id;
      if (
        data.hits.length !== 1 ||
        typeof id !== "string" ||
        !TRACE_PATTERN.test(id) ||
        id === ZERO_TRACE
      )
        throw new Error("Invalid endpoint trace");
      return { id, startUs, endUs };
    },
  });
}
