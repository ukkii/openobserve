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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, enableAutoUnmount } from "@vue/test-utils";
import { createStore } from "vuex";
import { withQueryClient } from "@/test/unit/helpers/queryClient";
import i18n from "@/locales";
import { buildViewTracesFilter, type ViewTracesPayload } from "./viewTracesHandoff";
import ProblemEndpoints from "./ProblemEndpoints.vue";

const { schema, search, alert, datetime } = vi.hoisted(() => ({
  schema: vi.fn(),
  search: vi.fn(),
  alert: vi.fn(),
  datetime: {
    type: "absolute",
    relativeTimePeriod: "15m",
    startTime: 105000000,
    endTime: 135000000,
  },
}));
vi.mock("@/composables/useTraces", () => ({
  default: () => ({
    searchObj: { data: { stream: { selectedStream: { value: "default" } }, datetime } },
  }),
}));
vi.mock("@/services/stream", () => ({ default: { schema } }));
vi.mock("@/services/search", () => ({ default: { search } }));
vi.mock("@/composables/alerts/useAlertCreation", () => ({
  useAlertCreation: () => ({ openAlertCreation: alert }),
}));

const fields = [
  "span_kind",
  "service_name",
  "operation_name",
  "span_status",
  "duration",
  "http_response_status_code",
  "datadog_resource",
];
const response = (names: string[]) => ({ data: { schema: names.map((name) => ({ name })) } });
const row = { service: "checkout", endpoint: "/reserve", errors: 5, requests: 26, p95: 3429012 };
const setup = () => {
  const store = createStore({ state: { selectedOrganization: { identifier: "a" } } });
  const wrapper = mount(ProblemEndpoints, {
    global: {
      plugins: [i18n, store, withQueryClient()],
      stubs: {
        OTable: {
          name: "OTable",
          props: ["data", "loading"],
          template:
            '<div><slot name="subheader"/><slot v-if="!loading && !data.length" name="empty"/><slot v-if="data.length" name="cell-actions" :row="data[0]"/></div>',
        },
        ODropdown: { template: "<div><slot/></div>" },
        ODropdownItem: { template: "<button @click=\"$emit('select')\"><slot/></button>" },
      },
    },
  });
  return { wrapper, store };
};
enableAutoUnmount(afterEach);
beforeEach(() => {
  datetime.type = "absolute";
  schema.mockReset().mockResolvedValue(response(fields));
  search.mockReset().mockResolvedValue({ data: { hits: [row] } });
  alert.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("Problem endpoints", () => {
  it("uses the same server scope and mixed endpoint identity for failed, slow and alert queries", async () => {
    const { wrapper } = setup();
    await flushPromises();
    expect(search.mock.calls[0][0].query.query).toMatchObject({
      start_time: 105000000,
      end_time: 135000000,
    });
    const scope = "span_kind = '2' AND coalesce(datadog_resource, operation_name) = '/reserve'";
    for (const action of ["failed", "slow"]) {
      await wrapper.get('[data-test="problem-endpoints-view-' + action + '"]').trigger("click");
    }
    const [failed, slow] = wrapper.emitted<[ViewTracesPayload]>("view-traces")!;
    expect(failed[0].timeRange).toEqual({ startTime: 105000000, endTime: 135000000 });
    expect(buildViewTracesFilter(failed[0])).toContain(
      scope + " AND (span_status = 'ERROR' OR try_cast(http_response_status_code AS INT) >= 500)",
    );
    expect(buildViewTracesFilter(slow[0])).toContain(scope + " AND duration >= 3429012");
    await wrapper.get('[data-test="problem-endpoints-alert-errors"]').trigger("click");
    expect(alert.mock.calls[0][0].sql).toContain(scope);
  });

  it("samples a rolling 15m once until refresh", async () => {
    datetime.type = "relative";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(3_045_000);
    const { wrapper } = setup();
    await flushPromises();
    expect(search.mock.calls[0][0].query.query).toMatchObject({
      start_time: 2145000000,
      end_time: 3045000000,
    });
    vi.setSystemTime(3_065_000);
    await wrapper.get('[data-test="problem-endpoints-view-failed"]').trigger("click");
    expect(wrapper.emitted<[ViewTracesPayload]>("view-traces")?.[0][0].timeRange?.endTime).toBe(
      3045000000,
    );
    await wrapper.get('[data-test="problem-endpoints-refresh"]').trigger("click");
    await flushPromises();
    expect(search.mock.calls[1][0].query.query.end_time).toBe(3065000000);
  });

  it("retries schema failures before showing a successful empty result", async () => {
    schema.mockRejectedValueOnce(new Error("network"));
    search.mockResolvedValue({ data: { hits: [] } });
    const { wrapper } = setup();
    await flushPromises();
    expect(wrapper.find('[data-test="problem-endpoints-error"]').exists()).toBe(true);
    expect(search).not.toHaveBeenCalled();
    await wrapper.get('[data-test="problem-endpoints-refresh"]').trigger("click");
    await flushPromises();
    expect(schema).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="problem-endpoints-empty"]').exists()).toBe(true);
  });

  it("isolates pending schema reads by org and reports missing mandatory fields", async () => {
    let complete!: (v: ReturnType<typeof response>) => void;
    schema
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      )
      .mockResolvedValueOnce(response(fields.filter((f) => f !== "duration")));
    const { wrapper, store } = setup();
    await flushPromises();
    store.state.selectedOrganization.identifier = "b";
    await flushPromises();
    complete(response(fields));
    await flushPromises();
    expect(schema).toHaveBeenCalledWith("b", "default", "traces");
    expect(wrapper.find('[data-test="problem-endpoints-unsupported"]').exists()).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it.each([
    { hits: [], is_partial: true },
    { hits: [row], function_error: ["timeout"] },
    { hits: [row], new_start_time: 0 },
    { hits: [row], new_end_time: 3 },
    {},
    { hits: [{ errors: 1 }] },
  ])("blocks incomplete searches and alert creation", async (data) => {
    search.mockResolvedValue({ data });
    const { wrapper } = setup();
    await flushPromises();
    expect(wrapper.find('[data-test="problem-endpoints-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="problem-endpoints-alert-errors"]').exists()).toBe(false);
  });

  it("warns when local filtering only covers the first 500 rows", async () => {
    search.mockResolvedValue({
      data: { hits: Array.from({ length: 501 }, (_, n) => ({ ...row, endpoint: String(n) })) },
    });
    const { wrapper } = setup();
    await flushPromises();
    expect(search.mock.calls[0][0].query.query.size).toBe(501);
    expect(wrapper.get('[data-test="problem-endpoints-limit"]').text()).toContain("500");
    expect(wrapper.getComponent({ name: "OTable" }).props("data")).toHaveLength(500);
  });
});
