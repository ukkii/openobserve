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
import { LIVE_STALE_TIME } from "@/composables/query/cachePolicy";
import { orgKey } from "@/composables/query/keys";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";

export const PROVIDER_STREAM = "default";
export const PROVIDER_HTTP = "span_kind = '3' AND operation_name LIKE 'HTTP CLIENT %'";

// eslint-disable-next-line local/no-physical-direction-utilities -- The provider service prefix is part of the trace schema.
export const PROVIDER_PREFIX = "pr-";

const status = "TRY_CAST(http_response_status_code AS INT)";
const noResponse = `COALESCE(${status}, 0) NOT BETWEEN 100 AND 599`;
const timeout = "error_type = 'context.deadlineExceededError'";

const sql = `SELECT service_name AS provider, count(*) AS calls,
  approx_percentile_cont(duration, 0.5) AS p50_us,
  approx_percentile_cont(duration, 0.95) AS p95_us,
  count(*) FILTER (WHERE ${status} BETWEEN 500 AND 599) AS http_5xx,
  count(*) FILTER (WHERE ${status} = 404) AS not_found,
  count(*) FILTER (WHERE ${status} BETWEEN 400 AND 499 AND ${status} <> 404) AS other_4xx,
  count(*) FILTER (WHERE ${noResponse} AND ${timeout}) AS timeouts,
  count(*) FILTER (WHERE ${noResponse} AND span_status = 'ERROR'
    AND NOT COALESCE(${timeout}, false)) AS no_status
FROM "${PROVIDER_STREAM}"
WHERE service_name LIKE '${PROVIDER_PREFIX}%' AND ${PROVIDER_HTTP}
GROUP BY service_name ORDER BY calls DESC`;

const count = z.number().int().nonnegative();
const latency = z.number().nonnegative().nullish();
const providerRow = z.object({
  provider: z.string().startsWith(PROVIDER_PREFIX),
  calls: count,
  p50_us: latency,
  p95_us: latency,
  http_5xx: count,
  not_found: count,
  other_4xx: count,
  timeouts: count,
  no_status: count,
});

export type ProviderRow = z.infer<typeof providerRow>;

export const providerHealthQuery = (org: string, start: number, end: number) =>
  queryOptions({
    queryKey: orgKey(org, "providerHealth", start, end),
    enabled: !!org,
    staleTime: LIVE_STALE_TIME,
    queryFn: async ({ signal }): Promise<ProviderRow[]> => {
      const { data } = await searchService.search({
        org_identifier: org,
        query: { query: { sql, start_time: start, end_time: end, from: 0, size: -1 } },
        page_type: "traces",
        signal,
      });
      if (isIncompleteSearch(data, start, end)) throw new Error("Incomplete provider query");
      return z.array(providerRow).parse(data?.hits);
    },
  });
