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
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import i18n from "@/locales";
import OSelect from "@/lib/forms/Select/OSelect.vue";
import PurchaseMonitorTab from "./PurchaseMonitorTab.vue";

const search = vi.hoisted(() => vi.fn());
vi.mock("@/services/search", () => ({ default: { search } }));
const minute = 60_000_000;
const now = Date.now() * 1000;
const hit = {
  order_id: "123",
  _timestamp: now - 20 * minute,
  purchase_status_to: "created",
  purchase_status_applied: "true",
  purchase_status_source: "create",
  trace_id: "abcdef01".repeat(4),
};
const completed = { ...hit, _timestamp: now - minute, purchase_status_to: "completed" };
const rejected = {
  ...hit,
  _timestamp: now - minute + 2_000_000,
  purchase_status_to: "fail",
  purchase_status_source: "webhook",
  purchase_status_applied: "false",
  purchase_status_reason: "guard_held",
  trace_id: "invalid",
};
const hits = [rejected, completed, hit, { ...hit, order_id: "456" }];
const EmptyPage = { template: "<div />" };
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: "/", component: EmptyPage },
    { path: "/trace", name: "traceDetails", component: EmptyPage },
  ],
});
let wrapper: VueWrapper;
async function show() {
  wrapper = mount(PurchaseMonitorTab, {
    props: { orgId: "shop" },
    global: { plugins: [i18n, router] },
  });
  await flushPromises();
}
const selector = (id: string) => `[data-test="purchase-monitor-${id}"]`;
const get = (id: string) => wrapper.get(selector(id));
const row = (index: number) => wrapper.get(`[data-test="o2-table-row-${index}"]`);
const choose = async (id: string, value: string | number) => {
  const select = wrapper
    .findAllComponents(OSelect)
    .find((s) => s.attributes("data-test") === `purchase-monitor-${id}`);
  select!.vm.$emit("update:modelValue", value);
  await flushPromises();
};

afterEach(() => {
  wrapper.unmount();
  search.mockReset();
});

describe("Purchase monitor", () => {
  it("searches only on submit, rejects invalid input, clears the ID, and applies the selected window", async () => {
    search.mockResolvedValue({ data: { hits: [] } });
    await show();
    const query = search.mock.calls[0][0].query.query;
    expect(query.end_time - query.start_time).toBe(60 * minute);
    expect(wrapper.find(selector("empty")).exists()).toBe(true);
    const input = get("search-field");
    await input.setValue("-1");
    await get("submit").trigger("click");
    expect(wrapper.find(selector("invalid")).exists()).toBe(true);
    await input.setValue("123");
    expect(search).toHaveBeenCalledOnce();
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(search.mock.calls[1][0].query.query.sql).toContain("= '123'");
    expect(wrapper.find(selector("no-matches")).exists()).toBe(true);
    await get("search-clear").trigger("click");
    await flushPromises();
    expect(search.mock.calls[2][0].query.query.sql).not.toContain("= '123'");
    for (const minutes of [15, 360, 1440]) {
      await choose("range", minutes);
      const q = search.mock.calls.at(-1)![0].query.query;
      expect(q.end_time - q.start_time).toBe(minutes * minute);
    }
  });

  it("filters by any source and category without changing totals or hiding earlier events", async () => {
    search.mockResolvedValue({ data: { hits } });
    await show();
    expect(row(0).text()).toContain("123");
    expect(row(1).text()).toContain("456");
    await get("rejected").trigger("click");
    expect(get("table").text()).not.toContain("456");
    await choose("source", "create");
    expect(row(0).text()).toContain("123");
    await choose("source", "webhook");
    await get("idle").trigger("click");
    expect(wrapper.find(selector("no-matches")).exists()).toBe(true);
    expect(get("all").text()).toContain("2");
    expect(get("failed").text()).toContain("0");
    await get("completed").trigger("click");
    await row(0).trigger("click");
    const timeline = get("timeline");
    expect(timeline.text()).toMatch(/create.*completed.*webhook/i);
    expect(timeline.text()).toContain("guard_held");
    expect(timeline.text()).toContain("+2s");
    expect(timeline.text()).toContain("Not applied");
    expect(timeline.text()).not.toContain(hit.trace_id);
    expect(timeline.findAll(selector("trace"))).toHaveLength(2);
    const { start_time, end_time } = search.mock.calls[0][0].query.query;
    const link = router.resolve(get("trace").attributes("href")!);
    expect(link.name).toBe("traceDetails");
    expect(link.query).toEqual({
      org_identifier: "shop",
      stream: "default",
      trace_id: hit.trace_id,
      from: String(start_time),
      to: String(end_time),
    });
    expect(search).toHaveBeenCalledOnce();
  });

  it("keeps a missing source filter visible and allows resetting it after refresh", async () => {
    search
      .mockResolvedValueOnce({ data: { hits } })
      .mockResolvedValueOnce({ data: { hits: [hit] } });
    await show();
    await choose("source", "webhook");
    await get("refresh").trigger("click");
    await flushPromises();
    expect(get("source").text()).toContain("webhook");
    await get("no-matches").get("button").trigger("click");
    expect(row(0).text()).toContain("123");
  });

  it("bounds the visible orders and events and expands only one order at a time", async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...hit, order_id: String(1000 + i) }));
    search.mockResolvedValue({ data: { hits: [...Array(100).fill(completed), ...many] } });
    await show();
    expect(wrapper.findAll('[data-test^="o2-table-row-"]').length).toBeLessThan(101);
    const second = row(1);
    await row(0).trigger("click");
    expect(get("timeline").findAll('[data-test^="o2-table-row-"]').length).toBeLessThan(100);
    await second.trigger("click");
    expect(wrapper.findAll(selector("timeline"))).toHaveLength(1);
    expect(get("timeline").text()).not.toMatch(/completed/i);
    expect(search).toHaveBeenCalledOnce();
  });

  it("drops previous results during refresh, ignores cancelled requests and aborts on unmount", async () => {
    search.mockResolvedValueOnce({ data: { hits } });
    await show();
    let finish!: (value: unknown) => void;
    search.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await get("refresh").trigger("click");
    expect(wrapper.find(selector("loading")).exists()).toBe(true);
    expect(wrapper.find(selector("table")).exists()).toBe(false);
    const old = finish;
    await choose("range", 15);
    expect(search.mock.calls[1][0].signal.aborted).toBe(true);
    old({ data: { hits } });
    await flushPromises();
    expect(wrapper.find(selector("loading")).exists()).toBe(true);
    wrapper.unmount();
    expect(search.mock.calls[2][0].signal.aborted).toBe(true);
  });

  it.each([
    ["forbidden", () => Promise.reject({ response: { status: 403 } })],
    ["overflow", () => Promise.resolve({ data: { hits: Array(20001).fill(hit) } })],
    ["error", () => Promise.reject(new Error("sensitive"))],
  ] as const)("shows %s without partial counts, recovers on retry", async (state, response) => {
    search.mockImplementationOnce(response).mockResolvedValue({ data: { hits: [] } });
    await show();
    expect(wrapper.find(selector(state)).exists()).toBe(true);
    expect(wrapper.find(selector("all")).exists()).toBe(false);
    expect(wrapper.text()).not.toContain("sensitive");
    if (state !== "error") return;
    await get("error").get("button").trigger("click");
    await flushPromises();
    expect(wrapper.find(selector("empty")).exists()).toBe(true);
  });
});
