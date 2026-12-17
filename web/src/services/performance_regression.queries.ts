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

import { queryOptions, type QueryOptions, type QueryFunctionContext } from "@tanstack/vue-query";
import { z } from "zod";
import { LIVE_STALE_TIME, MEDIUM_STALE_TIME } from "@/composables/query/cachePolicy";
import { orgKey } from "@/composables/query/keys";
import {
  ENDPOINTS_LIMIT,
  SERVER_SPAN_KIND,
  failedSpanCondition,
} from "@/plugins/traces/serviceEndpoints";
import {
  buildCalendarToken,
  resolveCalendarPeriod,
  safeTimezone,
} from "@/utils/dashboard/calendarPeriods";
import { sqlLiteral } from "@/utils/query/sqlFilterBuilder";
import { resolveBrowserTimezone } from "@/utils/timezone";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";
import streamService from "./stream";
import { streamKeys } from "./stream.querykeys";
import { endpointSchemaQuery } from "./traces_endpoints.queries";

export const REGRESSION_SERVICE_LIMIT = 1000;

export type RegressionDays = "weekday" | 1 | 3 | 7;

export interface RegressionWindows {
  startUs: number;
  previousEndUs: number;
  splitUs: number;
  endUs: number;
  timezone: string;
}

export interface RegressionMetrics {
  requests: number;
  p95: number | null;
  errorRate: number | null;
  rps: number | null;
}

export interface RegressionRow {
  service: string;
  endpoint: string;
  current: RegressionMetrics;
  previous: RegressionMetrics;
  p95Change: number | null;
}

interface PeriodGroup {
  service: string;
  endpoint: string;
  metrics: RegressionMetrics;
}

interface RegressionResult {
  acquiredAt?: number;
  rows: RegressionRow[];
  unsupported: boolean;
  truncated: boolean;
}

export function regressionWindows(
  days: RegressionDays,
  zone: string,
  nowMs: number,
): RegressionWindows | null {
  const timezone =
    !zone || zone.toLowerCase() === "local"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : resolveBrowserTimezone(zone);
  const endUs = nowMs * 1000;
  if (!Number.isSafeInteger(endUs) || safeTimezone(timezone) !== timezone) return null;
  const day = (offset: number) =>
    resolveCalendarPeriod(buildCalendarToken("day", offset), timezone, nowMs);
  const current = day(days === "weekday" ? 0 : 1 - days);
  const previous = day(days === "weekday" ? -7 : 1 - 2 * days);
  if (!current || !previous) return null;
  const startUs = previous.startTime;
  const splitUs = current.startTime;
  const previousEndUs = days === "weekday" ? previous.endTime : splitUs;
  if (startUs >= previousEndUs || previousEndUs > splitUs || splitUs > endUs) return null;
  return { startUs, previousEndUs, splitUs, endUs, timezone };
}

const serviceValues = z.array(
  z.object({
    field: z.literal("service_name"),
    values: z.array(z.object({ zo_sql_key: z.string() })),
  }),
);

class InvalidServiceList extends Error {}

async function serviceNames(org: string, stream: string, startUs: number, endUs: number) {
  if (startUs === endUs) return [];
  const { data } = await streamService.tracesFieldValues({
    org_identifier: org,
    stream_name: encodeURIComponent(stream),
    type: "traces",
    fields: ["service_name"],
    size: REGRESSION_SERVICE_LIMIT,
    start_time: startUs,
    end_time: endUs,
  });
  const parsed = serviceValues.safeParse(data?.hits);
  if (!parsed.success || isIncompleteSearch(data, startUs, endUs)) {
    throw new InvalidServiceList("Incomplete service list");
  }
  return parsed.data.flatMap(({ values }) => values.map(({ zo_sql_key }) => zo_sql_key));
}

export const regressionServicesQuery = (
  org: string,
  stream: string,
  windows: RegressionWindows | null,
) => {
  let retry: QueryOptions["retry"];
  return queryOptions({
    queryKey: orgKey(org, "performanceRegression", "services", stream, windows),
    enabled: !!org && !!stream && !!windows,
    staleTime: MEDIUM_STALE_TIME,
    retry: (count, error) => {
      if (error instanceof InvalidServiceList) return false;
      if (typeof retry === "function") return retry(count, error);
      return retry === true || (typeof retry === "number" && count < retry);
    },
    queryFn: async ({ client }) => {
      if (!org || !stream || !windows) return { names: [], limited: false };
      retry = client.getDefaultOptions().queries?.retry;
      const { startUs, previousEndUs, splitUs, endUs } = windows;
      const lists =
        previousEndUs === splitUs
          ? [await serviceNames(org, stream, startUs, endUs)]
          : await Promise.all([
              serviceNames(org, stream, startUs, previousEndUs),
              serviceNames(org, stream, splitUs, endUs),
            ]);
      const names = new Set(lists.flat().filter((name) => name.trim()));
      return {
        names: [...names].sort((a, b) => a.localeCompare(b)),
        limited: lists.some((list) => list.length >= REGRESSION_SERVICE_LIMIT),
      };
    },
  });
};

