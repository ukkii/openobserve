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

import { QueryClient } from "@tanstack/vue-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import searchService from "./search";
import streamService from "./stream";
import { dependencyQuery } from "./performance_dependencies.queries";
import { regressionSchemaKey, type RegressionRow } from "./performance_regression.queries";

vi.mock("./search", () => ({ default: { search: vi.fn() } }));
vi.mock("./stream", () => ({ default: { schema: vi.fn() } }));

const search = vi.mocked(searchService.search, { partial: true });
const schema = vi.mocked(streamService.schema, { partial: true });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
const windows = {
  timezone: "UTC",
  startUs: 100_000_000,
  previousEndUs: 200_000_000,
  splitUs: 800_000_000,
  endUs: 850_000_000,
};
const row: RegressionRow = {
  service: "a'pp",
  endpoint: "GET /it's",
  current: { requests: 3, p95: 500, errorRate: 0, rps: 1 },
  previous: { requests: 5, p95: 600, errorRate: 10, rps: 2 },
};
const missing = { requests: 0, p95: null, errorRate: null, rps: null };
const base = ["service_name", "operation_name", "trace_id", "span_kind", "duration", "span_status"];
const fields = [
  ...base,
  "datadog_resource",
  "infer_service_name",
  "infer_service_system",
  "http_status_code",
  "http_response_status_code",
];
const payload = (cols: string[]) => ({ schema: cols.map((name) => ({ name })) });
const id = "0123456789abcdef0123456789abcdef";
const hit = {
  dep_name: "orders",
  dep_system: "postgresql",
  calls: 5,
  errors: 1,
  p95: 50,
  slow_traces: 2,
  other_traces: 1,
  sample_trace: id,
};

beforeEach(() => {
  vi.resetAllMocks();
  schema.mockResolvedValue({ data: payload(fields) });
  search.mockResolvedValue({ data: { hits: [hit] } });
});

describe("dependency queries", () => {
  it("uses an uncapped single scan with per-trace server counts independent of endpoint", async () => {
    await client().fetchQuery(dependencyQuery("o", 'tr"aces', row, windows));
    expect(search).toHaveBeenCalledTimes(2);
    for (const [{ org_identifier, page_type, query, signal }] of search.mock.calls) {
      expect(org_identifier).toBe("o");
      expect(page_type).toBe("traces");
      expect(signal).toBeInstanceOf(AbortSignal);
      const { sql, start_time, end_time, size } = query.query;
      expect(size).toBe(101);
      expect(sql.match(/FROM "tr""aces"/g)).toHaveLength(1);
      expect(sql).not.toMatch(/\bJOIN\b/i);
      expect(sql).toContain("service_name = 'a''pp'");
      expect(sql).toContain("trim(trace_id) <> ''");
      expect(sql).toContain("span_kind IN ('2', '3')");
      expect(sql).toContain(
        "count(CASE WHEN span_kind = '2' THEN 1 END) OVER (PARTITION BY service_name, trace_id) AS server_count",
      );
      expect(sql).toContain(
        "max(CASE WHEN span_kind = '2' AND coalesce(datadog_resource, operation_name) = 'GET /it''s' THEN duration END) OVER (PARTITION BY service_name, trace_id)",
      );
      expect(sql).toContain(
        "WHERE c.span_kind = '3' AND c.server_count = 1 AND c.server_duration IS NOT NULL",
      );
      expect(sql.match(/LIMIT /g)).toHaveLength(1);
      expect(sql).toContain(
        "coalesce(nullif(trim(infer_service_name), ''), nullif(trim(infer_service_system), ''))",
      );
      expect(sql).toContain("GROUP BY c.dep_name, c.dep_system LIMIT 101");
      expect(sql).toContain("approx_percentile_cont(c.call_duration, 0.95)");
      expect(sql).toContain("count(DISTINCT c.trace_id)");
      expect(sql).toContain("http_response_status_code");
      expect(sql).toContain("http_status_code");
      expect(sql).not.toMatch(/statement|query_norm|url|db_user|peer_service/i);
      const prior = start_time === windows.startUs;
      expect([start_time, end_time]).toEqual(
        prior ? [windows.startUs, windows.previousEndUs] : [windows.splitUs, windows.endUs],
      );
      expect(sql).toContain("c.server_duration >= " + (prior ? 600 : 500));
    }
  });

  it("redacts unsafe inferred labels in the server projection before returning any values", async () => {
    await client().fetchQuery(dependencyQuery("o", "t", row, windows));
    const sql = search.mock.calls[0][0].query.query.sql;
    expect(sql).toContain("CASE WHEN length(c.dep_name) <= 255 AND regexp_like(c.dep_name, ");
    expect(sql).toContain("THEN c.dep_name ELSE '' END AS dep_name");
    expect(sql).toContain("CASE WHEN regexp_like(c.dep_system, ");
    expect(sql).toContain("THEN c.dep_system ELSE NULL END AS dep_system");
  });

  it("selects only valid nonzero examples before taking either minimum", async () => {
    await client().fetchQuery(dependencyQuery("o", "t", row, windows));
    const sql = search.mock.calls[0][0].query.query.sql;
    expect(sql).toContain(
      "CASE WHEN regexp_like(trace_id, '^[a-fA-F0-9]{32}$') AND trace_id <> '00000000000000000000000000000000' THEN trace_id END AS sample_id",
    );
    expect(sql).toContain(
      "coalesce(min(c.sample_id) FILTER (WHERE c.server_duration >= 500), min(c.sample_id)) AS sample_trace",
    );
  });
});

