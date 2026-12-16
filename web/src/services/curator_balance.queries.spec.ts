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

  it.each([
    { is_partial: true },
    { is_partial: false, function_error: ["Incomplete result"] },
    { new_start_time: 0 },
    { new_end_time: 1 },
  ])("rejects incomplete traffic data %j without caching a result", async (metadata) => {
    search.mockResolvedValueOnce({ data: { hits: [], ...metadata } });
    const queries = client();
    const options = curatorMinutesQuery("acme", "api", 1, 2);
    await expect(queries.fetchQuery(options)).rejects.toThrow("Incomplete traffic balance data");
    expect(queries.getQueryData(options.queryKey)).toBeUndefined();
  });

  it("accepts an unchanged microsecond interval and empty warnings", async () => {
    const start = 1_798_000_000_000_000;
    const end = start + 900_000_000;
    search.mockResolvedValueOnce({
      data: {
        hits: [],
        is_partial: false,
        function_error: [],
        new_start_time: start,
        new_end_time: end,
      },
    });
    expect(await client().fetchQuery(balanceServicesQuery("acme", start, end))).toEqual([]);
  });

  it("refetches incomplete join chunks instead of caching an empty matrix", async () => {
    search.mockClear().mockResolvedValueOnce({ data: { hits: [], new_end_time: 1 } });
    const options = curatorMatrixQuery("retry", "api", 1, 2);
    const queries = client();
    await expect(queries.fetchQuery(options)).rejects.toThrow("Incomplete traffic balance data");
    search.mockResolvedValueOnce({ data: { hits: [] } });
    expect(await queries.fetchQuery(options)).toEqual([]);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("rejects warnings on service discovery even when the response has hits", async () => {
    search.mockResolvedValueOnce({
      data: { hits: [{ service_name: "api" }], function_error: ["timeout"] },
    });
    await expect(client().fetchQuery(balanceServicesQuery("acme", 10, 20))).rejects.toThrow(
      "Incomplete traffic balance data",
    );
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
