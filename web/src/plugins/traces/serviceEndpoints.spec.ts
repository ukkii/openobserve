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
  buildProblemEndpointsSql,
  buildServiceEndpointsSql,
  failedSpanCondition,
  formatErrorRate,
  formatTotalTime,
  toEndpointRows,
  toProblemEndpointRows,
} from "./serviceEndpoints";

const required = ["span_kind", "operation_name", "service_name", "duration", "span_status"];
const filter = "service_name = 'ht-mixer'";

it.each([
  { extra: [], expression: "operation_name" },
  { extra: ["datadog_resource"], expression: "coalesce(datadog_resource, operation_name)" },
])(
  "groups by $expression when an endpoint attribute shadows the alias",
  ({ extra, expression }) => {
    const fields = new Set([...required, "endpoint", ...extra]);
    expect(buildServiceEndpointsSql("default", filter, fields)).toContain(
      `GROUP BY ${expression} ORDER BY`,
    );
    expect(buildProblemEndpointsSql("default", fields, 1_000_000)).toContain(
      `GROUP BY service_name, ${expression} HAVING`,
    );
  },
);

describe("buildServiceEndpointsSql", () => {
  it("keeps only server spans of the service", () => {
    const sql = buildServiceEndpointsSql("default", filter, new Set(required))!;
    expect(sql).toContain(`FROM "default" WHERE service_name = 'ht-mixer' AND span_kind = '2'`);
    expect(sql).toContain("operation_name AS endpoint");
    expect(sql).toContain("ORDER BY total_time DESC");
  });

  it("names dd-trace endpoints by their resource and counts 5xx as errors", () => {
    const sql = buildServiceEndpointsSql(
      "default",
      filter,
      new Set([...required, "datadog_resource", "http_status_code"]),
    )!;
    expect(sql).toContain("coalesce(datadog_resource, operation_name) AS endpoint");
    expect(sql).toContain("try_cast(http_status_code AS INT) >= 500");
    expect(sql).not.toContain("max(CASE WHEN datadog_resource");
  });

  it("does not reference columns the stream lacks", () => {
    const sql = buildServiceEndpointsSql("default", filter, new Set(required))!;
    expect(sql).not.toContain("datadog_resource");
    expect(sql).not.toContain("http_status_code");
  });

  it("gives up without span_kind", () => {
    expect(buildServiceEndpointsSql("default", filter, new Set(["operation_name"]))).toBeNull();
  });
});

describe("failedSpanCondition", () => {
  it("can protect both status operands without changing the HTTP condition", () => {
    expect(
      failedSpanCondition(
        new Set(["http_status_code"]),
        (value) => `('${value}')`,
        (name) => `(${name})`,
      ),
    ).toBe("((span_status) = ('ERROR') OR try_cast(http_status_code AS INT) >= 500)");
  });

  it("is the status alone when the stream has no status-code field", () => {
    expect(failedSpanCondition(new Set(required))).toBe("span_status = 'ERROR'");
  });

  it("also counts 5xx in the semconv and the legacy status fields", () => {
    expect(failedSpanCondition(new Set(["http_response_status_code", "http_status_code"]))).toBe(
      "(span_status = 'ERROR' OR try_cast(http_response_status_code AS INT) >= 500 " +
        "OR try_cast(http_status_code AS INT) >= 500)",
    );
  });

  it("is the condition the endpoints table counts errors with", () => {
    const fields = new Set([...required, "http_response_status_code"]);
    const sql = buildServiceEndpointsSql("default", filter, fields)!;
    expect(sql).toContain(`count(*) FILTER (WHERE ${failedSpanCondition(fields)}) AS errors`);
  });
});

describe("buildProblemEndpointsSql", () => {
  const fields = new Set([...required, "http_response_status_code"]);

  it("groups server spans of every service by service and endpoint", () => {
    const sql = buildProblemEndpointsSql("default", fields, 1_000_000)!;
    expect(sql).toContain(
      `FROM "default" WHERE span_kind = '2' GROUP BY service_name, operation_name`,
    );
    expect(sql).toContain("service_name AS service");
  });

  it("keeps an endpoint that failed once or reached the slow p95, with no request floor", () => {
    const sql = buildProblemEndpointsSql("default", fields, 1_500_000)!;
    expect(sql).toContain(
      `HAVING count(*) FILTER (WHERE ${failedSpanCondition(fields)}) > 0 ` +
        "OR approx_percentile_cont(duration, 0.95) >= 1500000",
    );
    expect(sql).not.toMatch(/count\(\*\) >= \d/);
  });

  it("gives up without span_kind or service_name", () => {
    expect(buildProblemEndpointsSql("default", new Set(["span_kind"]), 1)).toBeNull();
    expect(buildProblemEndpointsSql("default", new Set(["service_name"]), 1)).toBeNull();
  });
});

describe("toProblemEndpointRows", () => {
  it("keeps a small endpoint's error rate visible", () => {
    const [row] = toProblemEndpointRows([
      { service: "ht-curator", endpoint: "POST /reserve", requests: 26, errors: 5, p95: 6790000 },
    ]);
    expect(row).toMatchObject({ service: "ht-curator", requests: 26, errors: 5, p95: 6790000 });
    expect(row.errorRate).toBeCloseTo(5 / 26);
    expect(formatErrorRate(row.errorRate)).toBe("19%");
  });
});

describe("toEndpointRows", () => {
  it("derives the error rate from the entire endpoint group", () => {
    const [row] = toEndpointRows([
      { endpoint: "GET /x", requests: 200, errors: 5, total_time: 9, p95: 3 },
    ]);
    expect(row).toMatchObject({ endpoint: "GET /x", errorRate: 0.025, p95: 3 });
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
