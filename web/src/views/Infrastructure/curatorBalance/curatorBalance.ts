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

export const CURATOR_SERVICE = "ht-curator";
export const CURATOR_TRACES_STREAM = "default";
export const STARVE_RATIO = 10;

const MINUTE_US = 60_000_000;
export const HOUR_US = 60 * MINUTE_US;

// The client/server join takes ~2.5 s per hour of traffic and times out past six hours in one query.
export const MATRIX_CHUNK_US = HOUR_US;

// Columns of the share strips: wider windows fold whole minutes into one column.
const MAX_STRIP_COLUMNS = 180;

export type Proto = "http" | "grpc" | "other";

export interface CuratorWindow {
  id: "15m" | "1h" | "6h" | "24h" | "3d";
  us: number;
}

export const CURATOR_WINDOWS: CuratorWindow[] = [
  { id: "15m", us: 15 * MINUTE_US },
  { id: "1h", us: HOUR_US },
  { id: "6h", us: 6 * HOUR_US },
  { id: "24h", us: 24 * HOUR_US },
  { id: "3d", us: 72 * HOUR_US },
];

export interface MinuteRow {
  ts: number;
  proto: Proto;
  pod: string;
  c: number;
}

export interface MatrixRow {
  client_svc: string;
  client_pod: string;
  server_pod: string;
  calls: number;
}

export interface MatrixClient {
  service: string;
  pod: string;
  total: number;
  /** Calls per server pod, in `pods` order. */
  calls: number[];
}

export interface Matrix {
  pods: string[];
  clients: MatrixClient[];
  /** Calls each server pod received, in `pods` order. */
  totals: number[];
  total: number;
}

export interface StripColumn {
  /** Microseconds at the start of the column. */
  ts: number;
  /** Requests per pod, in the strip's `pods` order. */
  counts: number[];
  starvedMinutes: number;
}

export interface Strip {
  pods: string[];
  columns: StripColumn[];
  minutesPerColumn: number;
  minutes: number;
  incompleteMinutes: number;
  scoredMinutes: number;
  starvedMinutes: number;
  /** Mean share of the busiest pod over the minutes that had traffic. */
  avgTopShare: number;
}

const GRPC_SYSTEMS = "('go-micro', 'grpc')";
const POD_FILTER = "service_k8s_pod_name <> ''";

export const servicesSql = `SELECT DISTINCT service_name FROM "${CURATOR_TRACES_STREAM}" WHERE span_kind = '2' AND ${POD_FILTER} AND service_name <> '' ORDER BY service_name`;

export function selectedService(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : CURATOR_SERVICE;
}

export function replicasQuery(service: string): string {
  const name = JSON.stringify(service);
  return `max(kube_statefulset_replicas{statefulset=${name}} or kube_deployment_spec_replicas{deployment=${name}})`;
}

export function minuteSharesSql(service: string, fields: ReadonlySet<string>): string {
  const cases: string[] = [];
  if (fields.has("rpc_system")) cases.push(`WHEN rpc_system IN ${GRPC_SYSTEMS} THEN 'grpc'`);
  const httpFields = [
    "http_method",
    "http_request_method",
    "http_status_code",
    "http_response_status_code",
  ].filter((field) => fields.has(field));
  if (httpFields.length)
    cases.push(
      `WHEN ${httpFields.map((field) => field + " IS NOT NULL").join(" OR ")} THEN 'http'`,
    );
  const protocol = cases.length ? `CASE ${cases.join(" ")} ELSE 'other' END` : "'other'";
  return (
    `SELECT histogram(_timestamp, '1 minute') AS ts, ${protocol} AS proto, ` +
    `service_k8s_pod_name AS pod, count(*) AS c ` +
    `FROM "${CURATOR_TRACES_STREAM}" ` +
    `WHERE service_name = '${service.replaceAll("'", "''")}' AND span_kind = '2' AND ${POD_FILTER} ` +
    `GROUP BY ts, proto, pod ORDER BY ts`
  );
}

// Server gRPC spans carry no client address, so the caller pod comes from the parent client span.
export const grpcMatrixSql = (service: string) =>
  `SELECT c.service_name AS client_svc, c.service_k8s_pod_name AS client_pod, ` +
  `s.service_k8s_pod_name AS server_pod, count(*) AS calls ` +
  `FROM "${CURATOR_TRACES_STREAM}" AS s JOIN "${CURATOR_TRACES_STREAM}" AS c ` +
  `ON s.reference_parent_span_id = c.span_id AND s.trace_id = c.trace_id ` +
  `WHERE s.service_name = '${service.replaceAll("'", "''")}' AND s.span_kind = '2' ` +
  `AND s.rpc_system IN ${GRPC_SYSTEMS} AND c.span_kind = '3' ` +
  `AND s.${POD_FILTER} AND c.${POD_FILTER} AND c.service_name <> '' ` +
  `GROUP BY client_svc, client_pod, server_pod`;

/** Hour-aligned [start, end) pieces of a window; only the last one can still grow. */
export function matrixChunks(startUs: number, endUs: number): Array<[number, number]> {
  if (endUs - startUs <= MATRIX_CHUNK_US) return [[startUs, endUs]];
  const chunks: Array<[number, number]> = [];
  let from = startUs;
  let to = (Math.floor(startUs / MATRIX_CHUNK_US) + 1) * MATRIX_CHUNK_US;
  while (from < endUs) {
    chunks.push([from, Math.min(to, endUs)]);
    from = to;
    to += MATRIX_CHUNK_US;
  }
  return chunks;
}

