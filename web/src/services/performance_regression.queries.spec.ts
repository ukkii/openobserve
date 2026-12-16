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
import stream from "./stream";
import {
  regressionQuery,
  regressionServicesQuery,
  regressionWindows,
} from "./performance_regression.queries";

vi.mock("./search", () => ({ default: { search: vi.fn() } }));
vi.mock("./stream", () => ({ default: { schema: vi.fn(), tracesFieldValues: vi.fn() } }));

const search = vi.mocked(searchService.search, { partial: true });
const schema = vi.mocked(stream.schema, { partial: true });
const services = vi.mocked(stream.tracesFieldValues, { partial: true });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const clock = Date.parse("2026-03-30T10:00:00.025Z");
const us = (date: string) => Date.parse(date) * 1000;
const windows = {
  startUs: us("2026-03-28T23:00:00Z"),
  splitUs: us("2026-03-29T22:00:00Z"),
  endUs: clock * 1000,
  timezone: "Europe/Madrid",
};
const fields = ["operation_name", "span_kind", "service_name", "span_status", "duration"];
const hit = { service: "s", endpoint: "GET /", requests: 23, errors: 2, p95: 500 };

beforeEach(() => {
  vi.resetAllMocks();
  schema.mockResolvedValue({ data: { schema: fields.map((name) => ({ name })) } });
});

