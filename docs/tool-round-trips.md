# Fewer calls with the 29 Union MCP tools in the Work preview

Start with the tools you expect to use. The host picks their static guides, includes applicable rules first and sends each document once per bundle. This does not dispatch any of the selected tools. The examples below use JSON arguments. Replace paths and IDs with values from the current session.

## Browser startup

1. Call `context` with `{"action":"open","cwd":"C:/work","task":"Check a public page","for_tools":["browser_use"]}`.
2. Read the complete inline documents in order, then call `browser_use` with `{"action":"guide","context_id":"…","inline":true}`. Read the installed guide and keep the returned provider identity for the first run.

At **each** step, follow any `pending_document_ids` with `read` through EOF before proceeding. The default bundle limit is 40 KiB of document text, excluding the JSON envelope. If a client clips a body, reread that document from byte zero with a smaller `max_bytes`. The transport cannot tell whether a model saw every byte. A changed rule, provider, project or server revision can require fresh reading.

With Ego Browser 2.2.1, a local Windows stdio SDK check compared each body against the harness files and installed guide. Counts include opening the task and acquiring the installed guide. They exclude executing browser code, finishing the TaskSpace and closing the context.

| Path without additional project rules | Open | Core + browser + native guide reads | Installed guide acquisition + reads | Total |
| --- | ---: | ---: | ---: | ---: |
| Previous 4 KiB document pages | 1 | 4 + 3 + 3 | 1 + 6 | 18 |
| Default document pages, unchanged client sequence | 1 | 1 + 1 + 1 | 1 + 1 | 6 |
| Bundled startup | 1 | 0 | 1 + 0 | 2 |

The last path also works with `include_guides:["guide:browser"]`. A synthetic local page verified a full browser round. These measurements describe one installation and client sequence. Provider versions, rules and client limits affect counts.

## Tool-by-tool review

