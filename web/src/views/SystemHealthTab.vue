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
  <div
    ref="container"
    class="relative flex min-h-0 flex-1 flex-col gap-3 pt-2.5"
    data-test="system-health"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="text-text-secondary text-sm" data-test="system-health-range">
        {{ t("home.health.scope") }}
        <template v-if="data"> · {{ formatToReadable(data.range.endTime) }}</template>
      </span>
      <ORefreshButton
        layout="inline"
        variant="outline"
        :loading="isFetching"
        data-test="system-health-refresh"
        @click="refresh"
      />
    </div>
    <OSkeleton
      v-if="isPending"
      variant="button"
      class="h-52 w-full"
      data-test="system-health-loading"
    />
    <OEmptyState
      v-else-if="isError"
      variant="error"
      :title="t('home.health.failed')"
      :action-label="t('common.retry')"
      data-test="system-health-error"
      @action="refresh"
    />
    <OEmptyState
      v-else-if="!rows.length"
      :title="t('home.health.empty')"
      data-test="system-health-empty"
    />
    <template v-else>
      <p
        v-if="data?.truncated"
        data-test="system-health-limit"
        class="text-status-warning-text text-xs"
      >
        {{ t("home.health.truncated") }}
      </p>
      <OStatStrip :items="stats" compact data-test="system-health-stats" />
      <OTable
        class="min-h-0 flex-1"
        :columns="columns"
        :data="rows"
        row-key="service_name"
        sorting="client"
        sort-by="error_count"
        sort-order="desc"
        :default-columns="false"
        :show-global-filter="false"
        pagination="client"
        :page-size="25"
        data-test="system-health-services"
        @row-click="select"
      >
        <template #cell-service_name="{ row }">
          <OButton
            variant="ghost-primary"
            size="sm"
            :data-test="`system-health-open-${row.service_name}`"
            @click.stop="select(row)"
          >
            <span class="truncate">{{ row.service_name }}</span>
          </OButton>
        </template>
        <template #cell-error_count="{ row }">
          <span
            :class="row.error_count ? 'text-status-negative font-semibold' : 'text-text-muted'"
            >{{ row.error_count.toLocaleString() }}</span
          >
        </template>
        <template #cell-rate="{ row }">
          <ServiceCatalogBarCell
            :value="row.rate"
            :max="1"
            :label="raw(formatErrorRate(row.rate))"
            variant="danger"
            align="right"
            inline
          />
        </template>
        <template #cell-p95_latency_ns="{ row }">
          <ServiceCatalogBarCell
            :value="row.p95_latency_ns"
            :max="maxP95"
            :label="raw(formatSpanLatency(row.p95_latency_ns))"
            align="right"
            inline
          />
        </template>
      </OTable>
    </template>
    <ServiceGraphNodeSidePanel
      v-if="selection"
      :selected-node="{ id: selection.row.service_name, name: selection.row.service_name }"
      :summary="selection.row"
      :graph-data="emptyGraph"
      :time-range="selection.range"
      visible
      stream-filter="default"
      :container-el="container"
      @close="selection = null"
      @view-traces="viewTraces"
    />
  </div>
</template>
<script setup lang="ts">
import { computed, defineAsyncComponent, onDeactivated, ref, watch } from "vue";
import { useStore } from "vuex";
import { useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { raw, useI18nTyped } from "@/types/i18n";
import { formatToReadable } from "@/utils/date";
import OButton from "@/lib/core/Button/OButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import OStatStrip from "@/lib/data/StatStrip/OStatStrip.vue";
import type { StatItem } from "@/lib/data/StatStrip/OStatStrip.types";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import ServiceCatalogBarCell from "@/plugins/traces/components/ServiceCatalogBarCell.vue";
import { formatErrorRate, formatSpanLatency } from "@/plugins/traces/serviceEndpoints";
import { buildViewTracesFilter, type ViewTracesPayload } from "@/plugins/traces/viewTracesHandoff";
import { systemHealthQuery, type ServiceHit } from "@/services/system_health.queries";

const ServiceGraphNodeSidePanel = defineAsyncComponent(
  () => import("@/plugins/traces/ServiceGraphNodeSidePanel.vue"),
);
const { t } = useI18nTyped();
const store = useStore();
const router = useRouter();
const org = computed<string>(() => store.state.selectedOrganization?.identifier ?? "");
const container = ref<HTMLElement | null>(null);
const emptyGraph = { nodes: [], edges: [] };
const selection = ref<{ row: ServiceHit; range: { startTime: number; endTime: number } } | null>(
  null,
);
const { data, isFetching, isPending, isError, refetch } = useQuery(
  computed(() => systemHealthQuery(org.value)),
);
const rows = computed(() => data.value?.rows ?? []);
const maxP95 = computed(() => Math.max(1, ...rows.value.map((row) => row.p95_latency_ns)));
const stats = computed<StatItem[]>(() => {
  const requests = rows.value.reduce((sum, row) => sum + row.total_requests, 0);
  const errors = rows.value.reduce((sum, row) => sum + row.error_count, 0);
  return [
    { key: "services", label: t("traces.servicesCatalog.types.service"), value: rows.value.length },
    {
      key: "requests",
      label: t("traces.servicesCatalog.columns.requests"),
      value: requests.toLocaleString(),
    },
    {
      key: "errors",
      label: t("traces.servicesCatalog.columns.errors"),
      value: errors.toLocaleString(),
      tone: errors ? "error" : "neutral",
    },
    {
      key: "affected",
      label: t("home.health.affected"),
      value: rows.value.filter((row) => row.error_count > 0).length,
    },
  ];
});
const columns = computed<OTableColumnDef<ServiceHit & { rate: number }>[]>(() => [
  {
    id: "service_name",
    accessorKey: "service_name",
    header: t("traces.servicesCatalog.columns.serviceName"),
    sortable: true,
    size: 260,
    minSize: 165,
    meta: { flex: true },
  },
  {
    id: "total_requests",
    accessorKey: "total_requests",
    header: t("traces.servicesCatalog.columns.requests"),
    sortable: true,
    size: 120,
    meta: { align: "right", format: (n: number) => n.toLocaleString() },
  },
  {
    id: "error_count",
    accessorKey: "error_count",
    header: t("traces.servicesCatalog.columns.errors"),
    sortable: true,
    size: 110,
    meta: { align: "right" },
  },
  {
    id: "rate",
    accessorKey: "rate",
    header: t("traces.servicesCatalog.columns.errorRate"),
    sortable: true,
    size: 160,
    meta: { align: "right" },
  },
  {
    id: "p95_latency_ns",
    accessorKey: "p95_latency_ns",
    header: t("traces.serviceGraphNodeSidePanel.p95"),
    sortable: true,
    size: 175,
    meta: { align: "right" },
  },
]);
function select(row: ServiceHit) {
  if (data.value) selection.value = { row, range: data.value.range };
}
function refresh() {
  selection.value = null;
  if (org.value) void refetch();
}
watch(org, () => {
  selection.value = null;
});
onDeactivated(() => {
  selection.value = null;
});
function viewTraces(payload: ViewTracesPayload) {
  if (!selection.value) return;
  const { startTime, endTime } = selection.value.range;
  selection.value = null;
  void router.push({
    name: "traces",
    query: {
      org_identifier: org.value,
      stream: "default",
      tab: payload.mode ?? "spans",
      from: String(startTime),
      to: String(endTime),
      filter: buildViewTracesFilter(payload),
    },
  });
}
</script>
