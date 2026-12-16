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

import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import i18n from "@/locales";
import CuratorBalanceMatrix from "./CuratorBalanceMatrix.vue";
import { buildMatrix } from "./curatorBalance";

describe("CuratorBalanceMatrix", () => {
  it("shows each client row's calls and share per curator pod, and the per-pod totals", () => {
    const matrix = buildMatrix([
      {
        client_svc: "ht-discovery-api",
        client_pod: "dk4mm",
        server_pod: "ht-curator-0",
        calls: 64,
      },
      {
        client_svc: "ht-discovery-api",
        client_pod: "dk4mm",
        server_pod: "ht-curator-1",
        calls: 36,
      },
      { client_svc: "ht-admin", client_pod: "a1", server_pod: "ht-curator-1", calls: 100 },
    ]);
    const wrapper = mount(CuratorBalanceMatrix, {
      props: { matrix },
      global: { plugins: [i18n] },
    });
    const row = wrapper.find('[data-test="curator-balance-matrix-row-dk4mm"]');
    expect(row.text()).toContain("ht-discovery-api");
    expect(row.text()).toContain("64%");
    expect(row.text()).toContain("36%");
    const totals = wrapper.find('[data-test="curator-balance-matrix-totals"]').text();
    expect(totals).toContain("64 · 32%");
    expect(totals).toContain("136 · 68%");
  });
});
