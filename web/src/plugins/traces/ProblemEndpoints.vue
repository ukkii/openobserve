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
    class="bg-card-glass-bg flex h-full flex-col overflow-hidden px-2.5"
    data-test="problem-endpoints"
  >
    <div class="flex flex-wrap items-center gap-2 py-2.5">
      <OSearchInput
        v-model="search"
        clearable
        size="sm"
        class="min-w-0 flex-1 max-md:min-w-40"
        :placeholder="t('traces.problemEndpoints.searchPlaceholder')"
        data-test="problem-endpoints-search"
      />
      <span class="text-text-secondary text-xs">{{ t("traces.problemEndpoints.slowFrom") }}</span>
      <OToggleGroup
        :model-value="slowId"
        mobile-dropdown
        data-test="problem-endpoints-slow"
        @update:model-value="(v: unknown) => (slowId = String(v))"
      >
        <OToggleGroupItem
          v-for="option in SLOW_OPTIONS"
          :key="option.id"
          :value="option.id"
          size="sm"
          :data-test="`problem-endpoints-slow-${option.id}`"
        >
          {{ raw(formatSpanLatency(option.us)) }}
        </OToggleGroupItem>
      </OToggleGroup>
      <ORefreshButton
        layout="inline"
        variant="outline"
        :loading="schema.isFetching.value || query.isFetching.value"
        data-test="problem-endpoints-refresh"
        @click="refresh"
      />
    </div>

    <OEmptyState
      v-if="failed"
      variant="error"
      :title="t('traces.problemEndpoints.loadFailed')"
      :action-label="t('common.retry')"
      data-test="problem-endpoints-error"
      @action="refresh"
    />
    <OEmptyState
      v-else-if="schema.isSuccess.value && !sql"
      :title="t('traces.problemEndpoints.unsupported')"
      :action-label="t('common.retry')"
      data-test="problem-endpoints-unsupported"
      @action="refresh"
    />
    <div
      v-else
      class="card-container bg-surface-base border-border-default rounded-surface min-h-0 flex-1 overflow-hidden border"
      data-test="problem-endpoints-table"
    >
      <OTable
        :loading-reset-key="queryKey"
        :columns="columns"
        :data="visibleRows"
        :frame="false"
        sorting="client"
        sort-by="errors"
        sort-order="desc"
        :loading="loading"
        :default-columns="false"
        :show-global-filter="false"
        pagination="none"
        @row-click="
          (row: ProblemEndpointRow) => openTraces(row, row.errors > 0 ? 'errors' : 'slow')
        "
      >
        <template v-if="truncated" #subheader>
          <div
            class="text-text-secondary px-page-edge py-1 text-xs"
            data-test="problem-endpoints-limit"
          >
            {{ t("traces.problemEndpoints.truncated", { limit: ENDPOINTS_LIMIT }) }}
          </div>
        </template>
        <template #cell-errors="{ row }">
          <span
            :class="row.errors > 0 ? 'text-status-negative font-semibold' : 'text-text-muted'"
            >{{ row.errors }}</span
          >
        </template>
        <template #cell-errorRate="{ row }">
          <span
            :class="row.errors > 0 ? 'text-status-negative font-semibold' : 'text-text-muted'"
            >{{ raw(formatErrorRate(row.errorRate)) }}</span
          >
        </template>
        <template #cell-p95="{ row }">
          <span :class="row.p95 >= slowUs ? 'text-status-warning font-semibold' : ''">{{
            raw(formatSpanLatency(row.p95))
          }}</span>
        </template>
        <template #cell-actions="{ row }">
          <ODropdown>
            <template #trigger>
              <OButton
                variant="ghost"
                size="icon-sm"
                icon-left="more-vert"
                :aria-label="t('traces.problemEndpoints.actions')"
                :data-test="`problem-endpoints-actions-${row.service}-${row.endpoint}`"
                @click.stop
              />
            </template>
            <ODropdownItem
              :disabled="row.errors === 0"
              data-test="problem-endpoints-view-failed"
              @select="openTraces(row, 'errors')"
            >
              <template #icon-left><OIcon name="error-outline" size="sm" /></template>
              {{ t("traces.problemEndpoints.viewFailed") }}
            </ODropdownItem>
            <ODropdownItem
              data-test="problem-endpoints-view-slow"
              @select="openTraces(row, 'slow')"
            >
              <template #icon-left><OIcon name="timer" size="sm" /></template>
              {{ t("traces.problemEndpoints.viewSlow") }}
            </ODropdownItem>
            <ODropdownItem
              data-test="problem-endpoints-alert-errors"
              @select="createAlert(row, 'errors')"
            >
              <template #icon-left><OIcon name="shield-alert-outline" size="sm" /></template>
              {{ t("traces.problemEndpoints.alertOnErrors") }}
            </ODropdownItem>
            <ODropdownItem
              data-test="problem-endpoints-alert-latency"
              @select="createAlert(row, 'latency')"
            >
              <template #icon-left><OIcon name="shield-alert-outline" size="sm" /></template>
              {{ t("traces.problemEndpoints.alertOnLatency") }}
            </ODropdownItem>
          </ODropdown>
        </template>
        <template #empty>
          <OEmptyState
            :title="
              search.trim()
                ? t('traces.problemEndpoints.noMatches')
                : t('traces.problemEndpoints.allClear')
            "
            :filtered="!!search.trim()"
            data-test="problem-endpoints-empty"
            @action="search = ''"
          />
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
import OSearchInput from "@/lib/forms/SearchInput/OSearchInput.vue";
import OToggleGroup from "@/lib/core/ToggleGroup/OToggleGroup.vue";
import OToggleGroupItem from "@/lib/core/ToggleGroup/OToggleGroupItem.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import ODropdown from "@/lib/overlay/Dropdown/ODropdown.vue";
import ODropdownItem from "@/lib/overlay/Dropdown/ODropdownItem.vue";

