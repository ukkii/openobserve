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
import {
  buildServiceEndpointsSql,
  formatErrorRate,
  formatTotalTime,
  toEndpointRows,
} from "./serviceEndpoints";

const filter = "service_name = 'ht-mixer'";

describe("buildServiceEndpointsSql", () => {
  it("keeps only server spans of the service", () => {
    const sql = buildServiceEndpointsSql("default", filter, new Set(["span_kind"]))!;
    expect(sql).toContain(`FROM "default" WHERE service_name = 'ht-mixer' AND span_kind = '2'`);
    expect(sql).toContain("operation_name AS endpoint");
    expect(sql).toContain("ORDER BY total_time DESC");
  });

  it("names dd-trace endpoints by their resource and counts 5xx as errors", () => {
    const sql = buildServiceEndpointsSql(
      "default",
      filter,
      new Set(["span_kind", "datadog_resource", "http_status_code"]),
    )!;
    expect(sql).toContain("coalesce(datadog_resource, operation_name) AS endpoint");
    expect(sql).toContain("try_cast(http_status_code AS INT) >= 500");
    expect(sql).toContain("datadog_resource IS NOT NULL");
  });

  it("does not reference columns the stream lacks", () => {
    const sql = buildServiceEndpointsSql("default", filter, new Set(["span_kind"]))!;
    expect(sql).not.toContain("datadog_resource");
    expect(sql).not.toContain("http_status_code");
  });

  it("gives up without span_kind", () => {
    expect(buildServiceEndpointsSql("default", filter, new Set(["operation_name"]))).toBeNull();
  });
});

describe("toEndpointRows", () => {
  it("derives the error rate and the datadog origin", () => {
    const [row] = toEndpointRows([
      { endpoint: "GET /x", requests: 200, errors: 5, total_time: 9, from_datadog: 1, p95: 3 },
    ]);
    expect(row).toMatchObject({ endpoint: "GET /x", errorRate: 0.025, fromDatadog: true, p95: 3 });
  });

  it("treats a missing count as zero without dividing by it", () => {
    expect(toEndpointRows([{ endpoint: "a" }])[0]).toMatchObject({ requests: 0, errorRate: 0 });
  });
});

describe("formatters", () => {
  it("formats total time like the Datadog table", () => {
    expect(formatTotalTime(0)).toBe("0s");
    expect(formatTotalTime(500)).toBe("0.5ms");
    expect(formatTotalTime(24_800_000)).toBe("24.8s");
    expect(formatTotalTime(493_000_000)).toBe("8m 13s");
    expect(formatTotalTime(60_120_000_000)).toBe("16h 42m");
    expect(formatTotalTime(90_000_000_000)).toBe("1d 1h");
  });

  it("formats error rates", () => {
    expect(formatErrorRate(0)).toBe("0%");
    expect(formatErrorRate(0.0005)).toBe("<0.1%");
    expect(formatErrorRate(0.025)).toBe("2.5%");
    expect(formatErrorRate(0.42)).toBe("42%");
  });
});
