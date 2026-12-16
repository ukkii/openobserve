// Copyright 2026 OpenObserve Inc.

// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

// This program is distributed in the hope that it will be useful
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.

// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.

import { serverEndpointCondition } from "@/plugins/traces/serviceEndpoints";

import {
  ALERT_PREFILL_VERSION,
  type AlertPrefill,
  type AlertPrefillWarning,
} from "@/ts/interfaces/alertPrefill";
import { sanitizeAlertNamePart, warn } from "../alertPrefill";
import { suggestedLatencyMs } from "./fromDbm";

export type TraceEndpointAlertKind = "errors" | "latency";

/** Failures in the window before the error alert fires, so one stray error does not page. */
export const MIN_FAILED_REQUESTS = 3;
/** Failed share, in percent, the error alert needs on top of the minimum count. */
export const MIN_FAILED_PERCENT = 5;
/** Requests the latency alert needs before a p95 means anything. */
export const MIN_LATENCY_REQUESTS = 5;

const PERIOD_MINUTES = 15;
const FREQUENCY_MINUTES = 5;

export interface TraceEndpointPrefillInput {
  stream?: string | null;
  service?: string | null;
  endpoint?: string | null;
  hasDatadogResource?: boolean;
  /** `failedSpanCondition` for the stream, so the alert counts what the table counted. */
  failedCondition?: string | null;
  kind: TraceEndpointAlertKind;
  /** Observed p95 in microseconds — the basis for the suggested latency threshold. */
  p95Us?: number | null;
}

const q = (value: string): string => `'${value.replace(/'/g, "''")}'`;

function alertSql(input: TraceEndpointPrefillInput, where: string): string {
  if (input.kind === "errors") {
    const failed = `count(*) FILTER (WHERE ${input.failedCondition || "span_status = 'ERROR'"})`;
    return (
      `SELECT ${failed} AS errors, count(*) AS requests FROM "${input.stream}" WHERE ${where} ` +
      `HAVING ${failed} >= ${MIN_FAILED_REQUESTS} AND ${failed} * 100 >= count(*) * ${MIN_FAILED_PERCENT}`
    );
  }
  const thresholdUs = suggestedLatencyMs((input.p95Us ?? 0) * 1000) * 1000;
  const p95 = "approx_percentile_cont(duration, 0.95)";
  return (
    `SELECT ${p95} AS p95_us, count(*) AS requests FROM "${input.stream}" WHERE ${where} ` +
    `HAVING count(*) >= ${MIN_LATENCY_REQUESTS} AND ${p95} > ${thresholdUs}`
  );
}

export const buildPrefillFromTraceEndpoint = (input: TraceEndpointPrefillInput): AlertPrefill => {
  const warnings: AlertPrefillWarning[] = [];
  const stream = input.stream || "";
  const resolved = !!stream && !!input.service && !!input.endpoint;
  if (!stream) warnings.push(warn("noStream", "blocking"));
  else if (!resolved) warnings.push(warn("unresolvedQuery", "blocking"));

  const endpoint = serverEndpointCondition({
    name: input.endpoint || "",
    hasDatadogResource: !!input.hasDatadogResource,
  });
  const where = `service_name = ${q(input.service || "")} AND ${endpoint}`;
  // Routes carry "/" and ":" which alert names cannot hold.
  const endpointPart = (input.endpoint || "endpoint").replace(/[^\w.-]+/g, "_");
  const name = sanitizeAlertNamePart(
    `${input.service || "service"}_${endpointPart}_${input.kind}`,
    `endpoint_${input.kind}`,
  );

  return {
    version: ALERT_PREFILL_VERSION,
    source: "traceendpoint",
    sourceLabel: `${input.service || ""} ${input.endpoint || ""}`.trim() || "Traces",
    name,
    streamType: "traces",
    streamName: stream,
    queryType: "sql",
    sql: resolved ? alertSql({ ...input, stream }, where) : "",
    periodMinutes: PERIOD_MINUTES,
    frequencyMinutes: FREQUENCY_MINUTES,
    thresholdShape: "count",
    warnings,
    meta: {
      service: input.service ?? null,
      endpoint: input.endpoint ?? null,
      kind: input.kind,
      observedP95Us: input.p95Us ?? null,
    },
  };
};
