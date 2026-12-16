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
  <div class="min-w-0 overflow-x-auto" data-test="curator-balance-matrix">
    <table class="border-separate border-spacing-1">
      <thead>
        <tr>
          <th />
          <th
            v-for="(pod, i) in matrix.pods"
            :key="pod"
            class="text-text-secondary px-1.5 text-center text-xs font-medium whitespace-nowrap"
          >
            <span class="inline-flex items-center gap-1">
              <span
                class="size-2 rounded-full"
                :style="{ background: `var(${podColorToken(palette ? palette.indexOf(pod) : i)})` }"
              />
              {{ pod }}
            </span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="client in matrix.clients"
          :key="`${client.service}|${client.pod}`"
          :data-test="`curator-balance-matrix-row-${client.pod}`"
        >
          <th class="pe-2.5 text-start text-xs font-normal whitespace-nowrap">
            <span class="text-text-heading block font-semibold">{{ client.service }}</span>
            <span class="text-text-secondary"
              >{{ client.pod }} · {{ formatCount(client.total) }}</span
            >
          </th>
          <td v-for="(calls, i) in client.calls" :key="i" class="p-0">
            <div
              class="rounded-default flex h-12 w-28 flex-col items-center justify-center border tabular-nums"
              :style="canScore(client.calls) ? cellStyle(calls / client.total) : undefined"
            >
              <span class="text-text-heading text-sm font-semibold">{{ formatCount(calls) }}</span>
              <span class="text-text-secondary text-2xs">
                {{ formatShare(client.total ? calls / client.total : 0) }}
              </span>
            </div>
          </td>
        </tr>
        <tr data-test="curator-balance-matrix-totals">
          <th class="text-text-secondary pe-2.5 text-start text-xs font-medium whitespace-nowrap">
            {{ t("curatorBalance.perPodTotal") }}
          </th>
          <th
            v-for="(total, i) in matrix.totals"
            :key="i"
            class="text-text-heading text-center text-xs font-semibold tabular-nums"
          >
            {{ formatCount(total) }} · {{ formatShare(matrix.total ? total / matrix.total : 0) }}
          </th>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { useI18nTyped, raw, type I18nText } from "@/types/i18n";
import { canScore, deviation, type Matrix } from "./curatorBalance";
import { podColorToken, formatShare } from "./podColors";

const props = defineProps<{ matrix: Matrix; palette?: string[] }>();

const { t } = useI18nTyped();

const formatCount = (n: number): I18nText => raw(Math.round(n).toLocaleString());

const cellStyle = (share: number) => {
  const bad = Math.round(deviation(share, props.matrix.pods.length) * 100);
  const tone = `color-mix(in oklab, var(--color-status-negative) ${bad}%, var(--color-status-positive))`;
  return {
    background: `color-mix(in oklab, ${tone} 22%, var(--color-surface-base))`,
    borderColor: `color-mix(in oklab, ${tone} 55%, var(--color-surface-base))`,
  };
};
</script>
