// Registration scaffolding adapted and modified from Paseo CLI 0.19.2.
// Copyright (c) 2025-present Mohamed Boudra. Apache-2.0; see NOTICE and LICENSES/.
import {
  defineTranslations,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { BrowserAgentPanel, BrowserControls } from "./client/controls";
import { BrowserSettingsScreen } from "./client/settings";
import { settingsLabels } from "./client/settings-translations";

const labels = defineTranslations({
  resources: {
    en: { browser: "Ego browser" },
    "zh-CN": { browser: "Ego 浏览器" },
  },
});

function BrowserItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Globe"
      active={currentScreen?.screenId === "browser"}
      onPress={() => openScreen({ screenId: "browser" })}
    />
  );
}

function BrowserScreen({ theme, layout, host }: PluginScreenProps) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24 }}
    >
      <BrowserControls theme={theme} host={host} />
    </ScrollView>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({
    id: "browser",
    title: labels.message("browser"),
    Component: BrowserScreen,
  });
  client.addSidebarHeaderItem({
    id: "browser",
    title: labels.message("browser"),
    Component: BrowserItem,
  });
  client.addSettingsScreen({
    id: "browser-settings",
    title: settingsLabels.message("title"),
    icon: "Globe",
    Component: BrowserSettingsScreen,
  });
  client.addAgentPanel({
    id: "ego-browser",
    title: labels.message("browser"),
    icon: "Globe",
    Component: BrowserAgentPanel,
  });
  return () => {};
}
