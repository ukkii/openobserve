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
  <OPageLayout
    bleed
    icon="monitor-heart"
    :title="t('menu.providerHealth')"
    :subtitle="t('providerHealth.subtitle')"
    data-test="provider-health-page"
  >
    <OTable
      class="min-h-0 flex-1"
      :columns="columns"
      :data="rows"
      row-key="provider"
      :loading="query.isPending.value"
      :loading-reset-key="`${org}:${start}:${end}`"
      :error="query.isError.value ? t('providerHealth.failed') : null"
      :forbidden="forbidden"
      :frame="false"
      :default-columns="false"
      :show-global-filter="false"
      sorting="client"
      pagination="client"
      persist-columns
      table-id="provider-health"
      data-test="provider-health-table"
    >
      <template #toolbar>
        <div class="flex w-full min-w-0 items-center gap-2 max-md:contents">
          <OToggleGroup
            mobile-dropdown
            :model-value="minutes"
            data-test="provider-health-window"
            @update:model-value="setWindow"
          >
            <OToggleGroupItem :value="15" size="sm" data-test="provider-health-quarter">
              {{ t("providerHealth.window15m") }}
            </OToggleGroupItem>
            <OToggleGroupItem :value="60" size="sm" data-test="provider-health-hour">
              {{ t("providerHealth.window1h") }}
            </OToggleGroupItem>
          </OToggleGroup>
          <div class="min-w-0 flex-1 max-md:min-w-40">
            <OSearchInput
              v-model="search"
              clearable
              class="w-full"
              :placeholder="t('providerHealth.search')"
              data-test="provider-health-search"
            />
          </div>
        </div>
      </template>
      <template #toolbar-trailing>
        <ORefreshButton
          layout="inline"
          variant="outline"
          :last-run-at="query.dataUpdatedAt.value || null"
          :loading="query.isFetching.value"
          :disabled="!org"
          data-test="provider-health-refresh"
          @click="refresh"
        />
      </template>
      <template #cell-provider="{ row }">
        <OButton
          variant="ghost-primary"
          size="sm"
          icon-right="arrow-forward"
          data-test="provider-health-spans"
          @click="openSpans(row.provider)"
        >
          {{ raw(row.provider) }}
        </OButton>
      </template>
      <template #error>
        <OEmptyState preset="load-error" data-test="provider-health-error" @action="refresh" />
      </template>
      <template #empty>
        <OEmptyState
          v-if="search.trim()"
          preset="no-search-results"
          data-test="provider-health-filter-empty"
          @action="search = ''"
        />
        <OEmptyState v-else :title="t('providerHealth.empty')" data-test="provider-health-empty" />
      </template>
    </OTable>
  </OPageLayout>
</template>
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useOrgId } from "@/composables/query/useOrgId";
import { useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { isAxiosError } from "axios";
import { raw, useI18nTyped, type I18nText } from "@/types/i18n";
import OButton from "@/lib/core/Button/OButton.vue";
import OPageLayout from "@/lib/core/PageLayout/OPageLayout.vue";
import OToggleGroup from "@/lib/core/ToggleGroup/OToggleGroup.vue";
import OToggleGroupItem from "@/lib/core/ToggleGroup/OToggleGroupItem.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import OTable from "@/lib/core/Table/OTable.vue";
import type { OTableColumnDef } from "@/lib/core/Table/OTable.types";
import OSearchInput from "@/lib/forms/SearchInput/OSearchInput.vue";
import { b64EncodeUnicode, formatTimeWithSuffix } from "@/utils/formatters";
import { sqlEquals } from "@/utils/query/sqlFilterBuilder";
import {
  PROVIDER_HTTP,
  PROVIDER_STREAM,
  providerHealthQuery,
  type ProviderRow,
} from "@/services/provider_health.queries";

const { t } = useI18nTyped();
const router = useRouter();
const org = useOrgId();
const search = ref("");
const minutes = ref(15);
const end = ref(Date.now() * 1000);
const start = computed(() => end.value - minutes.value * 60_000_000);
watch(org, () => {
  search.value = "";
  end.value = Date.now() * 1000;
});

const query = useQuery(computed(() => providerHealthQuery(org.value, start.value, end.value)));
const forbidden = computed(
  () => isAxiosError(query.error.value) && query.error.value.response?.status === 403,
);

const rows = computed(() => {
  const filter = search.value.trim().toLowerCase();
  if (query.isError.value) return [];
  return (query.data.value ?? []).filter((row) => row.provider.toLowerCase().includes(filter));
});

function setWindow(value: unknown) {
  if (value !== 15 && value !== 60) return;
  minutes.value = value;
  end.value = Date.now() * 1000;
}

function refresh() {
  const now = Date.now() * 1000;
  if (now === end.value) void query.refetch();
  else end.value = now;
}

function openSpans(provider: string) {
  const filter = `${sqlEquals("service_name", provider)} AND ${PROVIDER_HTTP}`;
  void router.push({
    name: "traces",
    query: {
      org_identifier: org.value,
      stream: PROVIDER_STREAM,
      "run-query": "true",
      tab: "spans",
      from: String(start.value),
      to: String(end.value),
      query: b64EncodeUnicode(filter),
    },
  });
}

function metric(
  id: Exclude<keyof ProviderRow, "provider">,
  header: I18nText,
  size: number,
): OTableColumnDef<ProviderRow> {
  const latency = id === "p50_us" || id === "p95_us";
  return {
    id,
    accessorKey: id,
    header,
    size,
    sortable: true,
    hideable: true,
    sortUndefined: "last",
    meta: {
      align: "right",
      format: (value: number | null | undefined) =>
        value == null ? "—" : latency ? formatTimeWithSuffix(value) : value.toLocaleString(),
    },
  };
}

const columns = computed<OTableColumnDef<ProviderRow>[]>(() => [
  {
    id: "provider",
    accessorKey: "provider",
    header: t("providerHealth.provider"),
    size: 220,
    sortable: true,
    hideable: false,
  },
  metric("calls", t("providerHealth.calls"), 95),
  metric("p50_us", raw("P50"), 85),
  metric("p95_us", raw("P95"), 85),
  metric("http_5xx", raw("HTTP 5xx"), 106),
  metric("timeouts", t("providerHealth.timeouts"), 116),
  metric("no_status", t("providerHealth.noStatus"), 212),
  metric("not_found", raw("HTTP 404"), 106),
  metric("other_4xx", t("providerHealth.other4xx"), 126),
]);
</script>
