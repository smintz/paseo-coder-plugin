import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { CoderSettingsScreen } from "./client/settings";
import { WorkspacesScreen } from "./client/workspaces";

function CoderItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Container"
      active={currentScreen?.screenId === "workspaces"}
      onPress={() => openScreen({ screenId: "workspaces" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "workspaces", title: "Coder", Component: WorkspacesScreen });
  client.addSettingsScreen({ id: "connection", title: "Connection", icon: "KeyRound", Component: CoderSettingsScreen });
  client.addSidebarHeaderItem({ id: "workspaces", title: "Coder", Component: CoderItem });
  client.addCommandCenterItem({
    id: "open-workspaces",
    title: "Coder: connect to a workspace",
    icon: "Container",
    context: "global",
    onSelect: ({ openScreen }) => openScreen({ screenId: "workspaces" }),
  });
  return () => {};
}
