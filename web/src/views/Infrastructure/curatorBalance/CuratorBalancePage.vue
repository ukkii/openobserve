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
    scroll
    data-test="curator-balance-page"
    :title="t('menu.curatorBalance')"
    :subtitle="subtitle"
    icon="compare-arrows"
  >
    <template #actions>
      <OSelect
        class="w-52 max-lg:w-36 max-md:w-28"
        size="sm"
        searchable
        :loading="servicesQuery.isPending.value"
        :model-value="service"
        :options="serviceOptions"
        :aria-label="t('curatorBalance.service')"
        data-test="curator-balance-service"
        @update:model-value="setService"
      />
      <OToggleGroup
        :model-value="windowId"
        mobile-dropdown
        data-test="curator-balance-window"
        @update:model-value="setWindow"
      >
        <OToggleGroupItem
          v-for="w in CURATOR_WINDOWS"
          :key="w.id"
          :value="w.id"
          size="sm"
          :data-test="`curator-balance-window-${w.id}`"
        >
          {{ windowLabels[w.id] }}
        </OToggleGroupItem>
      </OToggleGroup>
      <ORefreshButton
        layout="inline"
        variant="outline"
        :loading="refreshing"
        data-test="curator-balance-refresh"
        @click="refresh"
      />
    </template>

    <OEmptyState
      v-if="servicesQuery.isError.value"
      variant="error"
      :title="t('curatorBalance.listFailed')"
      :action-label="t('common.retry')"
      data-test="curator-balance-service-error"
      @action="servicesQuery.refetch()"
    />
    <div class="grid grid-cols-1 gap-4 pb-4 lg:grid-cols-2">
      <section
        class="bg-surface-base border-border-default rounded-surface flex min-w-0 flex-col gap-3 border p-4"
        data-test="curator-balance-matrix-panel"
      >
        <div>
          <h2 class="text-text-heading text-base font-semibold">
            {{ t("curatorBalance.matrixTitle") }}
          </h2>
          <p class="text-text-secondary text-xs">{{ t("curatorBalance.matrixHint") }}</p>
        </div>
        <OEmptyState
          v-if="matrixEnabled && matrixQuery.isError.value"
          variant="error"
          :title="t('curatorBalance.loadFailed')"
          :action-label="t('common.retry')"
          data-test="curator-balance-matrix-error"
          @action="matrixQuery.refetch()"
        />
        <OSkeleton v-else-if="minutesLoading" variant="button" class="h-48 w-full" />
        <p
          v-else-if="!matrixEnabled"
          class="text-text-secondary py-8 text-center text-sm"
          data-test="curator-balance-matrix-unavailable"
        >
          {{
            minutesQuery.isError.value ? t("curatorBalance.loadFailed") : t("curatorBalance.noGrpc")
          }}
        </p>
        <template
          v-else-if="matrixQuery.isPending.value || (matrixQuery.isFetching.value && !matrix)"
        >
          <p class="text-text-secondary text-xs" data-test="curator-balance-matrix-progress">
            {{ t("curatorBalance.matrixProgress", { done: progress.done, total: progress.total }) }}
          </p>
          <OSkeleton variant="button" class="h-48 w-full" />
        </template>
        <p
          v-else-if="!matrix || !matrix.clients.length"
          class="text-text-secondary py-8 text-center text-sm"
        >
          {{ t("curatorBalance.noMatches") }}
        </p>
        <template v-else>
          <CuratorBalanceMatrix :matrix="matrix" :palette="stripPods" />
          <div class="text-text-secondary flex items-center gap-2 text-xs">
            <span>{{ t("curatorBalance.scaleEven") }}</span>
            <span class="bg-gradient-balance-scale h-2.5 w-40 rounded-full" />
            <span>{{ t("curatorBalance.scaleSkewed") }}</span>
          </div>
        </template>
      </section>

      <section
        class="bg-surface-base border-border-default rounded-surface flex min-w-0 flex-col gap-4 border p-4"
        data-test="curator-balance-shares-panel"
      >
        <div>
          <h2 class="text-text-heading text-base font-semibold">
            {{ t("curatorBalance.sharesTitle") }}
          </h2>
          <p class="text-text-secondary text-xs">{{ sharesHint }}</p>
        </div>
        <OEmptyState
          v-if="minutesQuery.isError.value"
          variant="error"
          :title="t('curatorBalance.loadFailed')"
          :action-label="t('common.retry')"
          data-test="curator-balance-shares-error"
          @action="minutesQuery.refetch()"
        />
        <template v-else>
          <PodShareStrip
            v-for="item in strips"
            :key="item.proto"
            :proto="item.proto"
            :title="item.title"
            :strip="item.strip"
            :palette="stripPods"
            :loading="minutesLoading"
          />
          <div
            v-if="stripPods.length"
            class="text-text-secondary flex flex-wrap items-center gap-3 text-xs"
          >
            <span v-for="(pod, i) in stripPods" :key="pod" class="inline-flex items-center gap-1">
              <span
                class="rounded-default size-2.5"
                :style="{ background: `var(${podColorToken(i)})` }"
              />
              {{ pod }}
            </span>
            <span class="inline-flex items-center gap-1">
              <span class="bg-status-negative h-1 w-2.5" />
              {{ t("curatorBalance.starvedLegend") }}
            </span>
            <span>{{ t("curatorBalance.evenLegend") }}</span>
          </div>
        </template>
      </section>
    </div>
  </OPageLayout>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useOrgId } from "@/composables/query/useOrgId";
