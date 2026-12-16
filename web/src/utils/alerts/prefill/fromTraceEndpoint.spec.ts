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

import { describe, expect, it } from "vitest";
import { isPrefillBlocked } from "../alertPrefill";
import { buildPrefillFromTraceEndpoint } from "./fromTraceEndpoint";

const failedCondition =
  "(span_status = 'ERROR' OR try_cast(http_response_status_code AS INT) >= 500)";
const base = {
  stream: "default",
  service: "ht-curator",
  endpoint: "POST /api/primer/purchase/:purchaseID/reserve",
  failedCondition,
};

describe("buildPrefillFromTraceEndpoint", () => {
  it("alerts on the endpoint's failures with the table's failure condition", () => {
    const prefill = buildPrefillFromTraceEndpoint({ ...base, kind: "errors" });
    expect(prefill.streamType).toBe("traces");
    expect(prefill.streamName).toBe("default");
    expect(prefill.sql).toContain(
      "WHERE service_name = 'ht-curator' AND span_kind = '2' " +
        "AND operation_name = 'POST /api/primer/purchase/:purchaseID/reserve'",
    );
    expect(prefill.sql).toContain(`count(*) FILTER (WHERE ${failedCondition}) >= 3`);
    expect(prefill.sql).toContain(
      `count(*) FILTER (WHERE ${failedCondition}) * 100 >= count(*) * 5`,
    );
    expect(isPrefillBlocked(prefill)).toBe(false);
  });

  it("sets the latency threshold to 1.5x the observed p95", () => {
    const prefill = buildPrefillFromTraceEndpoint({ ...base, kind: "latency", p95Us: 2_000_000 });
    expect(prefill.sql).toContain(
      "HAVING count(*) >= 5 AND approx_percentile_cont(duration, 0.95) > 3000000",
    );
  });

  it("matches both Datadog and OpenTelemetry spans grouped under the same name", () => {
    const prefill = buildPrefillFromTraceEndpoint({
      ...base,
      endpoint: "Page Booking Form",
      hasDatadogResource: true,
      kind: "errors",
    });
    expect(prefill.sql).toContain(
      "AND coalesce(datadog_resource, operation_name) = 'Page Booking Form'",
    );
  });

  it("escapes quotes and keeps route characters out of the alert name", () => {
    const prefill = buildPrefillFromTraceEndpoint({
      ...base,
      endpoint: "GET /o'k/:id",
      kind: "errors",
    });
    expect(prefill.sql).toContain("operation_name = 'GET /o''k/:id'");
    expect(prefill.name).toBe("ht-curator_GET_o_k_id_errors");
  });

  it("blocks when the row names no service or endpoint", () => {
    expect(
      isPrefillBlocked(buildPrefillFromTraceEndpoint({ kind: "errors", stream: "default" })),
    ).toBe(true);
    expect(
      isPrefillBlocked(buildPrefillFromTraceEndpoint({ ...base, stream: "", kind: "errors" })),
    ).toBe(true);
  });
});
