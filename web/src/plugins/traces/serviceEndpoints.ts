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

/** OTLP SpanKind SERVER: the span a service opens when a request enters it. */
export const SERVER_SPAN_KIND = "2";

export const ENDPOINTS_LIMIT = 500;

export interface EndpointRow {
  endpoint: string;
  /** The name came from `datadog_resource`, so traces must be filtered on that field. */
  fromDatadog: boolean;
  requests: number;
  totalTime: number;
  errors: number;
  errorRate: number;
  p99: number;
  p95: number;
  p75: number;
}

/** Null when the stream cannot tell server spans apart. */
export function buildServiceEndpointsSql(
  stream: string,
  serviceFilter: string,
  fields: ReadonlySet<string>,
): string | null {
  if (!fields.has("span_kind")) return null;
  const hasDatadog = fields.has("datadog_resource");
  // dd-trace names every web span "web.request"; the route lives in datadog_resource
  const name = hasDatadog ? "coalesce(datadog_resource, operation_name)" : "operation_name";
  const failed = fields.has("http_status_code")
    ? "span_status = 'ERROR' OR try_cast(http_status_code AS INT) >= 500"
    : "span_status = 'ERROR'";
  const fromDatadog = hasDatadog
    ? "max(CASE WHEN datadog_resource IS NOT NULL THEN 1 ELSE 0 END)"
    : "0";
  return (
    `SELECT ${name} AS endpoint, count(*) AS requests, sum(duration) AS total_time, ` +
    `count(*) FILTER (WHERE ${failed}) AS errors, ` +
    `approx_percentile_cont(duration, 0.99) AS p99, approx_percentile_cont(duration, 0.95) AS p95, ` +
    `approx_percentile_cont(duration, 0.75) AS p75, ${fromDatadog} AS from_datadog ` +
    `FROM "${stream}" WHERE ${serviceFilter} AND span_kind = '${SERVER_SPAN_KIND}' ` +
    `GROUP BY endpoint ORDER BY total_time DESC`
  );
}

export function toEndpointRows(hits: Record<string, unknown>[]): EndpointRow[] {
  return hits.map((hit) => {
    const requests = Number(hit.requests) || 0;
    const errors = Number(hit.errors) || 0;
    return {
      endpoint: String(hit.endpoint ?? ""),
      fromDatadog: Number(hit.from_datadog) === 1,
      requests,
      totalTime: Number(hit.total_time) || 0,
      errors,
      errorRate: requests ? errors / requests : 0,
      p99: Number(hit.p99) || 0,
      p95: Number(hit.p95) || 0,
      p75: Number(hit.p75) || 0,
    };
  });
}

/** Microseconds as the largest two units, e.g. "16h 42m", "8m 13s", "24.8s". */
export function formatTotalTime(micros: number): string {
  if (!micros) return "0s";
  const seconds = micros / 1_000_000;
  if (seconds < 1) return `${(micros / 1000).toFixed(1)}ms`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m ${Math.floor(seconds % 60)}s`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) return `${totalHours}h ${totalMinutes % 60}m`;
  return `${Math.floor(totalHours / 24)}d ${totalHours % 24}h`;
}

/** Request count with K/M suffixes, as the operations table shows it. */
export function formatRequestCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toString();
}

/** Span latency from microseconds; zero reads "N/A" because an empty percentile is not a fast one. */
export function formatSpanLatency(micros: number): string {
  if (!micros) return "N/A";
  if (micros < 1000) return `${micros.toFixed(0)}μs`;
  const ms = micros / 1000;
  return ms < 1000 ? `${ms.toFixed(1)}ms` : `${(ms / 1000).toFixed(2)}s`;
}

export function formatErrorRate(rate: number): string {
  if (!rate) return "0%";
  const percent = rate * 100;
  return percent < 0.1 ? "<0.1%" : `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}
