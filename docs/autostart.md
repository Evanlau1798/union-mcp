# Windows Logon Autostart

Union MCP includes two native Windows PowerShell scripts under [scripts/](../scripts/) to launch your HTTP broker, Cloudflare Tunnel, and OpenAI Secure MCP Tunnel automatically when you sign in to Windows—without storing your Windows password and without spawning duplicate processes.

> [!NOTE]
> **Design boundary**: This mechanism is a **current-user logon task** (`LogonType Interactive`, `RunLevel Limited`). It is intentionally **not** a pre-logon `SYSTEM` service (so Desktop/Browser automation and Windows DPAPI credentials remain bound to your interactive desktop session) and **not** a continuous background restart watchdog.

---

## How Duplicate-Safe Startup Works

`scripts/start-services.ps1` enforces strict process and filesystem guards on every run:

- **Cross-session user mutex**: Acquires `Global\UnionMcp.Autostart.<UserSID>`. If another startup invocation is already running, it exits cleanly with `{"status":"already_starting"}`.
- **Exact process identity (no stale PID files)**: Inspects live `Win32_Process` entries by matching exact `ExecutablePath`, a contiguous slice of `identity_arguments`, and the current user's Windows SID.
  - Matching already-running services are left untouched (`"status": "already_running"`).
  - Only missing services are started (`"status": "started"`).
  - Duplicate matching processes or wrong-owner processes abort with an error rather than killing processes blindly.
- **Process-tree port verification**: When `ready_port` is configured, startup refuses to launch if another process already holds that port, then waits up to 20 seconds after launch and verifies the listening socket belongs to the newly spawned process tree.
- **Protected log paths**: Rejects log paths that overlap the config file, executables, path-like arguments, DPAPI token files, another service's log, NTFS alternate data streams, or any symlink/junction reparse point.
- **Scoped DPAPI decryption**: When `dpapi_token_file` is set, the token is decrypted into the child process's `TUNNEL_TOKEN` environment variable only for the `Start-Process` call and immediately cleared from the parent PowerShell process afterward.

---

## Step 1: Store the Cloudflare Tunnel Token with Windows DPAPI

If you run `cloudflared` for Gemini Web access, encrypt your Cloudflare Tunnel token under your current Windows user account using Windows DPAPI (run in an interactive PowerShell session as the same user who will run the task):

```powershell
New-Item -ItemType Directory -Force -Path 'C:\path\to\union-mcp\.artifacts\logs' | Out-Null

$secureToken = Read-Host -AsSecureString 'Paste your Cloudflare Tunnel token'
$encrypted = ConvertFrom-SecureString -SecureString $secureToken
[IO.File]::WriteAllText('C:\path\to\union-mcp\.artifacts\cloudflare-tunnel.dpapi', $encrypted)
```

> [!WARNING]
> DPAPI files created with `ConvertFrom-SecureString` can only be decrypted by the **same Windows user account on the same machine**. Do not copy `.dpapi` files between machines or commit them to Git.

---

## Step 2: Create `union-autostart.json`

Copy [examples/union-autostart.example.json](../examples/union-autostart.example.json) to `.artifacts\union-autostart.json`, update all paths to your machine's native absolute paths, and keep only the services you actually use.

### Configuration Schema

Each entry in the `"services"` array supports:

| Field | Required | Rules |
|---|---|---|
| `name` | Yes | Unique identifier matching `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$` |
| `executable` | Yes | Existing native absolute path to the binary |
| `arguments` | Yes | Non-empty array of argument strings |
| `identity_arguments` | Yes | Non-empty contiguous subsequence of `arguments` that uniquely identifies this service (cannot overlap another service sharing the same `executable`) |
| `working_directory` | Yes | Existing native absolute path |
| `stdout` | Yes | Native absolute path (parent directory must already exist; no reparse points or overlap) |
| `stderr` | Yes | Native absolute path (parent directory must already exist; no reparse points or overlap) |
| `ready_port` | No | Integer `1`-`65535`; verifies listener startup inside this service's process tree |
| `dpapi_token_file` | No | Existing native absolute path to a DPAPI-encrypted string injected as `TUNNEL_TOKEN` |

Ensure the log parent directory (for example `C:\path\to\union-mcp\.artifacts\logs`) exists before running either script.

---

## Step 3: Register the Windows Scheduled Task

Run `scripts/install-autostart.ps1` from PowerShell using your normal Windows account:

```powershell
& 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' `
  -NoProfile `
  -File 'C:\path\to\union-mcp\scripts\install-autostart.ps1' `
  -ConfigPath 'C:\path\to\union-mcp\.artifacts\union-autostart.json'
```

Optional `-TaskName`: Defaults to `Union MCP`. Custom task names must match `^Union MCP(?: [A-Za-z0-9-]+)?$`.

Expected JSON output:

```json
{"task_name":"Union MCP","logon_user":"S-1-5-21-...","duplicate_policy":"IgnoreNew","config":"C:\\path\\to\\union-mcp\\.artifacts\\union-autostart.json"}
```

Safety behavior:
- Re-running with identical settings succeeds idempotently.
- If an existing task with the same name has different actions, triggers, principal, or settings, the script refuses to overwrite it.

---

## Step 4: Start or Recover Missing Services Manually

To start services immediately without signing out—or to start only a component that stopped—invoke `scripts/start-services.ps1` directly:

```powershell
& 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' `
  -NoProfile `
  -File 'C:\path\to\union-mcp\scripts\start-services.ps1' `
  -ConfigPath 'C:\path\to\union-mcp\.artifacts\union-autostart.json'
```

Expected JSON output:

```json
{"services":[{"name":"union-http","status":"already_running","process_id":12345},{"name":"cloudflare-tunnel","status":"started","process_id":23456}]}
```

> [!TIP]
> `start-services.ps1` starts missing components; it does **not** force-restart already running ones. After rebuilding `dist\server.js` or editing `union-http.json`, stop the old `union-http` process first, then run `start-services.ps1` so it launches the updated binary cleanly.

---

## Inspecting or Removing the Scheduled Task

Check task registration:

```powershell
Get-ScheduledTask -TaskName 'Union MCP' | Format-List TaskName, State, Description
```

Remove the scheduled task (this does not delete your `.artifacts\` configs or logs):

```powershell
Unregister-ScheduledTask -TaskName 'Union MCP' -Confirm:$false
```
