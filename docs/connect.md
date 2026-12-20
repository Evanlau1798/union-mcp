# Union MCP connection guide for agents

Connect desktop apps, ChatGPT, Muse and Gemini to a Windows PC. Keep credentials on the PC and out of chat.

Read the full guide at https://union-mcp.evanlau1798.com/docs.md or use the chapter links in https://union-mcp.evanlau1798.com/llms.txt.

Ask which client to connect and whether access should be local or remote. Work on the user's Windows host. Never ask for tokens, API keys or passwords in chat. Keep secrets out of logs. Do not expose the dashboard publicly.

## Installation

Already installed? See Updates and migration. For a first install on Windows x64, choose one method.

ZIP · Open https://github.com/Evanlau1798/union-mcp/releases/latest and download `Union-MCP-win-x64.zip` under Assets. Skip the Source code archives. In File Explorer, right-click the ZIP → Extract All, choose a writable folder under your user profile and select Extract. Open the extracted folder and double-click `Union MCP.exe`. Keep the entire folder in place, including runtime and data.

PowerShell · Review https://union-mcp.evanlau1798.com/install before running `irm https://union-mcp.evanlau1798.com/install | iex`. The installer starts the app from `%LOCALAPPDATA%\Union MCP` automatically.

1. Follow the local account setup prompts in the terminal. Open http://127.0.0.1:28330 and sign in. If opening from the website fails, use loopback directly on the Windows PC. A phone's loopback points to the phone.
2. Under Channels choose Add channel. Preserve existing working channels. Install only the required tunnel client and verify its source.

## Local stdio

Select local stdio and keep the suggested name or enter your own. Copy its generated command, args and env into the desktop client's MCP configuration as separate fields. Use absolute paths, a private state directory per channel and no UNION_MCP_HTTP_CONFIG. Keep stdout exclusively for MCP. Restart the client and check that tools/list includes context.

## ChatGPT · OpenAI Tunnel

1. In https://platform.openai.com/settings/organization/tunnels check the organization, project and ChatGPT workspace. Reuse your Secure MCP Tunnel if you have one. Otherwise create one and issue a runtime key limited to Tunnels Read + Use.
2. Choose Private ChatGPT connection and paste the Tunnel ID. If the ZIP download appears, you can save it before installing the client or entering a key. Use the detected client or install it from the dashboard. Enter the key locally, then create and start the channel. Leave Antigravity history off unless you want the three history tools. File and command tools remain available either way.
3. In Channels, select Connect ChatGPT → Download ChatGPT plugin ZIP if available. In https://chatgpt.com/plugins select Add → Upload plugin archive, choose the ZIP and review access. It includes the Tunnel ID but no key or local paths. Only upload it to your own workspace.
4. If uploads are unavailable, add a custom MCP server, choose Tunnel and select the same tunnel. Check plan and admin policy if the picker is missing. Open a new chat, select Union MCP and verify the tools.

If `doctor` reports `field command not found`, keep the current tunnel and key. After installing a build with the fix, start or restart the original managed channel. For custom YAML put `command` under a `channel: main` item in the `mcp.commands` list.

## Cloudflare Tunnel

`Cloud client` → `Access · OAuth` → `Tunnel` → `HTTP · Windows`

Replace the hostname in `https://mcp.example.com/mcp` with your protected hostname. Use the full URL in your client.

