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
    class="flex min-h-0 flex-1 flex-col gap-3 pt-2.5 max-lg:overflow-y-auto"
    data-test="purchase-monitor"
  >
    <div class="flex flex-wrap items-center gap-2">
      <div class="w-72 min-w-0 max-md:flex-1">
        <OSearchInput
          v-model="draft"
          autocomplete="off"
          :aria-label="t('home.purchases.search')"
          :placeholder="t('home.purchases.search')"
          :aria-invalid="invalid"
          data-test="purchase-monitor-search"
          @keydown.enter.prevent="submit"
          @clear="clearSearch"
        />
      </div>
      <OButton size="sm" data-test="purchase-monitor-submit" @click="submit">{{
        t("common.search")
      }}</OButton>
      <div class="ms-auto flex items-center gap-2 max-md:w-full">
        <div class="w-40 max-md:flex-1">
          <OSelect
            v-model="minutes"
            :options="ranges"
            :searchable="false"
            :aria-label="t('home.purchases.range')"
            size="sm"
            data-test="purchase-monitor-range"
          />
        </div>
        <ORefreshButton
          layout="inline"
          variant="outline"
          :loading="state === 'loading'"
          :last-run-at="snapshot ? snapshot.endTime / 1000 : null"
          data-test="purchase-monitor-refresh"
          @click="refresh"
        />
      </div>
    </div>
    <div
      v-if="invalid"
      role="alert"
      class="text-status-negative text-sm"
      data-test="purchase-monitor-invalid"
    >
      {{ t("home.purchases.invalid") }}
    </div>
    <div v-if="state === 'loading'" role="status" data-test="purchase-monitor-loading">
      <span class="sr-only">{{ t("common.loading") }}</span>
      <OSkeleton variant="button" class="h-52 w-full" />
    </div>
    <OEmptyState
      v-else-if="state === 'forbidden'"
      preset="no-access"
      data-test="purchase-monitor-forbidden"
    />
    <OEmptyState
      v-else-if="state === 'overflow' || state === 'error'"
      preset="load-error"
      :title="state === 'overflow' ? t('home.purchases.overflow') : t('home.purchases.error')"
      :description="t('home.purchases.narrow')"
      :actions="[]"
      :action-label="t('common.retry')"
      :data-test="`purchase-monitor-${state}`"
      @action="refresh"
    />
    <OEmptyState
      v-else-if="!orders.length"
      :title="purchaseId ? t('home.purchases.noMatches') : t('home.purchases.empty')"
      :description="purchaseId ? raw('#' + purchaseId) : t('home.purchases.scope')"
      :action-label="purchaseId ? t('common.clearFilter') : undefined"
      :data-test="purchaseId ? 'purchase-monitor-no-matches' : 'purchase-monitor-empty'"
      @action="clearSearch"
    />
    <template v-else>
      <OStatStrip
        :items="stats"
        compact
        selectable
        :selected-key="category"
        data-test="purchase-monitor-stats"
        @select="category = $event"
      />
      <OTable
        v-model:expanded-ids="expanded"
        class="min-h-0 flex-1 max-lg:min-h-64"
        :columns="columns"
        :data="rows"
        :default-columns="false"
        :show-global-filter="false"
        :cell-overflow-tooltip="false"
        expansion="single"
        expand-on-row-click
        pagination="client"
        sorting="none"
        persist-columns
        table-id="purchase-monitor"
        data-test="purchase-monitor-table"
      >
        <template #toolbar>
          <div class="w-48 min-w-0 max-md:flex-1">
            <OSelect
              v-model="source"
              :options="sources"
              :aria-label="t('home.purchases.sourceFilter')"
              size="sm"
              data-test="purchase-monitor-source"
            />
          </div>
          <span
            class="text-text-secondary min-w-0 flex-1 text-xs max-md:order-last max-md:basis-full"
            data-test="purchase-monitor-scope"
          >
            {{ t("home.purchases.scope") }}
            <template v-if="purchaseId"> · #{{ purchaseId }}</template>
          </span>
        </template>
        <template #empty>
          <OEmptyState
            filtered
            :title="t('home.purchases.noMatches')"
            data-test="purchase-monitor-no-matches"
            @action="resetFilters"
          />
        </template>
        <template #cell-id="{ row }">
          <span class="text-text-heading font-medium">#{{ row.id }}</span>
        </template>
        <template #cell-status="{ row }">
          <OTag :variant="statusTone(row)">{{ row.status || t("common.unknown") }}</OTag>
        </template>
        <template #cell-rejected="{ row }">
          <span :class="row.rejected ? 'text-text-body font-semibold' : 'text-text-muted'">{{
            row.rejected
          }}</span>
        </template>
        <template #expansion>
          <OTable
            class="p-2"
            :columns="eventColumns"
            :data="timeline"
            row-key="index"
            :show-global-filter="false"
            :default-columns="false"
            :fill-height="false"
            :pagination="timeline.length > 10 ? 'client' : 'none'"
            :page-size="10"
            :page-size-options="[10, 20, 50]"
            sorting="none"
            data-test="purchase-monitor-timeline"
          >
            <template #cell-applied="{ row }">
              <OTag :variant="row.applied ? 'default-soft' : 'warning-soft'">
                {{ row.applied ? t("home.purchases.applied") : t("home.purchases.notApplied") }}
              </OTag>
              <span
                v-if="row.reason && row.reason !== 'applied'"
                class="text-text-secondary ms-2 text-xs"
                >{{ row.reason }}</span
              >
            </template>
            <template #cell-traceId="{ row }">
              <RouterLink
                v-if="row.traceId && snapshot"
                :to="{
                  name: 'traceDetails',
                  query: {
                    org_identifier: orgId,
                    stream: 'default',
                    trace_id: row.traceId,
                    from: snapshot.startTime,
                    to: snapshot.endTime,
                  },
                }"
                class="text-text-link hover:underline"
                target="_blank"
                rel="noopener"
                data-test="purchase-monitor-trace"
                >{{ t("traces.performanceRegression.dependencies.viewTrace") }}</RouterLink
              >
              <span v-else class="text-text-muted">{{ "—" }}</span>
            </template>
          </OTable>
        </template>
      </OTable>
    </template>
  </div>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { raw, useI18nTyped } from "@/types/i18n";
