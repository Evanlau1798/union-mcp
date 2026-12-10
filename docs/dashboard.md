# Local Monitoring and Control Dashboard

Union MCP includes a standalone, loopback-only monitoring and control dashboard (`node dist/dashboard.js`) that aggregates live telemetry across all independent local HTTP and `stdio` host instances via a shared SQLite WAL database (`telemetry.sqlite`), without breaking per-principal isolation or Windows autostart/update invariants.

## Security Model

- **Loopback only**: Binds strictly to `127.0.0.1` (default port `28330`), separate from `union-http` (`28327`) and never exposed through Cloudflare Tunnel.
- **No default password, no web registration**: Credentials must be initialized or reset from a local Windows PowerShell terminal (`node dist/dashboard.js init-auth`), stored as salted `scrypt` hashes in `.artifacts/dashboard/auth.json`.
- **Login lockout and anti-CSRF**: 5 consecutive failed logins trigger a 5-minute lockout; sessions use `HttpOnly; SameSite=Strict` cookies; every mutating API call validates `Host`, `Origin`, `Sec-Fetch-Site`, and a per-session `X-Union-CSRF` header.
- **Write-Only Windows DPAPI**: Cloudflare Tunnel tokens and OpenAI `CONTROL_PLANE_API_KEY` values submitted in the Add Channel / Rotate Secret forms are piped over `stdin` (never command-line arguments) to `scripts/write-dpapi-secret.ps1`, encrypted with Windows DPAPI under the current user account, and protected with a current-user-only NTFS DACL. No API endpoint ever returns plaintext or encrypted secrets.
- **Bounded redacted telemetry**: Request arguments and results stored in `telemetry.sqlite` automatically mask sensitive keys, Bearer/JWT/API tokens, omit image binary payloads, truncate previews at 4 KB UTF-8, and automatically prune finished rows older than 7 days or beyond 10,000 entries.

## Quick Start (Windows PowerShell)

### 1. Build Backend and Liquid Glass UI

```powershell
npm.cmd run build
npm.cmd --prefix dashboard-ui ci --no-audit --no-fund
npm.cmd run dashboard:build
```

### 2. Initialize Local Credentials

```powershell
npm.cmd run dashboard:init-auth
```

Enter a username (`2-64` characters of letters, digits, `.`, `_`, `-`) and a password (`>= 8` characters). Re-running the same command resets credentials cleanly.

### 3. Start the Dashboard

```powershell
npm.cmd run dashboard
```

Open `http://127.0.0.1:28330` in your local browser and sign in.

## Adding Dashboard to Windows Logon Autostart

The dashboard runs as an independent sibling service alongside `union-http`, `cloudflared`, and `openai-tunnel` (compatible with [scripts/start-services.ps1](../scripts/start-services.ps1) and [scripts/update-services.ps1](../scripts/update-services.ps1)):

```json
{
  "name": "union-dashboard",
  "executable": "C:\\Program Files\\nodejs\\node.exe",
  "arguments": ["C:\\path\\to\\union-mcp\\dist\\dashboard.js"],
  "identity_arguments": ["C:\\path\\to\\union-mcp\\dist\\dashboard.js"],
  "working_directory": "C:\\path\\to\\union-mcp",
  "stdout": "C:\\path\\to\\union-mcp\\.artifacts\\logs\\dashboard.out.log",
  "stderr": "C:\\path\\to\\union-mcp\\.artifacts\\logs\\dashboard.err.log",
  "ready_port": 28330
}
```

## Capabilities

- **Global Emergency Freeze (`GlassSlideToConfirm`)**: Immediately sets `global_freeze=1` in `telemetry.sqlite` and dispatches `cancel_all_jobs` to all online instances. Active `run` process trees are terminated, active `context` sessions are closed, downstream MCP servers are disconnected, and every subsequent MCP call is rejected with `HOST_FROZEN` until unfrozen.
- **Per-Channel Persistent Circuit Breaker**: Pausing a channel persists across external process restarts (including `openai-tunnel-client` or IDE stdio respawns) and rejects calls with `CHANNEL_PAUSED`.
- **Real-Time Traffic and Sessions**: Live SSE stream (`/api/stream`) displays all HTTP and stdio instances (including unmanaged ad-hoc local stdio clients), active `context` sessions with document-first gate progress, live jobs, downstream MCP connections, and per-request redacted previews.
- **Channel Management**: Import existing `union-autostart.json` services, or create new `HTTP + Cloudflare Tunnel`, `stdio + OpenAI Tunnel`, and `Local stdio Client` channels with isolated state directories, detached sibling start/stop/restart controls, and copy-ready `mcpServers` JSON snippets.