1. Use a domain you control and a dedicated hostname such as mcp.example.com. In Cloudflare Zero Trust create a self-hosted Access application for that hostname. Set an Allow policy limited to the intended email identity. Do not use Bypass. Enable the Access OAuth integration required for MCP and configure your identity provider.
2. Record the exact Access issuer (`https://TEAM.cloudflareaccess.com`), application audience (AUD) and account email. Configure a named cloudflared tunnel with the public hostname mapped to http://127.0.0.1:28329, never dashboard port 28330. Keep Access enabled before publishing the route.
3. On the PC choose Channels → Add channel → Remote HTTP. Enter a name, the public origin `https://mcp.example.com` without a path or trailing slash, and the matching local port (28329 here). If a tunnel already routes to that port, enable Use an existing external tunnel. Keep it running separately. No token or second cloudflared is needed. Choose Next. Enter the allowed email, issuer and AUD, then choose Next.
4. For a tunnel managed by Union MCP, choose the official cloudflared.exe. To allow browser actions, open Use Ego Browser (optional) and confirm the detected executable. Only enable this for clients you trust with your signed-in browser. Select Start after creation → Create channel.
5. Enable Managed OAuth and dynamic client registration (DCR) for this Access application. Keep its existing AUD and sign-in policy. An anonymous MCP POST should get a 401 with resource_metadata pointing to metadata for the exact endpoint. Stop and disable the route if anonymous calls succeed.

## ChatGPT Dots

Complete Cloudflare setup. For tools alone, use your protected hostname with `/mcp`. To receive messages, go to Channels → Bots, select Dots and create its connection. Use the exact private URL containing `/bots/` from the dashboard. Do not assemble it or reuse another bot’s URL.

`Plugin form` → `Copy redirect URI` → `Access allowlist` → `DCR`

1. In ChatGPT Web open Plugins → Add → Add custom MCP server. Enter the full URL. Keep this form open. Under advanced OAuth temporarily select a custom OAuth client and copy this plugin’s complete redirect URI. Do not use another plugin’s URI.
2. In Cloudflare Access → Applications open the matching app → Advanced settings → Managed OAuth → Allowed redirect URIs. Add just that exact URI without wildcards. Preserve existing entries and login rules.
3. Return to the same form, switch back to dynamic client registration (DCR), create the plugin and authorize in the browser. Select it in Dots and run the read-only check.

For a bot connection, check the request on the PC and confirm the matching account. Set up message delivery, then send a private message in Work. A notification alone does not confirm that the bot read or answered it. If Work is unavailable, the regular tools still work.

## Muse

1. Complete Cloudflare setup. In Muse Web, check the private connector’s exact `redirect_uri`. Add it to the Access application’s Managed OAuth allowlist without wildcards. Preserve existing callbacks and login restrictions.
2. For tools alone, use your protected hostname with `/mcp`. For messages, select Muse in Channels → Bots and create its own connection. Use the full URL containing `/bots/` from the dashboard. If Muse has no URL field, share only this URL in the private connector setup conversation with explicit permission. Never send credentials.
3. Use Streamable HTTP with OAuth and dynamic client registration (DCR). Verify the hostname and account before authorizing in the browser. Select the connector and run the read-only check.

For a bot connection, check the request on the PC and confirm the matching account. Set up message delivery, then send a private message in Work. A notification alone does not confirm that the bot read or answered it. If Work is unavailable, the regular tools still work.

## Gemini

`Connected apps` → `Access` → `Auto` → `Verify tools`

Replace the hostname in `https://mcp.example.com/mcp` with your protected hostname. Use the full URL in your client.

Complete the Cloudflare section. In Gemini Settings → Connected apps add a custom app with the selected URL. Authorize the intended identity through Access. Start a new chat in Auto mode, select the app and verify tools. After upgrades refresh schemas where available. Keep the existing connector until a replacement passes the same checks.

If Gemini reports a rejected redirect, use Copy redirect URI in Gemini. Add that exact callback to the application's Managed OAuth allowed list. Keep the Access identity policy.

## Verification and cleanup

Ask the client to open a Union MCP context, report the available tool names and close that context without reading files or writing data. Check the matching channel and timestamps under Traffic. A tunnel process alone does not establish an authenticated session. Report which steps passed and redact hostnames and user identities in shared evidence.

Detailed reference https://github.com/Evanlau1798/union-mcp/blob/main/docs/web-mcp-setup.md

## Overview

Start here to find out which channel or tool needs attention. Select the online channel count to see the services behind it, or open the active sessions metric to check the timeline.

