# Troubleshooting and Error Reference

This guide covers common startup failures, document-gate rejections, remote web connector problems, provider errors, and Windows autostart issues.

---

## 1. Startup and Configuration Issues

| Symptom / Error | Likely Cause | Resolution |
|---|---|---|
| Startup exits immediately with `union-mcp: startup failed; check the local configuration and state.` | Invalid `UNION_MCP_HTTP_CONFIG` JSON, non-absolute path, invalid `UNION_MCP_SKILL_SOURCES`, or half-configured paired provider env vars. | Validate JSON syntax and verify every path is a native absolute path. Remember that paired env vars (`UNION_CODEX_DAEMON_*`, `UNION_AGENT_DESKTOP_*`, `UNION_CUA_DRIVER_*`) must both be set and non-empty, or both omitted. HTTP config errors fail fast without falling back to `stdio`. |
| `node:sqlite` module error or unexpected flag error | Node.js version is below `22.13.0` (for example Node 20.x or early 22.x). | Upgrade to Node `^22.13.0` or `>=23.4.0` and point your MCP client / launcher script to that exact `node.exe`. |
| `ExperimentalWarning: SQLite is an experimental feature` on `stderr` | Normal Node 22.x notice for built-in `node:sqlite`. | Safe to ignore. `stderr` does not interfere with `stdout` JSON-RPC protocol frames. |
| `STATE_CONFLICT` or lock errors on startup | Another host instance is actively writing to the same `state_directory`, or a malformed legacy `.lock` file exists. | Give each host (`stdio` vs. `http`) its own dedicated state directory. Stop the old host before upgrading or restarting. |

---

## 2. Document-First Gate and Context Errors

