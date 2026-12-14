import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { z } from "zod";
import {
  connectAgentRpc,
  disconnectAgentRpc,
  dismissJobRpc,
  installPaseoRpc,
  listWorkspacesRpc,
  startWorkspaceRpc,
} from "../shared/coder";

type Theme = PluginScreenProps["theme"];
type Workspace = z.infer<typeof listWorkspacesRpc.output>["workspaces"][number];
type Agent = Workspace["agents"][number];

const QUERY_KEY = ["coder", "workspaces"];
// Build states where the workspace is changing and the list should refresh quickly.
const TRANSITIONING = new Set(["pending", "starting", "stopping", "deleting", "canceling"]);

function Button({
  theme,
  label,
  onPress,
  disabled,
  primary,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: primary ? theme.colors.accent : theme.colors.border,
        backgroundColor: primary ? theme.colors.accent : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        style={{
          color: primary ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: theme.fontSize?.sm ?? 13,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function AgentRow({
  theme,
  compact,
  ws,
  agent,
  busy,
  run,
}: {
  theme: Theme;
  compact: boolean;
  ws: Workspace;
  agent: Agent;
  busy: boolean;
  run: (action: () => Promise<unknown>) => void;
}) {
  const connect = useRpc(connectAgentRpc);
  const install = useRpc(installPaseoRpc);
  const disconnect = useRpc(disconnectAgentRpc);
  const dismiss = useRpc(dismissJobRpc);

  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  const danger = { ...muted, color: theme.colors.statusDanger };
  const text = { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 };
  const target = { workspaceId: ws.id, agent: agent.name };
  const { job, host } = agent;
  const running = job?.state === "running";
  const disabled = busy || running;

  return (
    <View style={{ gap: 6 }}>
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          gap: 8,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text style={text}>
            {agent.name} <Text style={muted}>· agent {agent.status}</Text>
          </Text>
          {host ? (
            <Text style={host.error ? danger : muted}>
              Paseo host {host.status}
              {host.tunnel ? "" : " · tunnel closed"}
              {host.error ? `: ${host.error}` : ""}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {host && !host.tunnel ? (
            <Button
              theme={theme}
              label="Reconnect"
              disabled={disabled}
              onPress={() => run(() => connect(target))}
            />
          ) : null}
          {host ? (
            <Button
              theme={theme}
              label="Disconnect"
              disabled={disabled}
              onPress={() => run(() => disconnect({ registrationId: host.registrationId }))}
            />
          ) : (
            <Button
              theme={theme}
              primary
              label="Connect"
              disabled={disabled || agent.status !== "connected"}
              onPress={() => run(() => connect(target))}
            />
          )}
        </View>
      </View>

      {running ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
          <Text style={muted}>{job.step}…</Text>
        </View>
      ) : null}

      {job?.state === "failed" ? (
        <View style={{ gap: 6 }}>
          <Text style={danger} selectable>
            {job.step} failed: {job.error}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button theme={theme} label="Try again" disabled={busy} onPress={() => run(() => connect(target))} />
            <Button
              theme={theme}
              label="Dismiss"
              disabled={busy}
              onPress={() => run(() => dismiss({ owner: ws.owner, workspace: ws.name, agent: agent.name }))}
            />
          </View>
        </View>
      ) : null}

      {job?.state === "needs_install" ? (
        <View style={{ gap: 6, padding: 10, borderRadius: 6, backgroundColor: theme.colors.surface2 }}>
          <Text style={text}>Paseo is not installed in this workspace.</Text>
          {job.canInstall ? (
            <>
              <Text style={muted}>
                Install the Paseo CLI {job.version} with npm (Node.js {job.node}), then connect.
                Installs to the global npm prefix, or to ~/.local if that is not writable.
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  theme={theme}
                  primary
                  label={`Install Paseo ${job.version}`}
                  disabled={busy}
                  onPress={() => run(() => install(target))}
                />
                <Button theme={theme} label="Check again" disabled={busy} onPress={() => run(() => connect(target))} />
              </View>
            </>
          ) : (
            <>
              <Text style={muted}>
                {job.reason} Install Paseo {job.version} in the workspace (for example in its
                template or dev container), then check again.
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button theme={theme} label="Check again" disabled={busy} onPress={() => run(() => connect(target))} />
              </View>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

export function WorkspacesScreen({ theme, layout }: PluginScreenProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const list = useRpc(listWorkspacesRpc);
  const start = useRpc(startWorkspaceRpc);

  const workspaces = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => list({}),
    // Poll fast while a job runs or a workspace is changing, slowly otherwise.
    refetchInterval: (query) => {
      const data = query.state.data;
      const active = data?.workspaces.some(
        (ws) => TRANSITIONING.has(ws.status) || ws.agents.some((a) => a.job?.state === "running"),
      );
      return active ? 2_000 : 10_000;
    },
  });
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onError: (error) => toast.show(String(error), { variant: "error" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  const text = { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}
    >
      {workspaces.data ? <Text style={muted}>{workspaces.data.url}</Text> : null}
      {workspaces.isPending ? <Text style={muted}>Loading Coder workspaces…</Text> : null}
      {workspaces.error ? (
        <Text style={{ ...text, color: theme.colors.statusDanger }} selectable>
          {String(workspaces.error)}
        </Text>
      ) : null}
      {workspaces.data?.workspaces.length === 0 ? (
        <Text style={muted}>You have no Coder workspaces.</Text>
      ) : null}

      {workspaces.data?.workspaces.map((ws) => (
        <View
          key={ws.id}
          style={{ padding: 12, gap: 10, borderRadius: 8, backgroundColor: theme.colors.surface1 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ ...text, fontWeight: "600", flex: 1 }}>{ws.name}</Text>
            {TRANSITIONING.has(ws.status) ? (
              <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
            ) : null}
            <Text style={muted}>{ws.status}</Text>
            {ws.status === "stopped" || ws.status === "failed" ? (
              <Button
                theme={theme}
                label="Start"
                disabled={action.isPending}
                onPress={() => action.mutate(() => start({ workspaceId: ws.id }))}
              />
            ) : null}
          </View>

          {ws.agents.map((agent) => (
            <AgentRow
              key={agent.name}
              theme={theme}
              compact={layout.compact}
              ws={ws}
              agent={agent}
              busy={action.isPending}
              run={(fn) => action.mutate(fn)}
            />
          ))}
        </View>
      ))}
    </ScrollView>
  );
}
