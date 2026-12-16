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
import { LIVE_STALE_TIME } from "@/composables/query/cachePolicy";
import { orgKey } from "@/composables/query/keys";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";

const LIMIT = 500;
const SQL = `SELECT service_name, count(*) AS total_requests,
   count(*) FILTER (WHERE span_status = 'ERROR') AS error_count,
   approx_percentile_cont(duration, 0.95) AS p95_latency_ns,
   approx_percentile_cont(duration, 0.99) AS p99_latency_ns
 FROM "default"
 WHERE span_kind = '2' AND service_name <> ''
 GROUP BY service_name
 ORDER BY error_count DESC, p95_latency_ns DESC, service_name`;

export interface ServiceSummary {
  total_requests: number;
  error_count: number;
  p95_latency_ns: number;
  p99_latency_ns: number;
}

export interface ServiceHit extends ServiceSummary {
  service_name: string;
}

export function deriveStatus(errorRate: number): "healthy" | "degraded" | "warning" | "critical" {
  if (errorRate > 10) return "critical";
  if (errorRate > 5) return "warning";
  if (errorRate > 1) return "degraded";
  return "healthy";
}

export const systemHealthQuery = (org: string) =>
  queryOptions({
    queryKey: orgKey(org, "systemHealth", "default"),
    staleTime: LIVE_STALE_TIME,
    enabled: !!org,
    retry: false,
    queryFn: async ({ signal }) => {
      const endTime = Date.now() * 1000;
      const startTime = endTime - 15 * 60 * 1_000_000;
      const { data } = await searchService.search({
        org_identifier: org,
        query: {
          query: { sql: SQL, start_time: startTime, end_time: endTime, from: 0, size: LIMIT + 1 },
        },
        page_type: "traces",
        signal,
      });
      if (!Array.isArray(data?.hits) || isIncompleteSearch(data, startTime, endTime)) {
        throw new Error("Missing or incomplete server span statistics");
      }
      const hits: ServiceHit[] = data.hits;
      return {
        rows: hits
          .slice(0, LIMIT)
          .map((hit) => ({ ...hit, rate: hit.error_count / hit.total_requests })),
        truncated: hits.length > LIMIT,
        range: { startTime, endTime },
      };
    },
  });
