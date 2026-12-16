# Tools Reference and Architecture

This document details Union MCP's execution architecture, document-first reading gate, fixed 29-tool interface, durable state layer, HTTP security model, and capacity limits.

---

## 1. Document-First Execution Flow

Union MCP separates rule discovery and delivery from protected execution. Agents cannot bypass required documents by summarizing them, guessing cursors, or reading files directly through `read(source={kind:"file"})`.

```mermaid
sequenceDiagram
    participant Agent as MCP Client / Agent
    participant Host as Union MCP Host
    participant Docs as Harness & Project Rules
    participant Store as Durable Store (SQLite Lock)

    Agent->>Host: context(action="open", task, cwd, targets?, for_tools?, include_guides?)
    Host->>Docs: Load harness/manifest.json + ancestor AGENTS(.override).md (SHA-256)
    Host-->>Agent: context_id, host_environment, required_documents, inline_documents?

    loop Until every required document reaches EOF
        Agent->>Host: read(context_id, source={kind:"document", doc_id}, cursor?)
        Host->>Docs: Verify content SHA-256 unchanged
        Host-->>Agent: UTF-8 page + next_cursor / eof
    end

    Agent->>Host: Protected tool (read file / write / run / mcp / browser_use / computer_use / ...)
    Host->>Docs: Re-verify rules & scope freshness at admission and start
    Host->>Store: Reserve stable operation_id (for side-effecting tools)
    Host-->>Agent: Structured receipt (+ optional content/image blocks)

    Agent->>Host: task_close(context_id, owned_jobs="retain" | "cancel")
    Host-->>Agent: closed: true + owned job dispositions
```

### Fewer round trips

See the [tool round-trip review](tool-round-trips.md) for examples, measured startup counts and checks to retain.

For a browser task, request the full initial reading in two calls. Keep both responses in the agent's context.

1. Call `context(action="open", task=..., cwd=..., include_guides=["guide:browser"])`. Read the complete `inline_documents` in order. The bundle includes the core, applicable project rules, browser guide and native execution guide.
2. After reading those prerequisites, call `browser_use(action="guide", context_id=..., inline=true)`. Read the installed Ego guide in the response. Use its `provider_instance_id` for the first run.

Each response includes only whole documents up to a combined 40 KiB of UTF-8 body data by default. Each entry carries the same text, SHA-256 revision, byte range, snapshot and EOF fields as a document read. For either call, fetch every ID in `pending_document_ids` with `read` to EOF before continuing. If the client clips a response, request the affected document again from byte zero with a smaller `max_bytes`. Never infer the omitted text from a completion flag.

For any task, specify exact names with `for_tools` to bundle the static guides for those tools. You can also use `include_guides=[]` for just the required documents, or list the relevant static guide IDs. Omitting both fields retains the metadata-only opening. The installed guide is still acquired separately against the verified executable. No provider runs as part of opening a context.

### Standard Operational Sequence

1. **Open context**: Call `context(action="open", task, cwd, targets?)`. The host resolves canonical native paths, discovers `AGENTS.override.md` (taking precedence over `AGENTS.md` at the same directory level) along the ancestor chain of `cwd` and `targets` (including resolved symlink/junction targets), and returns `context_id`, `host_environment`, and `required_documents`.
2. **Read required documents to EOF**: For each required document not already received in full, call `read` with `source: { kind: "document", doc_id }` and follow top-level `next_cursor` until `eof: true`.
3. **Read domain guides on demand**: Domain tools require their respective guides (such as `guide:native-exec`, `guide:mcp`, `guide:codex`, `guide:browser`, `guide:desktop`, `guide:antigravity`, `guide:skills`, `guide:output`). Installed provider guides (`browser_use(action="guide")`, `computer_use(action="guide")`) and downstream MCP server instructions are dynamically registered as manifest documents and can be retrieved through the same `read` flow.
4. **Execute protected tools**: Use the same `context_id`. If any rule file changes on disk (detected by SHA-256, not just size/mtime) or a target falls outside declared scope, the host rejects the call before invoking the protected handler and instructs a targeted `context(action="refresh")` and re-read.
5. **Close context**: Call `task_close(context_id, owned_jobs)` when finished to release in-memory snapshots and context-owned Desktop provider connections. Expired contexts are also swept automatically on subsequent calls without terminating user apps or other contexts.

