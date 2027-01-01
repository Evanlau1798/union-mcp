# Union MCP connection guide for agents

Connect desktop apps, ChatGPT, Muse and Gemini to a Windows PC. Keep credentials on the PC and out of chat.

Read the full guide at https://union-mcp.evanlau1798.com/docs.md or use the chapter links in https://union-mcp.evanlau1798.com/llms.txt.

Ask which client to connect and whether access should be local or remote. Work on the user's Windows host. Never ask for tokens, API keys or passwords in chat. Keep secrets out of logs. Do not expose the dashboard publicly.

## Installation

Already installed? See Updates and migration. For a first install on Windows x64, choose one method.

ZIP · Open https://github.com/Evanlau1798/union-mcp/releases/latest and download `Union-MCP-win-x64.zip` under Assets. Skip the Source code archives. In File Explorer, right-click the ZIP → Extract All, choose a writable folder under your user profile and select Extract. Open the extracted folder and double-click `Union MCP.exe`. Keep the entire folder in place, including runtime and data.

PowerShell · Review https://union-mcp.evanlau1798.com/install before running `irm https://union-mcp.evanlau1798.com/install | iex`. The installer starts the app from `%LOCALAPPDATA%\Union MCP` automatically.

1. Follow the local account setup prompts in the terminal. Open http://127.0.0.1:28330 and sign in. If opening from the website fails, use loopback directly on the Windows PC. A phone's loopback points to the phone.
2. Choose **Get started** on the welcome screen, or **Settings → AI connections → Add channel** later. Choose the platform first. Reuse a working connection when offered. ChatGPT can use OpenAI Tunnel without a domain. For Muse, Gemini, Grok or another website, use a protected HTTPS endpoint on a domain you control. You can leave and resume before entering credentials.

## Local stdio

Select **Other platforms → Desktop app**. Create a local stdio channel and copy the generated command, args and env as separate fields into the desktop app's MCP settings. Keep the paths absolute and the state directory private to that channel. Remove UNION_MCP_HTTP_CONFIG from its environment. Restart the client and test from that app. You can use the web routes without installing a desktop AI app.

## ChatGPT · OpenAI Tunnel

1. In https://platform.openai.com/settings/organization/tunnels check the organization, project and ChatGPT workspace. Reuse your Secure MCP Tunnel if you have one. Otherwise create one and issue a runtime key limited to Tunnels Read + Use.
2. If **Workspaces** only shows IDs, open **Edit tunnel → ChatGPT workspaces**, check the name, then cancel. Choose **ChatGPT → OpenAI Tunnel** and paste the Tunnel ID. Enter your runtime key on this PC. If no client was detected, choose **Install client and continue**. Review the startup options, then choose **Create and start**. Saving without a key leaves the channel stopped. Return via **Settings → AI connections → Resume setup** to supply the key and start it. Only enable the three Antigravity history tools under advanced settings if you want that access.
3. Open https://chatgpt.com/plugins in the workspace you selected. Choose **Add → Add custom MCP server**. Name it **Union MCP**. Under **Connection**, select **Tunnel**, then pick your tunnel or paste its Tunnel ID. Keep the runtime key on the PC.
4. For the standard private OpenAI Tunnel in this wizard, choose **No authentication**. Review access to your computer. If you agree, select **Create as plugin**. When the tools appear, select **Connect**. Keep OAuth enabled on separate HTTPS connections.
5. In a new chat type @ and select the name under **Plugins**. Send the wizard’s test message. If prompted, check the name, verification action and current code. Return to Union MCP for confirmation.

If the plugin says **Desktop only** after a ZIP upload, follow step 3 with the same tunnel. If Tunnel is missing, check the allowed workspaces and your permission to add custom MCP servers. No new tunnel or key is needed.

If `doctor` reports `field command not found`, keep the current tunnel and key. After installing a build with the fix, start or restart the original managed channel. For custom YAML put `command` under a `channel: main` item in the `mcp.commands` list.

