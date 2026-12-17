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
    class="bg-card-glass-bg flex h-full min-h-0 min-w-0 flex-col gap-2.5 overflow-hidden p-2.5"
    data-test="performance-regression"
  >
    <div class="flex flex-wrap items-center gap-2">
      <OSelect
        :key="JSON.stringify([org, stream])"
        class="min-w-0 max-md:basis-full md:max-w-88"
        size="sm"
        multiple
        searchable
        clearable
        :max-visible-chips="2"
        :placeholder="t('traces.performanceRegression.service')"
        :aria-label="t('traces.performanceRegression.service')"
        :options="options"
        :model-value="selectedServices"
        :loading="services.isFetching.value"
        :disabled="!options.length"
        data-test="performance-regression-service"
        @search="serviceFilter = $event"
        @update:model-value="setServices"
      >
        <template #before-options>
          <OButton
            v-if="matches.size"
            variant="ghost-primary"
            size="sm"
            data-test="performance-regression-matches"
            @click.stop="toggleMatches"
          >
            {{
              allMatched
                ? t("traces.performanceRegression.removeMatches", { count: matches.size })
                : t("traces.performanceRegression.addMatches", { count: matches.size })
            }}
          </OButton>
        </template>
      </OSelect>
      <OSelect
        class="max-md:flex-1 md:max-w-64"
        size="sm"
        :searchable="false"
        :aria-label="t('traces.performanceRegression.period')"
        :options="periods"
        :model-value="days"
        data-test="performance-regression-days"
        @update:model-value="setDays"
      />
      <ORefreshButton
        layout="inline"
        variant="outline"
        :disabled="!range || !org || (!stream && !canRetryStreams)"
        :last-run-at="lastRunAt"
        :loading="
          searchObj.loadingStream ||
          services.isFetching.value ||
          comparison.isFetching.value ||
          batching
        "
        data-test="performance-regression-refresh"
        @click="refresh"
      />
      <span
        v-if="services.isError.value && selectedServices.length"
        role="alert"
        class="text-status-negative text-xs"
      >
        {{ t("traces.performanceRegression.serviceFailed") }}
      </span>
      <span v-else-if="discovered?.limited" class="text-text-secondary text-xs">
        {{ t("traces.performanceRegression.serviceLimit", { limit: REGRESSION_SERVICE_LIMIT }) }}
      </span>
    </div>

    <div
      v-if="dates && range"
      class="text-text-secondary flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums"
      data-test="performance-regression-ranges"
    >
      <span>
        <span class="text-text-body font-medium">{{
          t("traces.performanceRegression.current")
        }}</span>
        {{ dates.current }} · {{ t("traces.performanceRegression.today", { time: dates.time }) }}
      </span>
      <span>
        <span class="text-text-body font-medium">{{
          t("traces.performanceRegression.previous")
        }}</span>
        {{ dates.previous }}
      </span>
      <span class="inline-flex items-center gap-1">
        <OIcon name="schedule" size="xs" />
        {{ raw(range.timezone) }}
      </span>
      <span
        v-if="missingWeekday"
        class="text-text-body ms-auto max-md:ms-0"
        data-test="performance-regression-no-baseline"
      >
        {{ t("traces.performanceRegression.missingWeekday") }}
      </span>
      <span
        v-else-if="result?.rows.some((row) => row.p95Change == null)"
        class="ms-auto max-md:ms-0"
      >
        {{ t("traces.performanceRegression.missing") }}
      </span>
    </div>

    <div
      class="card-container bg-surface-base border-border-default rounded-surface @container min-h-0 min-w-0 flex-1 overflow-hidden border"
    >
      <OEmptyState
        v-if="!range"
        variant="error"
        :title="t('traces.performanceRegression.badTimeZone')"
        data-test="performance-regression-timezone-error"
      />
      <OEmptyState
        v-else-if="canRetryStreams"
        variant="error"
        :title="t('traces.index.errorLoadingStreams')"
        :action-label="t('common.retry')"
        data-test="performance-regression-stream-error"
        @action="refresh"
      />
      <OEmptyState
        v-else-if="(!selectedServices.length && services.isError.value) || comparison.isError.value"
        variant="error"
        :title="
          comparison.isError.value
            ? t('traces.performanceRegression.loadFailed')
            : t('traces.performanceRegression.serviceFailed')
        "
        :action-label="t('common.retry')"
        data-test="performance-regression-error"
        @action="refresh"
      />
      <OEmptyState
        v-else-if="!stream && !searchObj.loadingStream"
        :title="t('traces.servicesCatalog.noStreamsDetected')"
        data-test="performance-regression-no-stream"
      />
      <OSkeleton
        v-else-if="
          searchObj.loadingStream ||
          (selectedServices.length ? comparison.isPending.value : services.isPending.value)
        "
        class="h-full w-full"
        variant="button"
        data-test="performance-regression-loading"
      />
      <OEmptyState
        v-else-if="!selectedServices.length && !options.length"
        :title="t('traces.performanceRegression.noServices')"
        data-test="performance-regression-no-services"
      />
      <OEmptyState
        v-else-if="!selectedServices.length"
        :title="t('traces.performanceRegression.prompt')"
        :description="t('traces.performanceRegression.hint')"
        data-test="performance-regression-prompt"
      />
      <OEmptyState
        v-else-if="result?.unsupported"
        :title="t('traces.performanceRegression.unsupported')"
        data-test="performance-regression-unsupported"
      />
      <OEmptyState
        v-else-if="result?.truncated"
        :title="t('traces.performanceRegression.limit', { limit: ENDPOINTS_LIMIT })"
        :description="t('traces.performanceRegression.limitDetail')"
        data-test="performance-regression-limit"
      />
      <OEmptyState
        v-else-if="!result?.rows.length"
        :title="t('traces.performanceRegression.empty')"
        data-test="performance-regression-empty"
      />
      <OTable
        v-else
        :columns="columns"
        :data="result.rows"
        :row-key="rowKey"
        v-model:expanded-ids="expandedIds"
        expansion="single"
        expand-on-row-click
        :active-row-index="expandedIndex"
        :cell-overflow-tooltip="false"
        sorting="client"
        sort-by="p95Change"
        sort-order="desc"
        pagination="client"
        :page-size="50"
        :default-columns="false"
        :show-global-filter="false"
        :frame="false"
        data-test="performance-regression-table"
        @pagination-change="closeExpansion"
        @sort-change="closeExpansion"
      >
        <template #expansion="{ row }">
          <RegressionDependencies
            v-if="active && range && expandedIds.includes(rowKey(row))"
            :key="rowKey(row)"
            :org="org"
            :stream="stream"
            :row="row"
            :windows="range"
            :dashboard-placeholder="dashboardPlaceholder"
          />
        </template>
        <template #cell-endpoint="{ row }">
          <span class="block wrap-anywhere whitespace-normal">{{ raw(row.endpoint) }}</span>
          <span
            v-if="selectedServices.length > 1"
            class="text-text-secondary block text-xs wrap-anywhere whitespace-normal"
            data-test="performance-regression-row-service"
            >{{ raw(row.service) }}</span
          >
        </template>
        <template #cell-p95Change="{ row }">
          <span
            class="font-semibold tabular-nums"
            :class="{
              'text-status-negative': row.p95Change != null && row.p95Change > 0,
              'text-status-positive': row.p95Change != null && row.p95Change < 0,
              'text-text-secondary': !row.p95Change,
            }"
            data-test="performance-regression-change"
            >{{ raw(row.p95Change == null ? "—" : percent(row.p95Change, true)) }}</span
          >
        </template>
      </OTable>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref, shallowRef, watch } from "vue";
