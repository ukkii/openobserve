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
import { LIVE_STALE_TIME } from "@/composables/query/cachePolicy";
import searchService from "./search";
import stream from "./stream";
import {
  regressionEndpointsKey,
  regressionQuery,
  regressionSchemaKey,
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
  previousEndUs: us("2026-03-29T22:00:00Z"),
  splitUs: us("2026-03-29T22:00:00Z"),
  endUs: clock * 1000,
  timezone: "Europe/Madrid",
};
const weekday = {
  ...windows,
  splitUs: us("2026-04-04T22:00:00Z"),
  endUs: us("2026-04-05T10:00:00Z"),
};
const serviceHits = (names: string[]) => ({
  data: { hits: [{ field: "service_name", values: names.map((zo_sql_key) => ({ zo_sql_key })) }] },
});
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
        previousEndUs: us(split),
        startUs: us(start),
      });
    },
  );

  it("uses the full previous Sunday through spring and fall transitions", () => {
    expect(regressionWindows("weekday", "Europe/Madrid", weekday.endUs / 1000)).toEqual(weekday);
    const autumn = Date.parse("2026-11-01T10:00:00Z");
    expect(regressionWindows("weekday", "Europe/Madrid", autumn)).toEqual({
      startUs: us("2026-10-24T22:00:00Z"),
      previousEndUs: us("2026-10-25T23:00:00Z"),
      splitUs: us("2026-10-31T23:00:00Z"),
      endUs: autumn * 1000,
      timezone: "Europe/Madrid",
    });
  });

  it("crosses years without changing weekdays or rounding the clock", () => {
    const now = Date.parse("2026-01-03T08:13:59.735Z");
    expect(regressionWindows("weekday", "UTC", now)).toEqual({
      startUs: us("2025-12-27T00:00:00Z"),
      previousEndUs: us("2025-12-28T00:00:00Z"),
      splitUs: us("2026-01-03T00:00:00Z"),
      endUs: now * 1000,
      timezone: "UTC",
    });
  });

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
    expect(await client().fetchQuery(regressionServicesQuery("o", "traces", windows))).toEqual({
      names: ["api", "z"],
      limited: false,
    });
    expect(services).toHaveBeenCalledTimes(1);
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

  it("discovers distinct services only within the two requested days", async () => {
    services.mockImplementation(async ({ start_time }) =>
      start_time === weekday.startUs
        ? serviceHits(["past", "both"])
        : serviceHits(["today", "both"]),
    );
    const result = await client().fetchQuery(regressionServicesQuery("o", "traces", weekday));
    expect(result).toEqual({ names: ["both", "past", "today"], limited: false });
    expect(services).toHaveBeenCalledTimes(2);
    for (const [start_time, end_time] of [
      [weekday.startUs, weekday.previousEndUs],
      [weekday.splitUs, weekday.endUs],
    ]) {
      expect(services).toHaveBeenCalledWith(
        expect.objectContaining({ start_time, end_time, size: 1000 }),
      );
    }
  });

  it("checks each discovery limit before combining and removing duplicates", async () => {
    const names = Array.from({ length: 600 }, (_, idx) => String(idx));
    services
      .mockResolvedValueOnce(serviceHits(names))
      .mockResolvedValueOnce(serviceHits(names.map((s) => "new-" + s)));
    const union = await client().fetchQuery(regressionServicesQuery("o", "t", weekday));
    expect(union.names).toHaveLength(1200);
    expect(union.limited).toBe(false);
    services
      .mockResolvedValueOnce(serviceHits(["same"]))
      .mockResolvedValueOnce(serviceHits(Array(1000).fill("same")));
    expect(await client().fetchQuery(regressionServicesQuery("o", "t", weekday))).toEqual({
      names: ["same"],
      limited: true,
    });
  });

  it("rejects partial discovery from either day", async () => {
    services
      .mockResolvedValueOnce(serviceHits(["today"]))
      .mockResolvedValueOnce({ data: { hits: [], is_partial: true } });
    await expect(client().fetchQuery(regressionServicesQuery("o", "t", weekday))).rejects.toThrow(
      "Incomplete service list",
    );
  });

  it("recovers service discovery after a transient 503 without retrying a forbidden request", async () => {
    const retry = vi.fn(
      (count: number, error: Error & { response?: { status: number } }) =>
        count < 2 && error.response?.status !== 403,
    );
    const cache = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 0 } } });
    const unavailable = Object.assign(new Error("unavailable"), { response: { status: 503 } });
    const forbidden = Object.assign(new Error("forbidden"), { response: { status: 403 } });
    services.mockRejectedValueOnce(unavailable).mockResolvedValueOnce(serviceHits(["api"]));
    const result = await cache.fetchQuery(regressionServicesQuery("o", "t", windows));
    expect(result.names).toEqual(["api"]);
    expect(services).toHaveBeenCalledTimes(2);
    services.mockRejectedValueOnce(forbidden);
    await expect(cache.fetchQuery(regressionServicesQuery("o", "other", windows))).rejects.toThrow(
      "forbidden",
    );
    expect(services).toHaveBeenCalledTimes(3);
    expect(retry).toHaveBeenCalledWith(0, unavailable);
    expect(retry).toHaveBeenCalledWith(0, forbidden);
  });

  it.each([{ hits: [], is_partial: true }, { hits: [{ field: "service_name", values: null }] }])(
    "never retries invalid discovery results %j",
    async (data) => {
      const cache = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
      services.mockResolvedValue({ data });
      const options = regressionServicesQuery("o", "t", weekday);
      await expect(cache.fetchQuery(options)).rejects.toThrow();
      expect(services).toHaveBeenCalledTimes(2);
      expect(cache.getQueryData(options.queryKey)).toBeUndefined();
    },
  );

  it("uses only the prior day at midnight, including for service names", async () => {
    const midnight = { ...weekday, endUs: weekday.splitUs };
    services.mockResolvedValueOnce(serviceHits(["s"]));
    search.mockResolvedValueOnce({ data: { hits: [hit] } });
    const cache = client();
    await cache.fetchQuery(regressionServicesQuery("o", "t", midnight));
    const { rows } = await cache.fetchQuery(regressionQuery("o", "t", ["s"], midnight));
    expect(services).toHaveBeenCalledTimes(1);
    expect(services).toHaveBeenCalledWith(
      expect.objectContaining({ start_time: weekday.startUs, end_time: weekday.previousEndUs }),
    );
    expect(search).toHaveBeenCalledTimes(1);
    expect(rows[0].previous.rps).toBeCloseTo(23 / (23 * 3600), 12);
    expect(rows[0].p95Change).toBeNull();
  });

  it("uses the exact disjoint ranges for scans, completeness checks and rates", async () => {
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits: [hit],
        new_start_time: query.query.start_time,
        new_end_time: query.query.end_time,
      },
    }));
    const { rows } = await client().fetchQuery(regressionQuery("o", "t", ["s"], weekday));
    const ranges = search.mock.calls.map(([params]) => [
      params.query.query.start_time,
      params.query.query.end_time,
    ]);
    expect(ranges).toHaveLength(2);
    expect(ranges).toContainEqual([weekday.startUs, weekday.previousEndUs]);
    expect(ranges).toContainEqual([weekday.splitUs, weekday.endUs]);
    expect(rows[0].previous.rps).toBeCloseTo(23 / (23 * 3600), 12);
    expect(rows[0].current.rps).toBeCloseTo(23 / (12 * 3600), 12);
  });

  it("keeps current metrics when last week is empty and never substitutes another day", async () => {
    search.mockImplementation(async ({ query }) => ({
      data: { hits: query.query.start_time === weekday.startUs ? [] : [hit] },
    }));
    const { rows } = await client().fetchQuery(regressionQuery("o", "t", ["s"], weekday));
    expect(rows[0].previous.requests).toBe(0);
    expect(rows[0].current.p95).toBe(hit.p95);
    expect(rows[0].p95Change).toBeNull();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("shares a fresh schema across service changes while isolating org and stream", async () => {
    search.mockResolvedValue({ data: { hits: [] } });
    const cache = client();
    await cache.fetchQuery(regressionQuery("o", "t", ["s"], weekday));
    await cache.fetchQuery(regressionQuery("o", "t", ["y"], windows));
    expect(schema).toHaveBeenCalledTimes(1);
    expect(cache.getQueryData(regressionSchemaKey("o", "t"))).toEqual({
      schema: fields.map((name) => ({ name })),
    });
    await cache.fetchQuery(regressionQuery("b", "t", ["s"], weekday));
    await cache.fetchQuery(regressionQuery("o", "other", ["s"], weekday));
    expect(schema).toHaveBeenCalledTimes(3);
    expect(search).toHaveBeenCalledTimes(8);
  });

  it("does not cache malformed schemas and recovers on retry", async () => {
    schema.mockResolvedValueOnce({ data: { schema: [{ name: null }] } });
    search.mockResolvedValue({ data: { hits: [] } });
    const cache = client();
    const options = regressionQuery("o", "t", ["s"], weekday);
    await expect(cache.fetchQuery(options)).rejects.toThrow();
    expect(cache.getQueryData(regressionSchemaKey("o", "t"))).toBeUndefined();
    expect(search).not.toHaveBeenCalled();
    expect((await cache.fetchQuery(options)).unsupported).toBe(false);
    expect(schema).toHaveBeenCalledTimes(2);
  });

  it("refreshes a cached unsupported schema on explicit invalidation", async () => {
    schema.mockResolvedValueOnce({ data: { schema: [{ name: "service_name" }] } });
    search.mockResolvedValue({ data: { hits: [] } });
    const cache = client();
    expect((await cache.fetchQuery(regressionQuery("o", "t", ["s"], weekday))).unsupported).toBe(
      true,
    );
    await cache.invalidateQueries({ queryKey: regressionSchemaKey("o", "t"), refetchType: "none" });
    expect((await cache.fetchQuery(regressionQuery("o", "t", ["s"], windows))).unsupported).toBe(
      false,
    );
    expect(schema).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenCalledTimes(2);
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
    const query = regressionQuery("o", "t", selection, windows, "_o2_all_");
    expect(query.queryKey).toEqual(
      regressionQuery("o", "t", ["one", "two's"], windows, "_o2_all_").queryKey,
    );
    expect(query.queryKey).not.toEqual(
      regressionQuery("o", "t", ["one,two's"], windows, "_o2_all_").queryKey,
    );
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

  it("keeps dashboard placeholders and custom suffixes literal in service filters", async () => {
    search.mockResolvedValue({ data: { hits: [] } });
    const cache = client();
    await cache.fetchQuery(regressionQuery("o", "t", ["_o2_all_"], windows, "_o2_all_"));
    await cache.fetchQuery(
      regressionQuery("o", "t", ["_o2_all_", "x'::_o2_custom"], windows, "_o2_all_"),
    );
    expect(search.mock.calls[0][0].query.query.sql).toContain("service_name = ('_o2_all_')");
    expect(search.mock.calls[2][0].query.query.sql).toContain(
      "service_name IN (('_o2_all_'),('x''::_o2_custom'))",
    );
    await cache.fetchQuery(regressionQuery("o", "t", ["any"], windows, "any"));
    expect(search.mock.calls[4][0].query.query.sql).toContain("service_name = ('any')");
  });

  it("isolates unavailable configuration from the explicit default and protects every string comparison", async () => {
    search.mockResolvedValue({ data: { hits: [] } });
    const cache = client();
    const unknown = regressionQuery("o", "t", ["ALL"], windows, undefined);
    await cache.fetchQuery(unknown);
    const sql = search.mock.calls[0][0].query.query.sql;
    expect(sql).toContain("(service_name) = ('ALL')");
    expect(sql).toContain("(span_kind) = ('2')");
    expect(sql).toContain("(span_status) = ('ERROR')");
    const known = regressionQuery("o", "t", ["ALL"], windows, "_o2_all_");
    expect(known.queryKey).not.toEqual(unknown.queryKey);
    await cache.fetchQuery(known);
    expect(search.mock.calls[2][0].query.query.sql).toContain("service_name = 'ALL'");
    await cache.fetchQuery(regressionQuery("o", "t", ["ALL", "it's"], windows));
    expect(search.mock.calls[4][0].query.query.sql).toContain(
      "(service_name) IN (('ALL'),('it''s'))",
    );
  });

  it.each([
    ["2", "span_kind = ('2')"],
    ["ERROR", "span_status = ('ERROR')"],
    ["service_name", "(service_name) = 'svc'"],
    ["span_status", "(span_status) = 'ERROR'"],
    ["span_kind", "(span_kind) = '2'"],
  ])("protects a configured placeholder matching %s", async (placeholder, expected) => {
    search.mockResolvedValue({ data: { hits: [] } });
    await client().fetchQuery(regressionQuery("o", "t", ["svc"], windows, placeholder));
    expect(search.mock.calls[0][0].query.query.sql).toContain(expected);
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
    await client().fetchQuery(regressionQuery("o", 'tr"aces', ["it's"], windows, "_o2_all_"));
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

  it("reuses complete pairs for a subset, including missing services, and returning selections", async () => {
    const cache = client();
    const all = regressionQuery("o", "t", ["s", "other", "empty"], weekday);
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits: [
          { ...hit, p95: query.query.start_time === weekday.startUs ? 250 : 500 },
          { ...hit, service: "other" },
        ],
      },
    }));
    const initial = await cache.fetchQuery(all);
    const subset = await cache.fetchQuery(regressionQuery("o", "t", ["s", "empty"], weekday));
    expect(subset.rows).toEqual(initial.rows.filter(({ service }) => service === "s"));
    expect(subset.rows[0].p95Change).toBe(100);
    expect((await cache.fetchQuery(regressionQuery("o", "t", ["empty"], weekday))).rows).toEqual(
      [],
    );
    expect(await cache.fetchQuery(all)).toEqual(initial);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("only scans yesterday when switching from weekday with the same current window", async () => {
    const cache = client();
    const day = regressionWindows(1, weekday.timezone, weekday.endUs / 1000)!;
    search.mockImplementation(async ({ query }) => ({
      data: {
        hits:
          query.query.start_time === weekday.startUs
            ? [{ ...hit, endpoint: "last week" }]
            : [{ ...hit, p95: query.query.start_time === day.startUs ? 100 : 500 }],
      },
    }));
    await cache.fetchQuery(regressionQuery("o", "t", ["s", "y"], weekday));
    const result = await cache.fetchQuery(regressionQuery("o", "t", ["s"], day));
    expect(search).toHaveBeenCalledTimes(3);
    expect(search.mock.calls[2][0].query.query.start_time).toBe(day.startUs);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].p95Change).toBe(400);
    expect(result.rows[0].current.rps).toBeCloseTo(23 / (12 * 3600));
    expect(result.rows[0].previous.rps).toBeCloseTo(23 / (24 * 3600));
  });

  it("keeps cached periods scoped to exact snapshots, organization, stream and selection coverage", async () => {
    const cache = client();
    search.mockResolvedValue({ data: { hits: [] } });
    await cache.fetchQuery(regressionQuery("o", "t", ["s", "y"], weekday));
    for (const options of [
      regressionQuery("other", "t", ["s"], weekday),
      regressionQuery("o", "other", ["s"], weekday),
      regressionQuery("o", "t", ["s", "unknown"], weekday),
      regressionQuery("o", "t", ["s"], { ...weekday, timezone: "UTC" }),
      regressionQuery("o", "t", ["s"], { ...weekday, endUs: weekday.endUs + 1000 }),
      regressionQuery("o", "t", ["s"], { ...weekday, splitUs: weekday.splitUs + 1000 }),
    ])
      await cache.fetchQuery(options);
    expect(search).toHaveBeenCalledTimes(14);
  });

  it("does not reuse invalidated, stale or truncated comparisons", async () => {
    const cache = client();
    const all = regressionQuery("o", "t", ["s", "y"], weekday);
    const subset = regressionQuery("o", "t", ["s"], weekday);
    search.mockResolvedValue({ data: { hits: [hit] } });
    await cache.fetchQuery(all);
    await cache.invalidateQueries({
      queryKey: regressionEndpointsKey("o", "t"),
      refetchType: "none",
    });
    await cache.fetchQuery(subset);
    expect(search).toHaveBeenCalledTimes(4);
    const stale = await cache.fetchQuery(all);
    cache.setQueryData(all.queryKey, stale, { updatedAt: Date.now() - LIVE_STALE_TIME - 1 });
    cache.removeQueries({ queryKey: subset.queryKey, exact: true });
    await cache.fetchQuery(subset);
    expect(search).toHaveBeenCalledTimes(8);
    cache.clear();
    search.mockResolvedValueOnce({ data: { hits: [hit], total: 2 } });
    expect((await cache.fetchQuery(all)).truncated).toBe(true);
    expect((await cache.fetchQuery(subset)).rows).toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(12);
  });

  it.each([
    { days: "weekday", revisit: ["s", "y"] },
    { days: "weekday", revisit: ["s"] },
    { days: 1, revisit: ["s", "y"] },
    { days: 1, revisit: ["s"] },
  ] as const)(
    "expires derived comparisons at the original read time ($days, $revisit)",
    async ({ days, revisit }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(clock);
        const cache = client();
        search.mockResolvedValue({ data: { hits: [hit] } });
        await cache.fetchQuery(regressionQuery("o", "t", ["s", "y", "z"], weekday));
        vi.setSystemTime(clock + LIVE_STALE_TIME - 5000);
        const target = regressionWindows(days, weekday.timezone, weekday.endUs / 1000);
        const derived = regressionQuery("o", "t", ["s", "y"], target);
        expect((await cache.fetchQuery(derived)).acquiredAt).toBe(clock);
        const scans = days === 1 ? 3 : 2;
        expect(search).toHaveBeenCalledTimes(scans);
        vi.setSystemTime(clock + LIVE_STALE_TIME - 1);
        await cache.fetchQuery(derived);
        expect(search).toHaveBeenCalledTimes(scans);
        vi.setSystemTime(clock + LIVE_STALE_TIME + 5000);
        search.mockResolvedValue({ data: { hits: [{ ...hit, p95: 800 }] } });
        const fresh = await cache.fetchQuery(regressionQuery("o", "t", revisit, target));
        expect(search).toHaveBeenCalledTimes(scans + 2);
        expect(fresh.rows[0].current.p95).toBe(800);
        expect(fresh.rows[0].previous.p95).toBe(800);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["failed", "truncated"])(
    "aborts the unfinished sibling of a %s period",
    async (reason) => {
      const cache = client();
      if (reason === "failed") search.mockRejectedValueOnce(new Error("period failed"));
      else search.mockResolvedValueOnce({ data: { hits: [hit], total: 2 } });
      search.mockImplementationOnce(
        ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      );
      const request = cache.fetchQuery(regressionQuery("o", "t", ["s"], weekday));
      if (reason === "failed") await expect(request).rejects.toThrow("period failed");
      else expect((await request).truncated).toBe(true);
      expect(search.mock.calls[1][0].signal?.aborted).toBe(true);
    },
  );

  it("cancels both running scans when the comparison is abandoned", async () => {
    const cache = client();
    const query = regressionQuery("o", "t", ["s"], weekday);
    search.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const request = cache.fetchQuery(query);
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(2));
    await cache.cancelQueries({ queryKey: query.queryKey });
    await expect(request).rejects.toThrow();
    expect(search.mock.calls.every(([{ signal }]) => signal?.aborted)).toBe(true);
    expect(cache.getQueryData(query.queryKey)).toBeUndefined();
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
