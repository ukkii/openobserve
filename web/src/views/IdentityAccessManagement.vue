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
  <!-- Grouped left rail (prototype admin model): the rail is always present;
       the chosen section renders its own page (header + table) to the right. -->
  <OPageLayout bleed :sidebar-width="230" data-test="iam-page">
    <template #sidebar>
      <SectionRail :groups="sectionGroups" :active-key="activeSection" :title="t('menu.iam')" />
    </template>
    <section class="h-full min-h-0 min-w-0 overflow-y-auto">
      <RouterView v-slot="{ Component }">
        <OAccessBoundary>
          <component :is="Component" />
        </OAccessBoundary>
      </RouterView>
    </section>
  </OPageLayout>
</template>

<script setup lang="ts">
import OPageLayout from "@/lib/core/PageLayout/OPageLayout.vue";
import SectionRail from "@/components/common/SectionRail.vue";
import OAccessBoundary from "@/components/access/OAccessBoundary.vue";
import { type SectionHubGroup } from "@/components/common/SectionHub.vue";
import { computed, watch } from "vue";
import { raw, useI18nTyped } from "@/types/i18n";
import { useStore } from "vuex";
import { useBuiltInRole } from "@/composables/useBuiltInRole";
import { useRouter, useRoute, RouterView } from "vue-router";

const store = useStore();
const { isViewer } = useBuiltInRole();
const { t } = useI18nTyped();
const router = useRouter();
const route = useRoute();

const orgQuery = computed(() => ({
  org_identifier: store.state.selectedOrganization?.identifier,
}));

// Route name → section key (drill-down editors map back to their section).
const routeToIamTab: Record<string, string> = {
  users: "users",
  serviceAccounts: "serviceAccounts",
  ingestionTokens: "ingestionTokens",
  syntheticsTokens: "syntheticsTokens",
  mcpServer: "mcpServer",
  organizations: "organizations",
};
const activeSection = computed(() => routeToIamTab[route.name as string] ?? "");

const sectionGroups = computed<SectionHubGroup[]>(() => {
  const svc = store.state.zoConfig.service_account_enabled ?? true;
  const canManage = !isViewer.value;

  const groups: SectionHubGroup[] = [
    {
      label: t("iam.sectionAccess"),
      items: [
        {
          key: "users",
          label: t("iam.basicUsers"),
          description: t("iam.usersDesc"),
          icon: "person",
          to: { name: "users", query: orgQuery.value },
          visible: canManage,
          dataTest: "iam-users-tab",
        },
        {
          key: "serviceAccounts",
          label: t("iam.serviceAccounts"),
          description: t("iam.serviceAccountsDesc"),
          icon: "manage-accounts",
          to: { name: "serviceAccounts", query: orgQuery.value },
          visible: canManage && svc,
          dataTest: "iam-service-accounts-tab",
        },
        {
          key: "ingestionTokens",
          label: t("iam.ingestionTokens"),
          description: t("iam.ingestionTokensDesc"),
          icon: "key",
          to: { name: "ingestionTokens", query: orgQuery.value },
          visible: canManage,
          dataTest: "iam-ingestion-tokens-tab",
        },
        {
          key: "syntheticsTokens",
          label: t("iam.syntheticsTokens"),
          description: t("iam.syntheticsTokensDesc"),
          icon: "key",
          to: { name: "syntheticsTokens", query: orgQuery.value },
          visible: canManage && store.state.zoConfig?.synthetics_enabled !== false,
          dataTest: "iam-synthetics-tokens-tab",
        },
        {
          key: "mcpServer",
          label: t("iam.mcpServerLabel"),
          description: t("iam.mcpServerDesc", { product: raw("Model Context Protocol") }),
          icon: "mcp",
          to: { name: "mcpServer", query: orgQuery.value },
          // No `visible` gate: the MCP endpoint is served by every edition, so
          // the card shows on OSS too. See the route comment in
          // useEnterpriseRoutes.ts.
          dataTest: "iam-mcp-server-tab",
        },
      ],
    },
    {
      label: t("iam.sectionOrganization"),
      items: [
        {
          key: "organizations",
          label: t("iam.organizations"),
          description: t("iam.organizationsDesc"),
          icon: "corporate-fare",
          to: { name: "organizations", query: orgQuery.value },
          dataTest: "iam-organizations-tab",
        },
      ],
    },
  ];
  return groups;
});

// The IAM root has no landing page; viewers only have the MCP section.
watch(
  () => route.name,
  (name) => {
    if (name === "iam") {
      // .catch: in unit tests the mounted router may not register child routes;
      // a rejected navigation must not surface as an unhandled error.
      const first = isViewer.value ? "mcpServer" : "users";
      Promise.resolve(router.replace({ name: first, query: orgQuery.value })).catch(() => {});
    }
  },
  { immediate: true },
);
</script>
