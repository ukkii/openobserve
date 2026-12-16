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
import { flushPromises, mount } from "@vue/test-utils";
import { createStore } from "vuex";
import { createMemoryHistory, createRouter } from "vue-router";
import { VueQueryPlugin, QueryClient } from "@tanstack/vue-query";
import i18n from "@/locales";
import CuratorBalancePage from "./CuratorBalancePage.vue";

const calls: string[] = [];
vi.mock("@/services/search", () => ({
  default: {
    metrics_query: async () => ({ data: { data: { result: [] } } }),
    search: async ({
      query: {
        query: { sql, end_time },
      },
    }: {
      query: { query: { sql: string; end_time: number } };
    }) => {
      calls.push(sql);
      if (sql.includes("DISTINCT"))
        return { data: { hits: [{ service_name: "api" }, { service_name: "ht-curator" }] } };
      if (sql.includes("= 'incomplete'")) {
        const ts = Math.floor((end_time - 1) / 60_000_000) * 60_000_000;
        const client = { client_svc: "client", client_pod: "caller" };
        const hits = sql.includes(" JOIN ")
          ? [
              { ...client, server_pod: "a", calls: 100 },
              { ...client, server_pod: "b", calls: 1 },
            ]
          : ["a", "b", "c", "http-only"].map((pod) => ({
              ts,
              pod,
              proto: pod === "http-only" ? "http" : "grpc",
              c: 100,
            }));
        return { data: { hits } };
      }
      if (sql.includes(" JOIN ")) return { data: { hits: [] } };
      if (sql.includes("= 'offline'")) throw new Error("offline");
      const ts = Math.floor((end_time - 1) / 60_000_000) * 60_000_000;
      return {
        data: {
          hits: [{ ts, pod: "pod-1", proto: sql.includes("= 'api'") ? "http" : "grpc", c: 7 }],
        },
      };
    },
  },
}));
vi.mock("@/services/stream.queries", () => ({
  streamSchemaQuery: () => ({
    queryKey: ["schema"],
    queryFn: async () => ({ schema: [{ name: "rpc_system" }] }),
  }),
}));
vi.mock("@/composables/query/queryClient", () => ({
  queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
}));

describe("traffic balance service selector", () => {
  it("uses the current route, preserves the time window, skips joins for HTTP-only services and shows failures", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: CuratorBalancePage }],
    });
    await router.push("/?service=api&window=15m");
    const store = createStore({ state: { selectedOrganization: { identifier: "one" } } });
    const wrapper = mount(CuratorBalancePage, {
      global: {
        plugins: [
          store,
          router,
          i18n,
          [
            VueQueryPlugin,
            { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
          ],
        ],
        stubs: {
          OPageLayout: { template: '<div><slot name="actions"/><slot/></div>' },
          OSelect: true,
          OToggleGroup: true,
          ORefreshButton: true,
          PodShareStrip: true,
          OEmptyState: true,
        },
      },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="curator-balance-matrix-unavailable"]').exists()).toBe(true);
    expect(calls.some((sql) => sql.includes(" JOIN "))).toBe(false);
    wrapper.getComponent({ name: "OSelect" }).vm.$emit("update:modelValue", "ht-curator");
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ service: "ht-curator", window: "15m" });
    expect(calls.some((sql) => sql.includes(" JOIN ") && sql.includes("= 'ht-curator'"))).toBe(
      true,
    );
    expect(wrapper.text()).toContain("No matching gRPC");
    await router.push("/?service=incomplete");
    await flushPromises();
    const row = wrapper.get('[data-test="curator-balance-matrix-row-caller"]');
    expect(row.findAll("td").map((td) => td.get("span").text())).toEqual(["100", "1", "0"]);
    expect(row.findAll("td div[style]").length).toBe(0);
    await router.push("/?service=offline");
    await flushPromises();
    expect(wrapper.find('[data-test="curator-balance-shares-error"]').exists()).toBe(true);
    expect(calls.some((sql) => sql.includes(" JOIN ") && sql.includes("= 'offline'"))).toBe(false);
    wrapper.unmount();
  });
});
