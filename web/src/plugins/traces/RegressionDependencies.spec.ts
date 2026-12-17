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
import { createMemoryHistory, createRouter } from "vue-router";
import i18n, { loadLocaleMessages } from "@/locales";
import {
  regressionWindows,
  type RegressionRow,
  type RegressionWindows,
} from "@/services/performance_regression.queries";
import RegressionDependencies from "./RegressionDependencies.vue";

const request = vi.hoisted(() => vi.fn());
const endpointTrace = vi.hoisted(() => vi.fn());
vi.mock("@/services/performance_dependencies.queries", () => ({
  DEPENDENCY_LIMIT: 100,
  endpointTraceQuery: (
    org: string,
    stream: string,
    row: RegressionRow,
    range: RegressionWindows,
  ) => ({
    queryKey: ["endpointTrace", org, stream, row, range],
    enabled: false,
    retry: false,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      endpointTrace(org, stream, row, range, signal),
  }),
  dependencyQuery: (
    org: string,
    stream: string,
    row: RegressionRow,
    range: RegressionWindows | null,
    enabled = true,
  ) => ({
    queryKey: ["dependencies", org, stream, row, range],
    enabled: enabled && !!range,
    retry: false,
    queryFn: request,
  }),
}));

const windows = regressionWindows("weekday", "UTC", Date.UTC(2026, 11, 16, 13, 35))!;
const metrics = { requests: 42, p95: 430000, errorRate: 2, rps: 1 };
const row = {
  service: "orders",
  endpoint: "POST /checkout",
  current: metrics,
  previous: metrics,
  p95Change: 0,
};
const current = { calls: 13, p95: 304000, errorRate: 1.75, slowTraces: 3, otherTraces: 8 };
const previous = { ...current, p95: 152000 };
const trace = {
  id: "1234567890abcdef1234567890abcdef",
  startUs: windows.splitUs,
  endUs: windows.endUs,
};
const dep = { name: "billing-db", system: "PostgreSQL", current, previous, p95Change: 100, trace };
const result = { rows: [dep], unsupported: false, truncated: false };

enableAutoUnmount(afterEach);
beforeEach(() => {
  request.mockReset().mockResolvedValue(result);
  endpointTrace.mockReset().mockResolvedValue(trace);
});

async function open() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/trace", name: "traceDetails", component: { template: "<div />" } }],
  });
  const wrapper = mount(RegressionDependencies, {
    props: { org: "org-one", stream: "data/trace", row, windows },
    global: { plugins: [i18n, router] },
  });
  await flushPromises();
  return { wrapper, router };
}