import { useStore } from "vuex";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { useOrgId } from "@/composables/query/useOrgId";
import { LIVE_STALE_TIME } from "@/composables/query/cachePolicy";
import useTraces from "@/composables/useTraces";
import OButton from "@/lib/core/Button/OButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import OIcon from "@/lib/core/Icon/OIcon.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OSelect from "@/lib/forms/Select/OSelect.vue";
import type { SelectModelValue } from "@/lib/forms/Select/OSelect.types";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import { getIntlLocale } from "@/locales";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import { formatTimeWithSuffix } from "@/utils/formatters";
import {
  REGRESSION_SERVICE_LIMIT,
  regressionEndpointsKey,
  regressionQuery,
  regressionSchemaKey,
  regressionServicesQuery,
  regressionWindows,
  type RegressionDays,
  type RegressionMetrics,
  type RegressionRow,
} from "@/services/performance_regression.queries";
import { ENDPOINTS_LIMIT } from "./serviceEndpoints";
import RegressionDependencies from "./RegressionDependencies.vue";

const props = defineProps<{ streamLoadFailed?: boolean }>();
const emit = defineEmits<{ "retry-streams": [] }>();
const { t } = useI18nTyped();
const store = useStore();
const client = useQueryClient();
const org = useOrgId();
const { searchObj } = useTraces();
const canRetryStreams = computed(() => props.streamLoadFailed && !searchObj.loadingStream);
const stream = computed(() => {
  const { selectedStream, streamLists } = searchObj.data.stream;
  if (props.streamLoadFailed || searchObj.loadingStream || !selectedStream?.value) return "";
  return streamLists.some((option: { value: string }) => option.value === selectedStream.value)
    ? selectedStream.value
    : "";
});
const timezone = computed(() => store.state.timezone || "local");
const dashboardPlaceholder = computed(() => store.state.zoConfig?.dashboard_placeholder);
const active = ref(true);
const selectedServices = ref<string[]>([]);
const queriedServices = ref<string[]>([]);
const batching = computed(() => selectedServices.value.length > 0 && !queriedServices.value.length);
const serviceFilter = ref("");
const days = ref<RegressionDays>("weekday");
const now = ref(Date.now());
let comparedAt: number | undefined;
const range = computed(() => regressionWindows(days.value, timezone.value, now.value));
const discoveryRange = shallowRef(range.value);
const periods = computed(() => [
  { label: t("traces.performanceRegression.weekday"), value: "weekday" },
  { label: t("traces.performanceRegression.oneDay"), value: 1 },
  { label: t("traces.performanceRegression.threeDays"), value: 3 },
  { label: t("traces.performanceRegression.sevenDays"), value: 7 },
]);
watch(
  [org, stream],
  () => {
    selectedServices.value = [];
    serviceFilter.value = "";
    comparedAt = undefined;
    syncClock();
  },
  { flush: "sync" },
);
watch(days, () => syncClock(editStamp(Date.now())), { flush: "sync" });
watch(timezone, () => syncClock(), { flush: "sync" });
watch(
  [selectedServices, active],
  ([names, enabled], [previous], onCleanup) => {
    if (names !== previous) queriedServices.value = [];
    if (!enabled || !batching.value) return;
    const timer = setTimeout(() => applySelection(Date.now()), 300);
    onCleanup(() => clearTimeout(timer));
  },
  { flush: "sync" },
);
function syncClock(stamp = Date.now()) {
  now.value = stamp;
  discoveryRange.value = range.value;
}
function isFreshSnapshot(stamp: number) {
  const age = stamp - now.value;
  if (age < 0 || age >= LIVE_STALE_TIME) return false;
  const next = regressionWindows(days.value, timezone.value, stamp);
  return next?.splitUs === range.value?.splitUs;
}
function editStamp(stamp: number) {
  return comparedAt === now.value && isFreshSnapshot(stamp) ? now.value : stamp;
}
function applySelection(stamp: number) {
  now.value = editStamp(stamp);
  if (range.value?.splitUs !== discoveryRange.value?.splitUs) discoveryRange.value = range.value;
  queriedServices.value = selectedServices.value;
}
onDeactivated(() => {
  active.value = false;
});
onActivated(() => {
  const stamp = Date.now();
  if (!isFreshSnapshot(stamp)) syncClock(stamp);
  if (batching.value) applySelection(stamp);
  active.value = true;
});
const dates = computed(() => {
  const w = range.value;
  if (!w) return;
  const locale = getIntlLocale();
  const date = new Intl.DateTimeFormat(locale, { timeZone: w.timezone, dateStyle: "medium" });
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: w.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return {
    current: date.formatRange(w.splitUs / 1000, w.endUs / 1000),
    previous: date.formatRange(w.startUs / 1000, w.previousEndUs / 1000 - 1),
    time: time.format(w.endUs / 1000),
  };
});
const services = useQuery(
  computed(() =>
    regressionServicesQuery(org.value, stream.value, active.value ? discoveryRange.value : null),
  ),
);
const refreshOptions = shallowRef<typeof services.data.value>();
watch(
  [org, stream, days, timezone, () => discoveryRange.value?.splitUs],
  () => {
    refreshOptions.value = undefined;
  },
  { flush: "sync" },
);
const discovered = computed(() =>
  services.isPending.value ? refreshOptions.value : services.data.value,
);
const available = computed(() => [
  ...new Set([...(discovered.value?.names ?? []), ...selectedServices.value]),
]);
const options = computed(() => available.value.map((name) => ({ label: raw(name), value: name })));
const matches = computed(() => {
  const term = serviceFilter.value.trim().toLowerCase();
  return new Set(term ? available.value.filter((name) => name.toLowerCase().includes(term)) : []);
});
const allMatched = computed(() => {
  const selected = new Set(selectedServices.value);
  return [...matches.value].every((name) => selected.has(name));
});
const comparison = useQuery(
  computed(() =>
    regressionQuery(
      org.value,
      stream.value,
      queriedServices.value,
      active.value ? range.value : null,
      dashboardPlaceholder.value,
    ),
  ),
);
const result = comparison.data;
watch(result, (data) => {
  if (data && !data.truncated && !data.unsupported) comparedAt = now.value;
});
const expandedIds = ref<string[]>([]);
const expandedIndex = computed(() =>
  expandedIds.value.length
    ? result.value?.rows.findIndex((row) => rowKey(row) === expandedIds.value[0])
    : null,
);
function closeExpansion() {
  expandedIds.value = [];
}
watch(
  [active, org, stream, selectedServices, range, result, comparison.dataUpdatedAt],
  closeExpansion,
  { flush: "sync" },
);
const missingWeekday = computed(() => {
  const rows = result.value?.rows;
  return (
    days.value === "weekday" &&
    rows?.some((row) => row.current.requests > 0) &&
    rows.every((row) => row.previous.requests === 0)
  );
});
const lastRunAt = computed(() => {
  if (!selectedServices.value.length)
    return services.isSuccess.value ? services.dataUpdatedAt.value : null;
  return comparison.isSuccess.value
    ? (result.value?.acquiredAt ?? comparison.dataUpdatedAt.value)
    : null;
});