import useTraces from "@/composables/useTraces";
import { useAlertCreation } from "@/composables/alerts/useAlertCreation";
import { problemEndpointsQuery, endpointSchemaQuery } from "@/services/traces_endpoints.queries";
import { getEffectiveTimeRange } from "@/utils/date";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import {
  buildPrefillFromTraceEndpoint,
  type TraceEndpointAlertKind,
} from "@/utils/alerts/prefill/fromTraceEndpoint";
import {
  buildProblemEndpointsSql,
  failedSpanCondition,
  formatErrorRate,
  formatRequestCount,
  formatSpanLatency,
  ENDPOINTS_LIMIT,
  type ProblemEndpointRow,
} from "./serviceEndpoints";
import type { ViewTracesPayload } from "./viewTracesHandoff";

const emit = defineEmits<{ "view-traces": [payload: ViewTracesPayload] }>();

const SLOW_OPTIONS = [
  { id: "500ms", us: 500_000 },
  { id: "1s", us: 1_000_000 },
  { id: "2s", us: 2_000_000 },
  { id: "5s", us: 5_000_000 },
] as const;

const { t } = useI18nTyped();
const org = useOrgId();
const { searchObj } = useTraces();

const { openAlertCreation } = useAlertCreation();

const search = ref("");
const slowId = ref<string>("1s");
const slowUs = computed(() => SLOW_OPTIONS.find((o) => o.id === slowId.value)?.us ?? 1_000_000);
const stream = computed(() => searchObj.data.stream.selectedStream?.value || "default");
const schema = useQuery(computed(() => endpointSchemaQuery(org.value, stream.value)));
const fields = schema.data;
const refreshTick = ref(0);
const timeRange = computed(() => {
  void refreshTick.value;
  return getEffectiveTimeRange(searchObj.data.datetime);
});

const sql = computed(() =>
  fields.value ? buildProblemEndpointsSql(stream.value, fields.value, slowUs.value) : null,
);

