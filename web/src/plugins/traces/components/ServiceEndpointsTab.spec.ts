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

import { describe, expect, it, beforeEach, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import store from "@/test/unit/helpers/store";
import { withQueryClient } from "@/test/unit/helpers/queryClient";
import ServiceEndpointsTab from "./ServiceEndpointsTab.vue";
import searchService from "@/services/search";

const { getStreamMock } = vi.hoisted(() => ({ getStreamMock: vi.fn() }));

vi.mock("@/services/search", async (importOriginal) => {
  const { overlayServiceMock } = await import("@/test/unit/helpers/mockService");
  return overlayServiceMock(await importOriginal(), { default: { search: vi.fn() } });
});

vi.mock("@/services/stream", () => ({
  default: { schema: async () => ({ data: await getStreamMock() }) },
}));

const required = ["span_kind", "service_name", "operation_name", "span_status", "duration"].map(
  (name) => ({ name }),
);
const hits = [
  {
    endpoint: "MixerAPI.ValidateTicket",
    requests: 955,
    total_time: 213e6,
    errors: 0,
    p95: 985e3,
    p75: 500e3,
    p99: 1e6,
  },
  {
    endpoint: "GET PageEventDetails",
    requests: 52300,
    total_time: 60_120e6,
    errors: 523,
    p95: 2.78e6,
    p75: 1e6,
    p99: 3e6,
  },
];

// OTable renders its rows and empty state after its own layout pass
const settle = async () => {
  await flushPromises();
  await new Promise((r) => setTimeout(r, 50));
  await flushPromises();
};

function mountTab() {
  return mount(ServiceEndpointsTab, {
    props: {
      stream: "default",
      serviceFilter: "service_name = 'ht-mixer'",
      startTime: 1,
      endTime: 2,
    },
    global: { plugins: [store, withQueryClient()] },
  });
}

describe("ServiceEndpointsTab", () => {
  beforeEach(() => {
    getStreamMock.mockResolvedValue({
      schema: [...required, { name: "datadog_resource" }],
    });
    vi.mocked(searchService.search).mockReset();
    vi.mocked(searchService.search).mockResolvedValue({ data: { hits } } as any);
  });

  it("asks for the service's server spans grouped by endpoint", async () => {
    mountTab();
    await flushPromises();
    const sql = vi.mocked(searchService.search).mock.calls[0][0].query.query.sql;
    expect(sql).toContain("service_name = 'ht-mixer' AND span_kind = '2'");
    expect(sql).toContain("coalesce(datadog_resource, operation_name) AS endpoint");
  });

  it("lists the busiest endpoint by total time first", async () => {
    const wrapper = mountTab();
    await settle();
    const text = wrapper.find('[data-test="service-endpoints-tab-table"]').text();
    expect(text.indexOf("GET PageEventDetails")).toBeLessThan(
      text.indexOf("MixerAPI.ValidateTicket"),
    );
    expect(text).toContain("16h 42m");
    expect(text).toContain("1.0%");
  });

  it("filters endpoints by the search text", async () => {
    const wrapper = mountTab();
    await flushPromises();
    await wrapper.find('[data-test="service-endpoints-tab-search"] input').setValue("validate");
    await new Promise((r) => setTimeout(r, 400));
    await flushPromises();
    const text = wrapper.find('[data-test="service-endpoints-tab-table"]').text();
    expect(text).toContain("MixerAPI.ValidateTicket");
    expect(text).not.toContain("GET PageEventDetails");
  });

  it("keeps server span scope and mixed instrument identity on slow traces", async () => {
    const wrapper = mountTab();
    await flushPromises();
    (wrapper.vm as any).$.setupState.openTraces(
      { endpoint: "GET PageEventDetails", p95: 7 },
      "p95",
    );
    expect(wrapper.emitted("view-traces")?.[0][0]).toEqual({
      serverEndpoint: { name: "GET PageEventDetails", hasDatadogResource: true },
      errorsOnly: false,
      minDurationMicros: 7,
    });
  });

  it("carries the same server and error predicates into endpoint error searches", async () => {
    getStreamMock.mockResolvedValue({
      schema: [...required, { name: "http_status_code" }, { name: "unrelated" }],
    });
    const wrapper = mountTab();
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      $: { setupState: { openTraces: (row: (typeof hits)[number], column: string) => void } };
    };
    vm.$.setupState.openTraces(hits[1], "errorRate");
    expect(wrapper.emitted("view-traces")?.[0][0]).toMatchObject({
      errorsOnly: true,
      serverEndpoint: { name: "GET PageEventDetails", hasDatadogResource: false },
      errorCondition: "(span_status = 'ERROR' OR try_cast(http_status_code AS INT) >= 500)",
    });
  });
  it.each([
    { is_partial: true },
    { function_error: ["timeout"] },
    { new_start_time: 0 },
    { new_end_time: 1 },
  ])(
    "reports an incomplete service response %j instead of showing the service as empty",
    async (metadata) => {
      vi.mocked(searchService.search, { partial: true }).mockResolvedValueOnce({
        data: { ...metadata, hits },
      });
      const wrapper = mountTab();
      await flushPromises();
      expect(wrapper.find('[data-test="service-endpoints-tab-error"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="service-endpoints-tab-empty"]').exists()).toBe(false);
    },
  );

  it("does not query a stream without span kinds", async () => {
    getStreamMock.mockResolvedValue({ schema: [{ name: "operation_name" }] });
    const wrapper = mountTab();
    await settle();
    expect(searchService.search).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="service-endpoints-tab-unsupported"]').exists()).toBe(true);
  });
});
