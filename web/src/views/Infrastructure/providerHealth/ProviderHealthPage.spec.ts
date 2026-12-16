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

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, enableAutoUnmount } from "@vue/test-utils";
import { createStore } from "vuex";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { b64DecodeUnicode } from "@/utils/formatters";
import i18n from "@/locales";
import { PROVIDER_PREFIX } from "@/services/provider_health.queries";
import ProviderHealthPage from "./ProviderHealthPage.vue";

const { search, push } = vi.hoisted(() => ({ search: vi.fn(), push: vi.fn() }));
vi.mock("@/services/search", () => ({ default: { search } }));
vi.mock("vue-router", async (orig) => ({
  ...(await orig<typeof import("vue-router")>()),
  useRouter: () => ({ push }),
}));

enableAutoUnmount(afterEach);
beforeEach(() => {
  search.mockReset();
  push.mockReset();
});

const hit = {
  provider: "pr-O'Brien",
  calls: 101,
  p50_us: 32000,
  p95_us: 2100000,
  http_5xx: 2,
  not_found: 13,
  other_4xx: 7,
  timeouts: 3,
  no_status: 4,
};

function openPage() {
  const store = createStore({ state: { selectedOrganization: { identifier: "alpha" } } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = mount(ProviderHealthPage, {
    global: {
      plugins: [i18n, store, [VueQueryPlugin, { queryClient }]],
      stubs: {
        OTable: {
          name: "OTable",
          props: ["data", "loading", "error", "forbidden"],
          template: `<div>
          <slot name="toolbar"/><slot name="toolbar-trailing"/>
          <span v-if="loading">Loading</span>
          <span v-else-if="forbidden">Denied</span>
          <slot v-else-if="error" name="error"/>
          <slot v-else-if="!data.length" name="empty"/>
          <div v-else v-for="row in data" :key="row.provider"><slot name="cell-provider" :row="row"/></div>
          </div>`,
        },
      },
    },
  });
  return { wrapper, store };
}

describe("Provider health", () => {
  it("uses a single scoped client aggregate and opens the same provider spans in the same interval", async () => {
    search.mockResolvedValue({ data: { hits: [hit] } });
    const { wrapper } = openPage();
    expect(wrapper.text()).toContain("Loading");
    await flushPromises();
    expect(search).toHaveBeenCalledTimes(1);
    const request = search.mock.calls[0][0];
    expect(request).toMatchObject({ org_identifier: "alpha", page_type: "traces" });
    const { start_time, end_time, sql } = request.query.query;
    expect(end_time - start_time).toBe(900_000_000);
    expect(sql).toContain('FROM "default"');
    expect(sql).toContain(`service_name LIKE '${PROVIDER_PREFIX}%'`);
    expect(sql).toContain("span_kind = '3'");
    expect(sql).toContain("operation_name LIKE 'HTTP CLIENT %'");
    expect(sql).toContain("TRY_CAST(http_response_status_code AS INT)");
    expect(sql).toContain("<> 404");
    expect(sql).toContain("context.deadlineExceededError");
    expect(sql).not.toMatch(/url_full|JOIN/i);
    const table = wrapper.getComponent({ name: "OTable" });
    expect(table.props("data")).toEqual([hit]);
    await wrapper.get('[data-test="provider-health-spans"]').trigger("click");
    const { name, query } = push.mock.calls[0][0];
    expect(name).toBe("traces");
    expect(query).toMatchObject({
      org_identifier: "alpha",
      tab: "spans",
      stream: "default",
      "run-query": "true",
      from: String(start_time),
      to: String(end_time),
    });
    expect(b64DecodeUnicode(query.query)).toContain("service_name='pr-O''Brien'");
    expect(b64DecodeUnicode(query.query)).toContain("operation_name LIKE 'HTTP CLIENT %'");
  });

  it("changes the window, switches organizations without leaking rows, handles empty data", async () => {
    search
      .mockResolvedValueOnce({ data: { hits: [hit] } })
      .mockResolvedValue({ data: { hits: [] } });
    const { wrapper, store } = openPage();
    await flushPromises();
    expect(wrapper.text()).toContain(hit.provider);
    await wrapper.get('[data-test="provider-health-hour"]').trigger("click");
    await flushPromises();
    const { start_time, end_time } = search.mock.calls[1][0].query.query;
    expect(end_time - start_time).toBe(3_600_000_000);
    vi.spyOn(Date, "now").mockReturnValue(Math.floor(end_time / 1000) + 60_000);
    store.state.selectedOrganization.identifier = "beta";
    await flushPromises();
    vi.restoreAllMocks();
    expect(search.mock.calls.at(-1)?.[0].org_identifier).toBe("beta");
    expect(search).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).not.toContain(hit.provider);
    expect(wrapper.find('[data-test="provider-health-empty"]').exists()).toBe(true);
  });

  it("distinguishes a forbidden request from missing provider data", async () => {
    search.mockRejectedValue({ isAxiosError: true, response: { status: 403 } });
    const { wrapper } = openPage();
    await flushPromises();
    expect(wrapper.text()).toContain("Denied");
    expect(wrapper.find('[data-test="provider-health-empty"]').exists()).toBe(false);
  });

  it.each([
    { is_partial: true, hits: [hit] },
    { function_error: ["incomplete"], hits: [] },
    { new_start_time: 0, hits: [hit] },
    { new_end_time: 2, hits: [hit] },
    { hits: [{ provider: "pr-x" }] },
  ])("refuses incomplete results and retries", async (data) => {
    search.mockResolvedValueOnce({ data }).mockResolvedValueOnce({ data: { hits: [hit] } });
    const { wrapper } = openPage();
    await flushPromises();
    expect(wrapper.find('[data-test="provider-health-error"]').exists()).toBe(true);
    await wrapper.get('[data-test="provider-health-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain(hit.provider);
  });
});
