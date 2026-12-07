// Registration scaffolding adapted and modified from Paseo CLI 0.19.2.
// Copyright (c) 2025-present Mohamed Boudra. Apache-2.0; see NOTICE and LICENSES/.
import type {
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { BrowserAgentPanel, BrowserControls } from "./client/controls";
import { BrowserSettingsScreen } from "./client/settings";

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
    title: "Ego 浏览器",
    Component: BrowserScreen,
  });
  client.addSidebarHeaderItem({
    id: "browser",
    title: "Ego 浏览器",
    Component: BrowserItem,
  });
  client.addSettingsScreen({
    id: "browser-settings",
    title: "浏览器配置",
    icon: "Globe",
    Component: BrowserSettingsScreen,
  });
  client.addAgentPanel({
    id: "ego-browser",
    title: "Ego 浏览器",
    icon: "Globe",
    Component: BrowserAgentPanel,
  });
  return () => {};
}