---

## 2. Work Preview Tool Reference

The Work preview exposes 29 tools (10 read-only, 19 write/action). The published v1.2.1 release exposes the original 22.

### Work preview

Only point trusted agents at your local preview. Configure a private absolute `UNION_MCP_WORK_DB` path shared by the dashboard and participating MCP processes. Each agent needs its own pairing token. In `context.open`, set `mode` to `work`, provide `work_token` privately and optionally select `work_task_id`. See the [Work harness](../harness/guides/work.md).

| Tool | Purpose |
| --- | --- |
| `read_chat` | Read the latest permitted messages by room ID, session ID or `union://session/<UUID>`. Page backward with `cursor` or check changes with `since`. |
| `work` | Read a snapshot or text/PDF attachment, assign or delegate a task and publish progress or results. |
| `inbox` | Wait for deliveries, mark messages read and acknowledge instructions. |
| `message` | Open a direct conversation, send to a room or retrieve an inline image or image attachment. |
| `agent` | Edit your profile, pair an assigned child or report wake configuration. |
| `steer` | Request a change or stop, or withdraw a pending instruction. |
| `codex_start` | Start or resume a local Codex thread in an authorized working directory. |

The workspace owner can inspect all conversations. Group members share the group's work history. These identities do not isolate untrusted users with the same Windows filesystem access. See [Work mode and sharing](dashboard.md#work-mode) for live access and [event subscriptions](dashboard.md#work-event-subscriptions) for optional client wake. Event methods are separate from the 29 tools.

### Context, Reading, and Discovery

| Tool | Read-Only | Actions / Key Inputs | Behavior |
|---|---|---|---|
| `context` | No | `open` (`task`, `cwd`, `targets?`, `for_tools?`, `include_guides?`), `status` (`context_id`), `refresh` (`context_id`, `cwd?`, `targets?`) | Manages task scope, rule discovery, and freshness. Does not launch external providers or version probes. |
| `read` | Yes | `source: { kind: "document", doc_id }` (+ `cursor?`, `max_bytes?`) OR `source: { kind: "file", path }` (+ `max_bytes?`, `offset`/`limit` OR `cursor`) OR `source: { kind: "files", paths }` for up to 8 first pages | Strict one-of union. File cursors cannot be combined with `offset`/`limit`. File reads use immutable UTF-8 snapshots preserving BOM and never advance document coverage. `eof` marks range end; `file_eof` marks end of file; `sha256` always hashes the full snapshot. |
| `discover` | Yes | `kind`: `tools`, `schema`, `skills`, `servers` (+ `query?`, `id?`, `ids?` for tools/schema, `refresh?`) | Returns local metadata, schemas, skill catalogs, or imported MCP previews without launching providers. Does not mutate the fixed public tool list. |
| `task_close` | No | `context_id`, `owned_jobs`: `retain` (default) \| `cancel` | Idempotently releases snapshots and context-owned desktop providers. Never deletes user files. With `owned_jobs: "cancel"`, requests cancellation on owned jobs and reports per-job dispositions. |

### Native Files and Process Execution

| Tool | Read-Only | Key Inputs | Behavior |
|---|---|---|---|
| `search` | Yes | `context_id`, `path?`, `mode` (`files` \| `content`), `pattern`, `is_regex`, `max_results` | Searches native filenames or UTF-8 contents within declared scope. |
| `write` | No | `context_id`, `operation_id`, `path`, `content`, `expected_sha256?`, `create_only`, `mkdir_parents` | Atomically writes UTF-8 files with durable `operation_id` deduplication and optional optimistic concurrency via `expected_sha256`. |
| `edit` | No | `context_id`, `operation_id`, `path`, `old_string`, `new_string`, `replace_all`, `expected_sha256?` | Exact UTF-8 text replacement with `operation_id` deduplication and optional `expected_sha256` conflict protection. |
| `run` | No | `context_id`, `operation_id`, `cwd?`, `execution` (`program` with `executable`/`args`/`show_window?` OR `command` with `shell_id`/`command`), `env_overrides?`, `lifetime` (`oneshot` \| `interactive` \| `service`), `stdin?`, `tty`, `yield_time_ms`, `execution_deadline_ms?` | Executes exact native programs or discovered shells (`powershell-7`, `windows-powershell`, or POSIX `native-sh`). Never guesses Linux path mappings, alters `PATH`, or injects `ExecutionPolicy Bypass`. |
| `job` | No | `status` (`job_id?` / `operation_id?`, `wait_ms`), `read` (`job_id`, `stream`: `combined`/`stdout`/`stderr`, `cursor?`, `wait_ms?`, `max_bytes?`), `cancel` (`job_id`), `input` (`context_id`, `operation_id`, `job_id`, `process_generation`, `backend_instance`, `text`, `close_stdin`) | Inspects durable receipts, reads immutable output spools with non-destructive cursors, cancels owned process trees, or sends gated `stdin` input to interactive jobs. |

