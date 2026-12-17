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
  <section
    data-test="regression-dependencies"
    class="border-accent sticky start-0 flex w-full max-w-[100cqw] flex-col gap-2 border-s-2 px-2 py-2.5 text-start whitespace-normal md:px-4"
    :aria-label="t('traces.performanceRegression.dependencies.title')"
  >
    <div class="text-text-secondary flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <OIcon name="lan" size="sm" class="text-accent" />
      <h3 class="text-text-heading text-sm font-semibold">
        {{ t("traces.performanceRegression.dependencies.title") }}
      </h3>
      <OTag v-if="result?.rows.length" variant="primary-soft" size="xs">{{
        result.rows.length
      }}</OTag>
      <span class="border-border-default min-w-0 border-s ps-2 wrap-anywhere"
        >{{ raw(row.service) }} · {{ raw(row.endpoint) }}</span
      >
      <span v-if="row.current.p95 != null" class="tabular-nums md:ms-auto">
        {{
          t("traces.performanceRegression.dependencies.threshold", {
            time: formatTimeWithSuffix(row.current.p95),
          })
        }}
      </span>
    </div>
    <OSkeleton
      v-if="query.isPending.value"
      data-test="regression-dependencies-loading"
      class="h-16 w-full"
      variant="button"
    />
    <OEmptyState
      v-else-if="query.isError.value"
      size="inline"
      variant="error"
      data-test="regression-dependencies-error"
      :title="t('traces.performanceRegression.dependencies.error')"
      :action-label="t('common.retry')"
      @action="query.refetch()"
    />
    <OEmptyState
      v-else-if="result?.unsupported"
      size="inline"
      data-test="regression-dependencies-unsupported"
      :title="t('traces.performanceRegression.dependencies.unsupported')"
    />
    <OEmptyState
      v-else-if="result?.truncated"
      size="inline"
      data-test="regression-dependencies-limit"
      :title="t('traces.performanceRegression.dependencies.limit', { limit: DEPENDENCY_LIMIT })"
    />
    <OEmptyState
      v-else-if="!result?.rows.length"
      size="inline"
      data-test="regression-dependencies-empty"
      :title="t('traces.performanceRegression.dependencies.empty')"
      :description="t('traces.performanceRegression.dependencies.emptyDetail')"
    >
      <template #actions>
        <OButton
          variant="outline"
          size="sm"
          icon-right="arrow-forward"
          data-test="regression-dependencies-endpoint-trace"
          :loading="endpointTrace.isFetching.value"
          @click="viewEndpointTrace"
        >
          {{
            row.current.requests
              ? t("traces.performanceRegression.dependencies.openEndpointTrace")
              : t("traces.performanceRegression.dependencies.openPreviousTrace")
          }}
        </OButton>
      </template>
      <template #extra>
        <span v-if="endpointTrace.isError.value" role="alert" class="text-status-negative text-xs">
          {{ t("traces.performanceRegression.dependencies.traceFailed") }}
        </span>
        <span
          v-else-if="endpointTrace.isSuccess.value && !endpointTrace.data.value"
          role="status"
          class="text-text-secondary text-xs"
        >
          {{ t("traces.performanceRegression.dependencies.traceMissing") }}
        </span>
      </template>
    </OEmptyState>
    <template v-else>
      <OTable
        class="bg-surface-base rounded-surface"
        :columns="columns"
        :data="result.rows"
        :row-key="identity"
        pagination="none"
        sorting="client"
        sort-by="change"
        sort-order="desc"
        :default-columns="false"
        :fill-height="false"
        :show-global-filter="false"
        :cell-overflow-tooltip="false"
        max-height="min(24rem, 45vh)"
        data-test="regression-dependencies-table"
      >
        <template #cell-name="{ row: dependency }">
          <div class="flex items-center gap-2 py-1">
            <span
              class="bg-accent/10 text-accent rounded-default inline-flex size-7 shrink-0 items-center justify-center"
            >
              <OIcon :name="systemIcon(dependency.system)" size="sm" />
            </span>
            <div class="min-w-0 wrap-anywhere whitespace-normal">
              <div class="text-text-heading font-semibold">{{ raw(dependency.name) }}</div>
              <div v-if="dependency.system" class="text-text-secondary text-xs">
                {{ raw(dependency.system) }}
              </div>
            </div>
          </div>
        </template>
        <template #cell-change="{ row: dependency }">
          <span
            class="font-semibold tabular-nums"
            :class="{
              'text-status-negative': dependency.p95Change != null && dependency.p95Change > 0,
              'text-status-positive': dependency.p95Change != null && dependency.p95Change < 0,
            }"
            >{{ raw(percent(dependency.p95Change, true)) }}</span
          >
        </template>
        <template #cell-example="{ row: dependency }">
          <RouterLink
            v-if="dependency.trace"
            :to="traceRoute(dependency.trace)"
            class="text-text-link inline-flex flex-col items-end font-medium hover:underline"
            data-test="regression-dependencies-trace"
          >
            <span class="inline-flex items-center gap-1">
              {{ t("traces.performanceRegression.dependencies.viewTrace") }}
              <OIcon name="arrow-forward" size="xs" />
            </span>
            <span
              v-if="dependency.trace.startUs === windows.startUs"
              class="text-text-secondary text-xs"
            >
              {{ t("traces.performanceRegression.previous") }}
            </span>
          </RouterLink>
          <span v-else>{{ raw("—") }}</span>
        </template>
      </OTable>
      <div class="text-text-secondary flex items-start gap-1.5 text-xs">
        <OIcon name="info" size="sm" class="shrink-0" />
        {{ t("traces.performanceRegression.dependencies.scope") }}
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onScopeDispose } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import OTag from "@/lib/core/Badge/OTag.vue";
import OButton from "@/lib/core/Button/OButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import OIcon from "@/lib/core/Icon/OIcon.vue";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import { getIntlLocale } from "@/locales";
import {
  dependencyQuery,
  endpointTraceQuery,
  DEPENDENCY_LIMIT,
  type DependencyRow,
} from "@/services/performance_dependencies.queries";
import type { RegressionRow, RegressionWindows } from "@/services/performance_regression.queries";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import { formatTimeWithSuffix } from "@/utils/formatters";