Select a tall bar in the duration chart to inspect that request. To find out whether other calls were slow too, select a frequent tool to open its filtered traffic.

## Traffic

1. Select a channel, then search for a tool or a fragment of the command. Combine the time range with the error, slow request or image filters. Clear filters if a call is missing.
2. Pause updates while reading older requests. Select a row or press Enter to inspect the command, working directory, elapsed time, redacted request and response, and available images.
3. If a screenshot has expired or was never collected, the original cannot be recovered from the receipt. Check the request ID and time before sharing a redacted report. Select Latest to resume monitoring.

## Connections

Choose the last 1, 5, 15 or 60 minutes for both the timeline and recent activity. Select a cluster to see short calls that finished between refreshes. Expand polling only when investigating repeated `job.status` calls.

Running and queued commands stay at the top. Completed calls return to their start time. Pause the view to inspect a row without stopping the job. Use Traffic for older requests.

## Channels

Add local stdio for a desktop app, OpenAI Tunnel for ChatGPT or HTTP via Cloudflare for a remote client. Use a separate channel for each client that needs its own history.

In Add channel, expand Get help from an agent. Check the GitHub setup guide and preview before using Copy agent prompt.

Open the gear to name, color or pin a channel. Set a slow request threshold and choose whether to collect images. Only managed launchers can be edited here. Apply external changes in the owning client. Pausing a channel blocks new calls.

## Settings

Choose a language under Appearance. The automatic option follows the Windows display language. A manual choice applies to signed-in devices. The login screen follows the browser language.

Review the global slow request threshold and screenshot retention. Screenshots can contain private data. Disable collection before sensitive work and clear stored images if appropriate.

For a phone, enable LAN access on the PC on a trusted private network. Open the displayed HTTPS URL and compare the certificate fingerprint before signing in. Only permanent access can resume after a supported update on the same verified network and port. Recheck the fingerprint. Timed access and ordinary restarts require manual activation.

## Updates and migration

1. Wait for active and queued work to finish. Preserve the existing data directory and startup settings. Check for updates in Settings. A v1.1.1 source installation first builds the release once. With the fixed updater, select “Switch to prebuilt version” when offered. Existing ZIP installations use signed package updates.
2. For a v1.2.0 source installation with OpenAI Tunnel, the old updater can strip backslashes from Windows paths. If a previous attempt rolled back, verify that the old services are healthy. If the outcome is unknown, stop and reconcile it before retrying. Never remove a maintenance lock manually.
3. For that v1.2.0 case, extract `Union-MCP-win-x64.zip` from https://github.com/Evanlau1798/union-mcp/releases/tag/v1.2.1 into a separate temporary folder. Do not start a second installation. Leave the original dashboard running. From a local PowerShell window outside MCP, at the extracted root, run the command below, replacing the example with the absolute path to your existing `union-update.json` in the original data directory, typically the repository's `.artifacts` folder.

`& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate`

The command verifies the latest stable package, stops verified managed processes including the dashboard and installs under the existing data directory with rollback protection. Sign in again and verify each channel with a read-only call. Refresh stale paths in external stdio clients. Keep backups until all checks pass.

## Dashboard recovery

1. The tray opens https://union-mcp.evanlau1798.com/dashboard. If browser access to the local network is blocked, try http://127.0.0.1:28330 on the PC or use your configured port.
2. If the dashboard does not respond, choose the repair option on the official page. Allow `union-mcp://repair` to open the local app. Confirm a dashboard-only restart if prompted. If an update is running, the port is occupied or process ownership is unclear, stop and inspect the cause. Do not terminate unrelated processes.
3. For a forgotten password, use the command on the local login page. With the v1.2.1 launcher, open PowerShell in the folder containing the stable executable shown on the login page. For a migrated source installation this is normally `.artifacts\updates\portable`. Run the following command. Enter the new credentials only at the local prompt.

`& '.\Union MCP.exe' init-auth`
