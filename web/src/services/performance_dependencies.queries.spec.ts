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
import { dependencyQuery, endpointTraceQuery } from "./performance_dependencies.queries";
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
  eligible_count: 3,
};

beforeEach(() => {
  vi.resetAllMocks();
  schema.mockResolvedValue({ data: payload(fields) });
  search.mockResolvedValue({ data: { hits: [hit] } });
});

describe("dependency queries", () => {
  it("joins only unique service servers before filtering by endpoint, with a bounded right side", async () => {
    await client().fetchQuery(dependencyQuery("o", 'tr"aces', row, windows, true, "_o2_all_"));
    expect(search).toHaveBeenCalledTimes(2);
    for (const [{ org_identifier, page_type, query, signal }] of search.mock.calls) {
      expect(org_identifier).toBe("o");
      expect(page_type).toBe("traces");
      expect(signal).toBeInstanceOf(AbortSignal);
      const { sql, start_time, end_time, size } = query.query;
      expect(size).toBe(101);
      const prior = start_time === windows.startUs;
      const limit = 1024;
      expect(sql).not.toMatch(/PARTITION BY|ORDER BY/i);
      expect(sql).toContain(
        `FROM "tr""aces" WHERE service_name = 'a''pp' AND span_kind = '3' AND trim(trace_id) <> '' AND duration IS NOT NULL`,
      );
      expect(sql).toContain(
        `FROM "tr""aces" WHERE service_name = 'a''pp' AND span_kind = '2' AND trim(trace_id) <> '' GROUP BY trace_id HAVING count(*) = 1 AND max(CASE WHEN coalesce(datadog_resource, operation_name) = 'GET /it''s' THEN duration END) IS NOT NULL LIMIT ${limit}) s`,
      );
      expect(sql).toContain(
        "RIGHT JOIN (SELECT trace_id, max(CASE WHEN coalesce(datadog_resource, operation_name) = 'GET /it''s' THEN duration END) AS server_duration, count(*) OVER () AS eligible_count",
      );
      expect(sql).toContain("max(s.eligible_count) AS eligible_count");
      expect(sql).toContain(
        `ON s.trace_id = c.trace_id WHERE c.dep_name IS NOT NULL OR s.eligible_count > ${limit} GROUP BY`,
      );
      expect(sql).toContain(
        "coalesce(nullif(trim(infer_service_name), ''), nullif(trim(infer_service_system), ''))",
      );
      expect(sql).toContain("GROUP BY c.dep_name, c.dep_system LIMIT 101");
      expect(sql).toContain("approx_percentile_cont(c.call_duration, 0.95)");
      expect(sql).toContain("count(DISTINCT c.trace_id)");
      expect(sql).toContain("http_response_status_code");
      expect(sql).toContain("http_status_code");
      expect(sql).not.toMatch(/statement|query_norm|url|db_user|peer_service/i);
      expect([start_time, end_time]).toEqual(
        prior ? [windows.startUs, windows.previousEndUs] : [windows.splitUs, windows.endUs],
      );
      expect(sql).toContain("s.server_duration >= " + (prior ? 600 : 500));
    }
  });

  it.each([
    ["_o2_all_", "GET /base::_o2_custom"],
    ["orders::_o2_custom", "_o2_all_"],
  ])(
    "keeps literal service %s and endpoint %s exact across both searches",
    async (service, endpoint) => {
      const selection = { ...row, service, endpoint };
      const cache = client();
      await cache.fetchQuery(dependencyQuery("o", "t", selection, windows, true, "_o2_all_"));
      search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
      await cache.fetchQuery(endpointTraceQuery("o", "t", selection, windows, "_o2_all_"));
      expect(search).toHaveBeenCalledTimes(3);
      for (const [{ query }] of search.mock.calls) {
        const sql = query.query.sql;
        expect(sql).toContain(`service_name = ('${service}')`);
        expect(sql).toContain(`coalesce(datadog_resource, operation_name) = ('${endpoint}')`);
        expect(sql).not.toContain(`= '${service}'`);
        expect(sql).not.toContain(`= '${endpoint}'`);
      }
    },
  );

  it("protects names and span literals without full config and separates the recovered default", async () => {
    const selection = { ...row, service: "orders", endpoint: "ALL" };
    const cache = client();
    const dependencies = dependencyQuery("o", "t", selection, windows);
    const trace = endpointTraceQuery("o", "t", selection, windows);
    expect(dependencies.queryKey).not.toEqual(
      dependencyQuery("o", "t", selection, windows, true, "_o2_all_").queryKey,
    );
    expect(trace.queryKey).not.toEqual(
      endpointTraceQuery("o", "t", selection, windows, "_o2_all_").queryKey,
    );
    await cache.fetchQuery(dependencies);
    search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
    await cache.fetchQuery(trace);
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain("(service_name) = ('orders')");
      expect(query.query.sql).toContain("coalesce(datadog_resource, operation_name) = ('ALL')");
      expect(query.query.sql).toContain("(span_kind) = ('2')");
      expect(query.query.sql).toContain(`(trace_id) <> ('${"0".repeat(32)}')`);
      if (query.query.size !== 1) {
        expect(query.query.sql).toContain("trim(trace_id) <> ('')");
        expect(query.query.sql).toContain("(span_kind) = ('3')");
        expect(query.query.sql).toContain("(span_status) = ('ERROR')");
      }
    }
  });

  it("protects an operation_name placeholder without datadog_resource in both searches", async () => {
    schema.mockResolvedValue({ data: payload([...base, "infer_service_name"]) });
    const cache = client();
    const selection = { ...row, endpoint: "GET /base::_o2_custom" };
    await cache.fetchQuery(dependencyQuery("o", "t", selection, windows, true, "operation_name"));
    search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
    await cache.fetchQuery(endpointTraceQuery("o", "t", selection, windows, "operation_name"));
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain("(operation_name) = ('GET /base::_o2_custom')");
      expect(query.query.sql).toContain("service_name = 'a''pp'");
    }
  });

  it.each([
    [undefined, "ON (s.trace_id) = (c.trace_id)"],
    ["s", "ON (s.trace_id) = c.trace_id"],
    ["c", "ON s.trace_id = (c.trace_id)"],
  ])("keeps the trace join scoped with placeholder %s", async (placeholder, condition) => {
    await client().fetchQuery(dependencyQuery("o", "t", row, windows, true, placeholder));
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain(condition);
      if (placeholder !== "c") {
        expect(query.query.sql).toContain("OR (s.eligible_count) >");
        expect(query.query.sql).toContain("(s.server_duration) >=");
        expect(query.query.sql).toContain("(s.server_duration) <");
      }
    }
  });

  it("protects the configured dashboard placeholder and keys its scoped results", async () => {
    const placeholder = "team'all";
    const selection = { ...row, service: placeholder, endpoint: placeholder };
    const cache = client();
    const dependencies = dependencyQuery("o", "t", selection, windows, true, placeholder);
    const trace = endpointTraceQuery("o", "t", selection, windows, placeholder);
    expect(dependencies.queryKey).not.toEqual(
      dependencyQuery("o", "t", selection, windows).queryKey,
    );
    expect(trace.queryKey).not.toEqual(endpointTraceQuery("o", "t", selection, windows).queryKey);
    await cache.fetchQuery(dependencies);
    search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
    await cache.fetchQuery(trace);
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain("service_name = ('team''all')");
      expect(query.query.sql).toContain(
        "coalesce(datadog_resource, operation_name) = ('team''all')",
      );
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
      "CASE WHEN regexp_like(trace_id, '^[a-fA-F0-9]{32}$') AND (trace_id) <> ('00000000000000000000000000000000') THEN trace_id END AS sample_id",
    );
    expect(sql).toContain(
      "coalesce(min(c.sample_id) FILTER (WHERE (s.server_duration) >= 500), min(c.sample_id)) AS sample_trace",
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
    expect(query.sql).toContain("(s.server_duration) >= 0");
    expect(query.sql).toContain("CASE WHEN (operation_name) = ('GET /it''s') THEN duration");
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

  it("allows late arrivals on a live endpoint while bounding each period separately", async () => {
    const live = { ...row, current: { ...row.current, requests: 915 } };
    search.mockResolvedValueOnce({ data: { hits: [{ ...hit, eligible_count: 921 }] } });
    const result = await client().fetchQuery(dependencyQuery("o", "t", live, windows));
    expect(result.rows).toHaveLength(1);
    expect(search.mock.calls[0][0].query.query.sql).toContain("LIMIT 1830) s");
    expect(search.mock.calls[1][0].query.query.sql).toContain("LIMIT 1024) s");
  });

  it("checks the pre-limit server count even when the join found no clients", async () => {
    const cache = client();
    const options = dependencyQuery("o", "t", row, windows);
    search
      .mockResolvedValueOnce({ data: { hits: [{ ...hit, eligible_count: 1024 }] } })
      .mockResolvedValueOnce({
        data: { hits: [{ dep_name: "", dep_system: null, eligible_count: 1025 }] },
      });
    await expect(cache.fetchQuery(options)).rejects.toThrow("Endpoint request count changed");
    expect(search).toHaveBeenCalledTimes(2);
    expect(cache.getQueryData(options.queryKey)).toBeUndefined();
  });

  it.each(["transport", "partial"])(
    "stops before the second period on %s failure and allows a fresh retry",
    async (failure) => {
      const cache = client();
      const options = dependencyQuery("o", "t", row, windows);
      if (failure === "transport") search.mockRejectedValueOnce(new Error("503"));
      else search.mockResolvedValueOnce({ data: { is_partial: true, hits: [hit] } });
      await expect(cache.fetchQuery(options)).rejects.toThrow();
      expect(search).toHaveBeenCalledTimes(1);
      expect((await cache.fetchQuery(options)).rows).toHaveLength(1);
      expect(search.mock.calls[2][0].signal?.aborted).toBe(false);
    },
  );

  it.each([1, 2])("cancels the active period %i without starting another", async (period) => {
    const cache = client();
    const options = dependencyQuery("o", "t", row, windows);
    if (period === 2) search.mockResolvedValueOnce({ data: { hits: [hit] } });
    search.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("cancelled")));
        }),
    );
    const pending = cache.fetchQuery(options);
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    expect(search).toHaveBeenCalledTimes(period);
    await cache.cancelQueries({ queryKey: options.queryKey });
    await expect(pending).rejects.toThrow();
    expect(search.mock.calls[period - 1][0].signal?.aborted).toBe(true);
    expect(search).toHaveBeenCalledTimes(period);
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
    { hits: [{ ...hit, eligible_count: undefined }] },
    { hits: [{ ...hit, eligible_count: 1025 }] },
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
      expect(search).toHaveBeenCalledTimes(1);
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