const props = defineProps<{
  org: string;
  stream: string;
  row: RegressionRow;
  windows: RegressionWindows;
  dashboardPlaceholder?: string;
}>();
const { t } = useI18nTyped();
const router = useRouter();
const query = useQuery(
  computed(() =>
    dependencyQuery(
      props.org,
      props.stream,
      props.row,
      props.windows,
      true,
      props.dashboardPlaceholder,
    ),
  ),
);
const result = computed(() => (query.isSuccess.value ? query.data.value : undefined));
const traceOptions = computed(() =>
  endpointTraceQuery(props.org, props.stream, props.row, props.windows, props.dashboardPlaceholder),
);
const endpointTrace = useQuery(traceOptions);
let disposed = false;
onScopeDispose(() => {
  disposed = true;
});

function traceRoute(trace: NonNullable<DependencyRow["trace"]>) {
  return {
    name: "traceDetails",
    query: {
      org_identifier: props.org,
      stream: props.stream,
      trace_id: trace.id,
      from: trace.startUs,
      to: trace.endUs,
    },
  };
}
async function viewEndpointTrace() {
  if (endpointTrace.isFetching.value) return;
  const context = traceOptions.value;
  const response = await endpointTrace.refetch();
  if (
    disposed ||
    context !== traceOptions.value ||
    !response.isSuccess ||
    !response.data ||
    result.value?.rows.length !== 0
  )
    return;
  await router.push(traceRoute(response.data));
}

function identity(row: DependencyRow) {
  return JSON.stringify([row.name, row.system]);
}
function systemIcon(system: string) {
  switch (system.toLowerCase()) {
    case "http":
    case "https":
      return "public";
    case "grpc":
      return "swap-horiz";
    case "redis":
    case "memcached":
      return "layers";
    case "postgresql":
    case "mysql":
    case "mongodb":
    case "clickhouse":
      return "database";
    default:
      return "hub";
  }
}
function percent(value: number | null | undefined, signed = false) {
  if (value == null) return "—";
  const maximumFractionDigits = signed ? (Math.abs(value) >= 100 ? 0 : 1) : 2;
  return (value / 100).toLocaleString(getIntlLocale(), {
    style: "percent",
    signDisplay: signed ? "exceptZero" : "auto",
    ...(Math.abs(value) < 1 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits }),
  });
}
function metric(
  id: string,
  header: I18nText,
  size: number,
  accessorFn: (item: DependencyRow) => number | undefined,
  format: (value: number) => string = (value) => value.toLocaleString(getIntlLocale()),
): OTableColumnDef<DependencyRow> {
  return {
    id,
    header,
    size,
    accessorFn,
    sortable: true,
    sortUndefined: "last",
    meta: {
      align: "right",
      cellClass: "tabular-nums",
      format: (value: number | undefined) => (value == null ? "—" : format(value)),
      headerSubLabel:
        id === "previous"
          ? t("traces.performanceRegression.previous")
          : t("traces.performanceRegression.current"),
    },
  };
}
const columns = computed<OTableColumnDef<DependencyRow>[]>(() => [
  {
    id: "name",
    header: t("traces.performanceRegression.dependencies.name"),
    accessorKey: "name",
    size: 172,
    minSize: 165,
    meta: { flex: true, isName: true },
  },
  {
    id: "change",
    header: t("traces.performanceRegression.change"),
    size: 113,
    accessorFn: (item) => item.p95Change ?? undefined,
    sortable: true,
    sortUndefined: "last",
    meta: { align: "right" },
  },
  metric("current", raw("p95"), 94, (item) => item.current?.p95, formatTimeWithSuffix),
  metric("previous", raw("p95"), 94, (item) => item.previous?.p95, formatTimeWithSuffix),
  metric(
    "errors",
    t("traces.performanceRegression.errorRate"),
    105,
    (item) => item.current?.errorRate,
    percent,
  ),
  metric(
    "calls",
    t("traces.performanceRegression.dependencies.calls"),
    116,
    (item) => item.current?.calls,
  ),
  metric(
    "slow",
    t("traces.performanceRegression.dependencies.slow"),
    160,
    (item) => item.current?.slowTraces,
  ),
  metric(
    "other",
    t("traces.performanceRegression.dependencies.other"),
    138,
    (item) => item.current?.otherTraces,
  ),
  {
    id: "example",
    header: t("traces.performanceRegression.dependencies.example"),
    accessorKey: "trace",
    size: 126,
    meta: { align: "right" },
  },
]);
</script>
