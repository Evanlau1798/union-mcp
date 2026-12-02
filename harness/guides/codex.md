# Native Codex Session Management

#### Identity and Inspection

The management targets are the user's existing Codex Desktop and existing daemon sessions, preserving the original thread and owning backend. Use `codex_list`, `codex_status`, and `codex_read` to inspect. The control tools are `codex_send`, `codex_resume`, `codex_stop`, and `codex_watch`.

Locate candidates with `codex_list` first, then call `codex_status` or `codex_read` on the same record to obtain the complete thread ID, title, `cwd`, execution backend, backend instance, and latest turn evidence. List previews and titles flagged `title_redacted` require independent verification before control. Follow the native turn cursor or the same turn's item cursor to continue reading. Message text is bounded and flagged when the broker truncates it or the native text limit is reached. `codex_status` and `codex_read` remain strictly read-only and must never load or wake a session merely to inspect it.

Keep live status, historical snapshots, unloaded state, and unknown state distinct. `notLoaded` is not `idle`; the last message in an old rollout does not represent current owner state. When only history can be read, explicitly label the snapshot source and timestamp instead of presenting it as live status.

`codex_list` defaults to Desktop and uses a bounded offset. Pass `execution_backend: "daemon"` to list the configured existing Windows daemon, then continue with its native cursor. A page filtered by context scope can be empty while the native cursor still advances. When both backends are configured and `execution_backend` is omitted, `codex_status` and `codex_read` check both and select the live owner; competing live owners return a conflict. Explicit read-only queries contact and verify only the requested backend, so an unavailable peer cannot block that observation. They never fall back to another backend, and reported live state belongs to the selected backend rather than proving unique ownership. Instance, thread, scope and history checks still apply. Send, resume, stop and watch retain their existing peer ownership checks even with an explicit backend.

The configured daemon executable must match the process identified by the daemon PID file and creation time. An app update can move the existing daemon to a new versioned executable path; `CODEX_DAEMON_IDENTITY_UNCONFIRMED` then requires verifying the running process and updating the trusted launch configuration. Do not disable identity checks or start a replacement daemon to bypass the error.

Desktop listing requests 50 recent unpinned threads and accepts at most 100 pinned entries. Each call filters and deduplicates that same bounded candidate window before applying offsets, returning at most 100 combined in-scope entries. Follow `next_offset` through known visible entries, including unique pins beyond the first 50; it is null when that bounded list ends. At the boundary `has_more` can remain null, which does not prove older or omitted threads are absent. Larger public limits and offsets never increase the native request above 50. Use a known exact thread ID for read-only status/history outside that listing window; the current listing is not a frozen snapshot across calls.

#### Sending and Resuming

Invoke `codex_send` or `codex_resume` only when the user has requested notifying, messaging, resuming, or equivalent work. Pass the exact `thread_id`, `expected_title`, `execution_backend`, `backend_instance_id`, and `expected_baseline_turn_id` from current observations, the intended message, and a stable `operation_id`. Pass a null baseline only if the thread has no turn. If the title, backend, or baseline changes, re-verify the original target.

This version preserves the removal of automatic compaction: context size, idle duration, and whether the last turn was a Compact never trigger automatic compaction and never require asking about Compact before sending. The standalone host does not add a model loop or an automatic compaction workflow.

Active sessions follow existing native send semantics; idle sessions follow the verified delivery flow. Unloaded targets are loaded in the background only within an authorized `send` or `resume` path through the existing daemon for the original thread, verifying configuration and baseline before delivery. Never launch a replacement app-server, create a substitute thread, seize an existing writer, or switch the user's foreground window.

#### Deduplication and Completion Evidence

Reuse the same `operation_id` throughout a single operation. Duplicate calls retrieve the original receipt and return `message_content_verified: false`. An unknown outcome remains attached to its original operation and backend. Use `job(action="status", operation_id=...)` to recover its receipt.

`accepted` means only that the entry point or backend accepted the request. Correlate the new turn using the returned native turn ID, backend instance, and target first, then track it to its native terminal state. When only newer-than-baseline evidence is available, mark correlation as limited and never automatically count a turn started later by another client as completion of this operation.

Evaluate native turn completion separately from user-goal completion. Read back the turn's result or actual produced artifacts when needed. A query failure must never overwrite a known terminal state for the original operation; if no result is available, keep `unknown` rather than rewriting it to `failed` or `succeeded` just to close out.

#### Stopping and Lifecycle

`codex_stop` applies only to a verified target with user authorization. On Desktop it requires the running installation's native user-stop pipe. The daemon route uses the original daemon and checks Desktop ownership before control. `codex_watch` attaches to an exact `native_turn_id`; use the returned job ID with `job` for status, events, and observation cancellation. Canceling a watch or closing its context leaves the native Codex turn running. Leave account, authentication, and ownership conflicts to the original backend.

After an MCP or local tool service restart, open a new context first and query existing receipts using the original `operation_id`; unsent in-memory messages are never automatically replayed. Only a new user request creates a new delivery intent. Use bounded waits or events for long-running tracking, and report the last observation and still-running status when a turn ends.