### Downstream MCP Integration

| Tool | Read-Only | Actions | Behavior |
|---|---|---|---|
| `mcp` | No | `import`, `connect`, `refresh`, `call`, `read_resource`, `get_prompt`, `close` | `import` previews JSON/TOML configs with zero execution and redacts credentials. `connect` accepts `inline: true` for server instructions and supports stdio and loopback Streamable HTTP with `legacy`, `pin_2026_07_28`, or `auto` protocol modes. Calls require exact `server_id`, `instance_id`, `catalog_revision`, and project binding (for Unity/project-bound servers). |

### Codex Session Management (Optional)

| Tool | Read-Only | Behavior |
|---|---|---|
| `codex_list` | Yes | Lists bounded Codex Desktop (offset) or Windows daemon (native cursor) thread candidates. |
| `codex_status` | Yes | Reads exact thread ID, title, backend, instance, and latest turn without waking the session. |
| `codex_read` | Yes | Reads bounded public messages and subagent IDs via native turn and item cursors. |
| `codex_send` | No | Sends a user-authorized message to an exact verified thread (`thread_id`, `expected_title`, `execution_backend`, `backend_instance_id`, `expected_baseline_turn_id`, `operation_id`). Never triggers auto-compaction. |
| `codex_resume` | No | Resumes an exact verified thread with a stable `operation_id`. |
| `codex_stop` | No | Requests native user-stop for a verified target (daemon supported; Desktop requires native user-stop pipe). |
| `codex_watch` | No | Starts an owned observation job on an exact `native_turn_id`; canceling the watch stops observing without stopping the Codex turn. |

### Browser and Desktop Automation (Optional)

| Tool | Read-Only | Actions | Behavior |
|---|---|---|---|
| `browser_use` | No | `guide`, `run` | Acquires the installed Ego Browser usage guide (`ego-browser.exe skill`), then executes SES-locked JavaScript (`lockdown()`) against an explicit new or existing Ego TaskSpace (`continue`, `claim`, `resume`) with `provider_instance_id` and `operation_id`. |
| `computer_use` | No | `guide`, `list_apps`, `list_windows`, `wait`, `capture` (`som` / `vision` / `ax`, `detail`: `compact` \| `full`), `click`, `double_click`, `right_click`, `middle_click`, `drag`, `scroll`, `type`, `set_value`, `key`, `focus_app`, `set_window_frame` | Use `inline: true` on `guide` for installed text. Operates pinned `agent-desktop` (`1.3.1`) and optional supplemental `cua-driver` (`0.70.7`). Background and foreground delivery are explicit; unsupported background pixel gestures are refused rather than silently escalating to foreground. Foreground input is serialized via named pipe across brokers. |

### Antigravity History (Read-Only)

| Tool | Read-Only | Behavior |
|---|---|---|
| `antigravity_list` | Yes | Searches and pages persisted local SQLite conversation summaries for `source`: `app`, `ide`, or `cli`. |
| `antigravity_status` | Yes | Reads persisted metadata for an exact UUID `conversation_id` and `source`. Always reports `is_live: false` and `state: "unknown"`. |
| `antigravity_read` | Yes | Reads bounded persisted public user/assistant text using `before_step` and `text_offset` / `text_cursor` for long messages. Excludes thinking, config, and raw tool blobs. |

---