import OButton from "@/lib/core/Button/OButton.vue";
import OTag from "@/lib/core/Badge/OTag.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import OStatStrip from "@/lib/data/StatStrip/OStatStrip.vue";
import type { StatItem } from "@/lib/data/StatStrip/OStatStrip.types";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OSearchInput from "@/lib/forms/SearchInput/OSearchInput.vue";
import OSelect from "@/lib/forms/Select/OSelect.vue";
import { fetchPurchases, isPurchaseId, type Purchase } from "@/services/purchase_monitor.queries";
import { formatToReadable } from "@/utils/date";
import { formatMicrosDuration, formatTimeWithSuffix } from "@/utils/formatters";

const props = defineProps<{ orgId: string }>();
const { t } = useI18nTyped();
type Snapshot = { orders: Purchase[]; startTime: number; endTime: number };
const state = shallowRef<Snapshot | "loading" | "error" | "forbidden" | "overflow">("loading");
const snapshot = computed(() => (typeof state.value === "object" ? state.value : null));
const orders = computed(() => snapshot.value?.orders ?? []);
const draft = ref("");
const purchaseId = ref("");
const invalid = computed(() => !!draft.value && !isPurchaseId(draft.value));
const minutes = ref(60);
const ranges = computed(() => [
  { value: 15, label: t("home.purchases.quarter") },
  { value: 60, label: t("home.purchases.hour") },
  { value: 360, label: t("home.purchases.sixHours") },
  { value: 1440, label: t("home.purchases.day") },
]);
const category = ref("all");
const source = ref<string | null>(null);
const expanded = ref<string[]>([]);
let request: AbortController | undefined;

function resetFilters() {
  category.value = "all";
  source.value = null;
}
function submit() {
  if (invalid.value) return;
  purchaseId.value = draft.value;
  resetFilters();
  refresh();
}
function clearSearch() {
  draft.value = "";
  if (purchaseId.value) submit();
}

/** Trace searches are uncached and publish only a complete snapshot for the current request. [strong] */
async function refresh() {
  request?.abort();
  if (!props.orgId) return;
  request = new AbortController();
  const { signal } = request;
  state.value = "loading";
  expanded.value = [];
  const endTime = Date.now() * 1000;
  const startTime = endTime - minutes.value * 60_000_000;
  try {
    const orders = await fetchPurchases({
      orgId: props.orgId,
      startTime,
      endTime,
      purchaseId: purchaseId.value || undefined,
      signal,
    });
    if (!signal.aborted) state.value = { orders, startTime, endTime };
  } catch (error) {
    if (signal.aborted) return;
    const code = error instanceof Error ? error.message : "";
    state.value = code === "forbidden" || code === "overflow" ? code : "error";
  }
}
watch(minutes, refresh, { immediate: true });
onBeforeUnmount(() => request?.abort());