const query = useQuery(
  computed(() => ({
    ...problemEndpointsQuery(
      org.value,
      sql.value ?? "",
      timeRange.value.startTime,
      timeRange.value.endTime,
    ),
    enabled: !!sql.value && !schema.isError.value,
  })),
);

const queryKey = computed(() =>
  [org.value, sql.value, timeRange.value.startTime, timeRange.value.endTime].join(":"),
);
const loading = computed(() => schema.isPending.value || query.isPending.value);
const failed = computed(() => schema.isError.value || (!!sql.value && query.isError.value));
const truncated = computed(() => (query.data.value?.length ?? 0) > ENDPOINTS_LIMIT);
const rows = computed(() =>
  sql.value && !failed.value ? (query.data.value ?? []).slice(0, ENDPOINTS_LIMIT) : [],
);

const visibleRows = computed(() => {
  const needle = search.value.trim().toLowerCase();
  if (!needle) return rows.value;
  return rows.value.filter(
    (r) => r.service.toLowerCase().includes(needle) || r.endpoint.toLowerCase().includes(needle),
  );
});

const columns = computed<OTableColumnDef<ProblemEndpointRow>[]>(() => [
  textColumn("service", t("traces.problemEndpoints.service"), 180),
  textColumn("endpoint", t("traces.problemEndpoints.endpoint"), 320),
  {
    id: "requests",
    accessorKey: "requests",
    header: t("traces.serviceGraphNodeSidePanel.requests"),
    size: 110,
    sortable: true,
    meta: { align: "right", format: (value: number) => formatRequestCount(value) },
  },
  metricColumn("errors", t("traces.serviceGraphNodeSidePanel.errors"), 90),
  metricColumn("errorRate", t("traces.serviceGraphNodeSidePanel.errorRate"), 100),
  metricColumn("p95", t("traces.serviceGraphNodeSidePanel.p95"), 110),
  { id: "actions", header: raw(""), size: 56, isAction: true, meta: { align: "center" } },
]);

function textColumn(
  id: "service" | "endpoint",
  header: I18nText,
  size: number,
): OTableColumnDef<ProblemEndpointRow> {
  return { id, accessorKey: id, header, size, sortable: true };
}

function metricColumn(
  id: keyof ProblemEndpointRow,
  header: I18nText,
  size: number,
): OTableColumnDef<ProblemEndpointRow> {
  return { id, accessorKey: id, header, size, sortable: true, meta: { align: "right" } };
}

// A relative range moves on, which is a new key and fetches itself; an absolute one must refetch.
function refresh() {
  if (schema.isError.value || !sql.value) {
    refreshTick.value += 1;
    void schema.refetch();
    return;
  }
  const before = timeRange.value;
  refreshTick.value += 1;
  const after = timeRange.value;
  if (before.startTime === after.startTime && before.endTime === after.endTime) query.refetch();
}

function openTraces(row: ProblemEndpointRow, what: "errors" | "slow") {
  emit("view-traces", {
    stream: stream.value,
    serviceName: row.service,
    serverEndpoint: {
      name: row.endpoint,
      hasDatadogResource: !!fields.value?.has("datadog_resource"),
    },
    errorsOnly: what === "errors",
    errorCondition: fields.value ? failedSpanCondition(fields.value) : undefined,
    minDurationMicros: what === "slow" ? Math.round(row.p95) : undefined,
    timeRange: timeRange.value,
    mode: "spans",
  });
}

function createAlert(row: ProblemEndpointRow, kind: TraceEndpointAlertKind) {
  openAlertCreation(
    buildPrefillFromTraceEndpoint({
      stream: stream.value,
      service: row.service,
      endpoint: row.endpoint,
      hasDatadogResource: fields.value?.has("datadog_resource"),
      failedCondition: fields.value ? failedSpanCondition(fields.value) : null,
      kind,
      p95Us: row.p95,
    }),
  );
}
</script>