describe("performance regression calendar windows", () => {
  it("uses the chosen zone and one exact clock across a spring change", () => {
    expect(regressionWindows(1, "Europe/Madrid", clock)).toEqual(windows);
    expect(regressionWindows(1, "Browser Time (Europe/Madrid)", clock)).toEqual(windows);
    expect(regressionWindows(1, "local", clock)?.timezone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  });

  it.each([
    [3, "2026-10-24T22:00:00Z", "2026-10-21T22:00:00Z"],
    [7, "2026-10-20T22:00:00Z", "2026-10-13T22:00:00Z"],
  ] as const)(
    "starts %i calendar days with today and compares full prior days",
    (days, split, start) => {
      const now = Date.parse("2026-10-27T09:00:00Z");
      expect(regressionWindows(days, "Europe/Madrid", now)).toEqual({
        timezone: "Europe/Madrid",
        endUs: now * 1000,
        splitUs: us(split),
        startUs: us(start),
      });
    },
  );

  it("rejects bad clocks and zones", () => {
    expect(regressionWindows(1, "Bad/Timezone", clock)).toBeNull();
    expect(regressionWindows(1, "UTC", Number.NaN)).toBeNull();
  });
});

describe("performance regression reads", () => {
  it("loads distinct service options from both windows without scanning endpoints", async () => {
    services.mockResolvedValueOnce({
      data: {
        hits: [
          {
            field: "service_name",
            values: [
              { zo_sql_key: "z" },
              { zo_sql_key: "api" },
              { zo_sql_key: "z" },
              { zo_sql_key: "" },
            ],
          },
        ],
      },
    });
    expect(await client().fetchQuery(regressionServicesQuery("o", "traces", windows))).toEqual([
      "api",
      "z",
    ]);
    expect(services).toHaveBeenCalledWith(
      expect.objectContaining({
        org_identifier: "o",
        stream_name: "traces",
        type: "traces",
        fields: ["service_name"],
        start_time: windows.startUs,
        end_time: windows.endUs,
        size: 1000,
      }),
    );
    expect(search).not.toHaveBeenCalled();
    expect(schema).not.toHaveBeenCalled();
  });

  it("gates reads and scopes keys to the org, stream, service and both calendar periods", () => {
    expect(regressionServicesQuery("o", "t", null).enabled).toBe(false);
    expect(regressionQuery("o", "t", [], windows).enabled).toBe(false);
    const key = regressionQuery("o", "t", ["s"], windows).queryKey;
    expect(key.slice(0, 2)).toEqual(["org", "o"]);
    for (const options of [
      regressionQuery("b", "t", ["s"], windows),
      regressionQuery("o", "x", ["s"], windows),
      regressionQuery("o", "t", ["y"], windows),
      regressionQuery("o", "t", ["s"], { ...windows, splitUs: windows.splitUs - 1 }),
      regressionQuery("o", "t", ["s"], { ...windows, endUs: windows.endUs + 1 }),
    ])
      expect(options.queryKey).not.toEqual(key);
  });

  it("disables and skips empty selections even on a manual fetch", async () => {
    const query = regressionQuery("o", "t", ["", "  "], windows);
    expect(query.enabled).toBe(false);
    expect((await client().fetchQuery(query)).rows).toEqual([]);
    expect(schema).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });

  it("scopes both reads to one immutable sorted set of distinct service names", async () => {
    const selection = ["two's", "one", "one", "   "];
    const query = regressionQuery("o", "t", selection, windows);
    expect(query.queryKey).toEqual(regressionQuery("o", "t", ["one", "two's"], windows).queryKey);
    expect(query.queryKey).not.toEqual(regressionQuery("o", "t", ["one,two's"], windows).queryKey);
    expect(selection).toEqual(["two's", "one", "one", "   "]);
    selection.push("late");
    search.mockResolvedValue({ data: { hits: [] } });
    await client().fetchQuery(query);
    expect(schema).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(2);
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain(
        "WHERE service_name IN ('one','two''s') AND span_kind = '2'",
      );
      expect(query.query.sql).toContain("GROUP BY service_name, operation_name LIMIT 501");
    }
  });

  it("ranks service and endpoint pairs independently across both windows", async () => {
    const other = { ...hit, service: "s:other" };
    const priorOnly = { ...hit, endpoint: "other:GET /" };
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits:
          query.query.start_time === windows.startUs
            ? [hit, { ...other, endpoint: "prior" }, priorOnly]
            : [{ ...hit, p95: 750 }, other, { ...other, endpoint: "prior", p95: 1000 }],
      },
    }));
    const { rows } = await client().fetchQuery(
      regressionQuery("o", "t", ["s", "s:other"], windows),
    );
    expect(rows.map(({ service, endpoint, p95Change }) => [service, endpoint, p95Change])).toEqual([
      ["s:other", "prior", 100],
      ["s", "GET /", 50],
      ["s", "other:GET /", null],
      ["s:other", "GET /", null],
    ]);
    expect(rows[2].current.requests).toBe(0);
    expect(rows[3].previous.requests).toBe(0);
  });

  it("queries half-open ranges for SERVER spans with safely quoted fields and values", async () => {
    schema.mockResolvedValueOnce({
      data: {
        fields: [
          ...fields,
          "endpoint",
          "datadog_resource",
          "http_status_code",
          "http_response_status_code",
        ].map((name) => ({ name })),
      },
    });
    search.mockResolvedValue({ data: { hits: [] } });
    await client().fetchQuery(regressionQuery("o", 'tr"aces', ["it's"], windows));
    expect(search).toHaveBeenCalledTimes(2);
    for (const [start, end] of [
      [windows.startUs, windows.splitUs],
      [windows.splitUs, windows.endUs],
    ]) {
      const match = search.mock.calls.find(([params]) => params.query.query.start_time === start);
      expect(match?.[0].page_type).toBe("traces");
      expect(match?.[0].signal).toBeInstanceOf(AbortSignal);
      const query = match?.[0].query.query;
      expect(query).toMatchObject({ from: 0, size: 501, start_time: start, end_time: end });
      for (const text of [
        'FROM "tr""aces"',
        "service_name = 'it''s'",
        "span_kind = '2'",
        "coalesce(datadog_resource, operation_name)",
        "span_status = 'ERROR'",
        "http_response_status_code",
        "http_status_code",
        "approx_percentile_cont(duration, 0.95)",
        "GROUP BY service_name, coalesce(datadog_resource, operation_name)",
      ]) {
        expect(query.sql).toContain(text);
      }
    }
  });

  it("groups by operation_name when a span attribute shadows the endpoint alias", async () => {
    schema.mockResolvedValueOnce({
      data: { schema: [...fields, "endpoint"].map((name) => ({ name })) },
    });
    search.mockResolvedValue({ data: { hits: [] } });
    await client().fetchQuery(regressionQuery("o", "t", ["s"], windows));
    expect(search).toHaveBeenCalledTimes(2);
    for (const [{ query }] of search.mock.calls) {
      expect(query.query.sql).toContain(
        "SELECT service_name AS service, operation_name AS endpoint",
      );
      expect(query.query.sql).toContain("GROUP BY service_name, operation_name");
    }
  });

  it("compares aggregate samples with elapsed seconds and keeps one-sided rows", async () => {
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits:
          query.query.start_time === windows.startUs
            ? [
                hit,
                { ...hit, endpoint: "old" },
                { ...hit, endpoint: "slow" },
                { ...hit, endpoint: "zero", p95: 0 },
              ]
            : [
                { ...hit, p95: 250 },
                { ...hit, endpoint: "new" },
                { ...hit, endpoint: "slow", p95: 750 },
                { ...hit, endpoint: "zero" },
              ],
      },
    }));
    const { rows, unsupported, truncated } = await client().fetchQuery(
      regressionQuery("o", "t", ["s"], windows),
    );
    expect([unsupported, truncated]).toEqual([false, false]);
    expect(rows.map((r) => r.p95Change)).toEqual([50, -50, null, null, null]);
    expect(rows[0].endpoint).toBe("slow");
    expect(rows[0].current.errorRate).toBeCloseTo((100 * 2) / 23);
    expect(rows[0].current.rps).toBeCloseTo(23 / (12 * 3600 + 0.025), 12);
    expect(rows[0].previous.rps).toBeCloseTo(23 / (23 * 3600), 12);
    const missing = { requests: 0, p95: null, rps: null, errorRate: null };
    expect(rows.find((r) => r.endpoint === "old")?.current).toEqual(missing);
    expect(rows.find((r) => r.endpoint === "new")?.previous).toEqual(missing);
    expect(search.mock.calls[0][0].query.query.sql).not.toMatch(/datadog_resource|http_status/);
  });

  it("does not submit a zero-width query at midnight or invent a delta", async () => {
    const now = Date.parse("2026-10-25T23:00:00Z");
    const midnight = regressionWindows(1, "Europe/Madrid", now);
    search.mockResolvedValueOnce({ data: { hits: [hit] } });
    const { rows } = await client().fetchQuery(regressionQuery("o", "t", ["s"], midnight));
    expect(search).toHaveBeenCalledTimes(1);
    expect(rows[0].previous.rps).toBeCloseTo(23 / (25 * 3600), 12);
    expect(rows[0].current).toEqual({ requests: 0, p95: null, rps: null, errorRate: null });
    expect(rows[0].p95Change).toBeNull();
  });

  it("does not query endpoints for an unsupported stream", async () => {
    schema.mockResolvedValueOnce({ data: { fields: [{ name: "service_name" }] } });
    const result = await client().fetchQuery(regressionQuery("o", "t", ["s"], windows));
    expect(result).toEqual({ rows: [], unsupported: true, truncated: false });
    expect(search).not.toHaveBeenCalled();
  });

  it("does not launch searches when the selection changes during the schema read", async () => {
    const cache = client();
    const options = regressionQuery("o", "t", ["s"], windows);
    const pending = cache.fetchQuery(options);
    await cache.cancelQueries({ queryKey: options.queryKey });
    await expect(pending).rejects.toThrow();
    expect(search).not.toHaveBeenCalled();
  });

  it("propagates an individual query failure with no cached comparison", async () => {
    const cache = client();
    const options = regressionQuery("o", "t", ["s"], windows);
    search
      .mockResolvedValueOnce({ data: { hits: [hit] } })
      .mockRejectedValueOnce(new Error("prior window failed"));
    await expect(cache.fetchQuery(options)).rejects.toThrow("prior window failed");
    expect(cache.getQueryData(options.queryKey)).toBeUndefined();
  });

  it("only repeats a partial comparison on an explicit retry", async () => {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
    const options = regressionQuery("o", "t", ["s", "y"], windows);
    search.mockImplementation(async ({ query }) => ({
      data: { hits: [hit], is_partial: query.query.start_time === windows.startUs },
    }));
    await expect(cache.fetchQuery(options)).rejects.toThrow(
      "Incomplete performance regression data",
    );
    expect(search.mock.calls.map(([params]) => params.query.query.start_time).sort()).toEqual([
      windows.startUs,
      windows.splitUs,
    ]);
    expect(cache.getQueryData(options.queryKey)).toBeUndefined();

    search.mockResolvedValue({ data: { hits: [hit] } });
    expect((await cache.fetchQuery(options)).rows).toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(4);
  });

  it("rejects partial service options", async () => {
    services.mockResolvedValueOnce({ data: { hits: [], is_partial: true } });
    await expect(client().fetchQuery(regressionServicesQuery("o", "t", windows))).rejects.toThrow(
      "Incomplete service list",
    );
  });

  it.each([
    { is_partial: true },
    { function_error: ["timeout"] },
    { new_start_time: 0 },
    { new_end_time: 1 },
    { hits: [{ ...hit, errors: 24 }] },
    { hits: [{ ...hit, p95: null }] },
    { hits: [hit, hit] },
    { hits: [{ ...hit, service: "another-service" }] },
    { hits: [{ ...hit, service: undefined }] },
    { hits: null },
  ])("rejects a bad period %j rather than caching a comparison", async (invalid) => {
    search
      .mockResolvedValueOnce({ data: { hits: [hit], ...invalid } })
      .mockResolvedValueOnce({ data: { hits: [] } });
    const cache = client();
    const options = regressionQuery("o", "t", ["s"], windows);
    await expect(cache.fetchQuery(options)).rejects.toThrow();
    expect(cache.getQueryData(options.queryKey)).toBeUndefined();
  });

  it.each([
    {
      hits: Array.from({ length: 501 }, (_, n) => ({
        ...hit,
        service: n % 2 ? "s" : "y",
        endpoint: String(n),
      })),
    },
    { hits: [hit], total: 2 },
  ])("shows truncation instead of treating dropped endpoints as absent", async (data) => {
    search.mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: { hits: [hit] } });
    expect(await client().fetchQuery(regressionQuery("o", "t", ["s", "y"], windows))).toEqual({
      rows: [],
      unsupported: false,
      truncated: true,
    });
  });
});