const sources = computed(() => {
  const values = new Set(
    orders.value.flatMap((order) => order.events.map((event) => event.source)),
  );
  return [
    { label: t("home.purchases.allSources"), value: null },
    ...[...values].sort().map((value) => ({ value, label: raw(value) })),
  ];
});
const groups = computed(
  () =>
    [
      { key: "all", label: t("home.purchases.all"), tone: "primary", matches: () => true },
      {
        key: "completed",
        label: t("home.purchases.completed"),
        tone: "success",
        matches: (order: Purchase) => order.status === "completed",
      },
      {
        key: "failed",
        label: t("home.purchases.failed"),
        tone: "error",
        matches: (order: Purchase) => order.status === "fail",
      },
      {
        key: "idle",
        label: t("home.purchases.idle"),
        tone: "warning",
        matches: (order: Purchase) => order.idle,
      },
      {
        key: "rejected",
        label: t("home.purchases.rejected"),
        tone: "neutral",
        matches: (order: Purchase) => order.rejected > 0,
      },
    ] as const,
);
const stats = computed<StatItem[]>(() =>
  groups.value.map(({ key, label, tone, matches }) => ({
    key,
    label,
    tone,
    value: orders.value.filter(matches).length,
    max: orders.value.length,
    dataTest: `purchase-monitor-${key}`,
    ...(key === "idle" && { sub: t("home.purchases.idleHint"), subIcon: "info" as const }),
  })),
);
const rows = computed(() => {
  const group = groups.value.find((group) => group.key === category.value);
  return orders.value.filter(
    (order) =>
      group?.matches(order) &&
      (!source.value || order.events.some((event) => event.source === source.value)),
  );
});
const timeline = computed(() => {
  const events = rows.value.find((order) => order.id === expanded.value[0])?.events ?? [];
  return events.map((event, index) => ({
    ...event,
    index,
    delta: index ? "+" + duration(event.timestamp - events[index - 1].timestamp) : "—",
  }));
});

function statusTone(order: Purchase) {
  if (order.status === "completed") return "success-soft";
  if (order.status === "fail") return "error-soft";
  return order.idle ? "warning-soft" : "default-soft";
}
function duration(us: number | null) {
  if (us === null) return "—";
  return us > 0 && us < 1_000_000 ? formatTimeWithSuffix(us) : formatMicrosDuration(us);
}
const columns = computed<OTableColumnDef<Purchase>[]>(() => [
  { id: "id", header: t("home.purchases.purchase"), size: 200 },
  { id: "status", header: t("home.purchases.lastStatus"), size: 220 },
  {
    id: "source",
    header: t("home.purchases.lastSource"),
    size: 160,
    hideable: true,
    meta: { format: (source: string) => source || "—" },
  },
  {
    id: "lastActivity",
    header: t("traces.sessionsList.columns.lastActivity"),
    size: 190,
    meta: { format: formatToReadable },
  },
  {
    id: "elapsed",
    header: t("home.purchases.elapsed"),
    size: 130,
    hideable: true,
    meta: { align: "right", format: duration, headerTooltip: t("home.purchases.elapsedHint") },
  },
  {
    id: "rejected",
    header: t("home.purchases.notApplied"),
    size: 135,
    hideable: true,
    meta: { align: "right" },
  },
]);
const eventColumns = computed<OTableColumnDef[]>(() => [
  {
    id: "timestamp",
    header: t("home.purchases.time"),
    size: 175,
    meta: { format: formatToReadable },
  },
  { id: "status", header: t("common.status"), size: 160 },
  { id: "delta", header: t("home.purchases.delta"), size: 130 },
  { id: "source", header: t("home.purchases.source"), size: 130 },
  { id: "applied", header: t("home.purchases.result"), size: 220 },
  {
    id: "traceId",
    header: t("home.purchases.trace"),
    size: 130,
    meta: { cellOverflowTooltip: false },
  },
]);
</script>
