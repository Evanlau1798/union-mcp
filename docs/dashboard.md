# Local Monitoring and Control Dashboard

Union MCP includes a standalone, loopback-only monitoring and control dashboard (`node dist/dashboard.js`) that aggregates live telemetry across all independent local HTTP and `stdio` host instances via a shared SQLite WAL database (`telemetry.sqlite`), without breaking per-principal isolation or Windows autostart/update invariants.

## Security Model

- **Loopback only**: Binds strictly to `127.0.0.1` (default port `28330`), separate from `union-http` (`28327`) and never exposed through Cloudflare Tunnel.
- **No default password, no web registration**: Credentials must be initialized or reset from a local Windows PowerShell terminal (`node dist/dashboard.js init-auth`), stored as salted `scrypt` hashes in `.artifacts/dashboard/auth.json`.
- **Login lockout and anti-CSRF**: 5 consecutive failed logins trigger a 5-minute lockout; sessions use `HttpOnly; SameSite=Strict` cookies; every mutating API call validates `Host`, `Origin`, `Sec-Fetch-Site`, and a per-session `X-Union-CSRF` header.
- **Write-Only Windows DPAPI**: Cloudflare Tunnel tokens and OpenAI `CONTROL_PLANE_API_KEY` values submitted in the Add Channel / Rotate Secret forms are piped over `stdin` (never command-line arguments) to `scripts/write-dpapi-secret.ps1`, encrypted with Windows DPAPI under the current user account, and protected with a current-user-only NTFS DACL. No API endpoint ever returns plaintext or encrypted secrets.
- **Bounded redacted telemetry**: Request arguments and results stored in `telemetry.sqlite` automatically mask sensitive keys, Bearer/JWT/API tokens, omit image binary payloads, truncate previews at 4 KB UTF-8, and automatically prune finished rows older than 7 days or beyond 10,000 entries.

## Quick Start (Windows PowerShell)

### 1. Build Backend, Tray Icon, and Liquid Glass UI

```powershell
npm.cmd run build
npm.cmd --prefix dashboard-ui ci --no-audit --no-fund
npm.cmd run dashboard:build
```

### 2. One-Step Install (Auth + System Tray + Logon Autostart + Start Menu Shortcut)

```powershell
npm.cmd run tray:install
```

This single command:
1. Prompts to initialize local credentials (`init-auth`) if `.artifacts/dashboard/auth.json` does not exist yet.
2. Registers `union-dashboard` and `union-tray` (`dist/union-tray.exe`) as independent sibling services in `.artifacts/dashboard/managed-services.json` and `.artifacts/union-autostart.json` without disturbing existing services.
3. Registers the Windows logon Scheduled Task and creates a Start Menu shortcut (**Union MCP**) for one-click recovery.
4. Starts both `union-dashboard` and `union-tray` immediately.

### Manual Launch (Optional)

If you prefer manual terminal control instead of the one-step tray installer:

```powershell
npm.cmd run dashboard:init-auth
npm.cmd run dashboard
```

Open `http://127.0.0.1:28330` in your local browser and sign in.

## Windows System Tray (`dist/union-tray.exe`)

- Compiled natively during `npm.cmd run build` using Windows' built-in `.NET Framework 4.x` `csc.exe` (zero npm packages, zero external SDK, ~15-22 MB RAM, `/target:winexe` with no console flash).
- **Dynamic icon and live sessions menu**: Displays real-time color state (green = online, blue = active sessions/tools, crimson = global freeze, gray = dashboard offline) with an active session count badge; clicking opens a native menu listing up to 10 live sessions (clicking any session opens `http://127.0.0.1:28330/#sessions`), **Open Dashboard** (auto-starts Dashboard if offline), and **Restart Dashboard** (never interrupts running MCP channels).
- **No Exit button in the tray**: To prevent accidental unrecoverable exits, the tray intentionally omits an Exit option. Maintenance shutdown of the tray and Dashboard is performed exclusively inside the authenticated Web UI (behind a confirmation dialog, triggering a clean Named Event `NotifyIcon.Dispose()` with zero ghost icons), and can be restored anytime from the **Union MCP** Start Menu shortcut or `npm.cmd run tray:launch`.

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

