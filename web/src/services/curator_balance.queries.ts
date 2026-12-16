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
import { curatorBalanceKeys } from "./curator_balance.querykeys";
import { LIVE_STALE_TIME, NORMAL_STALE_TIME } from "@/composables/query/cachePolicy";
import { queryClient } from "@/composables/query/queryClient";
import {
  CURATOR_REPLICAS_QUERY,
  grpcMatrixSql,
  matrixChunks,
  mergeMinuteRows,
  minuteSharesSql,
  type MatrixRow,
  type MinuteRow,
} from "@/views/Infrastructure/curatorBalance/curatorBalance";

// Spans of a closed hour keep arriving for a few minutes, so only older hours are cached long.
const INGEST_LAG_US = 10 * 60_000_000;

// Three days of per-minute rows are ~26k; the server default would cut them at 1000.
const MAX_ROWS = 100_000;

// Parallel join chunks: each one is a full join on a querier.
const CHUNK_CONCURRENCY = 2;

async function sqlHits<T>(
  org: string,
  sql: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<T[]> {
  const res = await searchService.search(
    {
      org_identifier: org,
      query: { query: { sql, start_time: start, end_time: end, from: 0, size: MAX_ROWS } },
      page_type: "traces",
      signal,
    },
    "ui",
  );
  return (res?.data?.hits ?? []) as T[];
}

const chunkQuery = (org: string, start: number, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.matrixChunk(org, start, end),
    queryFn: ({ signal }) => sqlHits<MatrixRow>(org, grpcMatrixSql(), start, end, signal),
    staleTime: end <= Date.now() * 1000 - INGEST_LAG_US ? NORMAL_STALE_TIME : LIVE_STALE_TIME,
  });

export const curatorMinutesQuery = (org: string, start: number, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.minutes(org, start, end),
    queryFn: async ({ signal }): Promise<MinuteRow[]> =>
      mergeMinuteRows(await sqlHits<MinuteRow>(org, minuteSharesSql(), start, end, signal)),
    staleTime: LIVE_STALE_TIME,
  });

/** Sums hour chunks of the join; `onProgress` gets (done, total) as chunks land. */
export const curatorMatrixQuery = (
  org: string,
  start: number,
  end: number,
  onProgress?: (done: number, total: number) => void,
) =>
  queryOptions({
    queryKey: curatorBalanceKeys.matrix(org, start, end),
    queryFn: async ({ signal }): Promise<MatrixRow[]> => {
      const chunks = matrixChunks(start, end);
      const rows: MatrixRow[] = [];
      let next = 0;
      let done = 0;
      onProgress?.(0, chunks.length);
      const worker = async () => {
        while (next < chunks.length && !signal.aborted) {
          const [from, to] = chunks[next++];
          rows.push(...(await queryClient.fetchQuery(chunkQuery(org, from, to))));
          onProgress?.(++done, chunks.length);
        }
      };
      await Promise.all(Array.from({ length: CHUNK_CONCURRENCY }, worker));
      return rows;
    },
    staleTime: LIVE_STALE_TIME,
  });

export const curatorReplicasQuery = (org: string, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.replicas(org, Math.floor(end / 60_000_000)),
    queryFn: async (): Promise<number | null> => {
      const res = await searchService.metrics_query({
        org_identifier: org,
        query: encodeURIComponent(CURATOR_REPLICAS_QUERY),
        end_time: end,
      });
      const value = res?.data?.data?.result?.[0]?.value?.[1];
      return value == null ? null : Number(value);
    },
    staleTime: LIVE_STALE_TIME,
  });