const aggregate = z
  .object({
    service: z.string().min(1),
    endpoint: z.string().min(1),
    requests: z.number().int().positive(),
    errors: z.number().int().nonnegative(),
    p95: z.number().nonnegative(),
  })
  .refine((hit) => hit.errors <= hit.requests);

export function traceSqlOperands(placeholder?: string) {
  // The dashboard rewriter checks literal values and the first identifier of qualified fields.
  const field = (name: string) =>
    placeholder == null || name.split(".", 1)[0] === placeholder ? `(${name})` : name;
  const literal = (value: string) => {
    const quoted = sqlLiteral(value);
    return placeholder == null || value === placeholder || value.endsWith("::_o2_custom")
      ? `(${quoted})`
      : quoted;
  };
  return { field, literal };
}

function regressionSql(
  stream: string,
  services: string[],
  fields: ReadonlySet<string>,
  placeholder?: string,
) {
  if (
    !["span_kind", "service_name", "operation_name", "span_status", "duration"].every((key) =>
      fields.has(key),
    )
  )
    return null;
  const endpoint = fields.has("datadog_resource")
    ? "coalesce(datadog_resource, operation_name)"
    : "operation_name";
  const { field, literal } = traceSqlOperands(placeholder);
  const literals = services.map(literal);
  const serviceFilter = literals.length === 1 ? `= ${literals[0]}` : `IN (${literals.join(",")})`;
  return (
    `SELECT service_name AS service, ${endpoint} AS endpoint, count(*) AS requests, ` +
    `count(*) FILTER (WHERE ${failedSpanCondition(fields, literal, field)}) AS errors, ` +
    `approx_percentile_cont(duration, 0.95) AS p95 ` +
    `FROM "${stream.replace(/"/g, '""')}" WHERE ${field("service_name")} ${serviceFilter} ` +
    `AND ${field("span_kind")} = ${literal(SERVER_SPAN_KIND)} GROUP BY service_name, ${endpoint} LIMIT ${ENDPOINTS_LIMIT + 1}`
  );
}

class EndpointLimitExceeded extends Error {}

async function periodMetrics(
  org: string,
  sql: string,
  selected: ReadonlySet<string>,
  startUs: number,
  endUs: number,
  signal: AbortSignal,
) {
  const groups = new Map<string, PeriodGroup>();
  if (startUs === endUs) return groups;
  const { data } = await searchService.search({
    org_identifier: org,
    page_type: "traces",
    query: {
      query: { sql, start_time: startUs, end_time: endUs, from: 0, size: ENDPOINTS_LIMIT + 1 },
    },
    signal,
  });
  if (!Array.isArray(data?.hits) || isIncompleteSearch(data, startUs, endUs)) {
    throw new Error("Incomplete performance regression data");
  }
  if (data.hits.length > ENDPOINTS_LIMIT || data.total > data.hits.length)
    throw new EndpointLimitExceeded();
  const seconds = (endUs - startUs) / 1_000_000;
  for (const { service, endpoint, requests, errors, p95 } of aggregate.array().parse(data.hits)) {
    if (!selected.has(service)) throw new Error("Unexpected service in endpoint aggregate");
    const key = JSON.stringify([service, endpoint]);
    if (groups.has(key)) throw new Error("Duplicate endpoint aggregate");
    groups.set(key, {
      service,
      endpoint,
      metrics: {
        requests,
        p95,
        errorRate: (100 * errors) / requests,
        rps: requests / seconds,
      },
    });
  }
  return groups;
}

function comparePeriods(
  current: Map<string, PeriodGroup>,
  previous: Map<string, PeriodGroup>,
): RegressionRow[] {
  const groups = new Map([...current, ...previous]);
  const missing = { requests: 0, p95: null, errorRate: null, rps: null };
  return Array.from(groups, ([key, { service, endpoint }]) => {
    const now = current.get(key)?.metrics ?? missing;
    const before = previous.get(key)?.metrics ?? missing;
    const change =
      now.p95 !== null && before.p95 !== null && before.p95 > 0
        ? (100 * (now.p95 - before.p95)) / before.p95
        : null;
    return {
      service,
      endpoint,
      current: now,
      previous: before,
      p95Change: Number.isFinite(change) ? change : null,
    };
  }).sort(
    (a, b) =>
      (b.p95Change ?? -Infinity) - (a.p95Change ?? -Infinity) ||
      a.service.localeCompare(b.service) ||
      a.endpoint.localeCompare(b.endpoint),
  );
}

