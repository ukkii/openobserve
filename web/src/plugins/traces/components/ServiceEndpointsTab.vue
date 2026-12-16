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
    <OEmptyState
      v-if="failed"
      size="block"
      preset="load-error"
      data-test="service-endpoints-tab-error"
      @action="retry"
    />
    <OEmptyState
      v-else-if="schema.isSuccess.value && !sql"
      size="block"
      :title="t('traces.problemEndpoints.unsupported')"
      :action-label="t('common.retry')"
      data-test="service-endpoints-tab-unsupported"
      @action="retry"
    />
    <div v-else class="svc-panel-table overflow-hidden" data-test="service-endpoints-tab-table">
      <OTable
        :columns="columns"
        :data="visibleRows"
        sorting="client"
        sort-by="totalTime"
        sort-order="desc"
        :loading="loading"
        :loading-reset-key="`${org}:${nodeKey}:${stream}:${startTime}:${endTime}`"
        :default-columns="false"
        :row-height="38"
        :show-global-filter="false"
        :fill-height="false"
        pagination="none"
        @row-click="(row: EndpointRow) => openTraces(row)"
      >
        <template v-if="truncated" #subheader>
          <div
            class="text-text-secondary px-page-edge py-1 text-xs"
            data-test="service-endpoints-tab-limit"
          >
            {{ t("traces.problemEndpoints.truncated", { limit: ENDPOINTS_LIMIT }) }}
          </div>
        </template>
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
import { computed, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { useOrgId } from "@/composables/query/useOrgId";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OButton from "@/lib/core/Button/OButton.vue";
import OIcon from "@/lib/core/Icon/OIcon.vue";
import OTooltip from "@/lib/overlay/Tooltip/OTooltip.vue";
import OSearchInput from "@/lib/forms/SearchInput/OSearchInput.vue";

import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import { serviceEndpointsQuery, endpointSchemaQuery } from "@/services/traces_endpoints.queries";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import ServiceCatalogBarCell from "./ServiceCatalogBarCell.vue";
import {
  buildServiceEndpointsSql,
  ENDPOINTS_LIMIT,
  failedSpanCondition,
  formatErrorRate,
  formatRequestCount,
  formatSpanLatency,
  formatTotalTime,
  type EndpointRow,
  type EndpointDrilldown,
} from "../serviceEndpoints";

const props = defineProps<{
  stream: string;
  /** SQL predicate selecting the service's spans, built by the panel. */
  serviceFilter: string;
  startTime: number;
  endTime: number;
  nodeKey?: string;
}>();

const emit = defineEmits<{ "view-traces": [params: EndpointDrilldown] }>();

const PERCENTILES = ["p99", "p95", "p75"] as const;

const { t } = useI18nTyped();
const org = useOrgId();

const search = ref("");
const schema = useQuery(computed(() => endpointSchemaQuery(org.value, props.stream)));
const fields = schema.data;
const sql = computed(() =>
  fields.value ? buildServiceEndpointsSql(props.stream, props.serviceFilter, fields.value) : null,
);

const query = useQuery(
  computed(() => ({
    ...serviceEndpointsQuery(org.value, sql.value ?? "", props.startTime, props.endTime),
    enabled: !!sql.value && !schema.isError.value,
  })),
);

const loading = computed(() => schema.isPending.value || query.isPending.value);
const failed = computed(() => schema.isError.value || (!!sql.value && query.isError.value));
const truncated = computed(() => (query.data.value?.length ?? 0) > ENDPOINTS_LIMIT);
const rows = computed(() =>
  sql.value && !failed.value ? (query.data.value ?? []).slice(0, ENDPOINTS_LIMIT) : [],
);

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

function retry() {
  if (schema.isError.value || !sql.value) void schema.refetch();
  else void query.refetch();
}

function openTraces(row: EndpointRow, columnId?: string) {
  const isLatency = columnId === "p99" || columnId === "p95" || columnId === "p75";
  const errorsOnly = columnId === "errors" || columnId === "errorRate";
  emit("view-traces", {
    serverEndpoint: {
      name: row.endpoint,
      hasDatadogResource: !!fields.value?.has("datadog_resource"),
    },
    errorsOnly,
    errorCondition: errorsOnly && fields.value ? failedSpanCondition(fields.value) : undefined,
    minDurationMicros: isLatency ? row[columnId] : undefined,
  });
}
</script>
