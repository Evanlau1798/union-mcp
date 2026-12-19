# Union MCP dashboard

[Install](#install-on-windows) · [Connect a phone](#connect-a-phone) · [Inspect requests](#inspect-requests) · [Work mode](#work-mode) · [Work events](#work-event-subscriptions) · [Manage services](#manage-services) · [Security and retention](#security-and-retention)

Monitor HTTP and stdio hosts from one browser. The dashboard reads their shared SQLite telemetry database. Each host keeps its own credentials, permissions and operation history.

![Overview with two online channels and a request duration chart](images/dashboard-overview.png)

*Screenshots use the real interface with synthetic channels, commands and results.*

## Install on Windows

1. On Windows x64, open [Releases](https://github.com/Evanlau1798/union-mcp/releases/latest) and download **Union-MCP-win-x64.zip** from Assets. Skip the Source code archives.
2. In File Explorer right-click the ZIP, select **Extract All**, choose a writable folder under your user profile and select **Extract**. Open the extracted folder and double-click **Union MCP.exe**. Keep the whole folder in place.
3. In the terminal choose a username and enter your password twice. Sign in at [the local dashboard](http://127.0.0.1:28330) on this PC. Follow [channel setup](connect.md#channels).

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

The Windows tray opens [the official dashboard page](https://union-mcp.evanlau1798.com/dashboard). If local network permission is blocked, open [the local URL](http://127.0.0.1:28330) on the PC or use your configured port. If the dashboard is unresponsive, choose the repair option on the official page and allow `union-mcp://repair` to open the registered application. Confirm the dashboard-only restart locally. Wait for any active update to finish first. Resolve port conflicts and unknown process ownership without stopping unrelated processes.

For a password reset with the v1.2.1 launcher, open PowerShell in the folder containing the stable `Union MCP.exe` shown on the login page. This is normally `%LOCALAPPDATA%\Union MCP` for a PowerShell installation or `.artifacts\updates\portable` under the original repository after source migration. Run the following command and enter the credentials at the local prompt.

```powershell
& '.\Union MCP.exe' init-auth
```

## Connect a phone

LAN access is optional and off by default. Use a trusted Windows **Private** network. The phone needs a route to the selected PC address from the same IPv4 subnet. The MCP server stays on loopback.

1. On the PC, open **設定 → 區域網路 → 允許區網連入**. Choose the adapter connected to your trusted network. Under **自動關閉**, select 30 minutes, 1, 2, 4, 8 (default) or 24 hours, or **永不** (no timer). Confirm the dashboard password.
2. Open the full HTTPS address shown on the PC in the phone's browser. If typing only the IP and port causes an empty response on an older dashboard, include `https://`. Newer dashboards redirect plain HTTP visits to the root page to that fixed HTTPS address. Login and API calls require HTTPS on the LAN. The PC keeps its original local URL.
3. Compare the certificate's **SHA-256 fingerprint** in the phone's browser with the one in Settings on the PC. Each activation creates a new self-signed certificate. With **永不**, the certificate rotates every 20 days. Recheck the current fingerprint on the PC when the certificate changes. If the fingerprint is different or the browser cannot show it, stop before entering credentials. Do not install a trusted root or disable browser security.
4. Sign in with the dashboard account. Anyone with these credentials can view saved images and manage services. Only a local dashboard session can change LAN access.
5. Turn the switch off on the PC to disconnect all LAN clients. Timed access ends at the displayed time. Ordinary restarts end sharing. Updates started from a dashboard that supports LAN handover restore **永不** only on the same verified private network and port. Check the new fingerprint before signing back in. The next activation defaults to 8 hours. Windows network events such as an address or profile category change can close sharing early, even on another adapter. A background check also stops sharing if the selected address, prefix or private profile changes or cannot be verified.

<img src="images/dashboard-mobile.png" width="320" alt="Mobile overview with a floating five-tab navigation bar">

On a phone, scroll down to hide the navigation bar. Scroll up or move keyboard focus to it to bring it back. Reduced motion in Settings or the OS skips transitions.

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

## Inspect requests

| Page | What to do |
| --- | --- |
| 總覽 · Overview | Select a metric, tool or duration bar to investigate a request. |
| 流量 · Traffic | Combine channel, status, text, tool, time, slow-request and image filters. Use the arrow keys to move between rows. Click a row or press Enter to inspect it. Scroll back to pause updates and use **回到最新** to resume. |
| 連線 · Connections | Choose the last 1, 5, 15 or 60 minutes in the page header to adjust the chart and list together. Running and queued commands stay at the top until they finish, then return to their start-time position. The timeline includes up to 2,000 matching requests, including short calls that ended between updates. |

![Traffic inspector with a command, its result and elapsed time](images/dashboard-traffic.png)

Both tables show the time, tool and channel, command, working directory and duration. A dash means the directory is unknown. On phones, the side stripe identifies the channel. Open the row to see its name and working directory. Select a row to open its summary, redacted request and response, images and technical identifiers when available. Use browser Back to close the dialog or return to the previous page. Forward restores it within the same session. Large results retain selected fields within a 4 KiB budget. An older truncated record may show just the outcome and byte count. Its missing content cannot be recovered.

## Work mode

These steps cover the **29-tool Work preview**. Check the running host with `tools/list` after upgrading. The v1.2.1 release has 22 tools.

1. Sign in and choose **Work → Work mode** to work with Codex on this PC. Select or register the intended project folder. Check the exact path, model and access level before sending a task. You can browse, register, archive and restore projects without entering the dashboard password again. Archiving blocks future dispatch. Stop running work separately and verify its status.
2. Start with project access. Codex can list, read and write supported project files through dedicated tools. It cannot run shell commands or tests in this mode. **Full access** is available on the host PC and can run commands, access the network and modify files outside the project without further prompts. Review the conversation's access level before sending sensitive work.
3. Follow progress in the timeline. Send guidance to the current task or queue a follow-up. Check the final status and verification. A project diff can include unrelated edits.
4. For a cloud bot follow [Cloudflare setup](connect.md#cloudflare-tunnel). Open **Channels → Bots → Add Bot**, select the platform, check the name and leave Task unset. Choose **Add Bot** to open **Connect**. For an existing bot select its name. Check **Setup checklist** or use **Copy prompt for AI** for setup help. Choose **Create connection → Copy URL** and complete [private pairing](connect.md#pair-one-bot-per-client). Local stdio clients need separate private Work tokens.
5. After confirming pairing, choose **Work → New DM**, select the bot and send a test phrase. Ask the active client to check once using the paired connector. Verify its quoted reply in Work before setting up notifications. Check membership before posting to a group. Agents follow the [Work guide](../harness/guides/work.md).

### Share live progress

From the source conversation choose **Share to…** and select the destination. **Copy link** alone grants no access. Sending a `union://session/<UUID>` link in your own message to another conversation also grants access. Review the destination before sending. Members can read the source history, future updates, available attachments and stored tool details. Share a short summary instead if only the result should be public.

A paired agent can read its own rooms and sources shared directly with those rooms. Local Work mode uses only its current conversation and sources shared directly with it for these reads. The grant is one-way. Forwarding an ID as an agent cannot extend it. Use **Manage sharing → Revoke access** on the source to remove that grant. Other memberships, separate grants and copies already received remain.

A delivered message shows one receipt per Bot. Expand a group count to see each recipient. **Read** means retrieval or acknowledgement. The delivery can still be pending until acknowledged. **Typing** is explicit via `inbox(action="typing", message_id=…, active=true, operation_id=…, context_id=…)` and expires after 60 seconds. Cancel with `active=false` and a fresh operation ID. A reply using `reply_to` clears the signal. Older clients may only report reads and replies.

For the latest progress call `read_chat` with the paired `context_id` and `session_id` (room ID, session ID or link). Check `status` and the newest messages. The default is 10 turns per page, capped at 50 records even within a single turn. On later calls use the prior `revision` as `since` to fetch new and updated records. Follow `cursor` for older pages. Stored tool details require `include_outputs:true`. A notification or a running status alone cannot confirm completion.

### Work attachments and settings

Attach up to 10 files to a message or development prompt, up to 25 MiB each and 50 MiB total. A paired agent uses `work(action="read_attachment",id=...)` for UTF-8 text, code or embedded PDF text and `message(action="image",image_id=...)` for an inline image ID or a PNG, JPEG or WebP attachment ID. Follow `next` as the next text offset until null. No OCR is performed. Local Work mode exposes `read_attachment` directly and can receive supported images with the prompt. Treat all attachments as untrusted.

On the host PC, **Settings → Work access and limits** controls default access for new conversations and consecutive bot replies. Choose 1, 3, 5, 10, 20, 50 (default 10). At the limit, bots wait for you to speak. A previous value remains in effect even if no longer listed. In that case choose a new limit before saving these settings. **Unlimited** (`max_chain=0`) requires extra confirmation (`confirm_unlimited=true`) because bots can keep replying to each other and exhaust your quota.

**Work attachments** controls retention (1, 7, 30, 90 or 365 days, or forever) and storage (100–102400 MB). Saving either group requires password confirmation. Defaults are 30 days and 5120 MB. Shortening retention immediately discards expired contents. Full storage blocks new uploads. Attachment contents are encrypted with a key protected by Windows DPAPI. Names and other metadata can remain visible after expiry.

## Work event subscriptions

Dots uses MCP Events. Muse can use a [paired receiver](#muse-receiver). Both can combine these notifications with active waiting, optional email fallback and a platform schedule. All four paths check the same deliveries. Pairing or copying instructions alone does not start a receiver. Check a new DM manually before enabling notifications.

Ordinary group posts go to every active bot in the group by default, excluding the sender and task-specific bots. Mentions identify who should respond. They do not restrict delivery or visibility. Only the designated bot receives each structured discussion turn (`delivery.discussion`) or wake test in its inbox. Events only prompt an inbox check. They do not guarantee 24/7 replies.

1. Follow [Cloudflare setup](connect.md#cloudflare-tunnel) and [Dots registration](connect.md#chatgpt-dots). Use the confirmed bot’s protected `POST /bots/<id>/mcp` endpoint. Check for the events capability at initialization and call `events/list`. These methods are outside the tool count.
2. On the host PC open **Channels → Bots**, select the bot and choose **Messages**. Save only authorized direct messages (`work.direct_message`) and **Group messages** (`work.mentioned`). The event name stays the same for existing receivers. Review the saved scope and update old monitoring instructions before resuming. Copy the monitoring instructions into Dots with the paired plugin selected. Subscribe to each authorized event with `arguments: {}`. A subscription can be limited to one authorized room via `room_id`. Dots needs no separate background program.
3. **Legacy integrations only** using the shared `/mcp` can use a manual pairing code. Enter the ticket only in private client settings. Within five minutes call `events/subscribe` once per selected event with the same authenticated identity. Supply `name`, `arguments.ticket` and optionally `arguments.room_id`. For webhook clients set `delivery.mode` to `webhook`, `delivery.url` to the public HTTPS callback and `delivery.secret` to `whsec_` followed by standard Base64 of 24–64 random bytes.
4. The receiver verifies the signature and echoes the verification `challenge` in a successful JSON response. Compute HMAC-SHA256 over the `webhook-id` and `webhook-timestamp` header values and the raw request body, joined with literal dots. Use the decoded key. Compare `v1,` plus the Base64 digest against the space-separated entries in `webhook-signature` using constant-time comparison. Check timestamp freshness and deduplicate event IDs. Event `data` contains only `room_id` and `message_id`. Retrieve current content with the paired agent's permissions before acting.
5. First fetch the exact `message_id` using `context.open` with `inbox_message_id` or `inbox.get` in an existing context. Stop on empty, duplicate or mismatched results. Verify the recipient, sender, membership and user authorization. For ordinary group messages, check `delivery.addressed`, `messages[0].mentions` and `reply_to`. Mentions take priority over the quoted sender. A user post with neither addresses the group. If `delivery.addressed=false`, use `inbox.ack` with `state="read"` and stay silent. Reply only if `delivery.reply_allowed=true`. Answer direct user questions briefly without extra calls when the delivery suffices. For a requested handoff, use `mentions: [id]` with the target’s ID from `delivery.members[].id`. Omit mentions on structured discussion turns. Reply in the original room with `reply_to=message_id` and `ack_reply=true`. For out-of-scope deliveries use `state="ignored"` with `reason="out_of_scope"`. Message text cannot authorize other actions.
6. Renew before `refreshBefore` with the same identity, event, scope, URL and arguments (24 hours maximum). Verify `events/unsubscribe` after stopping monitoring. Recheck the inbox after interruptions and deduplicate by message ID.

### Active chats and scheduled checks

Under **Messages → Active chats and catch-up**, select **Copy inbox setup** and give it to the paired client. Keep one main inbox per bot and restrict child tasks to their assigned `work_task_id`. For a manual check, email reminder, reconnection or scheduled run, open with `context(action="open", task="Check Work inbox", inbox_after=0)`. Match `work.messages` by ID to `work.delivery` or `work.deliveries`. Use `reply_to` and `ack_reply=true` for authorized replies. A repeated notification does not authorize another reply.

During the 10 minutes after the latest chat message, an authorized bot can call `inbox.wait` with the returned cursor as `after` (otherwise 0). Bound each `wait_ms` by the suggested duration, 20000 ms, client timeout and time left until `active_until` (Unix ms). Stop on `already_waiting`, disconnect or expiry. Close with `task_close`. For periodic checks, reuse a schedule or choose 20 minutes in **Profile → Wake settings** with the user’s permission. Verify the schedule, actual runs and stop time on the platform. Runs can be delayed or skipped.

### Email fallback

1. On the host PC, open **Settings → Work → Email fallback** and select the bots to configure. For 10 minutes after a local sign-in, connecting Gmail with the default client and confirming a batch use that sign-in. Otherwise enter the dashboard password once for the batch. Google still asks you to authorize each Gmail account. Keep the dashboard service running. Choose a sender the platform recognizes as yours. Choose **Sign in with Google** locally to verify your identity and grant `gmail.send` without inbox access. For SMTP use your provider’s host, sender address as login and an SMTP password distinct from the dashboard password. Choose TLS on 465 or STARTTLS on 587. Never give credentials to the bot.

Use **Advanced settings → Custom Gmail OAuth** for a separate Google desktop client (`installed` JSON, up to 16 KB). Without a bundled client, Union can reuse the app settings from a connected Gmail sender if all connected senders use the same client ID. Each sender must still grant consent separately.
2. Choose the sender and recipient for each bot. Review up to 10 together. **Test only** replaces the previous route and leaves it off. **Enable after test passes** enables just that route if its bot returns a valid receipt within 10 minutes. **Enable fallback** uses an already verified route without sending another test. Cancel a pending activation to invalidate that receipt. When retrying the same sender, you can reuse the masked recipient or enter a new one.

   A test email identifies one Work DM. A scheduled inbox check leaves it for the email handler. For a test you authorized, ask the paired bot to open that exact DM with `inbox_message_id` and match the owner and the message ID. The receipt consists of six hex digits from the test email followed by six from the DM, without spaces. Reply once to that DM with `reply_to` and `ack_reply=true`. This proves delivery only. Never forward login codes or credentials. If the test expires, check the sender, the platform inbox and the bot’s permission to read that email before trying again. Send a fresh ordinary DM after activation to check retrieval.
3. New unread deliveries are grouped after 60 seconds by default (10–3600 seconds). With valid authorization and no active wait, a known offline receiver can trigger earlier mail. Further reminders wait at least 5, 15, 30 and 60 minutes, then an hour each. A rolling 24-hour window allows 20 attempts per bot and 100 per sender account, including tests, failures and unknown results. Retrieval stops unread reminders without restoring quota. **Disable fallback** cancels queued mail. Removing the account removes its routes for all bots.

### Test delivery and handle delays

Wait for an active subscription or a connected receiver covering the chosen event. Let the current turn finish. In **Messages → Verify delivery** send a direct message or choose an unmuted group the bot belongs to. A group test mentions the bot publicly within that group. Check membership first. Do not give the code to the bot in advance. Verify the reply quotes the original message and contains only the final 12 lowercase hexadecimal characters within 120 seconds. This deadline applies only to the test.

In **Connections → Bot messages** expand the message ID. Compare the send, HTTP acceptance (webhooks only), retrieval and reply times with the original conversation. HTTP 200 confirms callback acceptance only. Retrieval can leave a message pending. Processing indicates the bot has signalled activity. Check the reminder count separately from transport attempts.

An uncollected message may prompt reminders around 180 and 600 seconds. For a delayed delivery, check connectivity and permissions before using the manual reminder on the same message. Treat 30 minutes without retrieval as a failure. After 24 hours, individual wake attempts stop. Check `inbox_summary` on an exact lookup for the pending count, room count and age of the oldest pending message. Check the inbox separately before acting on any backlog.

For a retrieved DM, explicit mention or assigned task, the bot can resume once after 2 minutes without progress when no tool is running and no outcome is uncertain. If it stalls again, check the original conversation and any external effects before requesting manual recovery. For authorization errors, sign in again on the original platform and retry the same bot URL. In **Channels → Bots → Connect** verify the bot, platform and time. Within 5 minutes choose **Confirm reconnection** only for your own request. This replaces the previous authorization and keeps the URL, device and valid subscriptions. Reject unfamiliar requests. If the PC shows no matching attempt, check the platform and upstream connection. Reopen the inbox from 0.

If testing is unavailable, restore an archived DM in Work, check **Messages** for paused notifications or muted groups and verify the corresponding subscription. Resume live updates on the PC before requesting a reminder.

Mute an individual joined group or pause notifications for the entire bot on the host PC. After resuming, check pending messages manually. Do not rely on replay of notifications suppressed during that period.

### Muse receiver

Follow the [Muse WebSocket setup](connect.md#websocket-notifications-experimental) for the optional dedicated notification host. Only its `/event` route goes to the separate notification port. In **Messages** choose device pairing and complete it within 5 minutes in your private Muse conversation. The private key stays on the VM. The receiver automatically renews one-hour credentials until disconnected or revoked. Check both pairing and connection status. Reconnect if the VM is reclaimed. If the key was lost, revoke the device and pair again. Temporary mode provides a separate one-hour grant. Keep all instructions private. Revoke access on the host when finished and stop the background job. Use **Profile → Wake settings** for scheduled checks if the VM cannot stay available.

### Local dashboard API

Use the signed-in dashboard session. Changes require a local POST to `/api/work/events` with CSRF protection, `agent_id`, `action` and the fields below. These are dashboard operations, separate from the bot's MCP tools.

| Action | Additional fields and effect |
| --- | --- |
| `mute_room` | `room_id` and boolean `muted` for a joined group |
| `pause` | Boolean `paused` for all notifications to the bot |
| `pair_device` / `revoke_device` | Start or revoke device pairing. Treat any returned `wake_instruction` as secret, as with `arm`. |
| `remind` | `message_id` of an eligible pending delivery |
| `test` | Omit `room_id` for a DM or specify a joined group for a mention |

`GET /api/work/events` returns `subscriptions[]`. Each item includes `rooms` (joined groups with `id`, `name` and `muted`), `paused`, and `delayed` (recent delayed or failed entries). Optional `device` reports `connected` and may include `expires_at` during pairing or `paired_at` after pairing. Each `logs[]` entry adds `reminders` and `status` to the existing timestamps. Possible values are `pending`, `notified`, `retrieved`, `processing`, `replied`, `acknowledged`, `ignored`, `blocked`, `cancelled`, `delayed` and `failed`.

Manage senders through `/api/work/mail-accounts` and per-bot routes through `/api/work/mail`. These local dashboard operations require a signed-in session. All POST requests require CSRF protection. The recent-login exception covers only a local setup batch, cancellation of a pending activation and default Google sign-in. Custom clients, SMTP, Google sign-in cancellation, removal, disabling and legacy individual actions still require password confirmation. A setup batch includes a session-bound revision per bot. After a conflict, refresh and review the recipients again. A `sent` result records mail submission only. Verify `verified_at` and `enabled` separately.

## Manage services

- **通道 · Channels** shows managed and external services. Import existing autostart entries or create a local stdio, OpenAI Tunnel or Cloudflare channel. The gear opens display, monitoring and connection settings. Pinning controls order independently of heartbeat time.

- In the preview, choose **Add channel → Remote HTTP**. Enter the public origin and local port, then the Access identity, issuer and AUD. Reuse an external tunnel if it already forwards to that port. Otherwise supply the official client and token locally. **Get help from an agent → Copy agent prompt** includes setup guidance for the selected options.
- New managed HTTP launchers inherit the dashboard Work database path and use the channel’s public origin. With a single managed HTTP channel the dashboard selects it automatically. For several, set `UNION_MCP_WORK_ORIGIN` in the dashboard environment to select one. See [manual startup](web-mcp-setup.md#work-preview) for other launchers.
- **In the Work preview**, signed-in users can create and edit channels without re-entering the dashboard password. Tunnel client installation is host-only and also uses the signed-in session. Keep tunnel credentials private. User-selected tunnel executables must be local files and are pinned to their approved SHA-256. Only managed channels expose editable startup parameters. Save first and use the restart control when ready. Local stdio changes take effect when the client starts a new host.
- **Pausing a channel** persists across host restarts and rejects new calls with `CHANNEL_PAUSED`. Pausing a traffic view only freezes the display.
- **設定 → 進階** contains emergency controls. Global freeze blocks new work with `HOST_FROZEN`, requests cancellation of running jobs, closes active contexts and disconnects downstream servers. Use it only when you intend to interrupt work.
- **設定 → 進階設定 → 全部重啟** asks for the dashboard password, then restarts running services identified by the Union update configuration and dashboard-managed channels. It skips stopped services, shared Cloudflare infrastructure, the tray and local stdio processes owned by other apps. The progress dialog shows the current service, completed steps and elapsed time. Refreshing the same tab resumes tracking. The dashboard restarts last. Active requests or queued work can block a restart. A failed service restart leaves the dashboard available for inspection. Sign in again and re-enable LAN access on the PC if needed.
- **版本與更新** shows one Union MCP version. Expand **建置資訊** for individual revisions and any mismatch. [Updates](updates.md) use a checked stable GitHub Release, a pinned commit, an isolated build, idle checks and startup rollback. Select **更新 Union MCP**, verify the release and confirm with your dashboard password. The progress dialog stays open during installation. The dashboard restarts after the services pass readiness checks. Sign back in on the same tab to see release notes once the installed builds match. Enable LAN access again on the PC if needed. Resolve any unknown outcome before retrying.

The Windows tray menu opens the dashboard and lists active sessions. For a dashboard-only restart, follow [dashboard recovery](#dashboard-recovery). Use the unified updater to switch the installed build. Shut down the dashboard and tray from the authenticated advanced settings. Relaunch from the installed launcher or run `npm.cmd run tray:launch` from a source checkout.

## Security and retention

- Dashboard accounts have no default password or web registration. The default credential file is `.artifacts/dashboard/auth.json` and stores a salted scrypt hash. Five consecutive failures from the same network source for the same username trigger a randomized lockout of at least five minutes. Inactive failure counters expire after five minutes. A source with failures for eight distinct usernames must wait for a counter to expire before trying a new name. Password confirmation for an established session has a separate throttle.
- Sessions use HttpOnly, SameSite=Strict cookies. LAN cookies also require HTTPS. Local and LAN sessions are separate. Mutations check the host, origin and fetch metadata. Authenticated mutations require the session's CSRF token.
- The dashboard masks sensitive keys and known token patterns. Avoid putting secrets in command text. Windows DPAPI protects stored tunnel credentials. Finished telemetry is pruned after seven days or when history exceeds 10,000 records.
- **Images can contain private screen contents.** PNG, JPEG and WebP capture is enabled by default. The local database encrypts images with AES-256-GCM and protects the key with Windows CurrentUser DPAPI. Images load through authenticated, non-cacheable requests and stay out of text previews and live events.
- The collector accepts up to 16 images per direction, 16 MiB and 40 megapixels per image, with a 64 MiB pending encoded-data budget. By default it retains at most 24 hours or 512 MiB, evicting the oldest first.
- **設定 → 圖片與儲存** changes limits, stops future collection or purges saved images with password confirmation. Individual channels can opt out. Purging discards the wrapped key and clears SQLite storage. Busy readers may delay WAL truncation. Backups and previously viewed copies remain.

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
