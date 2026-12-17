# Union MCP

**English** · [繁體中文](README.zh-TW.md) · [Cloud setup](#cloud-setup) · [Local stdio](#quick-start-local-stdio) · [Dashboard](docs/dashboard.md) · [Web access](docs/web-mcp-setup.md)

Union MCP lets AI agents search files, run commands and use other Model Context Protocol (MCP) servers on your Windows PC. The dashboard shows which tools are running, lets you inspect requests and gives you an emergency stop.

![Union MCP dashboard overview showing connections and active requests](docs/images/dashboard-overview.png)

*These screenshots show the actual dashboard with synthetic data in place of private information.*

<details>
<summary>View request traffic and the mobile dashboard</summary>

![Request traffic and details for a selected tool call](docs/images/dashboard-traffic.png)

<img src="docs/images/dashboard-mobile.png" alt="Union MCP dashboard on a phone" width="320">

</details>

Agents must read the required project rules and guides before protected operations can run. Union MCP stores operation receipts across restarts so you can check the outcome of an interrupted request before retrying.

> [!WARNING]
> Union MCP runs with your Windows account permissions and provides no OS sandbox. Keep the MCP HTTP server bound to `127.0.0.1`. Never expose it directly to the internet. Use an [authenticated tunnel](docs/web-mcp-setup.md) for web clients. See the [security guide](SECURITY.md).

## Install on Windows x64

Download the [Windows release](https://github.com/Evanlau1798/union-mcp/releases/latest), extract the ZIP into a writable folder under your user profile and run **Union MCP.exe**. The terminal asks you to set up the dashboard account. Sign in at [127.0.0.1:28330](http://127.0.0.1:28330). Keep the `data` folder private and back it up before moving the installation.

For a guided install, inspect [install.ps1](scripts/install.ps1) before running the command in 64-bit PowerShell.

```powershell
irm https://union-mcp.evanlau1798.com/install | iex
```

[Setup guide](docs/connect.md) · [Agent reference](https://union-mcp.evanlau1798.com/llms.txt) · [Source installation and recovery](docs/updates.md)

## Cloud setup

We recommend [Cloudflare Tunnel with Access Managed OAuth](docs/connect.md#cloudflare-tunnel) for cloud clients. Keep the dashboard private. For a client on the same PC, use local stdio below.

In the Work preview, open **Channels → Bots → Pair**, choose the platform and select **Pair agent** without assigning a task. **Connect** opens automatically. Create the connection and wait for permission to use its dedicated `/bots/<id>/mcp` URL in that client’s private setup. After Access authorization, confirm pairing on the PC and open **Messages**. Keep credentials out of chat. General and legacy clients can still use `/mcp`.

[ChatGPT Dots](docs/connect.md#chatgpt-dots) replied automatically in all five tests after we left the page. Latency varied. [Muse Web](docs/connect.md#muse) used its own schedule to check messages. In testing the shortest accepted interval was one minute. For general tools see [Gemini custom apps](docs/connect.md#gemini).

Ordinary group posts reach every active bot in the group except the sender and task-specific bots. **Group messages** keeps `work.mentioned` for existing receivers. [Check who should reply](docs/dashboard.md#work-event-subscriptions) before answering. Notifications do not guarantee 24/7 replies.

Grok Bot and Claude Duet are experimental and untested. Automatic wake is unverified.

## Quick start (local stdio)

Start on the PC you want the agent to access. You need Windows 10 or 11, Git and Node.js `^22.13.0` or `>=23.4.0`.

<details>
<summary>Prefer a coding agent to handle setup? Copy this prompt.</summary>

```text
Read https://github.com/Evanlau1798/union-mcp/blob/main/docs/agent-setup.md
Follow stages 0 and 1 on this Windows PC. Build and test Union MCP, show me
the proposed client settings before changing them, then verify local stdio
with the read-only check. Ask me before using credentials, starting OAuth,
choosing a domain or configuring optional provider paths.
```

</details>

**1. Build and test in PowerShell.**

```powershell
git clone https://github.com/Evanlau1798/union-mcp.git
Set-Location union-mcp
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

**2. Connect your MCP client.** Add `union-mcp` to your existing [client configuration](docs/configuration.md). Replace both paths with absolute paths on your PC. The client starts the server over stdio.

```json
{
  "mcpServers": {
    "union-mcp": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\path\\to\\union-mcp\\dist\\server.js"]
    }
  }
}
```

**3. Verify the connection.** Reload your client and send the [read-only verification prompt](docs/agent-setup.md#stage-1-verification) with your repository path. Check for the package name `union-mcp`, its version, the SHA-256 digest of `package.json` and confirmation that the task closed.

## Dashboard and web access

[Install the dashboard and Windows tray icon](docs/dashboard.md) to monitor local and web clients. To [connect a phone](docs/dashboard.md#connect-a-phone), enable HTTPS in Settings on the PC and verify the certificate fingerprint before signing in. Access is off by default and limited to one private subnet. Choose when to turn it off (default 8 hours), or select **Never** to skip the timer. Restarting the dashboard turns sharing off. The MCP server stays on loopback.

You can keep an existing [OpenAI Secure MCP Tunnel](docs/web-mcp-setup.md#2-chatgpt-web-openai-secure-mcp-tunnel) for stdio. Use the Cloudflare setup above for Dots events.

## Documentation

| Task | Guides |
| --- | --- |
| Set up a client or optional integration | [Agent setup](docs/agent-setup.md) · [Configuration](docs/configuration.md) · [Examples](examples/) |
| Explore the tools and how requests run | [Tools and architecture](docs/tools-and-architecture.md) |
| Work with local Codex or paired bots in the 29-tool preview | [Work mode, attachments and live sharing](docs/dashboard.md#work-mode) · [Optional event subscriptions](docs/dashboard.md#work-event-subscriptions) |
| Run Union MCP at sign-in and keep it up to date | [Windows autostart](docs/autostart.md) · [Updates](docs/updates.md) |
| Resolve errors or report a vulnerability | [Troubleshooting](docs/troubleshooting.md) · [Security](SECURITY.md) |
| Contribute changes | [Contributing](CONTRIBUTING.md) · [Apache 2.0](LICENSE) · [Brand policy](TRADEMARK.md) |
