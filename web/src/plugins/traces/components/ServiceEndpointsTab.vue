<!-- Copyright 2026 OpenObserve Inc.

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
-->

<template>
  <div class="flex flex-col" data-test="service-endpoints-tab">
    <div class="px-page-edge py-2">
      <OSearchInput
        v-model="search"
        clearable
        size="sm"
        :placeholder="t('traces.serviceGraphNodeSidePanel.searchEndpoints')"
        data-test="service-endpoints-tab-search"
      />
    </div>
    <div class="svc-panel-table overflow-hidden" data-test="service-endpoints-tab-table">
      <OTable
        :columns="columns"
        :data="visibleRows"
        sorting="client"
        sort-by="totalTime"
        sort-order="desc"
        :loading="loading"
        :loading-reset-key="nodeKey"
        :default-columns="false"
        :row-height="38"
        :show-global-filter="false"
        :fill-height="false"
        pagination="none"
        @row-click="(row: EndpointRow) => openTraces(row)"
      >
        <template #cell-totalTime="{ row }">
          <ServiceCatalogBarCell
            :value="row.totalTime"
            :max="maxes.totalTime"
            :label="raw(formatTotalTime(row.totalTime))"
            align="right"
            inline
          />
        </template>
        <template #cell-errors="{ row }">
          <span :class="row.errors > 0 ? 'text-status-negative font-semibold' : ''">{{
            row.errors
          }}</span>
        </template>
        <template #cell-errorRate="{ row }">
          <span :class="row.errors > 0 ? 'text-status-negative font-semibold' : ''">{{
            formatErrorRate(row.errorRate)
          }}</span>
        </template>
        <template v-for="p in PERCENTILES" :key="p" #[`cell-${p}`]="{ row }">
          <ServiceCatalogBarCell
            :value="row[p]"
            :max="maxes[p]"
            :label="raw(formatSpanLatency(row[p]))"
            :variant="p === 'p99' ? 'warning' : undefined"
            align="right"
            inline
          />
        </template>
        <template #cell-hover-actions="{ row, column, active }">
          <OButton
            v-if="active"
            variant="ghost"
            size="icon"
            data-test="service-endpoints-tab-view-traces-btn"
            @click.stop="openTraces(row, column.id)"
          >
            <OIcon name="search" size="xs" />
            <OTooltip :content="t('traces.serviceGraphNodeSidePanel.viewInTraces')" />
          </OButton>
        </template>
        <template #empty>
          <div
            class="text-text-secondary flex flex-col items-center justify-center py-16 text-center text-sm"
            data-test="service-endpoints-tab-empty"
          >
            {{ t("traces.serviceGraphNodeSidePanel.noEndpointsFound") }}
          </div>
        </template>
      </OTable>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { useStore } from "vuex";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OButton from "@/lib/core/Button/OButton.vue";
import OIcon from "@/lib/core/Icon/OIcon.vue";
import OTooltip from "@/lib/overlay/Tooltip/OTooltip.vue";
import OSearchInput from "@/lib/forms/SearchInput/OSearchInput.vue";
import useStreams from "@/composables/useStreams";
import { serviceEndpointsQuery } from "@/services/traces_endpoints.queries";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import ServiceCatalogBarCell from "./ServiceCatalogBarCell.vue";
import {
  buildServiceEndpointsSql,
  formatErrorRate,
  formatRequestCount,
  formatSpanLatency,
  formatTotalTime,
  type EndpointRow,
} from "../serviceEndpoints";

const props = defineProps<{
  stream: string;
  /** SQL predicate selecting the service's spans, built by the panel. */
  serviceFilter: string;
  startTime: number;
  endTime: number;
  nodeKey?: string;
}>();

const emit = defineEmits<{
  "view-traces": [
    params: {
      endpoint: string;
      fromDatadog: boolean;
      errorsOnly: boolean;
      minDurationMicros?: number;
    },
  ];
}>();

const PERCENTILES = ["p99", "p95", "p75"] as const;

const { t } = useI18nTyped();
const store = useStore();
const { getStream } = useStreams(t);

const search = ref("");
const fields = ref<Set<string> | null>(null);

watch(
  () => props.stream,
  async (stream) => {
    fields.value = null;
    try {
      const res = await getStream(stream, "traces", true);
      fields.value = new Set((res?.schema ?? []).map((f: { name: string }) => f.name));
    } catch {
      fields.value = new Set();
    }
  },
  { immediate: true },
);

const sql = computed(() =>
  fields.value ? buildServiceEndpointsSql(props.stream, props.serviceFilter, fields.value) : null,
);

const query = useQuery(
  computed(() => ({
    ...serviceEndpointsQuery(
      store.state.selectedOrganization.identifier,
      sql.value ?? "",
      props.startTime,
      props.endTime,
    ),
    enabled: !!sql.value,
  })),
);

const loading = computed(() => fields.value === null || (!!sql.value && query.isPending.value));
const rows = computed<EndpointRow[]>(() => (sql.value ? (query.data.value ?? []) : []));

const visibleRows = computed(() => {
  const needle = search.value.trim().toLowerCase();
  return needle ? rows.value.filter((r) => r.endpoint.toLowerCase().includes(needle)) : rows.value;
});

const maxes = computed(() => {
  const max = (key: "totalTime" | (typeof PERCENTILES)[number]) =>
    visibleRows.value.reduce((m, r) => Math.max(m, r[key]), 0) || 1;
  return { totalTime: max("totalTime"), p99: max("p99"), p95: max("p95"), p75: max("p75") };
});

const columns = computed<OTableColumnDef<EndpointRow>[]>(() => [
  {
    id: "endpoint",
    accessorKey: "endpoint",
    header: t("traces.serviceGraphNodeSidePanel.endpoint"),
    size: 240,
    sortable: true,
  },
  {
    id: "requests",
    accessorKey: "requests",
    header: t("traces.serviceGraphNodeSidePanel.requests"),
    size: 110,
    sortable: true,
    meta: { align: "right", format: (value: number) => formatRequestCount(value) },
  },
  metricColumn("totalTime", t("traces.serviceGraphNodeSidePanel.totalTime"), 130),
  metricColumn("p95", t("traces.serviceGraphNodeSidePanel.p95"), 118),
  metricColumn("errors", t("traces.serviceGraphNodeSidePanel.errors"), 90),
  metricColumn("errorRate", t("traces.serviceGraphNodeSidePanel.errorRate"), 100),
  metricColumn("p99", t("traces.serviceGraphNodeSidePanel.p99"), 118),
  metricColumn("p75", t("traces.serviceGraphNodeSidePanel.p75"), 118),
]);

function metricColumn(
  id: keyof EndpointRow,
  header: I18nText,
  size: number,
): OTableColumnDef<EndpointRow> {
  return { id, accessorKey: id, header, size, sortable: true, meta: { align: "right" } };
}

function openTraces(row: EndpointRow, columnId?: string) {
  const isLatency = columnId === "p99" || columnId === "p95" || columnId === "p75";
  emit("view-traces", {
    endpoint: row.endpoint,
    fromDatadog: row.fromDatadog,
    errorsOnly: columnId === "errors" || columnId === "errorRate",
    minDurationMicros: isLatency ? row[columnId] : undefined,
  });
}
</script>
