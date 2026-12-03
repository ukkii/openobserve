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
import searchService from "./search";
import { orgKey } from "@/composables/query/keys";
import { MEDIUM_STALE_TIME } from "@/composables/query/cachePolicy";
import {
  ENDPOINTS_LIMIT,
  toEndpointRows,
  type EndpointRow,
} from "@/plugins/traces/serviceEndpoints";

export const traceEndpointKeys = {
  all: (org: string) => orgKey(org, "traceEndpoints"),
  list: (org: string, sql: string, startUs: number, endUs: number) =>
    orgKey(org, "traceEndpoints", "list", sql, startUs, endUs),
};

export const serviceEndpointsQuery = (org: string, sql: string, startUs: number, endUs: number) =>
  queryOptions({
    queryKey: traceEndpointKeys.list(org, sql, startUs, endUs),
    queryFn: async (): Promise<EndpointRow[]> => {
      const res = await searchService.search({
        org_identifier: org,
        query: {
          query: { sql, start_time: startUs, end_time: endUs, from: 0, size: ENDPOINTS_LIMIT },
        },
        page_type: "traces",
      });
      return toEndpointRows(res.data?.hits ?? []);
    },
    staleTime: MEDIUM_STALE_TIME,
  });
