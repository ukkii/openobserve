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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createStore } from "vuex";
import { reactive } from "vue";
import { queryClient } from "@/composables/query/queryClient";
import i18n from "@/locales";
import OSelect from "@/lib/forms/Select/OSelect.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OTable from "@/lib/core/Table/OTable.vue";
import PerformanceRegression from "./PerformanceRegression.vue";
import { dependencyQuery, endpointTraceQuery } from "@/services/performance_dependencies.queries";
import {
  regressionEndpointsKey,
  regressionQuery,
  regressionSchemaKey,
  type RegressionDays,
  type RegressionWindows,
} from "@/services/performance_regression.queries";

const { list, compare } = vi.hoisted(() => ({ list: vi.fn(), compare: vi.fn() }));
const dependencies = vi.hoisted(() => vi.fn());
vi.mock("@/services/performance_dependencies.queries", () => ({
  DEPENDENCY_LIMIT: 100,
  endpointTraceQuery: vi.fn(() => ({
    queryKey: ["endpointTrace"],
    enabled: false,
    queryFn: vi.fn(),
  })),
  dependencyQuery: vi.fn(
    (
      org: string,
      stream: string,
      row: { service: string; endpoint: string },
      range: RegressionWindows | null,
      enabled = true,
    ) => ({
      queryKey: ["dependencies", org, stream, row, range],
      enabled: enabled && !!range,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        dependencies(org, stream, row, range, signal),
    }),
  ),
}));
const stream = reactive({ value: "default" });
const searchObj = reactive({
  loadingStream: false,
  data: {
    stream: {
      selectedStream: stream,
      streamLists: [{ value: "default" }, { value: "production" }],
    },
  },
});
vi.mock("@/composables/useTraces", () => ({
  default: () => ({ searchObj }),
}));
vi.mock("@/services/performance_regression.queries", async (orig) => ({
  ...(await orig<typeof import("@/services/performance_regression.queries")>()),
  regressionServicesQuery: (org: string, stream: string, range: RegressionWindows | null) => ({
    queryKey: ["list", org, stream, range],
    enabled: !!org && !!stream && !!range,
    queryFn: () => list(org, stream, range),
  }),
  regressionQuery: vi.fn(
    (org: string, stream: string, service: readonly string[], range: RegressionWindows | null) => ({
      queryKey: ["compare", org, stream, service, range],
      enabled: !!org && !!stream && !!service.length && !!range,
      queryFn: () => compare(org, stream, service, range),
    }),
  ),
}));
const now = Date.UTC(2026, 11, 16, 13, 35);
const prior = { requests: 26, errorRate: (5 / 26) * 100, p95: 200000, rps: 0.0003 };
const current = { requests: 56, errorRate: 0, p95: 300000, rps: 0.1 };
const missing = { requests: 0, errorRate: null, p95: null, rps: null };
const result = {
  rows: [
    {
      service: "shop",
      endpoint: "GET /faster",
      current: prior,
      previous: current,
      p95Change: -33.3333,
    },
    { service: "shop", endpoint: "GET /new", current, previous: missing, p95Change: null },
    { service: "shop", endpoint: "GET /slower", current, previous: prior, p95Change: 50 },
  ],
  unsupported: false,
  truncated: false,
};

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(now);
  stream.value = "default";
  searchObj.loadingStream = false;
  searchObj.data.stream.streamLists = [{ value: "default" }, { value: "production" }];
  list.mockReset().mockResolvedValue({ names: ["shop", "billing"], limited: false });
  compare.mockReset().mockResolvedValue(result);
  dependencies.mockReset().mockResolvedValue({ rows: [], unsupported: false, truncated: false });
});
afterEach(() => vi.useRealTimers());

async function open(failed = false) {
  const store = createStore({
    state: {
      selectedOrganization: { identifier: "acme" },
      timezone: "UTC",
      zoConfig: { dashboard_placeholder: "_custom_all_" },
    },
  });
  const wrapper = mount(
    {
      components: { PerformanceRegression },
      props: { active: { type: Boolean, default: true }, failed: Boolean },
      template:
        '<KeepAlive><PerformanceRegression v-if="active" :stream-load-failed="failed"/></KeepAlive>',
    },
    {
      props: { failed },
      global: { plugins: [i18n, store] },
    },
  );
  await flushPromises();
  async function select(index: number, value: string[] | RegressionDays) {
    wrapper.findAllComponents(OSelect)[index].vm.$emit("update:modelValue", value);
    await flushPromises();
  }
  return {
    wrapper,
    store,
    choose: (values: string[]) => select(0, values),
    service: async (value = "shop") => {
      await select(0, [value]);
      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();
    },
    days: (value: RegressionDays) => select(1, value),
  };
}

