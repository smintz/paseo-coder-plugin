# Coder plugin for Paseo

Use your [Coder](https://coder.com) workspaces as [Paseo](https://paseo.sh) hosts. The plugin lists your workspaces, starts stopped ones, installs and starts Paseo inside them, and adds each workspace agent as a host, so you can run agents in the workspace from any Paseo client, including mobile.

It talks only to the Coder API. No `coder` CLI or SSH is needed on any machine.

## Requirements

- Paseo 0.21.3 or later, with plugins enabled (Settings > Plugins > Enable plugins).
- A Coder deployment with a wildcard apps domain (`CODER_WILDCARD_ACCESS_URL`). Deployments that use Coder's built-in tunnel have one.
- Workspace agents running Linux or macOS, with Node.js 22.16 or later on the login shell's `PATH`.

## Install

```bash
paseo plugin install git:smintz/paseo-coder-plugin
```

Update later with `paseo plugin update coder`.

## Set up

1. Create a token in Coder: open your deployment, then **Account > Tokens** (`<deployment>/settings/tokens`), or run `coder tokens create`.
2. In Paseo, open **Settings > Plugins > Coder > Connection** and enter the deployment URL and the token.

If the settings are empty, the plugin falls back to `CODER_URL` and `CODER_SESSION_TOKEN` in the daemon's environment, then to a `coder login` session on the daemon machine.

## Use

Open **Coder** in the sidebar, or run "Coder: connect to a workspace" from the Command Center.

- **Start** starts a stopped workspace.
- **Connect** adds the workspace agent as a Paseo host. If Paseo isn't installed in the workspace, the row offers **Install Paseo**, which installs the same CLI version as your daemon.
- **Disconnect** removes the host. The workspace keeps running.

## How it works

The plugin runs on your Paseo daemon. On Connect it:

1. Runs a short script in the agent through Coder's terminal (PTY) API to check for Node.js and Paseo, and installs Paseo if you ask it to.
2. Adds the Coder app hostname to the workspace's `daemon.hostnames` and starts or reloads its Paseo daemon.
3. Opens a tunnel on `127.0.0.1` on the daemon machine. It forwards to the agent's Paseo port through Coder's workspace-app proxy and adds your token to each request.
4. Registers the tunnel as a connected host. Paseo clients reach it through your daemon.

Tunnels reopen on the same ports when the plugin or daemon restarts.

## Limits

- Hosts go through the daemon that runs this plugin. When that machine is offline, its Coder hosts are unavailable too.
- Deployments without a wildcard apps domain aren't supported yet.
- Windows agents aren't supported yet.
- Only workspaces you own are listed.

## Security

- The token is stored in the plugin's settings on the daemon as plain JSON, readable by clients of that daemon. Use a dedicated token.
- The token is sent only to your Coder deployment. The app proxy passes it through to the workspace's Paseo daemon.
- Any process on the daemon machine can use an open tunnel port.

## Development

```bash
npm install
npm run typecheck
node server/tunnel.test.mjs
node server/bootstrap.test.mjs
paseo plugin install "$PWD"      # install from this folder
paseo plugin reload coder        # after each change
paseo plugin logs coder
```

| Path | Runs in |
| --- | --- |
| `index.client.tsx`, `client/` | The Paseo app (React Native) |
| `index.server.ts`, `server/` | The daemon's plugin process |
| `shared/` | Both: RPC and settings contracts |

`OVERVIEW.md` is the plugin's listing page for the Paseo registry.