## 3. HTTP Transport, Auth, and Principal Isolation

When `UNION_MCP_HTTP_CONFIG` is set, `src/http-server.ts` starts a hardened loopback HTTP transport sharing the exact same 29 tools, schemas, and reading gates as `stdio`:

- **Network binding**: Listens strictly on `127.0.0.1:<port>`.
- **Endpoint**: Accepts only `POST /mcp` (other paths return `404`; other HTTP methods return `405 Allow: POST`).
- **Payload cap**: Maximum `8 MiB` per request body (`413` if exceeded); `requestTimeout: 30s`, `headersTimeout: 10s`.
- **Header & JWT verification**:
  - `Host` must match `new URL(public_url).host` or `127.0.0.1:<port>`.
  - If `Origin` is present, it must equal `public_url`.
  - `Cf-Access-Jwt-Assertion` is verified locally using RSA-SHA256 (`RS256`) against JWKS fetched from `<issuer>/cdn-cgi/access/certs` (cached for 60 seconds), validating `iss`, `aud`, `exp`, `nbf`, and `email` (`allowed_email`).
- **Response framing**: Stateless Streamable HTTP. Standard calls return JSON; requests carrying `_meta.progressToken` stream SSE progress notifications and the final result on that single `POST` response (no cross-request SSE subscriptions).
- **Principal identity**: HTTP principal is derived as `cloudflare:<sha256([issuer, audience, allowed_email.toLowerCase()])>`, isolated from the `local-stdio` principal. Changing `issuer`, `audience`, or `allowed_email` produces a new principal that does not inherit prior receipt ownership.

---

## 4. Durable Receipts, SQLite Lock, and Image UI Resource

### Durable State & Inter-Process Lock

- Receipts are stored as JSON in `<state_directory>/state.json`, coordinated by `<state_directory>/state.json.lock.sqlite` using Node's built-in `node:sqlite`.
- If the host terminates abnormally, the OS releases the SQLite lock without deleting saved receipts.
- Before upgrading Union MCP, stop any running host sharing the same `state_directory`. Legacy `.lock` files are cleaned up automatically only when the recorded PID is confirmed dead; live, unverifiable, or malformed lock files are rejected safely.
- **After a host restart**: All in-memory `context_id` handles and file/document cursors expire and must be recreated with a new `context(action="open")`. Durable operation receipts and spooled outputs remain inspectable using the original `operation_id` or `job_id`. Never replay an `unknown` operation with a new `operation_id`.

### Mixed Content and Image Viewer Resource

For tools that can return images (`browser_use`, `computer_use`, `mcp`, `job`):
- Tool responses include a JSON receipt as the first text content block followed by the provider's original text/image blocks, plus `structuredContent`.
- Union MCP registers an MCP App UI resource at `ui://union-mcp/images-v2.html` (`text/html;profile=mcp-app`) with a strict CSP (`connectDomains: []`, `resourceDomains: ["data:"]`) so compatible hosts can render inline base64 images without allowing any external network connections.

---

## 5. Built-In Capacity Limits

Defaults defined in `src/host-state.ts`, `src/http-server.ts`, and `src/contracts.ts`:

| Limit | Default Value | Scope |
|---|---|---|
| Document page or inline bundle | `40 KiB` | UTF-8 body bytes. For a smaller document page, pass `max_bytes` from 4 to 40960. |
| Single file or job output page | `4 KiB` (`4096` bytes) | `max_bytes` accepts 4 to 40960. Batch file reads share 40 KiB by default. |
| Retained in-memory document + file snapshots | `16 MiB` | Combined across all active contexts (content buffer cap, not total Node heap) |
| Active contexts per host | `64` | Per host instance |
| Context idle TTL & file snapshot TTL | `15 minutes` | Sliding for active contexts; fixed for file snapshots |
| Max concurrent `run` executions | `4` | Per host instance |
| Output spool cap | `16 MiB` | Per job stream |
| Durable receipt & spool retention | `1 hour` | Retained on disk under `state_directory` |
| HTTP POST body cap | `8 MiB` | Per HTTP request |
| File encoding (`read`/`write`/`edit`) | Valid UTF-8 only | Preserves BOM; rejects invalid UTF-8 |
