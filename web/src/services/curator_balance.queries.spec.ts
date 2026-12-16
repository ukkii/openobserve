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

import { describe, it, expect, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { QueryClient } from "@tanstack/vue-query";
import searchService from "./search";
import {
  balanceServicesQuery,
  curatorMinutesQuery,
  curatorMatrixQuery,
} from "./curator_balance.queries";

vi.mock("./search", () => ({ default: { search: vi.fn() } }));
vi.mock("@/composables/query/queryClient", () => ({
  queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
}));
vi.mock("./stream.queries", () => ({
  streamSchemaQuery: () => ({
    queryKey: ["schema"],
    queryFn: async () => ({ schema: [{ name: "rpc_system" }] }),
  }),
}));

const search = vi.mocked(searchService.search, { partial: true });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe("traffic reads", () => {
  it("offers observed services in the current organization and time range", async () => {
    search.mockResolvedValueOnce({ data: { hits: [{ service_name: "api" }] } });
    expect(await client().fetchQuery(balanceServicesQuery("acme", 10, 20))).toEqual(["api"]);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        org_identifier: "acme",
        query: { query: expect.objectContaining({ start_time: 10, end_time: 20 }) },
      }),
      "ui",
    );
  });

  it("rejects partial data instead of reporting a false imbalance", async () => {
    search.mockResolvedValueOnce({ data: { hits: [], is_partial: true } });
    await expect(client().fetchQuery(curatorMinutesQuery("acme", "api", 1, 2))).rejects.toThrow();
  });

  it("stops scheduling further joins if a chunk cannot be loaded", async () => {
    const hour = 3_600_000_000;
    search
      .mockClear()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue({ data: { hits: [] } });
    await expect(
      client().fetchQuery(curatorMatrixQuery("one", "api", 0, 6 * hour)),
    ).rejects.toThrow("timeout");
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("keeps an empty matched matrix separate from another service in the same interval", async () => {
    search.mockResolvedValueOnce({ data: { hits: [] } }).mockResolvedValueOnce({
      data: { hits: [{ client_svc: "api", client_pod: "api1", server_pod: "web", calls: 12 }] },
    });
    const queries = client();
    expect(await queries.fetchQuery(curatorMatrixQuery("acme", "api", 1, 2))).toEqual([]);
    expect(await queries.fetchQuery(curatorMatrixQuery("acme", "web", 1, 2))).toHaveLength(1);
  });
});