function setServices(value: SelectModelValue) {
  if (!Array.isArray(value)) return;
  selectedServices.value = value.filter(
    (name): name is string => typeof name === "string" && name.trim() !== "",
  );
}
function toggleMatches() {
  const names = selectedServices.value;
  selectedServices.value = allMatched.value
    ? names.filter((name) => !matches.value.has(name))
    : [...new Set([...names, ...matches.value])];
}
function rowKey(row: RegressionRow) {
  return JSON.stringify([row.service, row.endpoint]);
}
function setDays(value: unknown) {
  if (value === "weekday" || value === 1 || value === 3 || value === 7) days.value = value;
}
function refresh() {
  closeExpansion();
  if (canRetryStreams.value) return emit("retry-streams");
  if (!stream.value || !range.value || !org.value) return;
  const stamp = Date.now();
  refreshOptions.value = discovered.value;
  void client.invalidateQueries({
    queryKey: regressionSchemaKey(org.value, stream.value),
    refetchType: "none",
  });
  void client.invalidateQueries({
    queryKey: regressionEndpointsKey(org.value, stream.value),
    refetchType: "none",
  });
  if (stamp * 1000 === discoveryRange.value?.endUs) void services.refetch();
  if (stamp === now.value && queriedServices.value.length) void comparison.refetch();
  syncClock(stamp);
}