/** Windows longer than one chunk start on a whole hour, so every past chunk is reusable. */
export function windowRange(window: CuratorWindow, nowUs: number): { start: number; end: number } {
  const start = nowUs - window.us;
  if (window.us <= MATRIX_CHUNK_US) return { start, end: nowUs };
  return { start: Math.floor(start / MATRIX_CHUNK_US) * MATRIX_CHUNK_US, end: nowUs };
}

const podOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Sums rows sharing a key: partitioned searches return a boundary bucket once per partition. */
export function mergeMinuteRows(rows: MinuteRow[]): MinuteRow[] {
  const merged = new Map<string, MinuteRow>();
  for (const row of rows) {
    const ts = typeof row.ts === "string" ? Date.parse(`${row.ts}Z`) * 1000 : Number(row.ts);
    const key = `${ts}|${row.proto}|${row.pod}`;
    const prev = merged.get(key);
    if (prev) prev.c += Number(row.c);
    else merged.set(key, { ts, proto: row.proto, pod: row.pod, c: Number(row.c) });
  }
  return [...merged.values()];
}

export function buildMatrix(rows: MatrixRow[], observedPods: string[] = []): Matrix {
  const pods = [
    ...new Set([...observedPods, ...rows.map((r) => r.server_pod).filter(Boolean)]),
  ].sort(podOrder);
  const byClient = new Map<string, MatrixClient>();
  for (const row of rows) {
    const col = pods.indexOf(row.server_pod);
    if (col < 0) continue;
    const key = `${row.client_svc}|${row.client_pod}`;
    let client = byClient.get(key);
    if (!client) {
      client = { service: row.client_svc, pod: row.client_pod, total: 0, calls: pods.map(() => 0) };
      byClient.set(key, client);
    }
    client.calls[col] += Number(row.calls);
    client.total += Number(row.calls);
  }
  const clients = [...byClient.values()].sort(
    (a, b) => a.service.localeCompare(b.service) || b.total - a.total,
  );
  const totals = pods.map((_, i) => clients.reduce((sum, c) => sum + c.calls[i], 0));
  return { pods, clients, totals, total: totals.reduce((a, b) => a + b, 0) };
}

/** 0 when a share equals the even split, 1 at the furthest a share can stray from it. */
export function deviation(share: number, podCount: number): number {
  if (podCount < 2) return 0;
  const even = 1 / podCount;
  const span = share >= even ? 1 - even : even;
  return Math.min(1, Math.abs(share - even) / span);
}

export function canScore(counts: number[]): boolean {
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.length >= 2 && total >= counts.length * 10 && counts.every((c) => c > 0);
}

export function isStarved(counts: number[]): boolean {
  if (!canScore(counts)) return false;
  return Math.min(...counts) * STARVE_RATIO < Math.max(...counts);
}

export function buildStrip(rows: MinuteRow[], proto: Proto, startUs: number, endUs: number): Strip {
  const own = rows.filter((r) => r.proto === proto);
  const pods = [...new Set(own.map((r) => r.pod).filter(Boolean))].sort(podOrder);
  const byMinute = new Map<number, number[]>();
  for (const row of own) {
    const counts = byMinute.get(row.ts) ?? pods.map(() => 0);
    counts[pods.indexOf(row.pod)] += row.c;
    byMinute.set(row.ts, counts);
  }
  const firstMinute = Math.floor(startUs / MINUTE_US) * MINUTE_US;
  const minutes = Math.max(1, Math.ceil((endUs - firstMinute) / MINUTE_US));
  const minutesPerColumn = Math.max(1, Math.ceil(minutes / MAX_STRIP_COLUMNS));
  const columns: StripColumn[] = [];
  let starvedMinutes = 0;
  let topShareSum = 0;
  let busyMinutes = 0;
  let incompleteMinutes = 0;
  let scoredMinutes = 0;
  for (let m = 0; m < minutes; m += minutesPerColumn) {
    const column: StripColumn = {
      ts: firstMinute + m * MINUTE_US,
      counts: pods.map(() => 0),
      starvedMinutes: 0,
    };
    for (let k = m; k < Math.min(m + minutesPerColumn, minutes); k++) {
      const counts = byMinute.get(firstMinute + k * MINUTE_US);
      if (!counts) continue;
      const total = counts.reduce((a, b) => a + b, 0);
      if (total === 0) continue;
      busyMinutes += 1;
      topShareSum += Math.max(...counts) / total;
      if (counts.includes(0)) incompleteMinutes++;
      if (canScore(counts)) scoredMinutes++;
      if (isStarved(counts)) column.starvedMinutes += 1;
      counts.forEach((c, i) => (column.counts[i] += c));
    }
    starvedMinutes += column.starvedMinutes;
    columns.push(column);
  }
  return {
    pods,
    columns,
    minutesPerColumn,
    minutes: busyMinutes,
    incompleteMinutes,
    scoredMinutes,
    starvedMinutes,
    avgTopShare: busyMinutes ? topShareSum / busyMinutes : 0,
  };
}