| Tool | How to save a call | What still needs checking |
| --- | --- | --- |
| `context` | Supply `for_tools` with exact tool names. Combine with `include_guides` for extra domains, e.g. `guide:skills` for skill bodies. Use `include_guides:[]` for required rules alone. | Omitting both options gives metadata only. Declare relevant targets up front. Refresh and reread changed rules when scope changes. |
| `discover` | For tools or schemas, pass `ids:["run","job"]` to request just those definitions in one call. Skip discovery when the current catalog already has them. | Use `ids` without `id` or `query`. Skill and server catalogs use their own filters. |
| `read` | Request up to eight file starts together. For one file or document choose a page size with `max_bytes`. | Inspect each error, SHA-256, range and cursor. File reads never satisfy a document gate. |
| `search` | Use content mode for matching line previews and read only files needing more context. | Check `truncated` and account for excluded, oversized or unreadable files before claiming full coverage. |
| `write` | Reuse the returned SHA-256 for a dependent change. Use `create_only` for new files. | Bind the intended scope, operation ID and applicable expected hash. Check conflicts before acting. |
| `edit` | Reuse the replacement count and resulting SHA-256. | Preserve exact-match checks. Request multiple replacements only when intended. |
| `run` | Set `yield_time_ms` for short work and reuse a complete combined preview. | Check dispatch state, exit code and errors independently. |
| `job` | Combine waiting and output with `read`. Use `status` with `wait_ms` for receipts, watches and browser attachments. | EOF can move during execution. For interactive input also read `guide:native-exec` and verify the process generation. |
| `mcp` | Request `inline:true` on connect for the current server instructions. Reuse the returned catalog and project binding. | Connect can start a server. Check instruction delivery, instance and catalog revision before calling. |
| `browser_use` | Use the two-call startup above. Copy `next_operation_id` from the guide and then each completed round for the next distinct action. Reuse the verified TaskSpace and provider. | Check round state, attachments and page evidence. Finish the TaskSpace as directed by the installed guide. |
| `computer_use` | Request `inline:true` on guide acquisition for the selected provider. Start with compact capture. | Process pending guides and use a fresh observation for input. Verify the effect separately when delivery is uncertain. |
| `codex_list` | Use candidates to locate the thread once. Skip listing when the exact identity is known. | Desktop offsets and daemon cursors belong to separate backends. |
| `codex_status` | Batch up to eight explicit targets. Reuse `observation_revision` on later observations. | Check per-target availability and invalidated baselines. |
| `codex_read` | Reuse returned thread metadata and latest turn when present. | Older pages can lack a latest turn. Follow turn and item cursors for missing history. |
| `codex_send` | Keep the delivery receipt and original operation ID. | Check authorization, exact thread and turn baseline. Acceptance does not establish task completion. |
| `codex_resume` | Reuse the verified existing thread and receipt. | Require authorization. Reconcile uncertain delivery before any further action. |
| `codex_stop` | Use the confirmed current target directly. | Verify user intent and native stop support. A request alone does not prove termination. |
| `codex_watch` | Observe the exact turn with an owned job and long-poll its status. | Canceling observation leaves the turn running. |
| `antigravity_list` | Narrow persisted results by source and search before paging. | Keep app, IDE and CLI histories separate. |
| `antigravity_status` | Use for metadata alone. Skip it when the read result already answers the question. | Saved state cannot establish live execution. |
| `antigravity_read` | Reuse the included conversation metadata with public message text. | Follow `next_action` for long messages before paging older steps. |
| `read_chat` | Read the newest page first. Pass its `revision` as `since` next time to catch updated messages. | Check access, task status and truncation. Use `cursor` for older pages. |
| `work` | Reuse the opening snapshot. Request only the required attachment pages with `action:"read_attachment"`. | Check assignments and follow `next` as the offset until null. |
| `inbox` | For a single check use `context.open` in Work mode with `inbox_after: 0`, or one `inbox.wait` with `wait_ms: 0` on the existing context. Reuse the delivery cursor. Wait up to 300000 ms on verified long connections, or at most 20000 ms when timeouts are unknown. | Combine a reply and a read receipt with `message.send` and `ack_reply: true`. Check instructions and stops before marking messages adopted. |
| `message` | Use the known room ID for replies or retrieve an image by ID. | Check audience and reply target. Protect private links. |
| `agent` | Read your profile and wake preferences in the snapshot before changing them. | Keep pairing tokens private. Verify actual client wake separately. |
| `steer` | Target the exact active task. | A stop request needs confirmation. |
| `codex_start` | Reuse the known authorized room, working directory and verified thread ID. | Check approval and actual execution separately. |
| `task_close` | Close once and inspect all owned-job dispositions. | Retention is the default. Cancellation requires intent and may still be pending. |

## Files and job output

- **Three small files in one call** — `read` with `{"context_id":"…","source":{"kind":"files","paths":["README.md","package.json","tsconfig.json"]}}`. Results follow input order. The host shares 40 KiB of text across the first pages and checks each file independently. Check `items` even if `all_succeeded` is true, since success can include a partial page. Resume only the files that need it with `kind:"file"`, their original paths and individual top-level cursors. Each snapshot is independent.
- **Wait and read in one call** — `job` with `{"action":"read","job_id":"…","stream":"stdout","wait_ms":10000,"max_bytes":40960}`. A timeout returns the current page and status. For a finished job, check `eof`, `truncated`, errors and exit code. If the job is still running, continue with `read` and `wait_ms` using `next_cursor` when present. At provisional EOF there is no cursor. Read again from the start and compare byte ranges to avoid counting text twice. Use `status` when you only need the receipt. A final `output.preview_complete:true` covers combined text only. Stream-specific output and browser images may still require their own retrieval.
- **Unknown outcome** — look up the original receipt with `job(action="status",operation_id=...)` for durable operations. Never resend an action merely because a response timed out.

The examples describe host behavior. Regression tests cover bounded document delivery, tool selection, mixed file success and denial, UTF-8 snapshot continuation, process output loss, provider isolation and instruction changes. The review of session control paths uses local fixtures and contracts. It does not send messages to real threads or terminate user work.
