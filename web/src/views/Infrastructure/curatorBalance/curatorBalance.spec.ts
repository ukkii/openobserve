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

import { describe, it, expect } from "vitest";
import {
  HOUR_US,
  selectedService,
  replicasQuery,
  servicesSql,
  buildMatrix,
  buildStrip,
  deviation,
  grpcMatrixSql,
  isStarved,
  matrixChunks,
  mergeMinuteRows,
  minuteSharesSql,
  windowRange,
  CURATOR_WINDOWS,
} from "./curatorBalance";

import { curatorBalanceKeys } from "@/services/curator_balance.querykeys";

const MIN = 60_000_000;
const t0 = Date.UTC(2026, 11, 16, 9, 0) * 1000;

describe("curatorBalance SQL", () => {
  it("retains old links and accepts a service selected in the catalog", () => {
    expect(selectedService(undefined)).toBe("ht-curator");
    expect(selectedService("")).toBe("ht-curator");
    expect(selectedService("payments")).toBe("payments");
    expect(servicesSql).toContain("service_k8s_pod_name");
    expect(servicesSql).toContain("span_kind = '2'");
  });

  it("quotes the selected service as data in every query", () => {
    for (const sql of [
      grpcMatrixSql("a'b"),
      minuteSharesSql("a'b", new Set(["rpc_system", "http_method"])),
    ]) {
      expect(sql).toContain("service_name = 'a''b'");
      expect(sql).toContain("'grpc'");
      expect(sql).toContain("'go-micro'");
      expect(sql).toContain("service_k8s_pod_name <> ''");
    }
    const query = replicasQuery('a"b');
    expect(query).toContain(String.raw`deployment="a\"b"`);
    expect(query).toContain(String.raw`statefulset="a\"b"`);
  });

  it("does not label untyped server calls as HTTP or query missing protocol columns", () => {
    const sql = minuteSharesSql("payments", new Set(["http_request_method"]));
    expect(sql).toContain("http_request_method IS NOT NULL");
    expect(sql).not.toContain("rpc_system");
    expect(sql).toContain("'other'");
    expect(minuteSharesSql("payments", new Set())).not.toContain("'http'");
  });

  it("isolates each service, time and org including cached join chunks", () => {
    for (const key of [
      curatorBalanceKeys.minutes,
      curatorBalanceKeys.matrix,
      curatorBalanceKeys.matrixChunk,
      curatorBalanceKeys.replicas,
    ]) {
      const first = key("one", "api", 1, 2);
      expect(first).not.toEqual(key("two", "api", 1, 2));
      expect(first).not.toEqual(key("one", "worker", 1, 2));
      expect(first).not.toEqual(key("one", "api", 3, 4));
    }
  });

  it("joins server gRPC spans to their client parent without filtering the client by address", () => {
    const sql = grpcMatrixSql("ht-curator");
    expect(sql).toContain("s.reference_parent_span_id = c.span_id AND s.trace_id = c.trace_id");
    expect(sql).toContain("c.span_kind = '3'");
    expect(sql).not.toContain("net_peer_name");
    expect(sql).not.toContain("c.rpc_service");
  });

  it("splits curator server spans into http and grpc per pod and minute", () => {
    const sql = minuteSharesSql("ht-curator", new Set(["rpc_system", "http_method"]));
    expect(sql).toContain("histogram(_timestamp, '1 minute')");
    expect(sql).toContain("service_name = 'ht-curator' AND span_kind = '2'");
  });
});

describe("matrixChunks and windowRange", () => {
  it("keeps windows up to an hour in one piece", () => {
    expect(matrixChunks(t0 + 5 * MIN, t0 + 65 * MIN)).toEqual([[t0 + 5 * MIN, t0 + 65 * MIN]]);
  });

  it("cuts longer windows on whole hours", () => {
    const start = t0;
    const end = t0 + 2 * HOUR_US + 10 * MIN;
    expect(matrixChunks(start, end)).toEqual([
      [t0, t0 + HOUR_US],
      [t0 + HOUR_US, t0 + 2 * HOUR_US],
      [t0 + 2 * HOUR_US, end],
    ]);
  });

  it("starts windows longer than an hour on a whole hour", () => {
    const six = CURATOR_WINDOWS.find((w) => w.id === "6h")!;
    const now = t0 + 6 * HOUR_US + 25 * MIN;
    expect(windowRange(six, now)).toEqual({ start: t0, end: now });
    const quarter = CURATOR_WINDOWS.find((w) => w.id === "15m")!;
    expect(windowRange(quarter, now)).toEqual({ start: now - 15 * MIN, end: now });
  });
});