describe("endpoint trace on demand", () => {
  it("only requests one safe ID for the slowest current endpoint SERVER on explicit fetch", async () => {
    const options = endpointTraceQuery("o", 'tr"aces', row, windows, "_o2_all_");
    expect(options.enabled).toBe(false);
    expect(schema).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
    expect(await client().fetchQuery(options)).toEqual({
      id,
      startUs: windows.splitUs,
      endUs: windows.endUs,
    });
    expect(search).toHaveBeenCalledTimes(1);
    const [{ org_identifier, page_type, query, signal }] = search.mock.calls[0];
    expect([org_identifier, page_type]).toEqual(["o", "traces"]);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(query.query).toMatchObject({
      start_time: windows.splitUs,
      end_time: windows.endUs,
      size: 1,
      from: 0,
    });
    expect(query.query.sql).toBe(
      `SELECT trace_id FROM (SELECT trace_id FROM "tr""aces" WHERE service_name = 'a''pp' AND span_kind = '2' AND coalesce(datadog_resource, operation_name) = 'GET /it''s' AND duration IS NOT NULL AND regexp_like(trace_id, '^[a-fA-F0-9]{32}$') AND trace_id <> '00000000000000000000000000000000' ORDER BY duration DESC LIMIT 1) slowest`,
    );
  });
  it("looks at the exact previous range for a previous-only endpoint and works without datadog_resource", async () => {
    schema.mockResolvedValueOnce({ data: payload(base) });
    search.mockResolvedValueOnce({ data: { hits: [{ trace_id: id }] } });
    const options = endpointTraceQuery("o", "t", { ...row, current: missing }, windows);
    expect(options.queryKey).not.toEqual(endpointTraceQuery("o", "t", row, windows).queryKey);
    expect(await client().fetchQuery(options)).toEqual({
      id,
      startUs: windows.startUs,
      endUs: windows.previousEndUs,
    });
    const query = search.mock.calls[0][0].query.query;
    expect(query).toMatchObject({ start_time: windows.startUs, end_time: windows.previousEndUs });
    expect(query.sql).toContain("AND (operation_name) = ('GET /it''s')");
  });
  it("returns null for an empty result without a second search", async () => {
    search.mockResolvedValueOnce({ data: { hits: [] } });
    expect(await client().fetchQuery(endpointTraceQuery("o", "t", row, windows))).toBeNull();
    expect(search).toHaveBeenCalledTimes(1);
  });
  it.each([
    { hits: [{ trace_id: "0".repeat(32) }] },
    { hits: [{ trace_id: "invalid" }] },
    { hits: [], is_partial: true },
    { hits: [{ trace_id: id }], new_start_time: 1 },
    { hits: null },
  ])("rejects malformed or incomplete trace results without retries %j", async (data) => {
    search.mockResolvedValueOnce({ data });
    await expect(client().fetchQuery(endpointTraceQuery("o", "t", row, windows))).rejects.toThrow();
    expect(search).toHaveBeenCalledTimes(1);
  });
  it("cancels an active trace lookup", async () => {
    const cache = client();
    const options = endpointTraceQuery("o", "t", row, windows);
    search.mockImplementationOnce(
      ({ signal }) =>
        new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("cancelled"))),
        ),
    );
    const pending = cache.fetchQuery(options);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    await cache.cancelQueries({ queryKey: options.queryKey });
    await expect(pending).rejects.toThrow();
    expect(search.mock.calls[0][0].signal?.aborted).toBe(true);
  });
});