describe("dependency metrics", () => {
  it("keeps protocols apart, ranks increases, and links an example to its exact window", async () => {
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits:
          query.query.start_time === windows.startUs
            ? [
                hit,
                { ...hit, dep_system: "http" },
                { ...hit, dep_name: "prior" },
                { ...hit, dep_name: "zero", p95: 0 },
              ]
            : [
                { ...hit, p95: 25, sample_trace: "f".repeat(32) },
                { ...hit, dep_system: "http", p95: 100 },
                { ...hit, dep_name: "new" },
                { ...hit, dep_name: "zero" },
              ],
      },
    }));
    const { rows } = await client().fetchQuery(dependencyQuery("o", "t", row, windows));
    expect(rows.map((item) => item.p95Change)).toEqual([100, -50, null, null, null]);
    expect(rows[0]).toMatchObject({
      name: "orders",
      system: "http",
      current: { calls: 5, errorRate: 20, slowTraces: 2, otherTraces: 1 },
    });
    expect(rows[1].trace).toEqual({
      id: "f".repeat(32),
      startUs: windows.splitUs,
      endUs: windows.endUs,
    });
    expect(rows.find((item) => item.name === "new")?.previous).toBeNull();
    expect(rows.find((item) => item.name === "prior")).toMatchObject({
      current: null,
      trace: { id, startUs: windows.startUs, endUs: windows.previousEndUs },
    });
  });

  it.each(["0".repeat(32), "bad", null])(
    "does not link invalid example %s",
    async (sample_trace) => {
      search.mockResolvedValue({ data: { hits: [{ ...hit, sample_trace }] } });
      const result = await client().fetchQuery(dependencyQuery("o", "t", row, windows));
      expect(result.rows[0].trace).toBeNull();
    },
  );

  it("issues only one query for a previous-only endpoint, with zero threshold and absent optional fields", async () => {
    schema.mockResolvedValueOnce({ data: payload([...base, "infer_service_name"]) });
    const result = await client().fetchQuery(
      dependencyQuery(
        "o",
        "t",
        { ...row, current: missing, previous: { ...row.previous, p95: 0 } },
        windows,
      ),
    );
    expect(search).toHaveBeenCalledTimes(1);
    const query = search.mock.calls[0][0].query.query;
    expect(query).toMatchObject({ start_time: windows.startUs, end_time: windows.previousEndUs });
    expect(query.sql).toContain("c.server_duration >= 0");
    expect(query.sql).toContain("AND operation_name = 'GET /it''s' THEN duration");
    expect(query.sql).not.toMatch(/datadog_resource|http_status|infer_service_system/);
    expect(result.rows[0].current).toBeNull();
  });

  it("supports system-only identity but never falls back to type", async () => {
    schema.mockResolvedValueOnce({
      data: payload([...base, "infer_service_system", "infer_service_type"]),
    });
    await client().fetchQuery(dependencyQuery("o", "t", row, windows));
    const sql = search.mock.calls[0][0].query.query.sql;
    expect(sql).toContain("nullif(trim(infer_service_system), '') AS dep_name");
    expect(sql).not.toMatch(/infer_service_name|infer_service_type/);
  });

  it("skips both scans for streams without inferred identity", async () => {
    schema.mockResolvedValueOnce({ data: payload([...base, "infer_service_type"]) });
    expect(await client().fetchQuery(dependencyQuery("o", "t", row, windows))).toEqual({
      rows: [],
      unsupported: true,
      truncated: false,
    });
    expect(search).not.toHaveBeenCalled();
  });

  it("does no work before expansion or without samples", async () => {
    for (const options of [
      dependencyQuery("o", "t", row, windows, false),
      dependencyQuery("o", "t", row, null),
      dependencyQuery("o", "t", { ...row, current: missing, previous: missing }, windows),
    ]) {
      expect(options.enabled).toBe(false);
      await client().fetchQuery(options);
    }
    expect(search).not.toHaveBeenCalled();
    expect(schema).not.toHaveBeenCalled();
  });

  it("cancels before a late schema read can start searches", async () => {
    const cache = client();
    const options = dependencyQuery("o", "t", row, windows);
    const pending = cache.fetchQuery(options);
    await cache.cancelQueries({ queryKey: options.queryKey });
    await expect(pending).rejects.toThrow();
    expect(search).not.toHaveBeenCalled();
  });

  it.each(["transport", "partial"])(
    "aborts a pending sibling when one period fails due to %s",
    async (failure) => {
      const cache = client();
      const options = dependencyQuery("o", "t", row, windows);
      if (failure === "transport") search.mockRejectedValueOnce(new Error("503"));
      else search.mockResolvedValueOnce({ data: { is_partial: true, hits: [hit] } });
      search.mockImplementationOnce(
        ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("cancelled")));
          }),
      );
      await expect(cache.fetchQuery(options)).rejects.toThrow();
      expect(search.mock.calls[1][0].signal?.aborted).toBe(true);
      expect((await cache.fetchQuery(options)).rows).toHaveLength(1);
      expect(search.mock.calls[2][0].signal?.aborted).toBe(false);
    },
  );

  it("propagates collapse cancellation to both pending searches", async () => {
    const cache = client();
    const options = dependencyQuery("o", "t", row, windows);
    search.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("cancelled")));
        }),
    );
    const pending = cache.fetchQuery(options);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(2));
    await cache.cancelQueries({ queryKey: options.queryKey });
    await expect(pending).rejects.toThrow();
    expect(search.mock.calls.every(([request]) => request.signal?.aborted)).toBe(true);
  });

  it("keys the exact selection and reuses schema and a fresh expansion", async () => {
    const cache = client();
    cache.setQueryData(regressionSchemaKey("o", "t"), payload(fields));
    const options = dependencyQuery("o", "t", row, windows);
    await cache.fetchQuery(options);
    await cache.fetchQuery(dependencyQuery("o", "t", row, windows));
    expect(search).toHaveBeenCalledTimes(2);
    expect(schema).not.toHaveBeenCalled();
    for (const alternate of [
      dependencyQuery("x", "t", row, windows),
      dependencyQuery("o", "y", row, windows),
      dependencyQuery("o", "t", { ...row, service: "different" }, windows),
      dependencyQuery("o", "t", { ...row, endpoint: "different" }, windows),
      dependencyQuery("o", "t", { ...row, current: { ...row.current, p95: 501 } }, windows),
      dependencyQuery("o", "t", row, { ...windows, previousEndUs: windows.previousEndUs + 1 }),
    ])
      expect(alternate.queryKey).not.toEqual(options.queryKey);
  });

  it.each([
    { is_partial: true },
    { function_error: ["timeout"] },
    { new_start_time: 1 },
    { new_end_time: 1 },
    { hits: null },
    { hits: [hit, hit] },
    { hits: [{ ...hit, errors: 6 }] },
    { hits: [{ ...hit, p95: null }] },
    { hits: [{ ...hit, slow_traces: 8 }] },
    { hits: [{ ...hit, dep_name: "https://site.test/user?token=mytoken" }] },
    { hits: [{ ...hit, dep_name: "username:password" }] },
    { hits: [{ ...hit, dep_name: "" }] },
    { hits: [{ ...hit, dep_system: null }] },
    { hits: [{ ...hit, dep_system: "SELECT * FROM users" }] },
  ])(
    "rejects unsafe or incomplete data %j without retries, then permits manual retry",
    async (invalid) => {
      const cache = client();
      const options = dependencyQuery("o", "t", row, windows);
      search.mockResolvedValueOnce({ data: { hits: [hit], ...invalid } });
      await expect(cache.fetchQuery(options)).rejects.toThrow();
      expect(cache.getQueryData(options.queryKey)).toBeUndefined();
      expect(search).toHaveBeenCalledTimes(2);
      expect((await cache.fetchQuery(options)).rows).toHaveLength(1);
    },
  );

  it.each([
    [60, 0, true],
    [40, 100, false],
  ] as const)(
    "limits the combined distinct groups with offset %i",
    async (offset, count, truncated) => {
      const hits = (start: number) =>
        Array.from({ length: 60 }, (_, i) => ({ ...hit, dep_name: "group-" + (start + i) }));
      search
        .mockResolvedValueOnce({ data: { hits: hits(0) } })
        .mockResolvedValueOnce({ data: { hits: hits(offset) } });
      const result = await client().fetchQuery(dependencyQuery("o", "t", row, windows));
      expect(result.truncated).toBe(truncated);
      expect(result.rows).toHaveLength(count);
    },
  );

  it.each([{ total: 2, hits: [hit] }, { hits: Array(101).fill(hit) }])(
    "suppresses both periods on overflow",
    async (data) => {
      search.mockResolvedValueOnce({ data });
      expect(await client().fetchQuery(dependencyQuery("o", "t", row, windows))).toEqual({
        rows: [],
        unsupported: false,
        truncated: true,
      });
    },
  );
});
