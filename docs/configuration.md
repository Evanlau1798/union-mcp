# Configuration and Optional Providers

Union MCP runs out of the box in `stdio` mode with zero environment variables required for core file, process, skill, downstream MCP, and default Antigravity history capabilities. Optional external providers and remote HTTP mode are configured exclusively through the trusted local launch environment.

> [!IMPORTANT]
> **Fail-fast configuration**: Union MCP validates configuration strictly at startup. Invalid JSON, invalid schemas, empty strings in paired settings, or half-configured provider pairs abort startup immediately with `INVALID_CONFIG` rather than silently ignoring mistakes or falling back to another mode.

---

## Environment Variables Reference

All paths must be **native absolute paths** (for example `C:\path\to\file` or `\\server\share\path` on Windows).

| Variable | Mode / Feature | Paired With | Description |
|---|---|---|---|
| `UNION_MCP_HTTP_CONFIG` | HTTP mode | None | Absolute path to the JSON config file for authenticated loopback HTTP mode (`POST /mcp` and paired `/bots/<id>/mcp` routes). Unset = `stdio` mode. |
| `UNION_MCP_STATE_DIR` | Durable state (`stdio`) | None | Custom directory for durable operation receipts, SQLite lock, and output spools. Defaults to `<os.tmpdir()>/union-mcp-state/<hash>`. Overridden by `state_directory` in HTTP config when HTTP mode is active. |
| `UNION_MCP_SKILL_SOURCES` | Skills | None | JSON array defining additional skill root directories beyond automatic `<cwd>/.agents/skills`. |
| `UNION_ANTIGRAVITY_ROOT` | Antigravity | None | Custom root directory containing `antigravity`, `antigravity-ide`, and `antigravity-cli` subdirectories. Defaults to `<homedir>/.gemini`. |
| `UNION_CODEX_CALLER_THREAD_ID` | Codex Desktop | None | Full thread ID of an existing local Codex Desktop session. Enables Codex Desktop inspection and control. |
| `UNION_CODEX_DAEMON_HOME` | Codex Daemon | `UNION_CODEX_DAEMON_EXECUTABLE` | Absolute path to an existing Windows Codex daemon home directory (`CODEX_HOME`). |
| `UNION_CODEX_DAEMON_EXECUTABLE` | Codex Daemon | `UNION_CODEX_DAEMON_HOME` | Absolute path to the Windows Codex daemon executable. |
| `UNION_EGO_BROWSER_EXECUTABLE` | Ego Browser | None | Absolute path to an installed `ego-browser.exe`. |
| `UNION_AGENT_DESKTOP_EXECUTABLE` | Desktop (primary) | `UNION_AGENT_DESKTOP_SHA256` | Absolute path to pinned `agent-desktop.exe` (version `1.3.1`). |
| `UNION_AGENT_DESKTOP_SHA256` | Desktop (primary) | `UNION_AGENT_DESKTOP_EXECUTABLE` | Expected 64-character hex SHA-256 digest of `agent-desktop.exe`. |
| `UNION_CUA_DRIVER_EXECUTABLE` | Desktop (supplemental) | `UNION_CUA_DRIVER_SHA256` | Absolute path to pinned `cua-driver.exe` (version `0.70.7`). |
| `UNION_CUA_DRIVER_SHA256` | Desktop (supplemental) | `UNION_CUA_DRIVER_EXECUTABLE` | Expected 64-character hex SHA-256 digest of `cua-driver.exe`. |
| `UNION_MCP_CHANNEL_ID` | Dashboard telemetry | None | Optional managed channel slug (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`) for grouping instance traffic and persistent pause state. |
| `UNION_MCP_CHANNEL_NAME` | Dashboard telemetry | None | Optional human-readable channel label displayed in the local dashboard. |
| `UNION_MCP_CHANNEL_KIND` | Dashboard telemetry | None | Optional channel kind (`http_cloudflare`, `stdio_openai_tunnel`, or `stdio_local`). |
| `UNION_MCP_DASHBOARD_DB` | Dashboard telemetry | None | Custom absolute path to the shared SQLite WAL `telemetry.sqlite` database. Defaults to `<repo>/.artifacts/dashboard/telemetry.sqlite`. |
| `UNION_MCP_WORK_ORIGIN` | Work dashboard | Unset | For [bot pairing](connect.md#cloudflare-tunnel), set the exact public HTTPS origin of the protected HTTP channel, e.g. `https://mcp.example.com`, without a path or trailing slash. |
| `UNION_MCP_WORK_WAKE_ORIGIN` | Dashboard and HTTP host | Unset | Manual [Muse push](connect.md#websocket-notifications-experimental) only. Set a separate `wss://notify.example.com` origin on both processes and forward only `/event`. Keep Access on MCP. |
| `UNION_MCP_WORK_WAKE_PORT` | Dashboard and HTTP host | Unset | Set the same free notification port on both processes when specifying the wake origin, e.g. `59273`. |
| `UNION_MCP_WORK_DB` | Work preview | Dashboard and participating MCP hosts | Set the same private absolute path to `work.sqlite` in each process before startup. The dashboard defaults to a file beside its telemetry database. MCP hosts require this variable for paired Work contexts. Only authenticated HTTP hosts offer [Work events](dashboard.md#work-event-subscriptions). |
| `UNION_MCP_TELEMETRY` | Dashboard telemetry | None | Set to `off` to disable telemetry reporting for a host process (used automatically by updater smoke checks). |
| `UNION_MCP_DASHBOARD_CONFIG` | Dashboard server | None | Custom absolute path to `.artifacts/dashboard/config.json` (see [examples/dashboard-config.example.json](../examples/dashboard-config.example.json)). |
| `UNION_MCP_DASHBOARD_PORT` | Dashboard server | None | Dashboard port (default `28330`). The optional [private LAN HTTPS listener](dashboard.md#connect-a-phone) uses the same port on one selected address. |

Configure [email fallback](dashboard.md#email-fallback) locally under **Settings → Work**. Keep the dashboard service running. Choose **Sign in with Google** on this PC for identity and `gmail.send`. SMTP uses the provider’s host, sender address as login and a separate SMTP password over TLS (465) or mandatory STARTTLS (587). Keep secrets out of environment variables, MCP configuration and chat. Windows DPAPI protects saved credentials under the dashboard’s Windows account. Removing a sender removes its bot routes. Check Google access separately if revocation fails.

For Windows releases, set the packaging secret `UNION_GOOGLE_DESKTOP_JSON` to a dedicated Google **Desktop app** client configuration. The ZIP includes its public-client ID and desktop secret, which anyone with the ZIP can extract. Never use a web client, user tokens or a service account. Keep the original JSON out of Git. Complete Google’s [sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) before a public launch. Preview builds can omit the setting and use Advanced settings instead.

---

## Local MCP Client Setup (`stdio`)

Union MCP's default transport is `stdio`:
- `stdout` is strictly reserved for MCP JSON-RPC messages.
- `stderr` receives diagnostic notices (including Node 22's built-in SQLite experimental warning, which does not affect the stdio protocol).
- No network listener is opened unless `UNION_MCP_HTTP_CONFIG` is set.
- External providers are launched on demand only after their required guides are read.

### Generic `mcpServers` JSON (Claude Desktop, Cursor, and Compatible Clients)

Template: [examples/mcp-client.example.json](../examples/mcp-client.example.json)

```json
{
  "mcpServers": {
    "union-mcp": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\path\\to\\union-mcp\\dist\\server.js"],
      "env": {
        "UNION_MCP_STATE_DIR": "C:\\path\\to\\union-mcp\\.artifacts\\stdio-state"
      }
    }
  }
}
```

> [!WARNING]
> Do not share the same `UNION_MCP_STATE_DIR` / `state_directory` simultaneously across multiple distinct host principals or unrelated running brokers. Give your stdio launcher and your HTTP server separate state directories (for example `.artifacts/stdio-state` and `.artifacts/http-state`).

---

## Skills Configuration

Union MCP automatically discovers project-local skills under `<cwd>/.agents/skills` under the reserved source name `project`.

To expose additional global or shared skill directories, set `UNION_MCP_SKILL_SOURCES` to a JSON array (see [examples/skill-sources.example.json](../examples/skill-sources.example.json)):

```powershell
$env:UNION_MCP_SKILL_SOURCES = '[{"source":"user-skills","root":"C:/Users/YOUR_USERNAME/.agents/skills","scope":"global"}]'
```

Validation rules enforced by `src/server-runtime.ts`:
- Each item accepts strictly `source`, `root`, and `scope` (`"global"` or `"project"`).
- `source` must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, must be unique across entries, and cannot be `"project"`.
- `root` must be a native absolute path. Missing directories are reported as `unavailable` at discovery time without crashing startup.
- Symlinks or junctions inside a skill root pointing outside that root are not automatically traversed. To grant access to an external directory, add it explicitly as its own source entry.
- Reading skills never executes scripts, installs packages, or modifies files.

---

## Antigravity Read-Only History

`antigravity_list`, `antigravity_status`, and `antigravity_read` provide bounded, strictly read-only queries against persisted local Antigravity SQLite databases.

- **Default root**: `<homedir>/.gemini`
- **Sources**:
  - `app` -> `<root>/antigravity`
  - `ide` -> `<root>/antigravity-ide`
  - `cli` -> `<root>/antigravity-cli`
- **Custom root**: Set `UNION_ANTIGRAVITY_ROOT` in the trusted launch environment. Tool arguments can never override the root path.

Safety and contract notes:
- Reads committed SQLite WAL snapshots only; never creates databases, contacts the Antigravity app/RPC, or starts/stops sessions.
- Returns public user/assistant text only; excludes internal thinking blocks, model configurations, and raw tool outputs.
- Reports `is_live: false` and `state: "unknown"` because persisted rows cannot prove current live execution state.
- Rejects symlinks, junctions, SQLite sidecar links, mismatched conversation IDs, and unknown binary formats.

---

## Optional Providers

Optional providers remain cleanly disabled when their environment variables are omitted.

### 1. Codex Sessions (Desktop and Windows Daemon)

Union MCP can inspect and control existing local Codex sessions without creating replacement app-servers or triggering automatic compaction.

- **Codex Desktop**: Requires Codex Desktop running on Windows. Set `UNION_CODEX_CALLER_THREAD_ID` to the full UUID of an existing local thread:
  ```powershell
  $env:UNION_CODEX_CALLER_THREAD_ID = '00000000-0000-0000-0000-000000000000'
  ```
- **Windows Codex Daemon**: Set both variables together:
  ```powershell
  $env:UNION_CODEX_DAEMON_HOME = 'C:\Users\YOUR_USERNAME\.codex'
  $env:UNION_CODEX_DAEMON_EXECUTABLE = 'C:\path\to\codex.exe'
  ```

When both backends are configured, exact queries inspect both and target the current live owner by default. Note that `codex_stop` on Desktop requires the installed build to expose a native user-stop pipe; daemon stop is supported when the daemon is configured and verified.

### 2. Ego Browser

Configure the installed Windows `ego-browser.exe`:

```powershell
$env:UNION_EGO_BROWSER_EXECUTABLE = 'C:\path\to\ego-browser.exe'
```

Union MCP verifies the executable filename (`ego-browser.exe`) and SHA-256 digest before acquiring the installed guide (`browser_use(action="guide")`) and executing scoped TaskSpace JavaScript (`browser_use(action="run")`).

### 3. Desktop / Computer Use (`agent-desktop` and `cua-driver`)

Desktop providers require **exact version-pinned binaries** verified by SHA-256 hash on every startup and identification check:

| Provider | Role | Pinned Version | Required Env Var Pair |
|---|---|---|---|
| `agent-desktop` | Primary (Windows UIA, AX, Vision) | `1.3.1` | `UNION_AGENT_DESKTOP_EXECUTABLE` + `UNION_AGENT_DESKTOP_SHA256` |
| `cua-driver` | Supplemental (SOM, background AX clicks, RangeValue readback, `set_window_frame`) | `0.70.7` | `UNION_CUA_DRIVER_EXECUTABLE` + `UNION_CUA_DRIVER_SHA256` |

Compute the exact SHA-256 digest in PowerShell:

```powershell
(Get-FileHash -LiteralPath 'C:\path\to\agent-desktop.exe' -Algorithm SHA256).Hash.ToLowerInvariant()
(Get-FileHash -LiteralPath 'C:\path\to\cua-driver.exe' -Algorithm SHA256).Hash.ToLowerInvariant()
```

Then configure the pair(s) in your launcher environment:

```powershell
$env:UNION_AGENT_DESKTOP_EXECUTABLE = 'C:\path\to\agent-desktop.exe'
$env:UNION_AGENT_DESKTOP_SHA256 = '<64-char-hex-sha256>'

# Optional supplemental provider
$env:UNION_CUA_DRIVER_EXECUTABLE = 'C:\path\to\cua-driver.exe'
$env:UNION_CUA_DRIVER_SHA256 = '<64-char-hex-sha256>'
```

Notes:
- The executable basename must match `agent-desktop.exe` or `cua-driver.exe` respectively.
- `cua-driver` is spawned with `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`.
- Physical foreground input across local brokers is serialized via an exclusive Windows named pipe (`\\.\pipe\union-mcp-desktop-physical-v1`).

---

## Downstream MCP Servers

No environment variable is required to use the `mcp` tool. Agents import existing client MCP configuration files (JSON or TOML) using `mcp(action="import")`, which performs a **zero-execution preview**:
- Redacts credential-like CLI flags and URL query/user info.
- Flags `!command` dynamic entries and unresolved template placeholders (`${...}`, `{{...}}`) as pending issues instead of executing them.
- Supports `stdio` servers and loopback-only Streamable HTTP servers (`127.0.0.1` / `localhost` / `[::1]`).
- Requires exact `server_id`, `instance_id`, `catalog_revision`, and (for Unity/project-bound servers) verified `project_id` / `project_root` before calling downstream tools.
