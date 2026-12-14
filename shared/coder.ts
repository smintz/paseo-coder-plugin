import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Stored as plain host-side JSON and readable by clients of this daemon: use a dedicated token.
export const coderSettings = defineSettings({
  id: "connection",
  scope: "host",
  version: 1,
  schema: z.object({
    url: z.string().default(""),
    token: z.string().default(""),
  }),
});

/** A connect or install job running on the daemon for one agent. */
export const agentJobSchema = z.object({
  state: z.enum(["running", "failed", "needs_install"]),
  step: z.string(),
  error: z.string().optional(),
  /** needs_install: the Paseo CLI version that would be installed. */
  version: z.string().optional(),
  node: z.string().nullable().optional(),
  canInstall: z.boolean().optional(),
  reason: z.string().optional(),
});
export type AgentJob = z.infer<typeof agentJobSchema>;

const agentTarget = z.object({ workspaceId: z.string(), agent: z.string() });

export const listWorkspacesRpc = defineRpc({
  name: "coder.workspaces.list",
  input: z.object({}),
  output: z.object({
    url: z.string(),
    workspaces: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        owner: z.string(),
        status: z.string(),
        agents: z.array(
          z.object({
            name: z.string(),
            status: z.string(),
            job: agentJobSchema.nullable(),
            // The Paseo host registered for this agent, if any.
            host: z
              .object({
                registrationId: z.string(),
                status: z.string(),
                error: z.string().nullable(),
                tunnel: z.boolean(),
              })
              .nullable(),
          }),
        ),
      }),
    ),
  }),
});

export const startWorkspaceRpc = defineRpc({
  name: "coder.workspaces.start",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

// Connect and install start a job and return at once; progress shows up in the list.
export const connectAgentRpc = defineRpc({
  name: "coder.agents.connect",
  input: agentTarget,
  output: z.object({ ok: z.literal(true) }),
});

export const installPaseoRpc = defineRpc({
  name: "coder.agents.install",
  input: agentTarget,
  output: z.object({ ok: z.literal(true) }),
});

export const dismissJobRpc = defineRpc({
  name: "coder.agents.dismiss",
  input: z.object({ owner: z.string(), workspace: z.string(), agent: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});

export const disconnectAgentRpc = defineRpc({
  name: "coder.agents.disconnect",
  input: z.object({ registrationId: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});