- **Animated theme changes**: The theme controls use the existing [Liquid Glass theme Sweep](https://liquidglass.onemorethink.dev/docs/sweep) to reveal the new theme behind a soft light band. Theme colors and glass are committed together; typed input is preserved. Initial loading, reduced motion and browsers without the required rendering APIs apply the theme directly.
- **Global Emergency Freeze** is under Settings → Advanced. Once confirmed, it sets `global_freeze=1` in `telemetry.sqlite` and dispatches `cancel_all_jobs` to all online instances. Active `run` process trees are terminated, active `context` sessions are closed, downstream MCP servers are disconnected, and every subsequent MCP call is rejected with `HOST_FROZEN` until unfrozen.
- **Per-Channel Persistent Circuit Breaker**: Pausing a channel persists across external process restarts (including `openai-tunnel-client` or IDE stdio respawns) and rejects calls with `CHANNEL_PAUSED`.
- **Real-Time Traffic and Sessions**: Live SSE stream (`/api/stream`) displays all HTTP and stdio instances (including unmanaged ad-hoc local stdio clients), active `context` sessions with document-first gate progress, live jobs, downstream MCP connections, and per-request redacted previews.
- **Traffic filters stay live**: Channel, text and error filters query up to 200 matching requests automatically, refreshing two seconds after each query settles. Typing is debounced by 220 ms; obsolete queries are cancelled, stalled requests expire after ten seconds, and temporary failures retry. Clearing the filters resumes the SSE list. No manual refresh or history-mode switch is needed.
- **Channel Management**: Import existing `union-autostart.json` services, or create new `HTTP + Cloudflare Tunnel`, `stdio + OpenAI Tunnel`, and `Local stdio Client` channels with isolated state directories, detached sibling start/stop/restart controls, and copy-ready `mcpServers` JSON snippets.

## Dashboard Workflow

- **Connections is a live display**: Only online instances appear in the source → Union MCP → tools flow. Provider availability, running tools, queue capacity and lifecycle stages update from telemetry. Offline channels and finished work disappear from this view; settings and service controls remain on Channels and Settings.
- **Edit without stopping**: Channels → Edit loads editable connection and provider fields without exposing saved credentials. Saving requires the current dashboard password, shares login lockout protection, and never stops or restarts a service. Connection changes and credential rotation show **restart pending**; use the explicit channel restart control when ready. External services keep their original launcher ownership, and local stdio settings apply when the client starts a new host.
- **Version and update**: Settings shows the dashboard build and each live host's reported commit. Check Update queries the official latest stable GitHub Release, showing its tag and commit; unpublished main commits are ignored. Installation requires password confirmation and an available descendant release; it pins and revalidates the checked Release before invoking the existing repository updater asynchronously, preserving idle checks, maintenance barriers and startup rollback. The dashboard is not itself replaced by that MCP-service update. Unknown outcomes block another installation until reconciled; inspect `.artifacts/dashboard/update-job.json` and its bounded result log if recovery is needed.
- **Traffic details**: The main inspector presents command arguments and readable results. Generated identifiers and original redacted JSON remain accessible in the Details dialog. Summaries are bounded and preserve the original telemetry for inspection.
- **Mobile**: Navigation moves to the bottom, with safe-area spacing. The desktop brand/action strip is hidden; Channels and Settings retain their page-specific actions. Advanced circuit breakers and destructive controls start collapsed.

The dashboard keeps the existing Liquid Glass components. Flat-background filter controls use tinted glass without a persistent shadow, while popups retain their own immediate shadow; native autofill is styled to preserve the field surface. Motion respects reduced-motion preferences.

Live stream timer ticks share one pending service-status refresh. Mutations retain one queued forced refresh, invalidate older query results, and publish changes to service PIDs and ports even when the service stays running.

Initial overview and SSE data return directly from local telemetry; native Windows service inspection fills a shared background cache. Failed inspection backs off for five seconds, and pending service state remains unknown until observed. Channel metadata and save receipts also return independently of native inspection.

Connections combines **connected channels**, **instructions being processed by Union MCP**, and **instructions sent downstream** in one workspace. Fixed-height task rows open a readable execution inspector. Channel order follows stable identifiers, and open idle contexts do not become running tasks. The active-request feed is bounded to 200 entries independently of the latest Traffic page; jobs correlate with requests by backend and operation. Traffic retains each recorded request while removing duplicate text/structured receipt content from its readable summary; identifiers and original JSON live in Details.

External channels with only a display name to edit expose an inline pencil and password-confirmed rename form. Dashboard-managed channels retain the full editor. Failed validation preserves an unsent new credential while clearing the confirmation password. Toolbar items use the library's hover/focus label reveal; both appearance controls share a short full-page band without keeping a cutout around the triggering button.

Request/job selection follows a stable backend-and-operation identity across dispatch handoff; queued jobs remain in the Union processing stage. Paused and draining channels retain their state with accessible non-green indicators. CLI credential flags are redacted both before telemetry persistence and when reading older previews; Details and clipboard copies use the same sanitized view. This does not rewrite historical database records.