| Error Code | Meaning | Resolution |
|---|---|---|
| `READ_REQUIRED` | One or more required documents (`core`, project `AGENTS.md`, capability guide, or dynamic provider/server guide) have not been read to EOF in this context. | Call `read(context_id, source={kind:"document", doc_id})` for every document listed in the error details and follow `next_cursor` to `eof: true`. |
| `DOCUMENT_STALE` | A required document's SHA-256 content hash changed after it was loaded or partially read. | Call `context(action="refresh", context_id=...)` and re-read the invalidated document(s) from the beginning to EOF. Do not mix pages from old and new revisions. |
| `SCOPE_CHANGED` | Target file or directory falls outside the context's declared `cwd`/`targets` or introduces deeper project `AGENTS.md` rules. | Call `context(action="refresh", context_id=..., targets=[...])` to include the target and read any newly required project rules. |
| `CONTEXT_EXPIRED` / `CONTEXT_CLOSED` | The context exceeded its 15-minute idle TTL, was closed via `task_close`, or the host restarted. | Call `context(action="open", ...)` to establish a new context and complete required document reads. For previously dispatched side effects, inspect receipts via `job(action="status", operation_id=...)` using the original `operation_id` without replaying. |
| `INVALID_CURSOR` | Cursor token belongs to a different context/owner, expired, or was combined improperly with `offset`/`limit`. | Remove `offset`/`limit` when passing `cursor` on file reads, or start a fresh read if the snapshot expired. |
| `INVALID_PATH` | Relative path without valid `cwd`, Windows drive-relative path (`C:foo`), root-relative path (`\foo`), device namespace (`\\?\`), or guessed Linux path on Windows. | Pass a native fully qualified Windows path (`C:\...` or `\\server\share\...`) or a path relative to the declared `cwd`. |

---

## 3. Files, Processes, and Durable Operations

| Error Code / Symptom | Likely Cause | Resolution |
|---|---|---|
| `OPERATION_CONFLICT` | Same `operation_id` was reused with a different tool or modified arguments. | Keep the exact same `operation_id` only when retrying/querying the identical request. Use a new `operation_id` for a genuinely new or modified operation. |
| `EDIT_CONFLICT` / `FILE_CHANGED` | Target file changed since your last read (`expected_sha256` mismatch) or `old_string` did not match uniquely. | Re-read the file to get its current content and `sha256`, then retry with a new `operation_id` and updated `expected_sha256`. |
| `STALE_PROCESS_IDENTITY` | `job(action="input")` referenced an outdated `process_generation` or `backend_instance`. | Call `job(action="status", job_id=...)` to verify whether the original interactive process is still running and obtain current identifiers. |
| `OUTPUT_EXPIRED` | Job output spool aged past the 1-hour retention window. | Output spools are bounded and temporary; inspect long-running outputs promptly via `job(action="read")`. |
| `EXECUTABLE_NOT_FOUND` | Requested `executable` or `shell_id` does not exist on the host. | Check `host_environment.shells` returned by `context(action="open")` and supply an exact installed executable path. Union MCP never auto-installs missing CLIs or modifies `PATH`. |

---

## 4. Remote Web Clients (ChatGPT and Gemini)

| Symptom | Likely Cause | Resolution |
|---|---|---|
| ChatGPT does not show your private Tunnel | Wrong account, mismatched ChatGPT workspace association, or missing **Tunnels Read + Use** permission on OpenAI Platform. | Verify org/project -> workspace association in [Platform Tunnels](https://platform.openai.com/settings/organization/tunnels). An API key in a project does not substitute for workspace association. |
| Gemini says the server rejected Google's redirect URL | The current custom app's exact redirect URI may be missing from the Access application that protects this MCP hostname. Gemini may also request dedicated OAuth client credentials after the exact URI is allowed. | In Gemini, open **Additional settings** and copy the redirect URI. In Union's Gemini setup, paste it to check or add it. Return to Gemini and select **Continue**. If rejected again, verify Managed OAuth and dynamic client registration are enabled, then select **Gemini still rejects? Create dedicated client** in the wizard. Copy the two values to the matching Gemini fields, complete sign-in and verify. If registration is uncertain, check Cloudflare before creating another client. Keep the existing sign-in policy and avoid wildcards. |
| Gemini says it cannot use tools after sign-in | The conversation mode or app selection may prevent tool calls. | Start a new chat in Auto mode, enter `@`, and select the connected app before sending the wizard's verification message. |
| Gemini cannot find your custom app | App not linked, or app name typed as plain text instead of selected from `@` autocomplete. | Search your app under [Connectors](https://gemini.google.com/customize/connectors). In chat, type `@`, wait for the menu, and click the app explicitly. |
| Model claims "no tools available" or "0 tool calls remaining" | App not bound to the current message, or per-turn tool quota reached. | Re-select the app from the `@` menu and run a short `context(action="open")` probe. Do not treat a model's guess as proof that the local server is down. |
| Newly added tool parameters or schemas are missing | Web client cached the previous tool catalog. | In ChatGPT: **Settings -> Plugins / Apps -> Union MCP -> Refresh tools**, then reload the chat. In Gemini: use **Sync schema** under [Developer Mode](https://gemini.google.com/devmode) if available on your account. |
| HTTP `401` / `403` from Gemini or Cloudflare | OAuth session expired, wrong account signed in, mismatched `audience` (AUD) / `issuer` / `allowed_email`, or `Host` / `Origin` mismatch. | Re-authenticate via Cloudflare Access and verify every field in `.artifacts\union-http.json` against your Cloudflare Access application. Never disable OAuth to troubleshoot. |
| HTTP `405 Method Not Allowed` when opening `/mcp` in a browser | Browser sent `GET /mcp`, whereas Union MCP accepts only `POST /mcp`. | Expected behavior. Verify connectivity via an MCP client or JSON-RPC `POST`, not browser `GET`. |
| Screenshot dimensions returned, but model cannot see the image | A retained PNG or a visible viewer does not confirm model vision. | In ChatGPT Web, inspect `result.content_items` for native image blocks even if `result.content` contains only text. Pass each image block to the host's image renderer. For queued captures wait on the original `job(action="status",job_id=...,wait_ms=15000)`. Request just the PNG with `job(action="image",job_id=...,index=0)` before server restart or eviction. If the action is missing, refresh the connector’s tool list. Never repeat a click or infer pixels from metadata. |
| Second conversation appears blocked | Two chats sharing physical foreground mouse/keyboard input, or a single-lane provider waiting. | Give each conversation its own `context_id` and keep read-only/background work independent. Physical foreground desktop input is intentionally serialized across the Windows machine. |

---

## 5. Optional Providers (Desktop, Browser, Codex, Antigravity)

| Error Code / Symptom | Likely Cause | Resolution |
|---|---|---|
| `DESKTOP_IDENTITY_UNCONFIRMED` | Binary name is not `agent-desktop.exe` / `cua-driver.exe`, SHA-256 mismatch, or binary version does not match pinned `1.3.1` / `0.70.7`. | Recompute SHA-256 with `Get-FileHash -Algorithm SHA256` and confirm exact pinned provider versions. |
| `DESKTOP_OBSERVATION_STALE` / `DESKTOP_WINDOW_CHANGED` | Target window moved, resized, or changed since the referenced `observation_id`, or `capture` and input were sent in parallel. | Wait for `capture` to return its `observation_id` sequentially before sending input; re-capture after geometry/state changes. |
| `DESKTOP_FOREGROUND_REQUIRED` | Requested gesture (such as background pixel drag or `focus_app`) is unsupported in background mode. | Re-capture and explicitly pass `delivery: "foreground"` only with user authorization. Union MCP never silently steals focus. |
| `DESKTOP_OUTCOME_UNKNOWN` / `unknown` delivery | Provider could not confirm native delivery. | Keep the original `operation_id` and verify state with a fresh read-only `capture`. Never resend the same action under a new `operation_id`. |
| `EGO_GUIDE_REQUIRED` / `EGO_IDENTITY_UNCONFIRMED` | Installed Ego guide not yet read to EOF, or `UNION_EGO_BROWSER_EXECUTABLE` does not point to a valid `ego-browser.exe`. | After reading the core, project rules, `guide:browser` and `guide:native-exec`, call `browser_use(action="guide", inline=true)`. Read the full guide, fetching pending IDs with `read`. Verify the executable path if acquisition fails. |
| `CODEX_BASELINE_CHANGED` / `CODEX_TITLE_MISMATCH` / `CODEX_BACKEND_OWNER_CONFLICT` | Target Codex thread advanced, renamed, or both Desktop and daemon reported live ownership. | Re-run `codex_status` / `codex_read` to inspect current exact state and obtain fresh target fields before authorizing a new `operation_id`. |
| `HISTORY_FORMAT_ERROR` on Antigravity tools | Symlink/junction present in `.gemini` path or SQLite sidecar files (`-wal`/`-shm`), or unsupported database format. | Ensure the Antigravity directory and its SQLite files are real regular files without symlinks or junctions. |

---

## 6. Windows Logon Autostart Issues

| Error Message from `scripts/` | Cause | Resolution |
|---|---|---|
| `Refusing to overwrite an unrelated or differently configured task.` | An existing Scheduled Task named `Union MCP` has different action, trigger, principal, or settings. | Inspect with `Get-ScheduledTask -TaskName 'Union MCP'`, remove the old task with `Unregister-ScheduledTask` if intended, and re-run `install-autostart.ps1`. |
| `Multiple processes already match service <name>.` | Duplicate copies of a service are already running. | Inspect matching processes (`Get-CimInstance Win32_Process`), stop the unintended duplicate(s), and re-run `start-services.ps1`. |
| `Port is already occupied for service <name>.` | Another process is listening on `ready_port`. | Inspect the listener with `Get-NetTCPConnection -LocalPort <port> -State Listen` and either stop the conflicting process or assign a free port in both `union-http.json` and `union-autostart.json`. |
| `Log path overlaps a protected input or another log.` / `Reparse points are not allowed in log paths.` | Two services share a log file, a log overlaps a config/executable, or a parent directory is a symlink/junction. | Point each service's `stdout` and `stderr` to unique plain file paths inside a real non-reparse directory (for example `.artifacts\logs\`). |
| DPAPI decryption fails when starting `cloudflare-tunnel` | The `.dpapi` file was encrypted under a different Windows user or on a different machine. | Regenerate the `.dpapi` file interactively while signed in as the target Windows user on the same machine (see [autostart.md](autostart.md#step-1-store-the-cloudflare-tunnel-token-with-windows-dpapi)). |

## Dashboard LAN access

| Symptom | Check |
| --- | --- |
| No adapter appears | On the PC, confirm the connected adapter has a private IPv4 address and a Windows Private profile. Only mark networks you actually trust as Private. Use the retry button. |
| Phone times out | Use the current HTTPS URL from Settings. Check that the phone is on the same subnet and that guest Wi-Fi, client isolation or a VPN is not blocking peer traffic. If needed, follow the [scoped firewall procedure](dashboard.md#if-windows-firewall-blocks-the-connection). |
| Certificate warning | Compare the SHA-256 fingerprint with the PC before entering a password. If verification is unavailable or fails, stop and use the local dashboard. |
| Session stopped | Check the switch on the PC. The selected timer, a dashboard restart or a network change can end LAN access. **永不** also resumes after a dashboard update on the same private network if the previous version supports handoff. Re-enable locally and verify the new certificate before signing in again. |
| Unable to enable HTTPS | Check that the selected IP and port are free and that Windows PowerShell can access the networking cmdlets and .NET certificate APIs. The dashboard keeps its loopback listener. |
