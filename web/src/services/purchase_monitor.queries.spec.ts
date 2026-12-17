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

import { beforeEach, describe, expect, it, vi } from "vitest";
import searchService from "./search";
import { fetchPurchases, groupPurchases, type PurchaseEvent } from "./purchase_monitor.queries";

vi.mock("./search", () => ({ default: { search: vi.fn() } }));
const search = vi.mocked(searchService.search, { partial: true });
const minute = 60_000_000;
const request = {
  orgId: "tenant",
  startTime: minute,
  endTime: 20 * minute,
  signal: new AbortController().signal,
};
const hit = {
  order_id: "9223372036854775807",
  _timestamp: 2 * minute,
  purchase_status_to: "created",
  purchase_status_applied: "true",
  purchase_status_source: "create",
  purchase_status_reason: "applied",
  trace_id: "abcdef01".repeat(4),
};

describe("fetchPurchases", () => {
  beforeEach(() => {
    search.mockReset();
  });

  it("requests only bounded transition fields for the selected org and exact decimal ID", async () => {
    search.mockResolvedValue({ data: { hits: [hit] } });
    const [order] = await fetchPurchases({ ...request, purchaseId: hit.order_id });
    const [{ org_identifier, page_type, query, signal }] = search.mock.calls[0];
    expect(search.mock.calls[0].slice(1)).toEqual(["ui", false, false]);
    expect(org_identifier).toBe(request.orgId);
    expect(page_type).toBe("traces");
    expect(signal).toBe(request.signal);
    expect(query.query).toMatchObject({
      start_time: minute,
      end_time: 20 * minute,
      from: 0,
      size: 20001,
    });
    const sql = query.query.sql;
    expect(sql).toContain("CAST(purchase_id AS VARCHAR) AS order_id");
    expect(sql).toContain(
      `FROM "default" WHERE service_name = 'ht-curator' AND purchase_status_to IS NOT NULL`,
    );
    expect(sql).toContain(
      `AND CAST(purchase_id AS VARCHAR) = '${hit.order_id}' ORDER BY _timestamp DESC LIMIT 20001`,
    );
    expect(sql).toContain("CASE WHEN purchase_status_reason IN ('applied', 'guard_held')");
    expect(sql).not.toMatch(/purchase_status_from|\*/);
    expect(order.events).toEqual([
      {
        id: hit.order_id,
        timestamp: hit._timestamp,
        status: "created",
        applied: true,
        source: "create",
        reason: "applied",
        traceId: hit.trace_id,
      },
    ]);
  });

  it.each(["", "0", "012", "1.5", "-1", "1' OR true", "2".repeat(20)])(
    "rejects ID %j before search",
    async (purchaseId) => {
      await expect(fetchPurchases({ ...request, purchaseId })).rejects.toThrow(/^invalid$/);
      expect(search).not.toHaveBeenCalled();
    },
  );

  it("omits untrusted reasons and invalid trace links while retaining the attempt", async () => {
    search.mockResolvedValue({
      data: {
        hits: [
          {
            ...hit,
            trace_id: "0".repeat(32),
            purchase_status_applied: "false",
            purchase_status_reason: "untrusted details",
          },
          { ...hit, trace_id: "../other", purchase_status_reason: "secret" },
        ],
      },
    });
    const [order] = await fetchPurchases(request);
    expect(order.rejected).toBe(1);
    for (const event of order.events) {
      expect(event.reason).toBeUndefined();
      expect(event.traceId).toBeUndefined();
    }
  });

  it.each([
    { is_partial: true },
    { function_error: ["private"] },
    { new_start_time: 2 * minute },
    { new_end_time: 19 * minute },
    { hits: null },
    { total: 2 },
    { error: "private" },
    ...[
      { order_id: "0" },
      { _timestamp: 0 },
      { _timestamp: minute + 0.5 },
      { purchase_status_to: null },
      { purchase_status_source: "" },
      { purchase_status_applied: "yes" },
    ].map((change) => ({ hits: [hit, { ...hit, ...change }] })),
  ])("rejects incomplete or malformed snapshots (#%#)", async (data) => {
    search.mockResolvedValue({ data: { hits: [hit], ...data } });
    await expect(fetchPurchases(request)).rejects.toThrow(/^failed$/);
  });

  it("accepts 20000 events and discards the whole snapshot on overflow", async () => {
    const hits = Array(20000).fill(hit);
    search.mockResolvedValue({ data: { hits } });
    expect((await fetchPurchases(request))[0].events).toHaveLength(20000);
    hits.push(hit);
    await expect(fetchPurchases(request)).rejects.toThrow(/^overflow$/);
  });

  it.each([
    [403, "forbidden"],
    [500, "failed"],
  ] as const)("sanitizes HTTP %i without retries", async (status, code) => {
    search.mockRejectedValue({ response: { status, data: { message: "private SQL" } } });
    await expect(fetchPurchases(request)).rejects.toEqual(new Error(code));
    expect(search).toHaveBeenCalledOnce();
  });
});

describe("groupPurchases", () => {
  const created: PurchaseEvent = {
    id: "1",
    timestamp: minute,
    source: "create",
    status: "created",
    applied: true,
    traceId: hit.trace_id,
  };
  it("keeps all traces in chronological order and ranks purchases by activity including rejections", () => {
    const completed = {
      ...created,
      timestamp: 2 * minute,
      status: "completed",
      traceId: "1".repeat(32),
    };
    const rejected = {
      ...created,
      timestamp: 4 * minute,
      source: "webhook",
      status: "fail",
      applied: false,
    };
    const failed = { ...created, timestamp: 3 * minute, id: "2", status: "fail" };
    const unknown = { ...rejected, id: "3", timestamp: minute };
    expect(
      groupPurchases([failed, completed, unknown, rejected, created], request.endTime),
    ).toMatchObject([
      {
        id: "1",
        status: "completed",
        idle: false,
        rejected: 1,
        elapsed: minute,
        source: "webhook",
        lastActivity: 4 * minute,
        events: [created, completed, rejected],
      },
      { id: "2", status: "fail", idle: false, elapsed: null, rejected: 0 },
      { id: "3", status: null, idle: false, elapsed: null, rejected: 1 },
    ]);
  });
  it("does not choose a winner among conflicting simultaneous applied transitions", () => {
    const conflict = { ...created, status: "fail", source: "webhook" };
    expect(groupPurchases([created, conflict, created], request.endTime)[0]).toMatchObject({
      status: null,
      source: "",
      idle: false,
    });
  });

  it.each([
    "created",
    "reserveRequested",
    "reserved",
    "ticketsRequested",
    "ticketsBooked",
    "paymentReady",
    "processing",
  ])("uses the last applied %s timestamp for idle at exactly 15 minutes", (status) => {
    const events = [
      { ...created, status },
      { ...created, timestamp: 15 * minute, applied: false },
    ];
    expect(groupPurchases(events, 16 * minute - 1)[0].idle).toBe(false);
    expect(groupPurchases(events, 16 * minute)[0].idle).toBe(true);
  });

  it("never infers inactivity for an unfamiliar status", () => {
    expect(groupPurchases([{ ...created, status: "newState" }], request.endTime)[0].idle).toBe(
      false,
    );
  });

  it("supports an empty window", () => expect(groupPurchases([], request.endTime)).toEqual([]));
});
