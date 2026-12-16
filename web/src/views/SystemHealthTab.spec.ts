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

import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { VueQueryPlugin, QueryClient } from "@tanstack/vue-query";
import { createStore } from "vuex";
import i18n from "@/locales";
import SystemHealthTab from "./SystemHealthTab.vue";

const { search, push } = vi.hoisted(() => ({ search: vi.fn(), push: vi.fn() }));
vi.mock("@/services/search", () => ({ default: { search } }));
vi.mock("vue-router", async (orig) => ({
  ...(await orig<typeof import("vue-router")>()),
  useRouter: () => ({ push }),
}));
const service = {
  service_name: "checkout",
  total_requests: 26,
  error_count: 5,
  p95_latency_ns: 6790000,
  p99_latency_ns: 7200000,
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let wrapper: VueWrapper;

async function show() {
  const store = createStore({ state: { selectedOrganization: { identifier: "shop" } } });
  wrapper = mount(SystemHealthTab, {
    global: {
      plugins: [i18n, store, [VueQueryPlugin, { queryClient: client }]],
      stubs: {
        OTable: {
          props: ["data"],
          template:
            '<div><div v-for="row in data" :key="row.service_name" @click="$emit(\'row-click\', row)" data-test="row">{{row.service_name}}</div></div>',
        },
        ServiceGraphNodeSidePanel: {
          name: "ServiceGraphNodeSidePanel",
          props: ["timeRange", "summary", "selectedNode"],
          template: '<div data-test="detail"/>',
        },
      },
    },
  });
  await flushPromises();
  return store;
}
afterEach(() => {
  wrapper?.unmount();
  client.clear();
  search.mockReset();
  push.mockReset();
});
describe("System Health", () => {
  it("ranks by server errors and drills into the exact snapshot for the selected org", async () => {
    search.mockResolvedValue({
      data: {
        hits: [
          service,
          { ...service, service_name: "catalog", total_requests: 900, error_count: 0 },
        ],
      },
    });
    const store = await show();
    expect(search).toHaveBeenCalledTimes(1);
    const request = search.mock.calls[0][0];
    expect(request.org_identifier).toBe("shop");
    expect(request.page_type).toBe("traces");
    const q = request.query.query;
    expect(q.sql).toContain('FROM "default"');
    expect(q.sql).toContain("span_kind = '2'");
    expect(q.end_time - q.start_time).toBe(900000000);
    expect(q.size).toBeGreaterThan(0);
    const rows = wrapper.findAll('[data-test="row"]');
    expect(rows[0].text()).toBe("checkout");
    await rows[0].trigger("click");
    const detail = wrapper.getComponent({ name: "ServiceGraphNodeSidePanel" });
    expect(detail.props("summary")).toMatchObject({ total_requests: 26, error_count: 5 });
    expect(detail.props("timeRange")).toEqual({ startTime: q.start_time, endTime: q.end_time });
    detail.vm.$emit("view-traces", {
      serviceName: "checkout",
      mode: "spans",
      operationName: "reserve",
    });
    expect(push).toHaveBeenCalledWith({
      name: "traces",
      query: {
        org_identifier: "shop",
        from: String(q.start_time),
        to: String(q.end_time),
        tab: "spans",
        stream: "default",
        filter: "service_name = 'checkout' AND operation_name = 'reserve'",
      },
    });
    await rows[0].trigger("click");
    search.mockResolvedValue({ data: { hits: [] } });
    store.state.selectedOrganization.identifier = "other";
    await flushPromises();
    expect(search.mock.calls.at(-1)?.[0].org_identifier).toBe("other");
    expect(wrapper.find('[data-test="detail"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="system-health-empty"]').exists()).toBe(true);
  });
  it("shows loading before the first response", async () => {
    search.mockReturnValue(new Promise(() => {}));
    await show();
    expect(wrapper.find('[data-test="system-health-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="system-health-empty"]').exists()).toBe(false);
  });
  it.each([
    undefined,
    { hits: [service], is_partial: true },
    { hits: [service], function_error: ["timeout"] },
    { hits: [service], is_partial: false, new_start_time: 10, new_end_time: 20 },
    { hits: [service], new_end_time: 0 },
  ])("does not present a failed or partial response as healthy (#%#)", async (data) => {
    if (data) search.mockResolvedValue({ data });
    else search.mockRejectedValue(new Error("offline"));
    await show();
    expect(wrapper.find('[data-test="system-health-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="row"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="detail"]').exists()).toBe(false);
  });
});
