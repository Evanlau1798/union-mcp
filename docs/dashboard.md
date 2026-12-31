# Union MCP dashboard

[Install](#install-on-windows) · [Connect a phone](#connect-a-phone) · [Inspect requests](#inspect-requests) · [Manage services](#manage-services) · [Security and retention](#security-and-retention)

Monitor HTTP and stdio hosts from one browser. The dashboard reads their shared SQLite telemetry database. Each host keeps its own credentials, permissions and operation history.

![Overview with three online channels and a request duration chart](images/dashboard-overview.png)

*Screenshots use the real interface with synthetic channels, commands and results.*

## Install on Windows

The dashboard has four destinations. **Overview** shows services and shared connections. **Work** contains conversations and automations when enabled. **Activity** combines live calls with retained history. **Settings** contains General, AI connections, Bots, Work, Images & storage, Advanced and About. If Work is disabled, the dashboard omits Work and Bots.

In the updated Windows release, re-run the single-line installer or open **Union MCP Maintenance** in Start. Select the installation and review the displayed paths and consequences. The offline check works without the dashboard. Repair needs a verified copy of the current version. Updates need a release download. Uninstall keeps data by default. Complete removal requires a second confirmation after reviewing the data location.

1. On Windows x64, open [Releases](https://github.com/Evanlau1798/union-mcp/releases/latest) and download **Union-MCP-win-x64.zip** from Assets. Skip the Source code archives.
2. In File Explorer right-click the ZIP, select **Extract All**, choose a writable folder under your user profile and select **Extract**. Open the extracted folder and double-click **Union MCP.exe**. Keep the whole folder in place.
3. In the terminal follow the local account setup prompts. Sign in at [the local dashboard](http://127.0.0.1:28330) on this PC. Follow [channel setup](connect.md#channels).

The commands below are for source checkouts.

From the repository root, build the server, tray icon and UI. See the [quick start](../README.md#quick-start-local-stdio) for prerequisites.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build
npm.cmd --prefix dashboard-ui ci --ignore-scripts --no-audit --no-fund
npm.cmd run dashboard:build
```

Choose one startup method.

| Method | Steps |
| --- | --- |
| Start at Windows sign-in | Run `npm.cmd run tray:install`. The installer asks for credentials if needed, registers the dashboard and tray as separate services, creates the logon task and Start Menu shortcut, then starts both. |
| Start in this terminal | On first use, run `npm.cmd run dashboard:init-auth`. Then run `npm.cmd run dashboard`. |

Open [the local dashboard](http://127.0.0.1:28330) and sign in. If you change the [dashboard port](configuration.md), use that port instead. To reset a forgotten password, run the command shown on the PC's login page against the same installation and configuration. Restart the dashboard to end existing sessions.

## Dashboard recovery

The Windows tray opens the local dashboard directly at http://127.0.0.1:28330 or your configured port. No website is needed. If the dashboard has stopped, choose Union MCP in Start to bring back the dashboard and tray. Stopped MCP channels stay off.

If the dashboard is unresponsive, confirm the local restart. Wait for any update to finish. To check files, repair shortcuts, update or uninstall, run the install command again or open Union MCP Maintenance in Start. Uninstalling keeps your data by default. Offline runtime repair requires a verified copy of the same release. If the port belongs to another process, check the configured port before trying again. Never terminate an unrelated process.

For a password reset with the v1.2.1 launcher, open PowerShell in the folder containing the stable `Union MCP.exe` shown on the login page. This is normally `%LOCALAPPDATA%\Union MCP` for a PowerShell installation or `.artifacts\updates\portable` under the original repository after source migration. Run the following command and enter the credentials at the local prompt.

```powershell
& '.\Union MCP.exe' init-auth
```

## Connect a phone

LAN access is optional and off by default. Use a trusted Windows **Private** network. The phone needs a route to the selected PC address from the same IPv4 subnet. The MCP server stays on loopback.

1. On the PC, open **Settings → Advanced → Local network → Allow LAN access**. Choose the adapter connected to your trusted network. Under **Turn off automatically**, select 30 minutes, 1, 2, 4, 8 (default) or 24 hours, or **Never** (no timer). Confirm the dashboard password.
2. Open the full HTTPS address shown on the PC in the phone's browser. If typing only the IP and port causes an empty response on an older dashboard, include `https://`. Newer dashboards redirect plain HTTP visits to the root page to that fixed HTTPS address. Login and API calls require HTTPS on the LAN. The PC keeps its original local URL.
3. Compare the certificate's **SHA-256 fingerprint** in the phone's browser with the one in Settings on the PC. Each activation creates a new self-signed certificate. With **Never**, the certificate rotates every 20 days. Recheck the current fingerprint on the PC when the certificate changes. If the fingerprint is different or the browser cannot show it, stop before entering credentials. Do not install a trusted root or disable browser security.
4. Sign in with the dashboard account. Anyone with these credentials can view saved images and manage services. Only a local dashboard session can change LAN access.
5. Turn the switch off on the PC to disconnect all LAN clients. Timed access ends at the displayed time. Ordinary restarts end sharing. Updates started from a dashboard that supports LAN handover restore **Never** only on the same verified private network and port. Check the new fingerprint before signing back in. The next activation defaults to 8 hours. Windows network events such as an address or profile category change can close sharing early, even on another adapter. A background check also stops sharing if the selected address, prefix or private profile changes or cannot be verified.

<img src="images/dashboard-mobile.png" width="320" alt="Mobile overview">

On phones, Settings opens a category list. Its subpages keep the bottom navigation visible. Back first closes the current dialog or steps through the wizard. On Overview, scroll down to hide the navigation bar. Scroll up or move keyboard focus to it to bring it back. Reduced motion in Settings or the OS skips transitions.

### If Windows Firewall blocks the connection

Check the [connection checklist](troubleshooting.md#dashboard-lan-access) first. The switch runs under your account and makes no firewall changes. If needed, review the [PowerShell helper](../scripts/dashboard-firewall.ps1), open an **administrator PowerShell** in the project directory and approve Windows elevation. Replace the sample address and port with the values in Settings.

```powershell
.\scripts\dashboard-firewall.ps1 -Address 192.168.1.20 -Port 28330 -WhatIf
.\scripts\dashboard-firewall.ps1 -Address 192.168.1.20 -Port 28330
```

The [Windows Firewall rule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule) is limited to the listening Node.js executable, local IPv4 address, TCP port, Private profile and local subnet. Windows keeps the rule after the listener closes. Remove it when finished, even if the dashboard has already stopped.

```powershell
.\scripts\dashboard-firewall.ps1 -Address 192.168.1.20 -Port 28330 -Remove
```

Never forward this port on your router or publish it through a tunnel. To connect a web agent, follow the [MCP web client guide](web-mcp-setup.md).

## Connect and start a conversation

On an empty installation select **Get started** on Overview. **Settings → AI connections → Add channel** opens the same wizard. Choose your platform. When a compatible channel already exists, select it to continue. Choose **Other platforms → Desktop app** for local stdio. Copy its JSON into the desktop app. That app starts the local process.

For ChatGPT Web, choose OpenAI Tunnel and [add a custom MCP server in ChatGPT](web-mcp-setup.md#24-connect-in-chatgpt-web). Select your tunnel, create the plugin, then connect it. You do not need a domain. For other web clients, set up [protected HTTPS](connect.md#cloudflare-tunnel). Always copy the local MCP address from the wizard. Never route public requests to the dashboard.

Select **Get test message** and send the copied text once in the target app. Choose Union MCP in the conversation. Wait for the dashboard to confirm this tool call. **Activity** has its receipt. If a message only repeats your code, open the troubleshooting steps. Return via **Resume setup** or **Check again**. When offered, Ego Browser is optional. Only allow access to your signed-in browser on a channel you trust.

For background messages, open **Settings → Bots** separately. Select an existing protected HTTP channel and give [Dots](connect.md#chatgpt-dots) or [Muse](connect.md#muse) its own recipient ID. Use the dedicated connector, send the one-use claim instruction in private and confirm the matching request on the PC. Then choose what to receive. These steps leave the general connector in place.

**Advanced → Manual token or single task** is for a Work client that you control. A token alone does not subscribe it to messages. For automatic delivery, choose a protected channel and confirm the dedicated connector on the PC. Changing the dedicated URL requires a fresh claim. Revoke the connection under **Connect** to stop access. Existing token-only clients can still call Work tools. Previously confirmed connectors keep working. If setup was unfinished before the upgrade, replace the old address in **Connect**, update the connector, send the new claim instruction in private and confirm on this PC. Choose your subscriptions again. Replacing the address also retires the old manual token for that Bot.

In Work you can create a group or start a local task. On a phone the menu opens the conversation list. Select a message's delivery status to check each recipient. A notification confirms only that the service accepted it. If a bot is waiting for setup, follow the link to finish pairing or restart the affected channel. If it read the message, check its own platform for pending requests before sending again.

**Cloudflare login lifetime.** New guided Cloudflare setups request 15-minute access tokens and a 14-day OAuth grant. Under Advanced choose 1, 7 or 14 days. For an existing connection, on the host PC open **Settings → AI connections → Edit → OAuth grant duration**. Check current settings first. The proposed duration is separate from the live values. Applying it affects all connectors using the same Access application. Avoid concurrent edits in Cloudflare. This requires the saved Cloudflare API token with Access application read/write, organization read, and zone read for discovery. The dashboard checks the selected app and its configuration again before writing and verifies the result. The ordinary Access session is separate. [Managed OAuth documentation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/).

An accepted event does not prove that the plugin can sign in. If ChatGPT shows **Authentication needs updating**, open [Plugins](https://chatgpt.com/plugins), select the original plugin, then **Settings → Reconnect**. Complete sign-in before testing with a new message. Changing the grant duration alone cannot restore an expired sign-in. In Dots message settings, set the reminder after signing in. It is an estimate stored only in this browser and displayed on that page one day early (six hours early for a one-day grant). Union cannot see the provider's exact grant expiry and does not hold ChatGPT's refresh token.

In v1.4.0 the dashboard enables Work locally by default. Connecting an AI for tool calls does not pair it for messages. See [Work configuration](configuration.md#work-on-local-and-remote-hosts) for managed channels, standalone hosts and opt-out controls.

**Dots → Messages → Background DM instructions** offers an optional template when direct messages are subscribed. Review the text first. It lets your paired dot read new DMs one at a time and send a text reply in the same chat, including after you leave. It excludes groups, previous messages, commands and files. In your dot’s profile, choose **Customize → Instructions**, append only the text you agree to, keep your existing instructions and save. Remove that paragraph to withdraw the instruction. Pause notifications in Union to stop new deliveries.

Test with a **new** verification message after saving. A successful webhook response only confirms that the platform accepted the notification. If the test times out without a pickup record, check the private Dots conversation for a request for approval. Stop on a denial and leave that message alone. Union cannot see the platform’s decision or guarantee approval after a cloud restart. [OpenAI explains how custom instructions and safety reviews interact](https://help.openai.com/en/articles/20001728-controller-policy).

**Measuring event latency.** Union sends one event per webhook request. ChatGPT can still group events into a task run. Its HTTP acknowledgement does not give the time the task began. See [OpenAI's event delivery rules](https://developers.openai.com/plugins/build/mcp-events#handle-delivery-responses). No extra setup is needed to receive events.

For local diagnostics, a Node subscriber to `union-mcp.bot-rpc` can compare HTTP arrival (`arrived`), access verification (`access_verified`), MCP dispatch (`dispatched`) and HTTP completion (`finished`) in Unix milliseconds. A disconnected request can have `closed` instead. Use `pickups[].msg` to identify which completed request returned a delivery. Its `retrieved` time follows the local transaction. A discovery request alone cannot identify a delivery or the start of a cloud task. Compare the first matching pickup with the reply in Union, and separate requests that were already waiting before the message was sent. Keep these diagnostics local because they include internal Bot and message identifiers.

**One new DM while Dots is active.** For a short conversation, you can ask your paired Dots to wait once in advance. On a server that supports direct standby, send the following in your private Dots chat, then send your new text in Union while the wait is live. This uses cloud time, doesn't keep a machine alive indefinitely and doesn't accelerate a task that has to start from idle.

> Wait once on Union MCP with `context(action="open",task="Wait for next DM",chat_only=true,inbox_wait_ms=45000)`. Omit the message ID and cursor. Only process a new text in our existing direct chat if the result confirms chat_only and the delivery allows a reply. Reply once in that room with reply_to and ack_reply=true. Close the context even if empty. Stop on timeout, conflict, refusal or error. Do not retry or change scope.

This context excludes older messages, groups, tasks, attachments and computer tools. A verified native subscription remains available when the wait ends. The existing exact-ID flow is unchanged.

**Stay ready during a short conversation.** With continued waiting already enabled on the paired connection, ask your Bot once in private, for example “Stay ready for new Union text DMs from me for five minutes. Resume after empty waits and replies, then stop.” This consumes cloud time. No recurring schedule or new account is needed.

The Bot can open `chat_only=true` with `inbox_wait_ms=20000` and `inbox_standby_ms=300000` for this example. If an existing ChatGPT plugin cannot see the new field after an upgrade, refresh its tools. On an empty result or a successful reply, follow each fresh `standby` with `inbox.wait` in the same context using its `after` and `wait_ms`. Only answer a returned, permitted DM once.

To avoid a gap after replying, pass the offered `reply_wait_ms` on that reply and handle `result.inbox` first. The reply is published before the wait. The original deadline (at most ten minutes) never moves. Stop on a missing offer, cancellation, conflict, error or safety hold. Disabling continued waiting invalidates the offer. If the cloud task exits, native events remain the fallback for new messages. Union cannot restart the cloud task on its own.

**Dots → Messages → Faster delivery** is optional and experimental. On the host PC, check that the protected channel and its notification URL are running the updated version, with native events verified in Dots. Create a one-time instruction just before a discussion. Paste it only in your own private Dots chat. Wait for **Connected** before testing. Dots needs asynchronous subagents, and waiting may use your quota. If you lose the instruction, stop acceleration and create a new one.

The subagent waits for one notification ID for up to five minutes. Your paired Dots connector still handles the message. A matching conversation wait gets priority. A disconnected receiver falls back to native delivery. After a socket notification, Union allows 20 seconds for confirmation and a short grace period for a recent retrieval. Stopping acceleration revokes the unused grant and preserves native subscriptions. It cannot recall a delivered notification. If the cloud computer is recycled, native delivery depends on a valid platform subscription and may take longer. Starting another accelerated wait requires a fresh instruction.

For an existing Dots subscription or a paired Muse receiver, **Message delivery → Advanced delivery options → Text replies only** provides a prompt to copy into the private setup chat. It asks the receiver to use a text-only context for new notifications. Each context can read one addressed text, acknowledge it or reply in its original conversation. With **Keep listening after a reply** enabled and the receiver's agreement, the bot can wait for the next text in that conversation in intervals of up to 20 seconds. For Dots with a verified, working native DM notification route, after the reply's combined wait the server may offer up to 30 seconds per extra wait, at most 60 seconds and three empty calls in total before returning to native notifications. Follow each fresh offer and shorten to 20 seconds or less if client, proxy or task timeouts are uncertain. If native notifications are unavailable, the normal waiting window remains available. Empty waits never extend the 10-minute window or make the bot available in unrelated rooms. Tasks, images, attachments and computer tools require separate authorization and do not become accessible through these contexts.

Each extra wait can use platform quota. In a text-only Dots DM with a verified native subscription that covers the remaining window, Union ends automatic waiting after three additional empty waits following a reply. A new message starts a fresh allowance. The next notification can take longer to wake Dots. This limit does not shorten a manually requested standby session, the main inbox or group conversations.

This option does not revoke the connector’s existing permissions. Platform safety checks still apply. **Delivered** means the connector retrieved the message. **Read** requires a separate acknowledgement from the recipient. Delivery details show pickup and first acknowledgement times separately. If either time was never recorded, the dashboard leaves it unknown. A direct reply alone cannot establish either time. **Replied** means the recipient replied directly to that message. If the session ended before a read confirmation, delivery details show the time it ended. This can also happen when a bot closes a conversation normally. If a reply is missing, open delivery details and check the platform's private chat for an approval request or a safety hold. Union cannot determine the reason from a missing reply alone.

## Inspect requests

| Page | What to do |
| --- | --- |
| 總覽 · Overview | Select a metric, tool or duration bar to investigate a request. |
| 活動 · Activity | Search the selected range by command, tool or error code. Select **Search all history** to widen the time range. **Back to live** restores the previous live interval. Both actions preserve filters. Use **Clear filters** to see all sources again. |
| 活動 · Timeline | Select the last 1, 5, 15 or 60 minutes for both chart and list. Select a cluster to narrow the list. Running and queued commands stay at the top, then return to their start time. |
| 活動 · Longer ranges | For more than one hour or over 2,000 results, select a bar to inspect its interval. A job that started earlier appears as carried over. The list counts it once and shows its full duration. All history omits the chart. |

Scroll down to hold the current results. Use the arrow keys and Enter to inspect a row. To resume updates after scrolling or paging, choose **Latest**. If records change between pages, refresh before continuing. Search covers retained, redacted previews. It may not find text that was truncated or never stored.

Older links still work. `#sessions` opens live activity, `#traffic` opens retained history and `#channels` opens Settings → AI connections. Browser history stores a position and an opaque key. Search terms stay out of the address bar. Reloading drops temporary state.

The list shows time, tool and channel, command, working directory and duration. A dash means the directory is unknown. On phones, the side stripe identifies the channel. Open the row to see its name and working directory. Select a row to open its summary, redacted request and response, images and technical identifiers when available. Use browser Back to close the dialog or return to the previous page. Forward restores it within the same session. Large results retain selected fields within a 4 KiB budget. An older truncated record may show just the outcome and byte count. Its missing content cannot be recovered.

## Manage services

- **Settings → AI connections** shows managed and external services. Import existing autostart entries or create a local stdio, OpenAI Tunnel or Cloudflare channel. The gear opens display, monitoring and connection settings. Pinning controls order independently of heartbeat time.
- For remote clients, choose **Add channel → Remote HTTP**. Enter the public origin and local port, then the Access identity, issuer and AUD. Reuse an external tunnel if it already forwards to that port. **Get help from an agent → Copy agent prompt** includes setup guidance for the selected options.
- Signed-in users can create and edit channels without re-entering the dashboard password. Tunnel client installation is host-only and also uses the signed-in session. Keep tunnel credentials private. User-selected tunnel executables must be local files and are pinned to their approved SHA-256. Only managed channels expose editable startup parameters. Save first and use the restart control when ready. Local stdio changes take effect when the client starts a new host.
- **Pausing a channel** persists across host restarts and rejects new calls with `CHANNEL_PAUSED`. Pausing Activity only freezes the display.
- **設定 → 進階** contains emergency controls. Global freeze blocks new work with `HOST_FROZEN`, requests cancellation of running jobs, closes active contexts and disconnects downstream servers. Use it only when you intend to interrupt work.
- **設定 → 進階設定 → 全部重啟** asks for the dashboard password, then restarts running services identified by the Union update configuration and dashboard-managed channels. It skips stopped services, shared Cloudflare infrastructure, the tray and local stdio processes owned by other apps. The progress dialog shows the current service, completed steps and elapsed time. Refreshing the same tab resumes tracking. The dashboard restarts last. Active requests or queued work can block a restart. A failed service restart leaves the dashboard available for inspection. Sign in again and re-enable LAN access on the PC if needed.
- **Settings → About** shows one Union MCP version. Expand **建置資訊** for individual revisions and any mismatch. [Updates](updates.md) use a checked stable GitHub Release, a pinned commit, an isolated build, idle checks and startup rollback. Select **更新 Union MCP**, verify the release and confirm with your dashboard password. The progress dialog stays open during installation. The dashboard restarts after the services pass readiness checks. Sign back in on the same tab to see release notes once the installed builds match. Enable LAN access again on the PC if needed. Resolve any unknown outcome before retrying.

The Windows tray menu opens the dashboard and lists active sessions. For a dashboard-only restart, follow [dashboard recovery](#dashboard-recovery). Use the unified updater to switch the installed build. Shut down the dashboard and tray from the authenticated advanced settings. Relaunch from the installed launcher or run `npm.cmd run tray:launch` from a source checkout.

## Security and retention

- Dashboard accounts have no default password or web registration. The default credential file is `.artifacts/dashboard/auth.json` and stores a salted scrypt hash. Five consecutive failures from the same network source for the same username trigger a randomized lockout of at least five minutes. Inactive failure counters expire after five minutes. A source with failures for eight distinct usernames must wait for a counter to expire before trying a new name. Password confirmation for an established session has a separate throttle.
- Sessions use HttpOnly, SameSite=Strict cookies. LAN cookies also require HTTPS. Local and LAN sessions are separate. Mutations check the host, origin and fetch metadata. Authenticated mutations require the session's CSRF token.
- The dashboard masks sensitive keys and known token patterns. Avoid putting secrets in command text. Windows DPAPI protects stored tunnel credentials. Finished telemetry is pruned after seven days or when history exceeds 10,000 records.
- **Images can contain private screen contents.** PNG, JPEG and WebP capture is enabled by default. The local database encrypts images with AES-256-GCM and protects the key with Windows CurrentUser DPAPI. Images load through authenticated, non-cacheable requests and stay out of text previews and live events.
- The collector accepts up to 16 images per direction, 16 MiB and 40 megapixels per image, with a 64 MiB pending encoded-data budget. By default it retains at most 24 hours or 512 MiB, evicting the oldest first.
- **設定 → 圖片與儲存空間** changes limits, stops future collection or purges saved images with password confirmation. Individual channels can opt out. Purging discards the wrapped key and clears SQLite storage. Busy readers may delay WAL truncation. Backups and previously viewed copies remain.

<details>
<summary>Manual autostart entry for existing installations</summary>

For unified updates use the generated wrapper and set `UNION_MCP_DASHBOARD_CONFIG` in it to the persistent configuration path. The dashboard runs as a sibling service alongside `union-http`, `cloudflared`, and `openai-tunnel` (compatible with [scripts/start-services.ps1](../scripts/start-services.ps1) and [scripts/update-services.ps1](../scripts/update-services.ps1)):

```json
{
  "name": "union-dashboard",
  "executable": "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  "arguments": ["-NoProfile", "-File", "C:\\path\\to\\union-mcp\\.artifacts\\dashboard\\start-dashboard.ps1"],
  "identity_arguments": ["-File", "C:\\path\\to\\union-mcp\\.artifacts\\dashboard\\start-dashboard.ps1"],
  "working_directory": "C:\\path\\to\\union-mcp",
  "stdout": "C:\\path\\to\\union-mcp\\.artifacts\\logs\\dashboard.out.log",
  "stderr": "C:\\path\\to\\union-mcp\\.artifacts\\logs\\dashboard.err.log",
  "ready_port": 28330
}
```

</details>