describe("Regression dependencies", () => {
  const action = '[data-test="regression-dependencies-endpoint-trace"]';
  it.each(["current", "previous"])(
    "only opens a %s endpoint trace on explicit request from the empty state",
    async (period) => {
      request.mockResolvedValue({ ...result, rows: [] });
      const sample =
        period === "previous"
          ? { ...trace, startUs: windows.startUs, endUs: windows.previousEndUs }
          : trace;
      endpointTrace.mockResolvedValue(sample);
      const { wrapper, router } = await open();
      if (period === "previous") {
        await wrapper.setProps({
          row: {
            ...row,
            current: { requests: 0, p95: null, errorRate: null, rps: null },
            p95Change: null,
          },
        });
        await flushPromises();
      }
      expect(endpointTrace).not.toHaveBeenCalled();
      const empty = wrapper.get('[data-test="regression-dependencies-empty"]');
      expect(empty.text()).toContain("CLIENT");
      expect(empty.text()).toContain("SERVER");
      expect(wrapper.get(action).text()).toBe(
        period === "previous" ? "Slowest trace · previous" : "View slowest trace",
      );
      await wrapper.get(action).trigger("click");
      await flushPromises();
      expect(endpointTrace).toHaveBeenCalledExactlyOnceWith(
        "org-one",
        "data/trace",
        wrapper.props("row"),
        windows,
        expect.any(AbortSignal),
      );
      expect(router.currentRoute.value.name).toBe("traceDetails");
      expect(router.currentRoute.value.query).toEqual({
        org_identifier: "org-one",
        stream: "data/trace",
        trace_id: sample.id,
        from: String(sample.startUs),
        to: String(sample.endUs),
      });
    },
  );

  it("distinguishes no endpoint trace from an error and allows an explicit retry", async () => {
    request.mockResolvedValue({ ...result, rows: [] });
    endpointTrace.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(null);
    const { wrapper, router } = await open();
    await wrapper.get(action).trigger("click");
    await flushPromises();
    expect(endpointTrace).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[role="alert"]').text()).toContain("Could not load");
    await wrapper.get(action).trigger("click");
    await flushPromises();
    expect(endpointTrace).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("No endpoint trace");
    expect(router.currentRoute.value.name).not.toBe("traceDetails");
  });

  it.each(["unmount", "switch"])(
    "prevents duplicate requests and stale navigation after %s",
    async (change) => {
      request.mockResolvedValue({ ...result, rows: [] });
      let finish!: (value: typeof trace) => void;
      endpointTrace.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const { wrapper, router } = await open();
      const push = vi.spyOn(router, "push");
      await wrapper.get(action).trigger("click");
      expect(wrapper.get(action).attributes("aria-busy")).toBe("true");
      await wrapper.get(action).trigger("click");
      expect(endpointTrace).toHaveBeenCalledTimes(1);
      if (change === "unmount") wrapper.unmount();
      else await wrapper.setProps({ stream: "other" });
      expect(endpointTrace.mock.calls[0][4].aborted).toBe(true);
      finish(trace);
      await flushPromises();
      expect(push).not.toHaveBeenCalled();
    },
  );

  it("shows correlated client spans, distinct counts, signed changes and a correctly scoped example trace", async () => {
    const { wrapper, router } = await open();
    const text = wrapper.text();
    for (const part of [
      "Dependencies",
      "orders",
      "POST /checkout",
      "430.00ms",
      "billing-db",
      "PostgreSQL",
      "304.00ms",
      "152.00ms",
      "+100%",
      "1.75%",
      "CLIENT",
      "SERVER",
    ])
      expect(text).toContain(part);
    const cells = wrapper
      .get('[data-test="o2-table-row-0"]')
      .findAll("td")
      .map((cell) => cell.text());
    expect(cells).toEqual(expect.arrayContaining(["13", "3", "8"]));
    const url = wrapper.get('[data-test="regression-dependencies-trace"]').attributes("href");
    const route = router.resolve(url);
    expect(route.name).toBe("traceDetails");
    expect(route.query).toEqual({
      stream: "data/trace",
      org_identifier: "org-one",
      trace_id: trace.id,
      from: String(trace.startUs),
      to: String(trace.endUs),
    });
  });

  it("labels both p95 periods and sorts the underlying latency instead of the formatted text", async () => {
    request.mockResolvedValue({
      ...result,
      rows: [
        { ...dep, p95Change: 311.54 },
        { ...dep, name: "payments", current: { ...current, p95: 9_000 }, p95Change: 35.91 },
        { ...dep, name: "inventory", current: { ...current, p95: 1_300_000 }, p95Change: 0.01292 },
      ],
    });
    const { wrapper } = await open();
    expect(wrapper.get('[data-test="o2-table-th-sublabel-current"]').text()).toBe("Current");
    expect(wrapper.get('[data-test="o2-table-th-sublabel-previous"]').text()).toBe("Previous");
    expect(wrapper.get('[data-test="o2-table-th-sublabel-slow"]').text()).toBe("Current");
    for (const change of ["+312%", "+35.9%", "+0.013%"]) expect(wrapper.text()).toContain(change);
    const trigger = wrapper
      .get('[data-test="o2-table-th-sublabel-current"]')
      .element.closest("button")!;
    trigger.click();
    await flushPromises();
    const rows = wrapper.findAll("tbody tr").map((el) => el.text());
    expect(rows[1]).toContain("billing-db");
  });

  it("uses dashes for previous-only metrics and opens the previous trace window", async () => {
    request.mockResolvedValue({
      ...result,
      rows: [
        {
          ...dep,
          current: null,
          p95Change: null,
          trace: { ...trace, startUs: windows.startUs, endUs: windows.previousEndUs },
        },
      ],
    });
    const { wrapper, router } = await open();
    const cells = wrapper
      .get('[data-test="o2-table-row-0"]')
      .findAll("td")
      .map((cell) => cell.text());
    expect(cells).toContain("152.00ms");
    expect(cells.filter((value) => value === "—")).toHaveLength(6);
    expect(wrapper.get('[data-test="regression-dependencies-trace"]').text()).toContain("Previous");
    const route = router.resolve(
      wrapper.get('[data-test="regression-dependencies-trace"]').attributes("href"),
    );
    expect(route.query).toMatchObject({
      from: String(windows.startUs),
      to: String(windows.previousEndUs),
    });
  });

  it("avoids fabricated links and labels when the example and protocol are missing", async () => {
    request.mockResolvedValue({
      ...result,
      rows: [{ ...dep, system: "", trace: null, previous: null, p95Change: null }],
    });
    const { wrapper } = await open();
    expect(wrapper.text()).toContain("billing-db");
    expect(wrapper.find('[data-test="regression-dependencies-trace"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("null");
  });

  it.each([
    ["empty", { rows: [] }],
    ["unsupported", { unsupported: true, rows: [] }],
    ["limit", { truncated: true, rows: [] }],
  ])("shows the inline %s state", async (state, overrides) => {
    request.mockResolvedValue({ ...result, ...overrides });
    const { wrapper } = await open();
    expect(wrapper.find('[data-test="regression-dependencies-' + state + '"]').exists()).toBe(true);
    expect(wrapper.find("table").exists()).toBe(false);
    expect(wrapper.find(action).exists()).toBe(state === "empty");
    expect(endpointTrace).not.toHaveBeenCalled();
  });

  it("shows an inline loader, a retryable failure and then recovers", async () => {
    let fail!: (reason: Error) => void;
    request.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const { wrapper } = await open();
    expect(wrapper.find('[data-test="regression-dependencies-loading"]').exists()).toBe(true);
    fail(new Error("network"));
    await flushPromises();
    const error = wrapper.get('[data-test="regression-dependencies-error"]');
    expect(request).toHaveBeenCalledTimes(1);
    await error.get("button").trigger("click");
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("billing-db");
  });

  it("provides Russian labels for dependency details and the trace link", async () => {
    await loadLocaleMessages("ru");
    expect(i18n.global.getLocaleMessage("ru")).toMatchObject({
      traces: {
        performanceRegression: {
          dependencies: {
            title: "Зависимости",
            calls: "Спаны",
            other: "Прочие трейсы",
            viewTrace: "К трейсу",
            openEndpointTrace: "Самый медленный трейс",
            openPreviousTrace: "Самый медленный трейс · ранее",
          },
        },
      },
    });
  });
});