describe("Performance Regression", () => {
  it("passes the configured dashboard placeholder to the comparison without extra lookups", async () => {
    const { service, wrapper } = await open();
    await service("_custom_all_");
    const range = compare.mock.calls[0][3];
    expect
      .soft(regressionQuery)
      .toHaveBeenLastCalledWith("acme", "default", ["_custom_all_"], range, "_custom_all_");
    await wrapper.get('[data-test="o2-table-expand-2"]').trigger("click");
    await flushPromises();
    expect
      .soft(dependencyQuery)
      .toHaveBeenLastCalledWith("acme", "default", result.rows[2], range, true, "_custom_all_");
    expect(endpointTraceQuery).toHaveBeenLastCalledWith(
      "acme",
      "default",
      result.rows[2],
      range,
      "_custom_all_",
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(compare).toHaveBeenCalledTimes(1);
  });
  it("only requests one expanded service and endpoint, and cancels it on switch or collapse", async () => {
    dependencies.mockReturnValue(new Promise(() => {}));
    compare.mockResolvedValue({
      ...result,
      rows: [result.rows[2], { ...result.rows[2], service: "billing" }],
    });
    const { wrapper, choose } = await open();
    await choose(["shop", "billing"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(dependencies).not.toHaveBeenCalled();
    const details = () => wrapper.findAll('[data-test="regression-dependencies"]');
    await wrapper.get('[data-test="o2-table-expand-0"]').trigger("click");
    await flushPromises();
    expect(details()).toHaveLength(1);
    expect(dependencies).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      result.rows[2],
      compare.mock.calls[0][3],
      expect.any(AbortSignal),
    );
    await wrapper.get('[data-test="o2-table-row-1"]').trigger("click");
    await flushPromises();
    expect(dependencies.mock.calls[0][4].aborted).toBe(true);
    expect(details()).toHaveLength(1);
    expect(details()[0].text()).toContain("billing");
    expect(dependencies.mock.calls[1][2]).toMatchObject({
      service: "billing",
      endpoint: "GET /slower",
    });
    await wrapper.get('[data-test="o2-table-expand-1"]').trigger("click");
    await flushPromises();
    expect(details()).toHaveLength(0);
    expect(dependencies.mock.calls[1][4].aborted).toBe(true);
  });

  it.each(["refresh", "period", "selection", "org", "stream", "deactivate", "result"])(
    "closes dependency details on %s without another lookup",
    async (scope) => {
      dependencies.mockReturnValue(new Promise(() => {}));
      const { wrapper, service, store, days } = await open();
      await service();
      await wrapper.get('[data-test="o2-table-expand-2"]').trigger("click");
      await flushPromises();
      expect(dependencies).toHaveBeenCalledTimes(1);
      if (scope === "refresh") wrapper.getComponent(ORefreshButton).vm.$emit("click");
      if (scope === "period") await days(3);
      if (scope === "selection") await service("billing");
      if (scope === "org") store.state.selectedOrganization.identifier = "other";
      if (scope === "stream") stream.value = "production";
      if (scope === "result")
        queryClient.setQueryData(["compare", ...compare.mock.calls[0]], {
          ...result,
          rows: [result.rows[2]],
        });
      if (scope === "deactivate") {
        await wrapper.setProps({ active: false });
        await wrapper.setProps({ active: true });
      }
      await flushPromises();
      expect(wrapper.find('[data-test="regression-dependencies"]').exists()).toBe(false);
      expect(dependencies.mock.calls[0][4].aborted).toBe(true);
      expect(dependencies).toHaveBeenCalledTimes(1);
    },
  );

  it("does not reopen an old dependency when returning to the first page", async () => {
    compare.mockResolvedValue({
      ...result,
      rows: Array.from({ length: 51 }, (_, index) => ({
        ...result.rows[2],
        endpoint: `GET /${index}`,
      })),
    });
    const { wrapper, service } = await open();
    await service();
    await wrapper.get('[data-test="o2-table-expand-0"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="regression-dependencies"]').exists()).toBe(true);
    await wrapper.get('[data-test="o2-table-next-page-btn"]').trigger("click");
    await wrapper.get('[data-test="o2-table-prev-page-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="regression-dependencies"]').exists()).toBe(false);
    expect(dependencies).toHaveBeenCalledTimes(1);
  });
  it("combines a selection burst into one comparison and identifies equal endpoints by service", async () => {
    compare.mockResolvedValue({
      ...result,
      rows: [
        { ...result.rows[0], service: "ht-web-v2-alpha", endpoint: "GET /booking" },
        { ...result.rows[2], service: "ht-web-v2-beta", endpoint: "GET /booking" },
      ],
    });
    const { wrapper, choose } = await open();
    const [picker] = wrapper.findAllComponents(OSelect);
    expect(picker.props()).toMatchObject({ multiple: true, searchable: true, clearable: true });
    await choose(["ht-web-v2-alpha"]);
    await vi.advanceTimersByTimeAsync(160);
    await choose(["ht-web-v2-alpha", "ht-web-v2-beta"]);
    await vi.advanceTimersByTimeAsync(299);
    expect(compare).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(compare).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      ["ht-web-v2-alpha", "ht-web-v2-beta"],
      expect.anything(),
    );
    const table = wrapper.getComponent(OTable);
    const names = table.findAll('[data-test="performance-regression-row-service"]');
    expect(names.map((el) => el.text())).toEqual(["ht-web-v2-beta", "ht-web-v2-alpha"]);
    expect(table.text().match(/GET \/booking/g)).toHaveLength(2);
    const key = table.props("rowKey");
    expect(typeof key).toBe("function");
    if (typeof key === "function") {
      expect(key({ service: "a:b", endpoint: "c" })).not.toBe(
        key({ service: "a", endpoint: "b:c" }),
      );
    }
    await choose(["ht-web-v2-alpha"]);
    expect(wrapper.findComponent(OTable).exists()).toBe(false);
    await picker.get('button[aria-label="Clear selection"]').trigger("click");
    await vi.advanceTimersByTimeAsync(500);
    expect(compare).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="performance-regression-prompt"]').exists()).toBe(true);
  });

  it("adds and removes just the filtered matches while preserving earlier choices", async () => {
    list.mockResolvedValue({
      names: ["shop", "ht-web-v2-alpha", "ht-web-v2-beta", "ht-calendar"],
      limited: false,
    });
    const { wrapper, choose } = await open();
    const [picker] = wrapper.findAllComponents(OSelect);
    await choose(["shop", "ht-web-v2-alpha"]);
    await picker.get("button").trigger("click");
    await flushPromises();
    const input = document.querySelector<HTMLInputElement>(
      '[data-test="performance-regression-service-search"]',
    )!;
    input.value = " HT-web-V2- ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    const matches = () =>
      document.querySelector<HTMLButtonElement>('[data-test="performance-regression-matches"]')!;
    expect(matches().textContent).toContain("2");
    matches().click();
    await flushPromises();
    expect(picker.props("modelValue")).toEqual(["shop", "ht-web-v2-alpha", "ht-web-v2-beta"]);
    matches().click();
    await flushPromises();
    expect(picker.props("modelValue")).toEqual(["shop"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(compare).toHaveBeenCalledExactlyOnceWith("acme", "default", ["shop"], expect.anything());
  });

  it("can remove a retained service missing from the narrower period without clearing other choices", async () => {
    const { wrapper, choose, days } = await open();
    await days(7);
    await choose(["shop", "billing"]);
    await vi.advanceTimersByTimeAsync(300);
    list.mockResolvedValue({ names: ["shop"], limited: false });
    await days(1);
    const [picker] = wrapper.findAllComponents(OSelect);
    expect(picker.props("modelValue")).toEqual(["shop", "billing"]);
    expect(picker.props("options")).toContainEqual({ label: "billing", value: "billing" });
    await picker.get("button").trigger("click");
    await flushPromises();
    const input = document.querySelector<HTMLInputElement>(
      '[data-test="performance-regression-service-search"]',
    )!;
    input.value = "bill";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    document
      .querySelector<HTMLButtonElement>('[data-test="performance-regression-matches"]')!
      .click();
    await flushPromises();
    expect(picker.props("modelValue")).toEqual(["shop"]);
    expect(picker.props("options")).toEqual([{ label: "shop", value: "shop" }]);
    await vi.advanceTimersByTimeAsync(300);
    expect(compare).toHaveBeenLastCalledWith("acme", "default", ["shop"], expect.anything());
  });

  it("counts only discovered services when deciding whether to show the service limit", async () => {
    const { wrapper, choose, days } = await open();
    await choose(["billing"]);
    await vi.advanceTimersByTimeAsync(300);
    list.mockResolvedValue({
      names: Array.from({ length: 999 }, (_, i) => `svc-${i}`),
      limited: false,
    });
    await days(3);
    expect(wrapper.findAllComponents(OSelect)[0].props("options")).toHaveLength(1000);
    const notice =
      "Discovery is limited to 1000 services per query. Previously selected services stay available.";
    expect(wrapper.text()).not.toContain(notice);
    list.mockResolvedValue({
      names: Array.from({ length: 1000 }, (_, i) => `svc-${i}`),
      limited: true,
    });
    await days(7);
    const options = wrapper.findAllComponents(OSelect)[0].props("options");
    expect(options).toHaveLength(1001);
    expect(options).toContainEqual({ label: "billing", value: "billing" });
    expect(wrapper.text()).toContain(notice);
    list.mockResolvedValue({
      names: Array.from({ length: 1200 }, (_, i) => `svc-${i}`),
      limited: false,
    });
    await days("weekday");
    expect(wrapper.findAllComponents(OSelect)[0].props("options")).toHaveLength(1201);
    expect(wrapper.text()).not.toContain(notice);
  });

  it("cancels a queued comparison on an organization change and does not retain previous choices", async () => {
    const { wrapper, choose, store } = await open();
    await choose(["shop", "billing"]);
    await wrapper.findAllComponents(OSelect)[0].get("button").trigger("click");
    await flushPromises();
    const search = () =>
      document.querySelector<HTMLInputElement>(
        '[data-test="performance-regression-service-search"]',
      );
    const input = search()!;
    input.value = "bill";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    list.mockResolvedValue({ names: ["payments"], limited: false });
    store.state.selectedOrganization.identifier = "other";
    await vi.advanceTimersByTimeAsync(500);
    expect(compare).not.toHaveBeenCalled();
    const [picker] = wrapper.findAllComponents(OSelect);
    expect(picker.props("modelValue")).toEqual([]);
    expect(picker.props("options")).toEqual([{ label: "payments", value: "payments" }]);
    if (!search()) await picker.get("button").trigger("click");
    await flushPromises();
    expect(search()?.value).toBe("");
  });

  it("describes the combined service and endpoint limit when a multiselect result is truncated", async () => {
    compare.mockResolvedValue({ ...result, truncated: true });
    const { wrapper, choose } = await open();
    await choose(["shop", "billing"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.get('[data-test="performance-regression-limit"]').text()).toContain(
      "500 service and endpoint pairs",
    );
    expect(wrapper.findComponent(OTable).exists()).toBe(false);
  });

  it("defaults to today vs the same day last week, and can switch to yesterday and back", async () => {
    const { wrapper, days } = await open();
    expect(wrapper.findAllComponents(OSelect)).toHaveLength(2);
    const periods = wrapper.findAllComponents(OSelect)[1];
    expect(periods.props("modelValue")).toBe("weekday");
    expect(periods.props("options")).toEqual([
      { label: "Today vs same day last week", value: "weekday" },
      { label: "1 day", value: 1 },
      { label: "3 days", value: 3 },
      { label: "7 days", value: 7 },
    ]);
    expect(compare).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledWith(
      "acme",
      "default",
      expect.objectContaining({
        startUs: Date.UTC(2026, 11, 9) * 1000,
        previousEndUs: Date.UTC(2026, 11, 10) * 1000,
        splitUs: Date.UTC(2026, 11, 16) * 1000,
        endUs: now * 1000,
      }),
    );
    const range = () => wrapper.get('[data-test="performance-regression-ranges"]').text();
    for (const part of ["Dec 9, 2026", "Dec 16", "13:35", "UTC", "Today"])
      expect(range()).toContain(part);
    expect(range()).not.toContain("Dec 15");
    await days(1);
    expect(range()).toContain("Dec 15, 2026");
    await days("weekday");
    expect(range()).toContain("Dec 9, 2026");
    expect(wrapper.get('[data-test="performance-regression-prompt"]').exists()).toBe(true);
  });

  it("reports a missing weekday baseline without changing dates or hiding current rows", async () => {
    compare.mockResolvedValue({ ...result, rows: [result.rows[1]] });
    const { wrapper, service, days } = await open();
    await service();
    const notice = () => wrapper.find('[data-test="performance-regression-no-baseline"]');
    expect(notice().text()).toContain("1 day");
    expect(wrapper.text()).toContain("GET /new");
    expect(wrapper.get('[data-test="performance-regression-change"]').text()).toBe("—");
    expect(compare).toHaveBeenCalledTimes(1);
    await days(1);
    expect(notice().exists()).toBe(false);
    compare.mockResolvedValue(result);
    await vi.advanceTimersByTimeAsync(60000);
    await days("weekday");
    expect(notice().exists()).toBe(false);
  });

  it("reuses the displayed snapshot across quick batches and clear until manual refresh", async () => {
    const { wrapper, service, choose, days, store } = await open();
    const key = regressionSchemaKey("acme", "default");
    queryClient.setQueryData(key, {});
    await service();
    await choose(["shop", "billing"]);
    expect(wrapper.findAllComponents(OSelect)[0].props("options")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(300);
    await choose([]);
    await service("billing");
    expect(compare).toHaveBeenCalledTimes(3);
    expect(compare.mock.calls.map((call) => call[3].endUs)).toEqual(
      Array(3).fill((now + 300) * 1000),
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    const endpointKey = [...regressionEndpointsKey("acme", "default"), "prior"];
    queryClient.setQueryData(endpointKey, {});
    wrapper.getComponent(ORefreshButton).vm.$emit("click");
    await flushPromises();
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(endpointKey)?.isInvalidated).toBe(true);
    expect(compare.mock.calls.at(-1)?.[3].endUs).toBe((now + 900) * 1000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(compare).toHaveBeenCalledTimes(4);
    await days(1);
    store.state.timezone = "America/New_York";
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(4);
    expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls.at(-1)?.[3]);
  });

  it("reuses an exact service and period within one minute and advances after expiry", async () => {
    const { service, days, store } = await open();
    await service();
    const stamp = now + 300;
    vi.setSystemTime(stamp + 10000);
    await days(1);
    expect(compare.mock.calls.at(-1)?.[3].endUs).toBe(stamp * 1000);
    await days("weekday");
    expect(compare).toHaveBeenCalledTimes(2);
    await service("billing");
    await service();
    expect(compare).toHaveBeenCalledTimes(3);
    vi.setSystemTime(stamp + 60000);
    await days(1);
    expect(compare.mock.calls.at(-1)?.[3].endUs).toBe((stamp + 60000) * 1000);
    vi.setSystemTime(stamp + 63000);
    store.state.timezone = "America/New_York";
    await flushPromises();
    expect(compare.mock.calls.at(-1)?.[3]).toMatchObject({
      timezone: "America/New_York",
      endUs: (stamp + 63000) * 1000,
    });
  });

  it.each(["service", "period"])(
    "does not reuse a recent comparison over local midnight when editing %s",
    async (edit) => {
      const midnight = Date.UTC(2026, 11, 17, 5);
      vi.setSystemTime(midnight - 10000);
      const { store, service, days } = await open();
      store.state.timezone = "America/New_York";
      await service();
      vi.setSystemTime(midnight + 1000);
      if (edit === "period") await days(1);
      else await service("billing");
      expect(compare.mock.calls.at(-1)?.[3].splitUs).toBe(midnight * 1000);
      expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls.at(-1)?.[3]);
    },
  );

  it("keeps all service choices usable while refreshing the same period and replaces them on success", async () => {
    const { wrapper, service } = await open();
    const [picker] = wrapper.findAllComponents(OSelect);
    const options = picker.props("options");
    let finish!: (value: { names: string[]; limited: boolean }) => void;
    list.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    vi.setSystemTime(now + 60000);
    wrapper.getComponent(ORefreshButton).vm.$emit("click");
    await flushPromises();
    expect(picker.props("loading")).toBe(true);
    expect(picker.props("disabled")).toBe(false);
    expect(picker.props("options")).toEqual(options);
    await service("billing");
    expect(compare).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      ["billing"],
      expect.anything(),
    );
    expect(picker.props("options")).toEqual(options);
    expect(list).toHaveBeenCalledTimes(2);
    finish({ names: ["payments"], limited: false });
    await flushPromises();
    expect(picker.props("options")).toEqual([
      { label: "payments", value: "payments" },
      { label: "billing", value: "billing" },
    ]);
  });

  it.each(["org", "stream", "period", "timezone", "midnight"])(
    "clears retained refresh choices on a %s change",
    async (change) => {
      const { wrapper, store, days } = await open();
      list.mockReturnValue(new Promise(() => {}));
      const refresh = () => wrapper.getComponent(ORefreshButton).vm.$emit("click");
      vi.setSystemTime(now + 60000);
      refresh();
      await flushPromises();
      expect(wrapper.findAllComponents(OSelect)[0].props("options")).toHaveLength(2);
      if (change === "org") store.state.selectedOrganization.identifier = "other";
      if (change === "stream") stream.value = "production";
      if (change === "period") await days(1);
      if (change === "timezone") store.state.timezone = "America/New_York";
      if (change === "midnight") {
        vi.setSystemTime(Date.UTC(2026, 11, 17, 1));
        refresh();
      }
      await flushPromises();
      expect(wrapper.findAllComponents(OSelect)[0].props("options")).toEqual([]);
    },
  );

  it("shows a successful selected comparison even if service discovery is slow or fails", async () => {
    const { wrapper, service, days } = await open();
    await service();
    list.mockReturnValueOnce(new Promise(() => {}));
    await days(1);
    expect(wrapper.text()).toContain("GET /slower");
    expect(wrapper.getComponent(ORefreshButton).props("lastRunAt")).toBe(now + 300);
    list.mockRejectedValueOnce(new Error("offline"));
    await days(3);
    expect(wrapper.text()).toContain("Could not load services");
    expect(wrapper.text()).toContain("GET /slower");
  });

  it("waits for delayed stream selection before discovering only the resolved stream", async () => {
    stream.value = "";
    searchObj.loadingStream = true;
    searchObj.data.stream.streamLists = [];
    const { wrapper } = await open();
    expect(list).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="performance-regression-loading"]').exists()).toBe(true);
    expect(wrapper.getComponent(ORefreshButton).props("disabled")).toBe(true);
    stream.value = "production";
    searchObj.data.stream.streamLists = [{ value: "production" }];
    await flushPromises();
    expect(list).not.toHaveBeenCalled();
    searchObj.loadingStream = false;
    await flushPromises();
    expect(list).toHaveBeenCalledExactlyOnceWith("acme", "production", expect.anything());
    expect(wrapper.find('[data-test="performance-regression-prompt"]').exists()).toBe(true);
  });

  it.each(["", "default"])(
    "retries failed stream loading without discovering stale selection %j",
    async (value) => {
      stream.value = value;
      if (!value) searchObj.data.stream.streamLists = [];
      const { wrapper, service } = await open(true);
      expect(list).not.toHaveBeenCalled();
      expect(wrapper.find('[data-test="performance-regression-no-stream"]').exists()).toBe(false);
      const error = wrapper.get('[data-test="performance-regression-stream-error"]');
      expect(error.text()).toContain("Error while loading streams");
      expect(wrapper.getComponent(ORefreshButton).props("disabled")).toBe(false);
      if (value)
        await wrapper.get('button[data-test="performance-regression-refresh"]').trigger("click");
      else await error.get("button").trigger("click");
      expect(wrapper.getComponent(PerformanceRegression).emitted("retry-streams")).toHaveLength(1);
      searchObj.loadingStream = true;
      await wrapper.setProps({ failed: false });
      expect(wrapper.find('[data-test="performance-regression-loading"]').exists()).toBe(true);
      expect(list).not.toHaveBeenCalled();
      searchObj.data.stream.streamLists = [{ value: "production" }];
      stream.value = "production";
      searchObj.loadingStream = false;
      await flushPromises();
      expect(list).toHaveBeenCalledExactlyOnceWith("acme", "production", expect.anything());
      await service();
      expect(compare).toHaveBeenCalledExactlyOnceWith(
        "acme",
        "production",
        ["shop"],
        expect.anything(),
      );
      expect(wrapper.text()).toContain("GET /slower");
    },
  );

  it.each(["", "stale"])(
    "sends no queries for an empty accessible stream list with selection %j",
    async (value) => {
      stream.value = value;
      searchObj.data.stream.streamLists = [];
      const { wrapper } = await open();
      expect(list).not.toHaveBeenCalled();
      expect(compare).not.toHaveBeenCalled();
      expect(wrapper.find('[data-test="performance-regression-no-stream"]').exists()).toBe(true);
      expect(wrapper.getComponent(ORefreshButton).props("disabled")).toBe(true);
    },
  );

  it("samples one fresh clock for service selection across midnight and on an idle switch", async () => {
    const midnight = Date.UTC(2026, 11, 17);
    vi.setSystemTime(midnight - 60000);
    const { service, wrapper } = await open();
    vi.setSystemTime(midnight + 60000);
    await service();
    expect(compare).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      ["shop"],
      expect.objectContaining({ splitUs: midnight * 1000, endUs: (midnight + 60300) * 1000 }),
    );
    expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls[0][3]);
    expect(wrapper.get('[data-test="performance-regression-ranges"]').text()).toContain("00:01");
    vi.setSystemTime(midnight + 1800000);
    await service("billing");
    expect(list).toHaveBeenCalledTimes(2);
    expect(compare).toHaveBeenLastCalledWith(
      "acme",
      "default",
      ["billing"],
      expect.objectContaining({ endUs: (midnight + 1800300) * 1000 }),
    );
  });

  it("pauses a pending batch while inactive and resumes it once with the current clock", async () => {
    const { wrapper, choose } = await open();
    await choose(["shop", "billing"]);
    await vi.advanceTimersByTimeAsync(100);
    await wrapper.setProps({ active: false });
    await vi.advanceTimersByTimeAsync(500);
    expect(compare).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.UTC(2026, 11, 17, 1));
    await wrapper.setProps({ active: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(compare).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      ["shop", "billing"],
      expect.objectContaining({ splitUs: Date.UTC(2026, 11, 17) * 1000 }),
    );
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls[0][3]);
  });

  it("defers timezone changes while inactive and discards a pending selection if its scope changes", async () => {
    const { wrapper, service, choose, store } = await open();
    await service();
    list.mockClear();
    compare.mockClear();
    await wrapper.setProps({ active: false });
    store.state.timezone = "America/New_York";
    await flushPromises();
    expect(list).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(compare).toHaveBeenCalledExactlyOnceWith(
      "acme",
      "default",
      ["shop"],
      expect.objectContaining({ timezone: "America/New_York" }),
    );
    await choose(["shop", "billing"]);
    await wrapper.setProps({ active: false });
    stream.value = "production";
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ active: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(list).toHaveBeenLastCalledWith("acme", "production", expect.anything());
    expect(compare).toHaveBeenCalledTimes(1);
    expect(wrapper.findAllComponents(OSelect)[0].props("modelValue")).toEqual([]);
  });

  it("keeps the original age of a subset and refreshes an expired snapshot on same-day reactivation", async () => {
    const { wrapper, choose, service } = await open();
    await choose(["shop", "billing"]);
    await vi.advanceTimersByTimeAsync(300);
    const acquiredAt = now + 300;
    vi.setSystemTime(acquiredAt + 54700);
    compare.mockResolvedValueOnce({ ...result, acquiredAt });
    await service("shop");
    expect(compare.mock.calls.at(-1)?.[3].endUs).toBe(acquiredAt * 1000);
    expect.soft(wrapper.getComponent(ORefreshButton).props("lastRunAt")).toBe(acquiredAt);
    await wrapper.setProps({ active: false });
    vi.setSystemTime(acquiredAt + 59000);
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(compare).toHaveBeenCalledTimes(2);
    await wrapper.setProps({ active: false });
    const returnedAt = acquiredAt + 65000;
    vi.setSystemTime(returnedAt);
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(compare).toHaveBeenCalledTimes(3);
    expect(compare).toHaveBeenLastCalledWith(
      "acme",
      "default",
      ["shop"],
      expect.objectContaining({ endUs: returnedAt * 1000 }),
    );
    expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls.at(-1)?.[3]);
    expect(wrapper.get('[data-test="performance-regression-ranges"]').text()).toContain("13:36");
  });

  it("refreshes the discovery cutoff alongside a pending selection at the one-minute boundary", async () => {
    const { wrapper, service, choose } = await open();
    await service();
    await choose(["shop", "billing"]);
    await wrapper.setProps({ active: false });
    const stamp = now + 60300;
    vi.setSystemTime(stamp);
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(compare).toHaveBeenCalledTimes(2);
    expect(compare.mock.calls.at(-1)?.[3].endUs).toBe(stamp * 1000);
    expect(list.mock.calls.at(-1)?.[2]).toEqual(compare.mock.calls.at(-1)?.[3]);
  });

  it("moves a kept comparison to the new calendar day on reactivation", async () => {
    const { wrapper, service, store } = await open();
    store.state.timezone = "America/New_York";
    await flushPromises();
    await service();
    await wrapper.setProps({ active: false });
    vi.setSystemTime(Date.UTC(2026, 11, 17, 5, 1));
    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(compare).toHaveBeenLastCalledWith(
      "acme",
      "default",
      ["shop"],
      expect.objectContaining({
        splitUs: Date.UTC(2026, 11, 17, 5) * 1000,
        endUs: Date.UTC(2026, 11, 17, 5, 1) * 1000,
      }),
    );
    expect(wrapper.get('[data-test="performance-regression-ranges"]').text()).toContain("Dec 17");
  });

  it("shows paired metrics, signed changes and missing samples, sorted by largest increase", async () => {
    const { wrapper, service } = await open();
    await service();
    expect(compare).toHaveBeenCalledWith("acme", "default", ["shop"], expect.anything());
    const table = wrapper.getComponent(OTable);
    expect(table.props("columns").every((column) => column.sortable)).toBe(true);
    const text = table.text();
    expect(text.indexOf("GET /slower")).toBeLessThan(text.indexOf("GET /faster"));
    expect(text.indexOf("GET /faster")).toBeLessThan(text.indexOf("GET /new"));
    for (const value of [
      "+50%",
      "-33.3%",
      "300.00ms",
      "200.00ms",
      "19.2%",
      "0.0003",
      "56",
      "26",
      "—",
    ])
      expect(text).toContain(value);
    expect(table.find(".text-status-negative").text()).toContain("+50%");
    expect(table.find(".text-status-positive").text()).toContain("-33.3%");
  });

  it("dates refresh from the active successful read in milliseconds and clears it on a pending scope", async () => {
    const { wrapper, service, store } = await open();
    const refresh = () => wrapper.getComponent(ORefreshButton);
    expect(refresh().props("lastRunAt")).toBe(now);
    vi.setSystemTime(now + 10000);
    await service();
    expect(refresh().props("lastRunAt")).toBe(now + 10300);
    vi.setSystemTime(now + 60000);
    refresh().vm.$emit("click");
    await flushPromises();
    expect(refresh().props("lastRunAt")).toBe(now + 60000);
    compare.mockReturnValueOnce(new Promise(() => {}));
    await service("billing");
    expect(refresh().props("lastRunAt")).toBeNull();
    list.mockReturnValueOnce(new Promise(() => {}));
    store.state.selectedOrganization.identifier = "other";
    await flushPromises();
    expect(refresh().props("lastRunAt")).toBeNull();
  });

  it("updates periods and refreshes both reads from a single clock", async () => {
    const { wrapper, service, days, store } = await open();
    await service();
    for (const day of [1, 3, 7] as const) {
      await days(day);
      expect(compare.mock.calls.at(-1)?.[3]).toMatchObject({
        startUs: Date.UTC(2026, 11, 17 - day * 2) * 1000,
        splitUs: Date.UTC(2026, 11, 17 - day) * 1000,
      });
    }
    vi.setSystemTime(now + 61000);
    wrapper.getComponent(ORefreshButton).vm.$emit("click");
    await flushPromises();
    expect(list.mock.calls.at(-1)?.[2].endUs).toBe((now + 61000) * 1000);
    expect(compare.mock.calls.at(-1)?.[3]).toEqual(list.mock.calls.at(-1)?.[2]);
    store.state.timezone = "America/New_York";
    await flushPromises();
    expect(wrapper.text()).toContain("08:36");
    expect(compare.mock.calls.at(-1)?.[3].timezone).toBe("America/New_York");
  });

  it("drops previous results while the next service loads and clears selection on stream or org change", async () => {
    const { wrapper, service, store } = await open();
    await service();
    expect(wrapper.text()).toContain("GET /slower");
    compare.mockReturnValueOnce(new Promise(() => {}));
    await service("billing");
    expect(wrapper.text()).not.toContain("GET /slower");
    expect(wrapper.find('[data-test="performance-regression-loading"]').exists()).toBe(true);
    stream.value = "production";
    await flushPromises();
    expect(compare).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="performance-regression-prompt"]').exists()).toBe(true);
    await service();
    store.state.selectedOrganization.identifier = "other";
    await flushPromises();
    expect(compare).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).not.toContain("GET /slower");
    expect(list).toHaveBeenLastCalledWith("other", "production", expect.anything());
  });

  it.each([
    ["unsupported", { unsupported: true }],
    ["limit", { truncated: true }],
    ["empty", { rows: [] }],
  ])("distinguishes %s results and hides the table", async (state, overrides) => {
    compare.mockResolvedValue({ ...result, ...overrides });
    const { wrapper, service } = await open();
    await service();
    expect(wrapper.find('[data-test="performance-regression-' + state + '"]').exists()).toBe(true);
    expect(wrapper.findComponent(OTable).exists()).toBe(false);
    expect(wrapper.find('[data-test="performance-regression-no-baseline"]').exists()).toBe(false);
  });

  it("retries discovery and comparison failures even when the clock did not advance", async () => {
    list.mockRejectedValueOnce(new Error("offline"));
    const { wrapper, service } = await open();
    const retry = async () => {
      expect(wrapper.find('[data-test="performance-regression-error"]').exists()).toBe(true);
      wrapper.getComponent(ORefreshButton).vm.$emit("click");
      await flushPromises();
    };
    await retry();
    compare.mockRejectedValueOnce(new Error("incomplete"));
    await service();
    await retry();
    expect(wrapper.text()).toContain("GET /slower");
  });

  it("distinguishes no services and invalid timezone from a successful empty comparison", async () => {
    list.mockResolvedValue({ names: [], limited: false });
    const { wrapper, store } = await open();
    expect(wrapper.find('[data-test="performance-regression-no-services"]').exists()).toBe(true);
    store.state.timezone = "invalid/zone";
    await flushPromises();
    expect(wrapper.find('[data-test="performance-regression-timezone-error"]').exists()).toBe(true);
    expect(compare).not.toHaveBeenCalled();
  });
});
