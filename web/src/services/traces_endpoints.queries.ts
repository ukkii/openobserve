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
import { streamSchemaQuery } from "./stream.queries";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";
import { orgKey } from "@/composables/query/keys";
import { MEDIUM_STALE_TIME } from "@/composables/query/cachePolicy";
import {
  ENDPOINTS_LIMIT,
  toEndpointRows,
  toProblemEndpointRows,
  type EndpointRow,
  type ProblemEndpointRow,
} from "@/plugins/traces/serviceEndpoints";

export const traceEndpointKeys = {
  all: (org: string) => orgKey(org, "traceEndpoints"),
  list: (org: string, sql: string, startUs: number, endUs: number) =>
    orgKey(org, "traceEndpoints", "list", sql, startUs, endUs),
  problems: (org: string, sql: string, startUs: number, endUs: number) =>
    orgKey(org, "traceEndpoints", "problems", sql, startUs, endUs),
};

const fields = z.array(z.object({ name: z.string() }));
export const endpointSchemaQuery = (org: string, stream: string) => ({
  ...streamSchemaQuery(org, stream, "traces"),
  enabled: !!org && !!stream,
  select: (payload: { schema?: unknown; fields?: unknown }) =>
    new Set(fields.parse(payload?.schema ?? payload?.fields).map((f) => f.name)),
});

const aggregate = z.object({
  endpoint: z.string(),
  requests: z.number().int().positive(),
  errors: z.number().int().nonnegative(),
  p95: z.number().nonnegative(),
});
const serviceHits = z.array(
  aggregate.extend({
    total_time: z.number().nonnegative(),
    p75: z.number().nonnegative(),
    p99: z.number().nonnegative(),
  }),
);
const problemHits = z.array(aggregate.extend({ service: z.string().min(1) }));

async function searchHits(
  org: string,
  sql: string,
  startUs: number,
  endUs: number,
  signal: AbortSignal,
): Promise<unknown> {
  const res = await searchService.search({
    org_identifier: org,
    query: {
      query: { sql, start_time: startUs, end_time: endUs, from: 0, size: ENDPOINTS_LIMIT + 1 },
    },
    page_type: "traces",
    signal,
  });
  if (isIncompleteSearch(res.data, startUs, endUs)) throw new Error("Incomplete endpoint search");
  return res.data?.hits;
}

export const serviceEndpointsQuery = (org: string, sql: string, startUs: number, endUs: number) =>
  queryOptions({
    queryKey: traceEndpointKeys.list(org, sql, startUs, endUs),
    queryFn: async ({ signal }): Promise<EndpointRow[]> =>
      toEndpointRows(serviceHits.parse(await searchHits(org, sql, startUs, endUs, signal))),
    staleTime: MEDIUM_STALE_TIME,
  });

export const problemEndpointsQuery = (org: string, sql: string, startUs: number, endUs: number) =>
  queryOptions({
    queryKey: traceEndpointKeys.problems(org, sql, startUs, endUs),
    queryFn: async ({ signal }): Promise<ProblemEndpointRow[]> =>
      toProblemEndpointRows(problemHits.parse(await searchHits(org, sql, startUs, endUs, signal))),
    staleTime: MEDIUM_STALE_TIME,
  });