function percent(value: number, signed = false) {
  return (value / 100).toLocaleString(getIntlLocale(), {
    style: "percent",
    signDisplay: signed ? "exceptZero" : "auto",
    ...(Math.abs(value) < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 }),
  });
}

function pair(
  id: keyof RegressionMetrics,
  header: I18nText,
  size: number,
  format: (value: number) => string,
): OTableColumnDef<RegressionRow>[] {
  return (["current", "previous"] as const).map((period) => ({
    id: period + "-" + id,
    header,
    accessorFn: (row: RegressionRow) => row[period][id] ?? undefined,
    size,
    sortable: true,
    sortUndefined: "last",
    meta: {
      align: "right",
      headerSubLabel:
        period === "current"
          ? t("traces.performanceRegression.current")
          : t("traces.performanceRegression.previous"),
      cellClass: period === "current" ? "tabular-nums" : "tabular-nums text-text-secondary",
      format: (value: number | undefined) => (value == null ? "—" : format(value)),
    },
  }));
}
const columns = computed<OTableColumnDef<RegressionRow>[]>(() => [
  {
    id: "endpoint",
    header: t("traces.problemEndpoints.endpoint"),
    sortable: true,
    size: 210,
    minSize: 165,
    meta: {
      isName: true,
      flex: true,
      headerSubLabel:
        selectedServices.value.length > 1 ? t("traces.problemEndpoints.service") : undefined,
    },
  },
  {
    id: "p95Change",
    header: t("traces.performanceRegression.change"),
    accessorFn: (row) => row.p95Change ?? undefined,
    sortable: true,
    sortUndefined: "last",
    size: 116,
    meta: { align: "right" },
  },
  ...pair("p95", raw("p95"), 94, formatTimeWithSuffix),
  ...pair("errorRate", t("traces.performanceRegression.errorRate"), 107, percent),
  ...pair("rps", raw("RPS"), 96, (value) =>
    value.toLocaleString(getIntlLocale(), { maximumSignificantDigits: 3 }),
  ),
  ...pair("requests", t("traces.serviceGraphNodeSidePanel.requests"), 105, (value) =>
    value.toLocaleString(getIntlLocale()),
  ),
]);
</script>
