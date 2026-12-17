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

import { z } from "zod";
import searchService from "./search";
import { isIncompleteSearch } from "./search.queries";

const MAX_EVENTS = 20_000;
const IDLE_US = 15 * 60_000_000;
const IN_PROGRESS = new Set([
  "created",
  "reserveRequested",
  "reserved",
  "ticketsRequested",
  "ticketsBooked",
  "paymentReady",
  "processing",
]);
const REASONS = ["applied", "guard_held"] as const;
const code = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
const transition = z.object({
  order_id: z.string().refine(isPurchaseId),
  _timestamp: z.int().positive(),
  purchase_status_to: code,
  purchase_status_source: code,
  purchase_status_applied: z.enum(["true", "false"]),
  purchase_status_reason: z.enum(REASONS).optional().catch(undefined),
  trace_id: z
    .string()
    .regex(/^(?!0{32}$)[a-fA-F0-9]{32}$/)
    .optional()
    .catch(undefined),
});

export interface PurchaseEvent {
  id: string;
  timestamp: number;
  status: string;
  applied: boolean;
  source: string;
  reason?: string;
  traceId?: string;
}

export interface Purchase {
  id: string;
  status: string | null;
  idle: boolean;
  rejected: number;
  elapsed: number | null;
  lastActivity: number;
  source: string;
  events: PurchaseEvent[];
}

interface PurchaseRequest {
  orgId: string;
  startTime: number;
  endTime: number;
  purchaseId?: string;
  signal: AbortSignal;
}

export function isPurchaseId(id: string): boolean {
  return typeof id === "string" && /^[1-9][0-9]{0,18}$/.test(id);
}

export function groupPurchases(events: PurchaseEvent[], endTime: number): Purchase[] {
  const groups = new Map<string, PurchaseEvent[]>();
  for (const event of events) {
    const group = groups.get(event.id);
    if (group) group.push(event);
    else groups.set(event.id, [event]);
  }
  return Array.from(groups, ([id, history]) => {
    history.sort((a, b) => a.timestamp - b.timestamp);
    const latest = history[history.length - 1];
    const applied = history.filter((event) => event.applied);
    const last = applied.at(-1);
    const conflict =
      last &&
      applied.some((event) => event.timestamp === last.timestamp && event.status !== last.status);
    const status = last && !conflict ? last.status : null;
    const mixedSources = history.some(
      (event) => event.timestamp === latest.timestamp && event.source !== latest.source,
    );
    return {
      id,
      status,
      idle: !!last && !!status && IN_PROGRESS.has(status) && endTime - last.timestamp >= IDLE_US,
      rejected: history.length - applied.length,
      elapsed: last && applied.length > 1 ? last.timestamp - applied[0].timestamp : null,
      lastActivity: latest.timestamp,
      source: mixedSources ? "" : latest.source,
      events: history,
    };
  }).sort((a, b) => b.lastActivity - a.lastActivity);
}

/** Returns a complete snapshot or rejects without exposing search details. [strong] */
export async function fetchPurchases({
  orgId,
  startTime,
  endTime,
  purchaseId,
  signal,
}: PurchaseRequest): Promise<Purchase[]> {
  if (purchaseId !== undefined && !isPurchaseId(purchaseId)) throw new Error("invalid");
  if (!orgId || startTime >= endTime) throw new Error("failed");
  signal.throwIfAborted();
  const sql =
    "SELECT _timestamp, CAST(purchase_id AS VARCHAR) AS order_id, purchase_status_to, " +
    "purchase_status_applied, purchase_status_source, " +
    `CASE WHEN purchase_status_reason IN ('${REASONS.join("', '")}') THEN purchase_status_reason END AS purchase_status_reason, ` +
    `trace_id FROM "default" WHERE service_name = 'ht-curator' AND purchase_status_to IS NOT NULL ` +
    (purchaseId ? `AND CAST(purchase_id AS VARCHAR) = '${purchaseId}' ` : "") +
    `ORDER BY _timestamp DESC LIMIT ${MAX_EVENTS + 1}`;
  let data;
  try {
    const response = await searchService.search(
      {
        org_identifier: orgId,
        page_type: "traces",
        signal,
        query: {
          query: { sql, start_time: startTime, end_time: endTime, from: 0, size: MAX_EVENTS + 1 },
        },
      },
      "ui",
      false,
      false,
    );
    data = response.data;
  } catch (error) {
    signal.throwIfAborted();
    const status = (error as { response?: { status?: number } })?.response?.status;
    throw new Error(status === 403 || status === 401 ? "forbidden" : "failed");
  }
  signal.throwIfAborted();
  if (!Array.isArray(data?.hits) || data.error || isIncompleteSearch(data, startTime, endTime))
    throw new Error("failed");
  if (data.hits.length > MAX_EVENTS || data.total > MAX_EVENTS) throw new Error("overflow");
  if (data.total > data.hits.length) throw new Error("failed");
  const parsed = transition.array().safeParse(data.hits);
  if (!parsed.success) throw new Error("failed");
  const events = parsed.data.map((hit) => {
    if (
      hit._timestamp < startTime ||
      hit._timestamp > endTime ||
      (purchaseId && hit.order_id !== purchaseId)
    )
      throw new Error("failed");
    return {
      id: hit.order_id,
      timestamp: hit._timestamp,
      status: hit.purchase_status_to,
      source: hit.purchase_status_source,
      applied: hit.purchase_status_applied === "true",
      reason: hit.purchase_status_reason,
      traceId: hit.trace_id,
    };
  });
  return groupPurchases(events, endTime);
}