import OSelect from "@/lib/forms/Select/OSelect.vue";
import { useQuery } from "@tanstack/vue-query";
import { useI18nTyped, raw, type I18nText } from "@/types/i18n";
import OPageLayout from "@/lib/core/PageLayout/OPageLayout.vue";
import OToggleGroup from "@/lib/core/ToggleGroup/OToggleGroup.vue";
import OToggleGroupItem from "@/lib/core/ToggleGroup/OToggleGroupItem.vue";
import ORefreshButton from "@/lib/core/RefreshButton/ORefreshButton.vue";
import OEmptyState from "@/lib/core/EmptyState/OEmptyState.vue";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import {
  balanceServicesQuery,
  curatorMatrixQuery,
  curatorMinutesQuery,
  curatorReplicasQuery,
} from "@/services/curator_balance.queries";
import CuratorBalanceMatrix from "./CuratorBalanceMatrix.vue";
import PodShareStrip from "./PodShareStrip.vue";
import { podColorToken } from "./podColors";
import {
  selectedService,
  type Proto,
  CURATOR_WINDOWS,
  buildMatrix,
  buildStrip,
  windowRange,
  type CuratorWindow,
} from "./curatorBalance";

const { t } = useI18nTyped();

const route = useRoute();
const router = useRouter();

const orgId = useOrgId();
const service = computed(() => selectedService(route.query.service));
const setService = (value: unknown) => {
  if (typeof value !== "string" || value === service.value) return;
  router.replace({ query: { ...route.query, service: value } });
};

const windowId = computed<CuratorWindow["id"]>(() => {
  const id = String(route.query.window ?? "1h");
  return CURATOR_WINDOWS.some((w) => w.id === id) ? (id as CuratorWindow["id"]) : "1h";
});
const windowLabels = computed<Record<CuratorWindow["id"], I18nText>>(() => ({
  "15m": t("curatorBalance.window15m"),
  "1h": t("curatorBalance.window1h"),
  "6h": t("curatorBalance.window6h"),
  "24h": t("curatorBalance.window24h"),
  "3d": t("curatorBalance.window3d"),
}));
const nowUs = ref(Date.now() * 1000);
const range = computed(() =>
  windowRange(
    CURATOR_WINDOWS.find((w) => w.id === windowId.value)!,
    nowUs.value,
  ),
);

const setWindow = (id: unknown) => {
  if (typeof id !== "string" || id === windowId.value) return;
  router.replace({ query: { ...route.query, window: id } });
};

const refresh = () => {
  nowUs.value = Date.now() * 1000;
};
watch([orgId, windowId], refresh);

const progress = reactive({ done: 0, total: 0 });
const onProgress = (done: number, total: number) => {
  progress.done = done;
  progress.total = total;
};

const servicesQuery = useQuery(
  computed(() => balanceServicesQuery(orgId.value, range.value.start, range.value.end)),
);
const serviceOptions = computed(() =>
  [...new Set([service.value, ...(servicesQuery.data.value ?? [])])].map((value) => ({
    value,
    label: raw(value),
  })),
);
const minutesQuery = useQuery(
  computed(() =>
    curatorMinutesQuery(orgId.value, service.value, range.value.start, range.value.end),
  ),
);
const minutesLoading = computed(() => minutesQuery.isPending.value);
const strips = computed(() => {
  const rows = minutesQuery.data.value ?? [];
  const protocols: Proto[] = ["http", "grpc"];
  if (rows.some((row) => row.proto === "other")) protocols.push("other");
  return protocols.map((proto) => ({
    proto,
    title: proto === "other" ? t("curatorBalance.other") : raw(proto === "http" ? "HTTP" : "gRPC"),
    strip: buildStrip(rows, proto, range.value.start, range.value.end),
  }));
});
const stripPods = computed(() => [...new Set(strips.value.flatMap((item) => item.strip.pods))]);

const grpcStrip = computed(() => strips.value.find((item) => item.proto === "grpc")?.strip);
const matrixEnabled = computed(
  () => !!orgId.value && minutesQuery.isSuccess.value && !!grpcStrip.value?.minutes,
);
const matrixQuery = useQuery(
  computed(() => ({
    ...curatorMatrixQuery(
      orgId.value,
      service.value,
      range.value.start,
      range.value.end,
      onProgress,
    ),
    enabled: matrixEnabled.value,
  })),
);
const replicasQuery = useQuery(
  computed(() => curatorReplicasQuery(orgId.value, service.value, range.value.end)),
);

const matrix = computed(() =>
  matrixQuery.data.value ? buildMatrix(matrixQuery.data.value, grpcStrip.value?.pods) : null,
);
const sharesHint = computed<I18nText>(() => {
  const perColumn = strips.value[0].strip.minutesPerColumn;
  return perColumn > 1
    ? t("curatorBalance.sharesHintFolded", { minutes: perColumn })
    : t("curatorBalance.sharesHint");
});

const subtitle = computed<I18nText | undefined>(() => {
  if (!minutesQuery.isSuccess.value) return undefined;
  const replicas = replicasQuery.data.value;
  const pods = stripPods.value.length;
  if (replicas == null) return t("curatorBalance.subtitlePods", { pods }, pods);
  return t("curatorBalance.subtitle", { replicas, pods }, replicas);
});

const refreshing = computed(() => matrixQuery.isFetching.value || minutesQuery.isFetching.value);
</script>
