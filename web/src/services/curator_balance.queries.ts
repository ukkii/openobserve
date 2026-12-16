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
import { streamSchemaQuery } from "./stream.queries";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";
import { curatorBalanceKeys } from "./curator_balance.querykeys";
import { LIVE_STALE_TIME, NORMAL_STALE_TIME } from "@/composables/query/cachePolicy";
import { queryClient } from "@/composables/query/queryClient";
import {
  CURATOR_TRACES_STREAM,
  replicasQuery,
  servicesSql,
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
  const data = res?.data;
  if (
    !Array.isArray(data?.hits) ||
    isIncompleteSearch(data, start, end) ||
    data.hits.length >= MAX_ROWS
  ) {
    throw new Error("Incomplete traffic balance data");
  }
  return data.hits;
}

export const balanceServicesQuery = (org: string, start: number, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.services(org, start, end),
    queryFn: async ({ signal }) =>
      (await sqlHits<{ service_name: string }>(org, servicesSql, start, end, signal)).map(
        (row) => row.service_name,
      ),
    staleTime: LIVE_STALE_TIME,
    enabled: !!org,
  });

const chunkQuery = (org: string, service: string, start: number, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.matrixChunk(org, service, start, end),
    queryFn: ({ signal }) => sqlHits<MatrixRow>(org, grpcMatrixSql(service), start, end, signal),
    staleTime: end <= Date.now() * 1000 - INGEST_LAG_US ? NORMAL_STALE_TIME : LIVE_STALE_TIME,
  });

export const curatorMinutesQuery = (org: string, service: string, start: number, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.minutes(org, service, start, end),
    enabled: !!org,
    queryFn: async ({ signal }): Promise<MinuteRow[]> => {
      const schema = await queryClient.fetchQuery(
        streamSchemaQuery(org, CURATOR_TRACES_STREAM, "traces"),
      );
      const columns: { name: string }[] = schema.schema ?? schema.fields ?? [];
      const sql = minuteSharesSql(service, new Set(columns.map((column) => column.name)));
      return mergeMinuteRows(await sqlHits<MinuteRow>(org, sql, start, end, signal));
    },
    staleTime: LIVE_STALE_TIME,
  });

/** Sums hour chunks of the join; `onProgress` gets (done, total) as chunks land. */
export const curatorMatrixQuery = (
  org: string,
  service: string,
  start: number,
  end: number,
  onProgress?: (done: number, total: number) => void,
) =>
  queryOptions({
    queryKey: curatorBalanceKeys.matrix(org, service, start, end),
    queryFn: async ({ signal }): Promise<MatrixRow[]> => {
      const chunks = matrixChunks(start, end);
      const rows: MatrixRow[] = [];
      onProgress?.(0, chunks.length);
      for (let i = 0; i < chunks.length; i += CHUNK_CONCURRENCY) {
        signal.throwIfAborted();
        const batch = chunks.slice(i, i + CHUNK_CONCURRENCY);
        const results = await Promise.all(
          batch.map(([from, to]) => queryClient.fetchQuery(chunkQuery(org, service, from, to))),
        );
        signal.throwIfAborted();
        for (const chunk of results) rows.push(...chunk);
        onProgress?.(i + batch.length, chunks.length);
      }
      return rows;
    },
    staleTime: LIVE_STALE_TIME,
  });

export const curatorReplicasQuery = (org: string, service: string, end: number) =>
  queryOptions({
    queryKey: curatorBalanceKeys.replicas(org, service, Math.floor(end / 60_000_000)),
    enabled: !!org,
    queryFn: async (): Promise<number | null> => {
      const res = await searchService.metrics_query({
        org_identifier: org,
        query: encodeURIComponent(replicasQuery(service)),
        end_time: end,
      });
      const value = res?.data?.data?.result?.[0]?.value?.[1];
      return value == null || !Number.isFinite(Number(value)) ? null : Number(value);
    },
    staleTime: LIVE_STALE_TIME,
  });
