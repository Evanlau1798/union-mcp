# Web MCP setup

## 1. Choose a connection

For cloud apps we recommend [Cloudflare Tunnel with Access Managed OAuth](connect.md#cloudflare-tunnel). For a desktop client on this PC use [local stdio](connect.md#local-stdio). Section 2 covers an alternative private OpenAI stdio tunnel. Section 3 covers manual HTTP configuration.

```text
Cloud client → Access login + OAuth → Tunnel → HTTP on 127.0.0.1
                                              ├─ /mcp             General and legacy clients
                                              └─ /bots/<id>/mcp   Dedicated Work connection
Local client → stdio                           Dashboard stays private
```

| Client | What to do after Cloudflare setup |
|---|---|
| [ChatGPT Dots](connect.md#chatgpt-dots) | Register this plugin’s redirect URI, switch back to DCR, pair, then [test a direct message](dashboard.md#work-event-subscriptions). |
| [Muse](connect.md#muse) | Register Muse’s own callback and test a scheduled check. [Group walkthrough in Traditional Chinese](muse.md). |
| [Gemini](connect.md#gemini) | Add a custom app and check the tools in a new Auto chat. |
| Grok Bot · Experimental | Untested. Check remote MCP and OAuth support before pairing. |
| Claude Duet · Experimental | Untested. Check the inbox manually if the client supports pairing. |

Dots automatically replied in 5/5 tests after we left the page. Each used three Work tool calls, `context.open(inbox_message_id)` → `message.send(ack_reply=true)` → `task_close`. Latency varied. HTTP 200 confirms callback acceptance only. Events only prompt a check. Automatic replies are not guaranteed 24/7.

Muse Web completed Access and OAuth pairing and a scheduled check, reply and close in three tool calls. The shortest interval accepted was 1 minute. Muse rejected 30 seconds. We observed no native MCP Events subscription in Muse. Scheduled checks can be delayed.

### Work preview

These steps cover the unreleased 29-tool preview. With the original v1.2.1 release (22 tools), use the general `/mcp` endpoint, skip Bot setup and run the [read-only check](#4-verify-your-setup-read-only-prompts).

On the host PC choose **Channels → Add channel → Remote HTTP**. Enter the HTTPS origin without a path and the tunnel’s local destination port, then the allowed email, issuer and AUD. Keep the existing Access policy. If the route already runs elsewhere choose **Use an existing external tunnel**. Otherwise enter the official executable path and tunnel token locally. For guided help use **Get help from an agent → Copy agent prompt**.

New managed HTTP launchers receive the dashboard’s private `UNION_MCP_WORK_DB` path and the channel’s public `UNION_MCP_WORK_ORIGIN` automatically, including when the tunnel runs externally. The dashboard selects a single managed HTTP channel automatically. With multiple channels, set `UNION_MCP_WORK_ORIGIN=https://mcp.example.com` on the dashboard to select the intended origin. An explicit value takes precedence.

For manual HTTP startup use the same Windows user and absolute private `UNION_MCP_WORK_DB` path as the dashboard. Set the dashboard origin explicitly. Check older launchers for missing settings and restart affected processes after changes. For optional [Muse push](connect.md#websocket-notifications-experimental), route only `/event` on a separate host to the dedicated port. Dots and scheduled checks do not need this route.

1. Open **Channels → Bots → Add Bot**, choose the platform first and leave Task unset. **Add Bot** opens **Connect**. **Copy prompt for AI** provides platform setup instructions. For an existing bot select its name. Choose **Create connection → Copy URL**. Wait for explicit authorization to provide the public HTTPS endpoint in that bot’s private setup. Muse Web used a private connector setup conversation with no separate URL field. Keep the URL out of public posts, groups and other agents’ chats. It contains no secrets. Never provide credentials in chat.
2. For Dots, keep the same custom MCP server form open. In advanced OAuth switch temporarily to a custom client and copy the complete redirect URI. In the matching Access application open Advanced settings → [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) → Allowed redirect URIs. Add that exact URI without wildcards and keep existing entries. Return to the original form and switch back to DCR before creating and authorizing the plugin. See [OpenAI authentication](https://developers.openai.com/plugins/build/auth).
3. Check the bot and time on the PC. Within five minutes choose **Confirm pairing** only for your own request. Revoke unknown connections. First [check a DM in Work](connect.md#verification-and-cleanup). In **Messages** configure [MCP Events](https://developers.openai.com/plugins/build/mcp-events) separately. The OAuth redirect and webhook are different URLs.

4. For Dots, save the allowed events, then choose **Copy monitoring instructions** and use the paired plugin. Once active, open **Messages → Verify delivery**. In **Connections → Bot messages** compare the message ID, retrieval and reply times with the original conversation.

**Group messages** uses `work.mentioned` for compatibility. Check existing subscriptions and monitoring instructions before resuming. Ordinary group posts reach all active bots in the group except the sender and task-specific bots. Only the assigned bot receives each structured discussion turn or wake test. [Fetch the exact message](dashboard.md#work-event-subscriptions) and check `delivery.addressed`, mentions and `reply_to`. If someone else is addressed, acknowledge as read without replying.

### When Cloudflare rotates the JWT

After validating the Access JWT, Union MCP uses the signed `oauth.client_id` to identify the client, with `client_id` and `azp` as alternatives. If none is usable, the binding depends on the whole verified JWT. In that case, after renewal recreate the connection and update the authorized private configuration, then confirm the new pairing on the host PC.

> [!WARNING]
> **Security rules**:
> - Never enter a local Windows executable path, `mcpServers` JSON, or `http://127.0.0.1:...` directly into a web client.
> - Never expose Union MCP's HTTP port directly without Cloudflare Tunnel and Cloudflare Access OAuth.
> - Do not confuse your browser account, tunnel access, `context_id`, and Windows OS account permissions. Once a tool runs locally, it executes under the signed-in Windows account running Union MCP.

### Prerequisites

- For the [Windows dashboard](dashboard.md#install-on-windows), extract the entire ZIP and run **Union MCP.exe** from that folder. For the manual source examples below, clone Union MCP, build it and run the tests (`npm.cmd run build` and `npm.cmd test`; see [README.md](../README.md#quick-start-local-stdio)).
- Your Windows machine stays powered on and signed in when you want remote web access.
- Platform feature availability (custom MCP connectors, tunnels, or developer modes) depends on your ChatGPT / Google account tier, region, and workspace policy. Check the official eligibility guides before purchasing plan upgrades:
  - [OpenAI: Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
  - [OpenAI: Secure MCP Tunnels](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
  - [Google: Connect custom apps in Gemini](https://support.google.com/gemini/answer/17209137?hl=en)

---

## 2. ChatGPT Web (OpenAI Secure MCP Tunnel)

ChatGPT connects privately over an outbound tunnel client (`openai-tunnel-client`) that spawns Union MCP in `stdio` mode.

### 2.1 Create a Local stdio Launcher Script

1. Copy [examples/start-stdio.example.ps1](../examples/start-stdio.example.ps1) to `.artifacts\start-stdio.ps1` (inside `.artifacts/`, which is gitignored).
2. Update the absolute paths to `node.exe`, `dist\server.js`, and a dedicated state directory (for example `C:\path\to\union-mcp\.artifacts\stdio-state`).
3. Uncomment any optional provider environment variables you need (see [configuration.md](configuration.md)).
4. Ensure `UNION_MCP_HTTP_CONFIG` is **not** set in this launcher so Union MCP runs in `stdio` mode.

### 2.2 Create a Tunnel in OpenAI Platform

1. Open [OpenAI Platform Tunnels](https://platform.openai.com/settings/organization/tunnels).
2. Confirm you are in the intended organization/project and verify its association with your target ChatGPT workspace.
   - Creating or modifying tunnels requires **Tunnels Read + Manage** permissions.
   - Running the tunnel client and selecting it requires **Tunnels Read + Use** permissions.
3. Create a new Tunnel (for example named `Union MCP`) and note its `tunnel_id` (format: `tunnel_...`).
4. Create a restricted Runtime API Key scoped to **Tunnels Read + Use** and store it securely in your local environment (`CONTROL_PLANE_API_KEY`). **Never hardcode API keys in YAML or Git.**

### 2.3 Configure and Verify `openai-tunnel-client`

Install OpenAI's official `tunnel-client` binary for Windows per the [Secure MCP Tunnels guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).

1. Inspect the installed client's quickstart reference:
   ```powershell
   & 'C:\path\to\openai-tunnel-client.exe' help quickstart
   ```
2. Create a local config file at `.artifacts\openai-tunnel.yaml` (or use `init --sample sample_mcp_stdio_local`) pointing its stdio command to your launcher script:
   ```yaml
   control_plane:
     tunnel_id: "tunnel_YOUR_TUNNEL_ID"
   mcp:
     command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File C:\\path\\to\\union-mcp\\.artifacts\\start-stdio.ps1"
   ```
   *(Verify exact YAML schema keys with `openai-tunnel-client.exe help quickstart` for your installed client version.)*
3. Set `CONTROL_PLANE_API_KEY` in your secure local environment and run diagnostics before starting:
   ```powershell
   & 'C:\path\to\openai-tunnel-client.exe' doctor --config 'C:\path\to\union-mcp\.artifacts\openai-tunnel.yaml'
   ```
4. Start the tunnel client:
   ```powershell
   & 'C:\path\to\openai-tunnel-client.exe' run --config 'C:\path\to\union-mcp\.artifacts\openai-tunnel.yaml'
   ```

### 2.4 Connect in ChatGPT Web

1. Sign in to [ChatGPT](https://chatgpt.com/) and switch to the workspace associated with your Tunnel.
2. Open [Plugins](https://chatgpt.com/plugins) (older UI layouts may use **Settings -> Apps -> Create**) and click **+ -> Add custom MCP server**.
3. Enter a display name (for example `Union MCP`) and a clear description of its local tool capabilities.
4. Under **Connection**, select **Tunnel**, then pick your Tunnel (or provide its `tunnel_id` if prompted).
5. Configure authentication according to your Tunnel profile. A private stdio Tunnel profile may show **None** in the ChatGPT UI because access is governed by the private Tunnel; this never disables OAuth on a separate public HTTPS endpoint.
6. Review the capability disclosure and click **Create as a plugin**.
7. Verify that ChatGPT discovers **22 tools for v1.2.1, or 29 for the Work preview**, including `context`, `read`, `run`, `browser_use`, `computer_use`, and `task_close`.

### 2.5 Using and Updating Tools in ChatGPT

- **Selecting in chat**: Open a new conversation, type `@`, and click **Union MCP** from the dropdown menu before sending your prompt. Typing plain text without selecting the app from the menu may not bind it.
- **Permissions**: You can adjust per-tool confirmation frequency on the plugin's settings page. Tool-level reading gates, target identity checks, and host limits remain active regardless of confirmation settings.
- **Updating schemas after upgrading Union MCP**:
  1. Open **Settings -> Plugins / Apps -> Union MCP**.
  2. Click **Refresh tools** and wait for completion.
  3. Reload the chat tab, re-select **Union MCP**, and open a fresh `context` to verify. Simply refreshing the browser tab does not guarantee schema updates.

---

## 3. Gemini Web (Cloudflare Tunnel + Access OAuth)

Gemini connects over HTTPS to a custom domain routed by Cloudflare Tunnel and protected by Cloudflare Access OAuth. Union MCP binds only to `127.0.0.1` and independently verifies the `Cf-Access-Jwt-Assertion` RS256 JWT on every request.

### 3.1 Create Local HTTP Configuration and Launcher

1. Copy [examples/union-http.example.json](../examples/union-http.example.json) to `.artifacts\union-http.json`:
   ```json
   {
     "issuer": "https://your-team.cloudflareaccess.com",
     "audience": "YOUR_CLOUDFLARE_ACCESS_APP_AUD",
     "allowed_email": "owner@example.com",
     "public_url": "https://mcp.example.com",
     "port": 28327,
     "state_directory": "C:\\path\\to\\union-mcp\\.artifacts\\http-state"
   }
   ```
   Field requirements enforced by `src/http-access.ts`:
   - `issuer`: HTTPS origin matching `https://<team>.cloudflareaccess.com` (no trailing slash).
   - `audience`: Application Audience (AUD) tag from your Cloudflare Access application.
   - `allowed_email`: Exact email address authorized to access this endpoint (matched case-insensitively).
   - `public_url`: HTTPS origin only (for example `https://mcp.example.com`), **without** a trailing slash or `/mcp`. The client uses the complete endpoint URL.
   - `port`: Local loopback port (`1024`-`65535`) listening exclusively on `127.0.0.1`.
   - `state_directory`: Dedicated native absolute path (do not share simultaneously with a `stdio` instance).
2. Copy [examples/start-http.example.ps1](../examples/start-http.example.ps1) to `.artifacts\start-http.ps1` and set `UNION_MCP_HTTP_CONFIG` to `C:\path\to\union-mcp\.artifacts\union-http.json` along with any optional provider variables.
3. Start the local HTTP server to verify it binds cleanly:
   ```powershell
   & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -File 'C:\path\to\union-mcp\.artifacts\start-http.ps1'
   ```
   *(If configuration is invalid, the process exits immediately with a diagnostic message on `stderr`.)*

### 3.2 Configure Cloudflare Tunnel

Before publishing any route, configure the Access protection in section 3.3.

1. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/), go to **Networks -> Tunnels** and create a Cloudflared Tunnel (for example `union-mcp`).
2. Install `cloudflared` on Windows and save the tunnel token securely (see [autostart.md](autostart.md#step-1-store-the-cloudflare-tunnel-token-with-windows-dpapi) for DPAPI encryption).
3. Add a **Published application route** (Public Hostname) mapping:
   - Subdomain / Domain: `mcp.example.com`
   - Service Type: `HTTP`
   - URL: `127.0.0.1:28327` (matching `port` in `union-http.json`)

### 3.3 Configure Cloudflare Access OAuth Protection

1. In Cloudflare Zero Trust, go to **Access -> Applications** and create a **Self-hosted** application for `mcp.example.com`.
2. Add an **Allow** policy permitting only your exact email (`allowed_email` in `union-http.json`), using your chosen identity provider (for example Google OAuth).
3. Copy the **Application Audience (AUD) Tag** from the application overview and paste it into `audience` in `.artifacts\union-http.json`, then restart `.artifacts\start-http.ps1`.
4. Enable Managed OAuth and DCR. Add only the precise callback provided by each client.
5. Confirm that your team domain matches `issuer` (`https://<your-team>.cloudflareaccess.com`).

> [!NOTE]
> Union MCP verifies `Cf-Access-Jwt-Assertion` locally by fetching JWKS from `<issuer>/cdn-cgi/access/certs`, checking `alg === "RS256"`, exact `iss`, `aud`, `exp`/`nbf`, and `email`, plus strict `Host` and `Origin` checks. Check the full endpoint with an unauthenticated POST. Expect a 401 challenge with `resource_metadata` for OAuth discovery. Check that its `resource` matches the exact URL, including the bot path when present. Disable the route if anonymous MCP calls succeed.

### 3.4 Connect in Gemini Web

1. Sign in to [Gemini](https://gemini.google.com/) and open [Connectors / Custom Apps](https://gemini.google.com/customize/connectors).
2. Click **Create custom app** (or search if you already linked an instance to avoid creating duplicates).
3. For Work use the complete generated Gemini bot URL. For general access use the following example.
   ```text
   https://mcp.example.com/mcp
   ```
4. Click **Next** and complete the Cloudflare Access / OAuth sign-in flow in your browser using the authorized account.
5. If prompted for OAuth client credentials by a non-auto-registering setup, supply the OAuth client ID/secret created for that Access integration. **Never enter an OpenAI API key or Cloudflare Tunnel token here.**
6. Save the app (for example `Union MCP`), open its details page, wait for actions to finish loading, and confirm **22 actions for v1.2.1, or 29 for the Work preview** are listed, including `run`, `browser_use`, and `computer_use`.

### 3.5 Using and Syncing Schemas in Gemini

- **Selecting in chat**: Start with standard/Auto mode, type `@` in the prompt box, select your **Union MCP** app from the autocomplete menu, then enter your prompt.
- **Permissions**: You can customize per-action confirmation behavior on the connector details page. Read-only vs. write classification in the Gemini UI reflects tool annotations and does not replace Union MCP's internal rules or user authorization.
- **Schema sync and Developer Mode**: A refreshed "last synced" timestamp on the standard connector page does not prove an existing chat adopted updated tool schemas or UI resources. If your account has access to [Gemini Apps Developer Mode](https://gemini.google.com/devmode), use **Sync schema** under Tool Schemas and inspect requests in the Event Log (see [Google's Developer Mode guide](https://developers.google.com/connected-apps/mcp/dev-mode/usage)). Some personal accounts redirect `/devmode` back to standard chat; if unavailable, do not delete a working connector just to search for that page.

---

## 4. Verify Your Setup (Read-Only Prompts)

In either ChatGPT or Gemini, explicitly select your Union MCP app from the `@` menu and run this read-only verification prompt (replace `C:/path/to/union-mcp` with your actual local repository path):

```text
Verify the Union MCP connection using read-only calls only. Do not modify files, run programs, or touch browser/desktop apps.

1. Call context(action="open", cwd="C:/path/to/union-mcp", task="Web MCP read-only setup check").
2. Read every document in required_documents to EOF using read and following next_cursor. Do not skip pages or substitute summaries.
3. Read C:/path/to/union-mcp/package.json and report its name, version, and full snapshot SHA-256.
4. Close the context with task_close and report context_id, closed, and owned_jobs.

If tool call budget runs out mid-way, report progress and next_cursor so we can continue in the same context next turn.
```

A valid check produces a real `context_id`, verified file bytes/hash, and `closed: true`. A model merely claiming "connected" without executing tool calls is not verification.

### Starting a browser task

For clients with limited tool calls, request the [full documents in two responses](tools-and-architecture.md#fewer-round-trips). A browser task can start with this instruction.

```text
Use include_guides=["guide:browser"] when opening the Union MCP context.
Read all inline_documents in order. Read pending_document_ids to EOF using read.
Then call browser_use(action="guide", inline=true) with the context_id.
Read the complete installed guide before running Ego. If any body was clipped,
read that document again from the start with max_bytes=4096 and follow the cursors.
```

If your client still has the old schema, refresh its tool list. Existing calls without these optional fields still work.

### Continuing Long Document Reads Across Turns

If a web client reaches its per-turn tool-call limit while reading required documents, continue cleanly in the next turn:

```text
Continue in the same context. Use only read with the returned next_cursor until EOF.
Do not open a new context or call any other tool. Report doc_id, byte_end, eof, and next_cursor.
```

### Before Testing Desktop Capabilities

When you later test desktop inspection, open a dedicated context, read `guide:desktop`, `guide:native-exec`, and `guide:mcp` to EOF, and then call `computer_use(action="guide", provider="agent-desktop")` (or `provider="cua-driver"`) and read the returned provider guide to EOF. Start with read-only window listing and background AX captures before attempting authorized foreground actions.

---

## 5. Known Platform Behavior and Limitations

Web agent platforms evolve continuously. Keep these operational boundaries in mind:

- **Multiple concurrent conversations**: Union MCP supports up to 64 active contexts simultaneously (`context_id` per conversation). Closing conversation A does not invalidate conversation B. However, physical foreground mouse/keyboard delivery shares a single Windows desktop and is serialized across the machine.
- **Image delivery vs. model vision**: Union MCP returns standard MCP image blocks alongside a JSON receipt and registers an inline image viewer resource (`ui://union-mcp/images-v2.html`) with a strict `data:`-only CSP. Whether a specific web client passes image pixels into the model's visual input (versus showing only image metadata or rendering UI attachments) depends on the host platform. Always confirm the model can actually see screenshot content before authorizing visual canvas interactions.
- **Uncertain input delivery (`unknown`)**: Certain native desktop or provider actions may return an `unknown` delivery receipt even when a subsequent read-only observation shows the expected UI state. Never replay the same side effect with a new `operation_id` merely to obtain a cleaner receipt.
- **Read-only and provider boundaries**: Antigravity tools are strictly read-only. Codex Desktop native stop depends on whether the installed Codex Desktop build exposes a native user-stop pipe (daemon stop remains available when configured).
- **Gemini Task mode (observed December 2, 2026)**: Hydrogen and Neon tasks failed with "An error occurred. Please try again later" even for an explicitly selected Union MCP app that only opened/closed a context, without querying Codex. A Hydrogen task without an app completed a simple calculation; standard Chat/Auto successfully opened/closed a real Union context in the same period. Standard Chat/Hydrogen reported no available tools. These controls narrow the failure to the Task/model custom-MCP path, but do not identify Google's internal error or establish a quota or policy denial. Use the verified standard Chat/Auto path while diagnosing; [Google documents custom apps as supported in tasks](https://support.google.com/gemini/answer/17094507?hl=en), so this is not a blanket absence of Task MCP support.
- **Codex daemon version drift**: `CODEX_DAEMON_IDENTITY_UNCONFIRMED` can mean a Codex upgrade moved the running daemon to a newer versioned executable while the trusted Union launcher still names the previous version. Verify the daemon PID, creation time and actual executable before updating the trusted launch configuration. Never disable identity verification or start a substitute daemon. Explicit `codex_status`/`codex_read` backend selection verifies only that backend; automatic routing and control/watch retain peer checks.

For permanent Windows startup after reboot/sign-in, continue to [docs/autostart.md](autostart.md).