## Cloudflare Tunnel

`Cloud client` → `Access · OAuth` → `Tunnel` → `HTTP · Windows`

Replace the hostname in `https://mcp.example.com/mcp` with your protected hostname. Use the full URL in your client.

1. Select the website and answer the domain questions. If you need to move DNS, check your existing website and mail records before changing nameservers. In Cloudflare, open Domains → Overview and wait for Active. Use a dedicated hostname such as mcp.example.com. In https://dash.cloudflare.com/?to=/:account/one/access-controls/apps create a self-hosted Access app for that hostname with an Allow policy limited to your email. Avoid Bypass. Configure your sign-in method.
2. Enter the hostname and the allowed login email on the PC. Copy the team URL (https://TEAM.cloudflareaccess.com) from Zero Trust settings and the AUD from the Access app. Under Advanced settings enable Managed OAuth and dynamic client registration. Keep all existing restrictions. Add only the exact redirect URI the platform shows for this connector.
3. Once Access is protecting the host, route its hostname to the **local MCP URL shown by the wizard**. Check it again if you changed the port. Never forward to the dashboard. If your PC already runs the tunnel, choose **Reuse a running tunnel**. It needs no second process or token.
4. If Union is starting the tunnel, use the detected cloudflared client or install it from the dashboard. Enter the Tunnel Token locally and choose **Create and start**. Select the ordinary /mcp URL in the platform step and follow the instructions for that platform.
5. A protected endpoint should require sign-in. An anonymous MCP request should return 401 with the matching resource_metadata. If anonymous access succeeds, disable the route and fix Access before continuing. Send the test from a signed-in conversation.

## ChatGPT Dots

For ordinary ChatGPT tools, follow the ChatGPT or Cloudflare steps and use the channel's general address. To receive messages in Work, use **Settings → Bots → Add bot**, select an existing protected Cloudflare channel and name the recipient. Reuse an existing identity if offered. Follow the dedicated connector instructions only for this recipient. The /bots/ address uses the same tunnel. Keep the original /mcp connector.

`Plugin form` → `Copy redirect URI` → `Access allowlist` → `DCR`

1. In ChatGPT Web open Plugins → Add → Add custom MCP server. Enter the full URL. Keep this form open. Under advanced OAuth temporarily select a custom OAuth client and copy this plugin’s complete redirect URI. Do not use another plugin’s URI.
2. In Cloudflare Access → Applications open the matching app → Advanced settings → Managed OAuth → Allowed redirect URIs. Add just that exact URI without wildcards. Preserve existing entries and login rules.
3. Return to the same form, switch back to dynamic client registration (DCR), create the plugin and authorize in the browser. Select it in Dots and run the read-only check.

In a private conversation with that recipient, select the dedicated connector and send the dashboard's one-use claim instruction within five minutes. Do not store the code. Check the matching account on the PC before confirming. Choose the messages to receive. Send a private message in Work and check delivery, read and reply separately. To check background delivery, leave the platform before sending. An optional wait uses platform quota while active.

## Muse

1. After setting up Cloudflare, open a private side chat in Muse. Settings → Connectors may only offer search. With the owner’s consent, paste the setup message from the wizard into the private chat. Include only the protected /mcp URL and instructions. Never send credentials.
2. Ask Muse to discover the OAuth settings and show the exact `redirect_uri` for this connector. In the Cloudflare Access application, add that URI under Advanced settings → Managed OAuth. Keep existing callbacks and login restrictions, and avoid wildcards.
3. Use Streamable HTTP with OAuth and dynamic client registration (DCR). Verify the hostname and account before authorizing in the browser. Select the connector and run the read-only check. Paste the entire test message into Muse, including `context` and `verify`. If Muse only repeats the code, check which connector you selected. Wait for the dashboard to confirm the connection.
4. For automatic delivery, finish the general connection first. Under **Settings → Bots**, choose the same channel and Muse, then follow the instructions for the dedicated /bots/ address. Keep the general connector.

In a private conversation with that recipient, select the dedicated connector and send the dashboard's one-use claim instruction within five minutes. Do not store the code. Check the matching account on the PC before confirming. Choose the messages to receive. Send a private message in Work and check delivery, read and reply separately. To check background delivery, leave the platform before sending. An optional wait uses platform quota while active.

## Gemini

`Connected apps` → `Access` → `Auto` → `Verify tools`

Replace the hostname in `https://mcp.example.com/mcp` with your protected hostname. Use the full URL in your client.

1. Complete the Cloudflare section. Open [Gemini Connectors](https://gemini.google.com/customize/connectors), choose **Create custom app**, and paste the MCP server URL.
2. Before selecting **Continue**, expand **Additional settings** and use **Copy redirect URI** (or URL). Leave the OAuth client ID and secret blank initially.
3. Paste the exact personal redirect URL into the Union wizard and add it to the allowlist. For manual setup, add it to this Access application's Managed OAuth → Allowed redirect URIs. Keep existing entries and the Access identity policy. If already allowed, proceed to verification.
4. Return to Gemini and select **Continue**. If Gemini still rejects the redirect and asks for OAuth credentials, return to step 3 or 4 of the wizard and select **Gemini still rejects? Create dedicated client** after confirming the callback. If you allowed the URI manually, first paste it into the wizard to confirm it. Copy the ID and secret separately into the matching fields under Gemini **Additional settings**. Keep the wizard open until both values are copied. Give them only to Gemini and keep them out of chat.
5. Complete sign-in with the authorized account, then return to the wizard to verify the connection. In Gemini, start a new chat in Auto mode, type `@`, and select the app. If registration is uncertain, check Cloudflare before trying another client. After upgrades refresh schemas where available. Keep the existing connector until a replacement passes the same checks.

## Verification and cleanup

In the wizard choose **Get test message**. Select Union MCP in a new conversation and send the copied text once. The client should use context(action="verify", code=…) with the current code. Check the matching result and request in Activity on this PC. A chat echo or an online channel alone is insufficient. If the code expires after five minutes, get a new one. After success, you may set up Ego Browser if prompted, or skip it. Enable browser access only for a channel trusted with your signed-in browser.

Detailed reference https://github.com/Evanlau1798/union-mcp/blob/main/docs/web-mcp-setup.md

## Overview

Start here to find out which channel or tool needs attention. Select the online channel count to see the services behind it, or open the active sessions metric to check the timeline.

Select a tall bar in the duration chart to inspect that request. To find out whether other calls were slow too, select a frequent tool to open its filtered traffic.

<a id="traffic"></a>

## Activity

Search within the displayed time range. If a command from yesterday is missing, select Search all history. Your source, tool and status filters stay in place. Use Back to live to restore the last live range. Clear filters separately. A search covers redacted previews and summaries, so it may miss text in the original output.

Select a row to inspect the request, result, duration and available images. Back closes the topmost view. Forward reopens it during the same login. Scrolling or changing filters adds no history entries.

<a id="connections"></a>

## Timeline

Drag or scroll over the timeline to move through time. Hold Alt and scroll to zoom around the pointer. On a phone, drag with one finger or pinch with two. Hover over a block to bring the matching request to the top temporarily, or hover over a row to highlight its block.

Return to the right edge to follow live calls. If you scrolled through the list, return to the top of the first page too. The custom range uses the time zone of the device displaying the dashboard.

Choose the last 1, 5, 15 or 60 minutes in Activity. The graph and list share the same filters. Running and queued calls stay above completed ones. Scrolling down pauses the display while work continues.

For a full day, a long custom range or over 2,000 calls, select a bar to zoom in. Starts and calls carried over from the previous interval are shown separately. A six-minute call remains six minutes long even when only its last minute is visible. All history hides the graph.

## Channels

Under Settings, open AI connections to manage an existing channel. Overview groups platforms using the same connection. Before stopping or restarting a shared channel, check the affected platforms.

Add local stdio for a desktop app, OpenAI Tunnel for ChatGPT or HTTP via Cloudflare for a remote client. Use a separate channel for each client that needs its own history.

In Add channel, expand Get help from an agent. Check the GitHub setup guide and preview before using Copy agent prompt.

Open the gear to name, color or pin a channel. Set a slow request threshold and choose whether to collect images. Only managed launchers can be edited here. Apply external changes in the owning client. Pausing a channel blocks new calls.

## Work

You can use a channel to run tools without pairing a bot. To exchange messages in Work, open Settings → Bots and pair each recipient on a supported connection. Review its receiving settings before testing a private message.

Create a group in Work. Ask one bot to compare April and May in a sample spreadsheet. Type @ and select the next bot to turn the comparison into a table. Check the message status for each recipient. A platform accepting a notification does not confirm that the bot read it or replied.

Automations can remind you on this PC or send a reminder to a paired bot. Before enabling one, check the recipient, time zone and next run. Keep the dashboard service running. Background delivery depends on the platform and its permissions.

## Settings

On a phone, choose a category, then go back to see the list again. General contains display and language preferences. Images & storage controls retention. Find LAN and service diagnostics under Advanced. About contains updates and uninstall.

Choose a language under Appearance. The automatic option follows the Windows display language. A manual choice applies to signed-in devices. The login screen follows the browser language.

Review the global slow request threshold and screenshot retention. Screenshots can contain private data. Disable collection before sensitive work and clear stored images if appropriate.

For a phone, open Settings → Advanced → Local network on the PC and enable LAN access on a trusted private network. Open the displayed HTTPS URL and compare the certificate fingerprint before signing in. Only permanent access can resume after a supported update on the same verified network and port. Recheck the fingerprint. Timed access and ordinary restarts require manual activation.

## Updates and migration

1. Wait for active and queued work to finish. Preserve the existing data directory and startup settings. Check for updates in Settings → About. A v1.1.1 source installation first builds the release once. With the fixed updater, select “Switch to prebuilt version” when offered. Existing ZIP installations use signed package updates.
2. For a v1.2.0 source installation with OpenAI Tunnel, the old updater can strip backslashes from Windows paths. If a previous attempt rolled back, verify that the old services are healthy. If the outcome is unknown, stop and reconcile it before retrying. Never remove a maintenance lock manually.
3. For that v1.2.0 case, extract `Union-MCP-win-x64.zip` from https://github.com/Evanlau1798/union-mcp/releases/tag/v1.2.1 into a separate temporary folder. Do not start a second installation. Leave the original dashboard running. From a local PowerShell window outside MCP, at the extracted root, run the command below, replacing the example with the absolute path to your existing `union-update.json` in the original data directory, typically the repository's `.artifacts` folder.

`& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate`

The command verifies the latest stable package, stops verified managed processes including the dashboard and installs under the existing data directory with rollback protection. Sign in again and verify each channel with a read-only call. Refresh stale paths in external stdio clients. Keep backups until all checks pass.

## Dashboard recovery

1. The Windows tray opens the local dashboard directly at http://127.0.0.1:28330 or your configured port. No website is needed. If the dashboard has stopped, choose Union MCP in Start to bring back the dashboard and tray. Stopped MCP channels stay off.
2. If the dashboard is unresponsive, confirm the local restart. Wait for any update to finish. To check files, repair shortcuts, update or uninstall, run the install command again or open Union MCP Maintenance in Start. Uninstalling keeps your data by default. Offline runtime repair requires a verified copy of the same release.
3. For a forgotten password, use the command on the local login page. With the v1.2.1 launcher, open PowerShell in the folder containing the stable executable shown on the login page. For a migrated source installation this is normally `.artifacts\updates\portable`. Run the following command. Enter the new credentials only at the local prompt.

`& '.\Union MCP.exe' init-auth`
