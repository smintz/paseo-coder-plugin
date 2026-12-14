Connect Paseo to your Coder workspaces. The plugin lists your workspaces from the Coder API, starts stopped ones, and adds each workspace agent as a Paseo host, so you can run agents inside the workspace.

## How it works

Open **Coder** in the sidebar or from the Command Center. Each workspace shows its build status and its agents.

- **Start** asks Coder to start a stopped workspace.
- **Connect** checks the agent for Node.js and the Paseo CLI. If Paseo is missing, the row offers **Install Paseo**, which installs the same CLI version as your daemon with npm (globally, or under `~/.local` when the global prefix is not writable). Connect then starts the Paseo daemon in the agent through Coder's terminal API, opens a tunnel, and saves it as a Paseo host. The tunnel is a listener on `127.0.0.1` on the daemon machine. It forwards to the agent's port 6767 through Coder's workspace-app proxy, adding your Coder token. No `coder` CLI or SSH is needed.
- **Disconnect** removes the saved host and closes its tunnel. It does not stop the workspace or its daemon.

Tunnels reopen on the same port when the plugin or daemon restarts.

## Setup

- Your Coder deployment needs a wildcard apps domain (`CODER_WILDCARD_ACCESS_URL`). Deployments that use Coder's built-in tunnel have one.
- In Settings > Plugins > Coder, enter the deployment URL and a session token. `CODER_URL` and `CODER_SESSION_TOKEN` in the daemon environment, or a `coder login` session on the daemon machine, are used when the settings are empty.
- Each workspace needs Node.js 22.16 or later on the login shell's `PATH`. The plugin can install the Paseo CLI (`@getpaseo/cli`) for you, or you can preinstall it in your template.
- Workspace agents must run Linux or macOS. Windows agents are not supported yet.
- Requires Paseo 0.21.3 or later. Clients on any OS, including mobile, can use the hosts, because all Coder traffic runs on the daemon.

## Data and permissions

The token is stored in this plugin's settings on the daemon, as plain JSON that clients of the daemon can read. Use a dedicated token. It is sent only to your Coder deployment, and the workspace-app proxy passes it through to the workspace's Paseo daemon. Any process on the daemon machine can use an open tunnel port.

On Connect, the plugin sets `daemon.hostnames` in the workspace's Paseo config to allow the Coder app hostname, then starts or reloads that daemon. It lists only workspaces you own.

## Limits

- The hosts are reached through the daemon that runs this plugin. When that machine is offline, its Coder hosts are unavailable too.
- Deployments without a wildcard apps domain are not supported yet.
