import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  closeTunnels,
  connectAgent,
  disconnectAgent,
  dismissJob,
  installPaseo,
  listWorkspaces,
  restoreTunnels,
  startWorkspace,
  useSettings,
} from "./server/coder";
import {
  coderSettings,
  connectAgentRpc,
  disconnectAgentRpc,
  dismissJobRpc,
  installPaseoRpc,
  listWorkspacesRpc,
  startWorkspaceRpc,
} from "./shared/coder";

export default function contribute(server: PluginServerContext) {
  const stopSettings = useSettings(server.registerSettings(coderSettings));
  server.handle(listWorkspacesRpc, (_input, { paseo }) => listWorkspaces(paseo));
  server.handle(startWorkspaceRpc, ({ workspaceId }) => startWorkspace(workspaceId));
  server.handle(connectAgentRpc, (input, { paseo }) => connectAgent(paseo, input));
  server.handle(installPaseoRpc, (input, { paseo }) => installPaseo(paseo, input));
  server.handle(dismissJobRpc, async (input) => dismissJob(input));
  server.handle(disconnectAgentRpc, ({ registrationId }, { paseo }) =>
    disconnectAgent(paseo, registrationId),
  );
  void restoreTunnels();
  return async () => {
    stopSettings();
    await closeTunnels();
  };
}