export const regressionSchemaKey = (org: string, stream: string) =>
  streamKeys.schema(org, "traces", stream);

export const regressionEndpointsKey = (org: string, stream: string) =>
  orgKey(org, "performanceRegression", "endpoints", stream);

function reusableRows(
  client: QueryFunctionContext["client"],
  snapshot: readonly unknown[],
  services: string[],
  windows: RegressionWindows,
) {
  const completed = client.getQueriesData<RegressionResult>({
    queryKey: snapshot,
    fetchStatus: "idle",
    predicate: (query) => query.state.status === "success" && !query.isStaleByTime(LIVE_STALE_TIME),
  });
  let current: { rows: RegressionRow[]; acquiredAt: number; both: boolean } | undefined;
  for (const [key, result] of completed) {
    if (result?.acquiredAt == null || result.truncated || result.unsupported) continue;
    if (Date.now() >= result.acquiredAt + LIVE_STALE_TIME) continue;
    const [startUs, previousEndUs, names] = key.slice(snapshot.length);
    if (!Array.isArray(names)) continue;
    const covered = new Set(names);
    if (!services.every((service) => covered.has(service))) continue;
    const both = startUs === windows.startUs && previousEndUs === windows.previousEndUs;
    current = { rows: result.rows, acquiredAt: result.acquiredAt, both };
    if (both) break;
  }
  return current;
}

function currentPeriod(rows: RegressionRow[]) {
  const groups = new Map<string, PeriodGroup>();
  for (const { service, endpoint, current } of rows) {
    if (!current.requests) continue;
    groups.set(JSON.stringify([service, endpoint]), { service, endpoint, metrics: current });
  }
  return groups;
}

export async function regressionFields(
  client: QueryFunctionContext["client"],
  org: string,
  stream: string,
) {
  const { select } = endpointSchemaQuery(org, stream);
  const payload = await client.fetchQuery({
    queryKey: regressionSchemaKey(org, stream),
    staleTime: MEDIUM_STALE_TIME,
    retry: false,
    queryFn: async ({ signal: schemaSignal }) => {
      const { data } = await streamService.schema(org, encodeURIComponent(stream), "traces", {
        signal: schemaSignal,
      });
      // Other consumers of this key expect the original schema payload.
      select(data);
      return data;
    },
  });
  return select(payload);
}

export const regressionQuery = (
  org: string,
  stream: string,
  selection: readonly string[],
  windows: RegressionWindows | null,
  placeholder?: string,
) => {
  const selected = new Set(selection.filter((name) => name.trim()));
  const services = [...selected].sort();
  const enabled = !!org && !!stream && services.length > 0 && !!windows;
  const snapshot = [
    ...regressionEndpointsKey(org, stream),
    placeholder,
    windows?.timezone,
    windows?.splitUs,
    windows?.endUs,
  ];
  return queryOptions({
    queryKey: [...snapshot, windows?.startUs, windows?.previousEndUs, services],
    enabled,
    retry: false,
    queryFn: async ({ client, signal }): Promise<RegressionResult> => {
      if (!enabled || !windows) return { rows: [], unsupported: false, truncated: false };
      const fields = await regressionFields(client, org, stream);
      signal.throwIfAborted();
      const sql = regressionSql(stream, services, fields, placeholder);
      if (!sql) return { rows: [], unsupported: true, truncated: false };
      const { startUs, previousEndUs, splitUs, endUs } = windows;
      const cached = reusableRows(client, snapshot, services, windows);
      const rows = cached?.rows.filter(({ service }) => selected.has(service));
      if (cached?.both && rows)
        return { rows, acquiredAt: cached.acquiredAt, unsupported: false, truncated: false };
      const sibling = new AbortController();
      const scope = AbortSignal.any([signal, sibling.signal]);
      try {
        const [current, previous] = await Promise.all([
          rows ? currentPeriod(rows) : periodMetrics(org, sql, selected, splitUs, endUs, scope),
          periodMetrics(org, sql, selected, startUs, previousEndUs, scope),
        ]);
        return {
          rows: comparePeriods(current, previous),
          acquiredAt: cached?.acquiredAt ?? Date.now(),
          unsupported: false,
          truncated: false,
        };
      } catch (error) {
        sibling.abort();
        if (error instanceof EndpointLimitExceeded)
          return { rows: [], unsupported: false, truncated: true };
        throw error;
      }
    },
    staleTime: ({ state: { data, dataUpdatedAt } }) => {
      // TanStack dates a derived selection from its insertion, even when it did not read new metrics.
      const acquiredAt = Math.min(data?.acquiredAt ?? dataUpdatedAt, dataUpdatedAt);
      return Math.max(0, acquiredAt + LIVE_STALE_TIME - dataUpdatedAt);
    },
  });
};
