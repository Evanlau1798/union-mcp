# Union MCP connection guide for agents

Canonical instructions https://union-mcp.evanlau1798.com/docs.md

Ask which client to connect and whether access should be local or remote. Work on the user's Windows host. Never ask for tokens, API keys or passwords in chat. Have the user enter secrets in the local dashboard. Never log them. Do not expose the dashboard publicly.

## Installation

1. In Windows PowerShell run `irm https://union-mcp.evanlau1798.com/install | iex` or download the Windows x64 ZIP from https://github.com/Evanlau1798/union-mcp/releases/latest and extract it into a writable folder. Run Union MCP.exe.
2. Set a local username and confirm a password in the terminal. Open http://127.0.0.1:28330 and sign in. If opening from the website fails, use loopback directly on the Windows PC. A phone's loopback points to the phone.
3. Under Channels (通道) choose Add. Preserve existing working channels. Install only the required tunnel client and verify its source.

## Local stdio

Choose local stdio, name the channel and save. Copy its generated command, args and env into the desktop client's MCP configuration as separate fields. Use absolute paths, a private state directory per channel and no UNION_MCP_HTTP_CONFIG. Keep stdout exclusively for MCP. Restart the client and check that tools/list includes context.

## ChatGPT

1. In https://platform.openai.com/settings/organization/tunnels confirm the correct organization, project and workspace. Create a Secure MCP Tunnel. Obtain its tunnel ID and a restricted runtime key with Tunnels Read + Use.
2. In the dashboard add an OpenAI stdio tunnel. Choose the official openai-tunnel-client.exe, enter the tunnel ID and let the user supply the key locally. Save and start. Run the client's doctor command against the generated YAML if it stays offline.
3. In ChatGPT's app settings create a custom MCP app, select the tunnel and authorize only the intended workspace. Start a new chat, enable the app and run the check below. If the tunnel picker is missing, check plan, admin policy and organization membership.

## Cloudflare Tunnel for HTTP clients

1. Use a domain you control and a dedicated hostname such as mcp.example.com. In Cloudflare Zero Trust create a self-hosted Access application for that hostname. Set an Allow policy limited to the intended email identity. Do not use Bypass. Enable the Access OAuth integration required for MCP and configure your identity provider.
2. Record the exact Access issuer (https://TEAM.cloudflareaccess.com), application audience (AUD) and account email. Configure a named cloudflared tunnel with the public hostname mapped to http://127.0.0.1:28329, never dashboard port 28330. Keep Access enabled before publishing the route.
3. Add an HTTP Cloudflare channel. Enter the public origin https://mcp.example.com without a slash or path, issuer, AUD, email and port. Select cloudflared.exe. Have the user enter the connector token locally. Save and start the channel.
4. Check for an Access challenge or refusal without credentials. Stop if anonymous MCP requests succeed. The client endpoint is https://mcp.example.com/mcp. Check the exact host, RS256 issuer, audience, email and clock if authorized requests fail.

## Gemini

Complete the Cloudflare section. In Gemini Settings → Connected apps add a custom app pointing to https://mcp.example.com/mcp. Authorize the intended identity through Access. Start a new chat in Auto mode, select the app and verify tools. After upgrades refresh schemas where available. Keep the existing connector until a replacement passes the same checks.

If Gemini reports a rejected redirect, use Copy redirect URI in Gemini. Add that exact callback to the application's Managed OAuth allowed list. Keep the Access identity policy. If automatic registration still fails, use the OAuth server's registration endpoint from its verified metadata to register only that callback. Enter the resulting client ID and secret directly in Gemini's advanced settings. Never send the secret through a model. Confirm the exact MCP hostname, last synchronization and the tool list before retiring an old connection.

## Verification and cleanup

Ask the client to open a Union MCP context, report the available tool names and close that context without reading files or writing data. Check the matching channel and timestamps under Traffic. A tunnel process alone does not establish an authenticated session. Report which steps passed and redact hostnames and user identities in shared evidence.

Detailed reference https://github.com/Evanlau1798/union-mcp/blob/main/docs/web-mcp-setup.md
