# Union MCP connection guide for agents

Connect desktop apps, ChatGPT and Gemini to a Windows PC. Keep credentials on the PC and out of chat.

Read the full guide at https://union-mcp.evanlau1798.com/docs.md or use the chapter links in https://union-mcp.evanlau1798.com/llms.txt.

Ask which client to connect and whether access should be local or remote. Work on the user's Windows host. Never ask for tokens, API keys or passwords in chat. Have the user enter secrets in the local dashboard. Never log them. Do not expose the dashboard publicly.

## Installation

1. For a new Windows x64 installation, review the script at https://union-mcp.evanlau1798.com/install before running `irm https://union-mcp.evanlau1798.com/install | iex` or download the Windows x64 ZIP from https://github.com/Evanlau1798/union-mcp/releases/latest and extract it into a writable folder. The script starts `Union MCP.exe` from `%LOCALAPPDATA%\Union MCP`. For the ZIP, double-click it in the extracted folder. Keep the installation in place. If Union MCP is already installed, follow Updates instead.
2. Set a local username and confirm a password in the terminal. Open http://127.0.0.1:28330 and sign in. If opening from the website fails, use loopback directly on the Windows PC. A phone's loopback points to the phone.
3. Under Channels choose Add channel. Preserve existing working channels. Install only the required tunnel client and verify its source.

## Local stdio

Choose local stdio, name the channel and save. Copy its generated command, args and env into the desktop client's MCP configuration as separate fields. Use absolute paths, a private state directory per channel and no UNION_MCP_HTTP_CONFIG. Keep stdout exclusively for MCP. Restart the client and check that tools/list includes context.

## ChatGPT

1. In https://platform.openai.com/settings/organization/tunnels confirm the correct organization, project and workspace. Create a Secure MCP Tunnel. Obtain its tunnel ID and a restricted runtime key with Tunnels Read + Use.
2. In the dashboard add an OpenAI stdio tunnel. Choose the official openai-tunnel-client.exe, enter the tunnel ID and let the user supply the key locally. Save and start. Run the client's doctor command against the generated YAML if it stays offline.
3. In ChatGPT's app settings create a custom MCP app, select the tunnel and authorize only the intended workspace. Start a new chat, enable the app and run the check below. If the tunnel picker is missing, check plan, admin policy and organization membership.

## Cloudflare Tunnel for HTTP clients

1. Use a domain you control and a dedicated hostname such as mcp.example.com. In Cloudflare Zero Trust create a self-hosted Access application for that hostname. Set an Allow policy limited to the intended email identity. Do not use Bypass. Enable the Access OAuth integration required for MCP and configure your identity provider.
2. Record the exact Access issuer (`https://TEAM.cloudflareaccess.com`), application audience (AUD) and account email. Configure a named cloudflared tunnel with the public hostname mapped to http://127.0.0.1:28329, never dashboard port 28330. Keep Access enabled before publishing the route.
3. Choose Remote HTTP. Enter the public origin https://mcp.example.com without a slash or path, issuer, AUD and email. Set Local port to match the tunnel destination (28329 in this example). Select cloudflared.exe. Have the user enter the connector token locally. Save and start the channel.
4. Check for an Access challenge or refusal without credentials. Stop if anonymous MCP requests succeed. The client endpoint is https://mcp.example.com/mcp. Check the exact host, RS256 issuer, audience, email and clock if authorized requests fail.

## Gemini

Complete the Cloudflare section. In Gemini Settings → Connected apps add a custom app pointing to https://mcp.example.com/mcp. Authorize the intended identity through Access. Start a new chat in Auto mode, select the app and verify tools. After upgrades refresh schemas where available. Keep the existing connector until a replacement passes the same checks.

If Gemini reports a rejected redirect, use Copy redirect URI in Gemini. Add that exact callback to the application's Managed OAuth allowed list. Keep the Access identity policy. If automatic registration still fails, use the OAuth server's registration endpoint from its verified metadata to register only that callback. Enter the resulting client ID and secret directly in Gemini's advanced settings. Never send the secret through a model. Confirm the exact MCP hostname, last synchronization and the tool list before retiring an old connection.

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

Open the gear to name, color or pin a channel. Set a slow request threshold and choose whether to collect images. Only managed launchers can be edited here. Apply external changes in the owning client. Pausing a channel blocks new calls.

## Settings

Choose a language under Appearance. The automatic option follows the Windows display language. A manual choice applies to signed-in devices. The login screen follows the browser language.

Review the global slow request threshold and screenshot retention. Screenshots can contain private data. Disable collection before sensitive work and clear stored images if appropriate.

For a phone, enable LAN access on the PC on a trusted private network. Open the displayed HTTPS URL and compare the certificate fingerprint before signing in. Only permanent access can resume after a supported update on the same verified network and port. Recheck the fingerprint. Timed access and ordinary restarts require manual activation.

In the 29-tool Work preview, signed-in users can manage projects and channels without another password prompt. Changing Work defaults, bot reply limits or attachment retention and capacity still requires password confirmation on the host PC.

Choose Work mode and verify the project path. Project access allows file operations without shell commands. Full access can run commands, use the network and change files outside the project without further prompts. Use Share to… only if everyone in the destination can read past and future messages and attachments. Sending a session link in your message can grant the same access. Revoke it under Manage sharing.

For optional wake, use the protected HTTP channel and point UNION_MCP_WORK_DB at the same private database as the dashboard. In Bots → Events, select Direct messages and save. Enter the pairing code in a compatible client's private subscription settings within five minutes. Once active, choose Test wake. Verify delivery and agent startup in the client. A successful test send only confirms that the dashboard sent a DM.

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
