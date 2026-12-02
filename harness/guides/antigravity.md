# Antigravity persisted history

Read this guide completely before using `antigravity_list`, `antigravity_status`, or `antigravity_read`. All three tools also require the context's complete core and project instructions. Each Web conversation opens its own context; never borrow another conversation's context ID.

## Source and permission boundary

These tools read local history belonging to the native OS account. They do not connect to Antigravity, start a process, wake a session, send a message, resume a model, stop work, or Compact anything. No OAuth or API key is required for the local reader. Web transport authentication still applies.

The trusted launcher fixes the history root, defaulting to the native user's `.gemini` directory. `source` selects exactly one child: `app` uses `antigravity`, `ide` uses `antigravity-ide`, and `cli` uses `antigravity-cli`. Sources are independent even when conversation IDs match. A missing source is never created and does not fall back to another source. The root cannot be supplied in a tool call. These are history queries within that configured root, not ordinary file reads limited to the context cwd. Select only the source and conversations relevant to the user's request.

The index is `conversation_summaries.db`; a conversation body is `conversations/<conversation_id>.db`. Reads use SQLite read-only transactions and see committed WAL data. Symlink/junction paths and mismatched internal conversation identities are refused. Encrypted/legacy `.pb` bodies are not decrypted and do not trigger another backend.

Storage classes and byte lengths are checked before searching, sorting, or decoding. Index titles above64 KiB, invalid/NUL-containing index metadata, and public/metadata BLOBs above8 MiB return `HISTORY_FORMAT_ERROR`; oversized records are not silently omitted. Valid titles are searched in full within that bound and displayed up to500 code points. Public message BOM characters are preserved.

## List and saved status

`antigravity_list` accepts `query`, `offset`, and `limit` (1–50). Follow `next_offset` until null. `total` describes the local summary index, not every historical or cloud conversation. Copy the exact `conversation_id` and selected `source` from a relevant row before status/read.

`antigravity_status` reports saved metadata and the latest saved step. Every receipt has `is_live:false`; status is `unknown`. Fields such as `persisted_run_status`, `persisted_status`, timestamps, and saved killed/not-idle flags do not prove that the model is currently running, selected, idle, or stopped.

## Complete public text

`antigravity_read` returns newest steps first. `limit` counts steps (1–50), including metadata-only tool steps. `max_chars` bounds the combined public text per page (1–16000 Unicode code points; default6000). An empty public-text page is not evidence of EOF: inspect `next_before_step`.

When a step has `text_truncated:true`, use that step's exact `next_action` to finish its text. It includes `context_id`, `source`, `conversation_id`, `before_step`, `limit:1`, `max_chars`, `text_offset`, and opaque `text_cursor`. Keep the cursor unchanged: it binds the native continuation position to this context, source, step index/type and public-message revision, avoiding repeated prefix scans without retaining a private-text cache. A changed message or role, modified cursor or different context returns `INVALID_CURSOR`; re-read that step rather than mixing revisions. Numeric text offsets without a cursor remain supported for explicit seeks. Do not move to older steps until the message is complete. Then follow `next_before_step` to older history. Reads do not consume another context's position. Each call reads a fresh committed snapshot; other saved metadata may change between calls.

Only known public user/assistant text fields are decoded. Thinking, raw thinking, model settings, credentials in configuration fields, raw tool output, and unknown step payloads are excluded. Public messages may themselves contain user-provided sensitive data; summarize only what the task needs and avoid placing history in logs, source, or deployment records.

## Errors and lifecycle

`HISTORY_INDEX_UNAVAILABLE` means there is no supported local index; a known exact ID can still be used for status/read. `CONVERSATION_NOT_FOUND` means the requested source has no such indexed/body record. `UNSUPPORTED_HISTORY_FORMAT` means no supported SQLite body exists. `HISTORY_FORMAT_ERROR` means identity, path, public encoding, size, or schema checks failed. `HISTORY_UNAVAILABLE` means local storage could not be opened or queried safely. Do not respond by installing software, changing permissions, creating a source, decrypting files, or restarting Antigravity.

Close the context when finished. Closing affects Union snapshots and owned resources only; it never closes an Antigravity conversation or changes its data. A query waiting before dispatch revalidates the context and its required documents before it reads history.