describe("mergeMinuteRows", () => {
  it("adds up a minute that two partitions both returned", () => {
    const merged = mergeMinuteRows([
      { ts: "2026-12-16T09:00:00" as unknown as number, proto: "http", pod: "p0", c: 3 },
      { ts: "2026-12-16T09:00:00" as unknown as number, proto: "http", pod: "p0", c: 4 },
      { ts: "2026-12-16T09:00:00" as unknown as number, proto: "grpc", pod: "p0", c: 1 },
    ]);
    expect(merged).toEqual([
      { ts: t0, proto: "http", pod: "p0", c: 7 },
      { ts: t0, proto: "grpc", pod: "p0", c: 1 },
    ]);
  });
});

describe("buildMatrix", () => {
  it("orders pods by number and sums repeated rows", () => {
    const m = buildMatrix([
      { client_svc: "api", client_pod: "a1", server_pod: "ht-curator-10", calls: 1 },
      { client_svc: "api", client_pod: "a1", server_pod: "ht-curator-2", calls: 2 },
      { client_svc: "api", client_pod: "a1", server_pod: "ht-curator-2", calls: 3 },
      { client_svc: "admin", client_pod: "b1", server_pod: "ht-curator-10", calls: 4 },
    ]);
    expect(m.pods).toEqual(["ht-curator-2", "ht-curator-10"]);
    expect(m.clients).toEqual([
      { service: "admin", pod: "b1", total: 4, calls: [0, 4] },
      { service: "api", pod: "a1", total: 6, calls: [5, 1] },
    ]);
    expect(m.totals).toEqual([5, 5]);
    expect(m.total).toBe(10);
  });
});

describe("deviation", () => {
  it("is 0 at the even share and 1 at either extreme", () => {
    expect(deviation(1 / 3, 3)).toBe(0);
    expect(deviation(0, 3)).toBe(1);
    expect(deviation(1, 3)).toBe(1);
    expect(deviation(0.5, 1)).toBe(0);
  });
});

describe("isStarved and buildStrip", () => {
  it("flags a minute where one pod got under a tenth of the busiest", () => {
    expect(isStarved([100, 9, 50])).toBe(true);
    expect(isStarved([100, 10, 50])).toBe(false);
    expect(isStarved([0, 0, 0])).toBe(false);
  });

  it("reports missing observations separately instead of marking absent pods as starved", () => {
    const rows = [
      { ts: t0, proto: "grpc" as const, pod: "p0", c: 10 },
      { ts: t0, proto: "grpc" as const, pod: "p1", c: 10 },
      { ts: t0 + MIN, proto: "grpc" as const, pod: "p0", c: 10 },
      { ts: t0 + MIN, proto: "grpc" as const, pod: "p1", c: 10 },
      { ts: t0 + MIN, proto: "grpc" as const, pod: "p2", c: 10 },
      { ts: t0, proto: "http" as const, pod: "p0", c: 1 },
    ];
    const strip = buildStrip(rows, "grpc", t0, t0 + 2 * MIN);
    expect(strip.pods).toEqual(["p0", "p1", "p2"]);
    expect(strip.columns.map((c) => c.counts)).toEqual([
      [10, 10, 0],
      [10, 10, 10],
    ]);
    expect(strip.starvedMinutes).toBe(0);
    expect(strip.incompleteMinutes).toBe(1);
    expect(strip.scoredMinutes).toBe(1);
    expect(strip.minutes).toBe(2);
    expect(strip.avgTopShare).toBeCloseTo((0.5 + 1 / 3) / 2);
  });

  it("requires ten calls per pod on average before drawing conclusions", () => {
    expect(isStarved([11, 1])).toBe(false);
    expect(isStarved([19, 1])).toBe(true);
    expect(isStarved([100, 0])).toBe(false);
    const strip = buildStrip([{ ts: t0, proto: "http", pod: "p0", c: 100 }], "http", t0, t0 + MIN);
    expect(strip.scoredMinutes).toBe(0);
    expect(strip.avgTopShare).toBe(1);
  });

  it("folds minutes into at most 180 columns", () => {
    const strip = buildStrip([], "http", t0, t0 + 72 * HOUR_US);
    expect(strip.minutesPerColumn).toBe(24);
    expect(strip.columns.length).toBe(180);
  });
});
