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
  <div class="flex min-w-0 flex-col gap-1" :data-test="`curator-balance-strip-${proto}`">
    <div class="flex items-baseline justify-between gap-2">
      <h3 class="text-text-heading text-sm font-semibold">{{ title }}</h3>
      <span
        v-if="strip && strip.minutes"
        class="text-text-secondary text-xs"
        :data-test="`curator-balance-strip-${proto}-summary`"
      >
        {{
          strip.scoredMinutes
            ? t("curatorBalance.stripSummary", {
                starved: strip.starvedMinutes,
                minutes: strip.scoredMinutes,
                top: formatShare(strip.avgTopShare),
              })
            : t("curatorBalance.insufficient")
        }}
      </span>
    </div>
    <p
      v-if="strip?.incompleteMinutes"
      class="text-text-secondary text-xs"
      :data-test="`curator-balance-strip-${proto}-missing`"
    >
      {{ t("curatorBalance.missing", { count: strip.incompleteMinutes }, strip.incompleteMinutes) }}
    </p>
    <OSkeleton v-if="loading" variant="button" class="h-36 w-full" />
    <p
      v-else-if="!strip || !strip.minutes"
      class="text-text-secondary flex h-36 items-center justify-center text-sm"
    >
      {{ t("curatorBalance.noTraffic") }}
    </p>
    <div v-else class="h-36 min-w-0">
      <!-- ChartRenderer: the strip needs per-column shares and a starved-minute row the dashboard converters cannot express. -->
      <ChartRenderer :data="{ options: chartOptions }" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";
import { useStore } from "vuex";
import { format } from "date-fns";
import { useI18nTyped, raw, type I18nText } from "@/types/i18n";
import OSkeleton from "@/lib/feedback/Skeleton/OSkeleton.vue";
import { escapeHtml } from "@/utils/html";
import { chartColor } from "@/utils/chartTheme";
import { podColorToken, formatShare } from "./podColors";
import type { Proto, Strip } from "./curatorBalance";

const ChartRenderer = defineAsyncComponent(
  () => import("@/components/dashboards/panels/ChartRenderer.vue"),
);

const props = defineProps<{
  proto: Proto;
  title: I18nText;
  strip: Strip | null;
  palette: string[];
  loading: boolean;
}>();

const { t } = useI18nTyped();
const store = useStore();

// The starved marks sit in this band below zero, under the bars.
const STARVED_BAND = -8;

const chartOptions = computed(() => {
  void store.state.theme;
  const strip = props.strip!;
  const n = strip.pods.length;
  const span = strip.columns.length > 1 ? strip.columns[1].ts - strip.columns[0].ts : 60_000_000;
  const labelFormat =
    strip.columns.length &&
    strip.columns[strip.columns.length - 1].ts - strip.columns[0].ts >= 86_400_000_000
      ? "MM-dd HH:mm"
      : "HH:mm";
  const labels = strip.columns.map((c) => format(new Date(c.ts / 1000), labelFormat));
  const totals = strip.columns.map((c) => c.counts.reduce((a, b) => a + b, 0));
  const evenLines = Array.from({ length: Math.max(0, n - 1) }, (_, i) => ({
    yAxis: ((i + 1) * 100) / n,
  }));
  const podSeries = strip.pods.map((pod, i) => ({
    name: pod,
    type: "bar",
    stack: "share",
    barCategoryGap: "10%",
    color: chartColor(podColorToken(props.palette.indexOf(pod))),
    data: strip.columns.map((c, k) => (totals[k] ? (c.counts[i] / totals[k]) * 100 : 0)),
    ...(i === 0
      ? {
          markLine: {
            symbol: "none",
            silent: true,
            animation: false,
            label: { show: false },
            lineStyle: {
              type: "dashed",
              color: chartColor("--color-text-secondary"),
              opacity: 0.6,
            },
            data: evenLines,
          },
        }
      : {}),
  }));
  const starvedSeries = {
    name: t("curatorBalance.starved"),
    type: "scatter",
    symbol: "rect",
    symbolSize: [6, 4],
    color: chartColor("--color-status-negative"),
    data: strip.columns.map((c) => (c.starvedMinutes ? STARVED_BAND / 2 : null)),
    tooltip: { show: false },
  };
  return {
    animation: false,
    grid: { left: 8, right: 8, top: 8, bottom: 4, containLabel: true },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      formatter: (params: { dataIndex: number }[]) => {
        const k = params[0]?.dataIndex ?? 0;
        const column = strip.columns[k];
        const head = format(new Date(column.ts / 1000), "MM-dd HH:mm");
        const until = format(new Date((column.ts + span) / 1000), "HH:mm");
        const lines = strip.pods.map(
          (pod, i) =>
            `${escapeHtml(pod)}: ${column.counts[i].toLocaleString()} · ${formatShare(totals[k] ? column.counts[i] / totals[k] : 0)}`,
        );
        if (column.starvedMinutes) {
          lines.push(
            t(
              "curatorBalance.starvedMinutes",
              { count: column.starvedMinutes },
              column.starvedMinutes,
            ),
          );
        }
        return [`${head}–${until}`, ...lines].join("<br/>");
      },
    },
    legend: { show: false },
    xAxis: {
      type: "category",
      data: labels,
      axisTick: { show: false },
      axisLabel: { hideOverlap: true },
    },
    yAxis: {
      type: "value",
      min: STARVED_BAND,
      max: 100,
      interval: 50,
      axisLabel: { formatter: (v: number) => (v < 0 ? "" : raw(`${v}%`)) },
    },
    series: [...podSeries, starvedSeries],
  };
});
</script>
