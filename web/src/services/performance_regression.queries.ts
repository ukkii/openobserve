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
import { MEDIUM_STALE_TIME } from "@/composables/query/cachePolicy";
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
import { sqlIn, sqlLiteral } from "@/utils/query/sqlFilterBuilder";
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

function regressionSql(stream: string, services: string[], fields: ReadonlySet<string>) {
  if (
    !["span_kind", "service_name", "operation_name", "span_status", "duration"].every((key) =>
      fields.has(key),
    )
  )
    return null;
  const endpoint = fields.has("datadog_resource")
    ? "coalesce(datadog_resource, operation_name)"
    : "operation_name";
  const serviceFilter =
    services.length === 1
      ? `service_name = ${sqlLiteral(services[0])}`
      : sqlIn("service_name", services);
  return (
    `SELECT service_name AS service, ${endpoint} AS endpoint, count(*) AS requests, ` +
    `count(*) FILTER (WHERE ${failedSpanCondition(fields)}) AS errors, ` +
    `approx_percentile_cont(duration, 0.95) AS p95 ` +
    `FROM "${stream.replace(/"/g, '""')}" WHERE ${serviceFilter} ` +
    `AND span_kind = '${SERVER_SPAN_KIND}' GROUP BY service_name, ${endpoint} LIMIT ${ENDPOINTS_LIMIT + 1}`
  );
}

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
  if (data.hits.length > ENDPOINTS_LIMIT || data.total > data.hits.length) return null;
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
) => {
  const selected = new Set(selection.filter((name) => name.trim()));
  const services = [...selected].sort();
  const enabled = !!org && !!stream && services.length > 0 && !!windows;
  return queryOptions({
    queryKey: orgKey(org, "performanceRegression", "endpoints", stream, services, windows),
    enabled,
    retry: false,
    staleTime: MEDIUM_STALE_TIME,
    queryFn: async ({ client, signal }): Promise<RegressionResult> => {
      if (!enabled || !windows) return { rows: [], unsupported: false, truncated: false };
      const fields = await regressionFields(client, org, stream);
      signal.throwIfAborted();
      const sql = regressionSql(stream, services, fields);
      if (!sql) return { rows: [], unsupported: true, truncated: false };
      const { startUs, previousEndUs, splitUs, endUs } = windows;
      const [current, previous] = await Promise.all([
        periodMetrics(org, sql, selected, splitUs, endUs, signal),
        periodMetrics(org, sql, selected, startUs, previousEndUs, signal),
      ]);
      if (!current || !previous) return { rows: [], unsupported: false, truncated: true };
      return { rows: comparePeriods(current, previous), unsupported: false, truncated: false };
    },
  });
};
