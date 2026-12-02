# Receipts, Long Output, Images, and Jobs

#### Layered Receipts

Distinguish separately between local tool-service acceptance, dispatch, downstream acceptance, native work completion, and user-goal verification. Each layer may independently be `unknown`; never inflate success at one layer into end-to-end success. Preserve `isError` for tool-level errors, and never treat business outcomes such as `rejected`, `unsupported`, or `partial` as success merely because transport returned HTTP 200.

Side-effecting requests create an operation receipt and bind job, provider, and native operation/turn IDs when applicable. Never write sensitive message bodies or credentials into ordinary receipts. Receipts for duplicate IDs must state explicitly whether the request content was compared. Unless a concrete contract supports it, never claim exactly-once delivery; deduplication normally guarantees only that this broker does not re-dispatch the same intent.

#### Long Text and Pagination

Recoverable full output requires the local service to store the raw stdout/stderr or provider blocks. Write to a spool with explicit capacity and retention limits first, then generate the model preview; never claim the spool still holds the complete content when only a truncated preview was captured. Codex's unified-exec capped head/tail buffers drop the middle; this project's immutable output store and resumable cursors are a separate addition, so never copy only a chunk ID or truncated snippet and claim complete logs are available.[C12][]

When a response exceeds the display budget, keep the summary, status, errors, and all full-output locators. Create an immutable output artifact carrying `output_id`, byte length, checksum, media type, and creation/expiry timestamps. Page through it with an opaque cursor; never report "truncated" without providing a readable locator.

Never append to or mutate the contents of an existing `output_id`. Continuous processes may emit sequenced new immutable chunks and return the next position; a job's latest pointer may advance while already-delivered chunks remain immutable. UTF-8 pagination must not split multi-byte characters or emoji, and overlong JSON lines must also resume cleanly. A checksum verifies integrity only—it does not prove tool success or content truth.

Ordinary `read(source.kind="file")` also provides a snapshot-bound byte cursor. Initial calls may position by 1-based line `offset`/`limit`, but if a single line exceeds the response budget, return the partial line plus the next byte cursor instead of dropping the rest. Continuation calls carry only `cursor` and cannot combine it with `offset`/`limit`; every page carries snapshot ID, revision, byte range, and `eof` with intact UTF-8 boundaries. If the underlying file changes, preserve the original snapshot or explicitly return `stale` without mixing revisions; report `expired` once retention lapses. Never delegate full-text continuation to Bash, `sed`, or `head`, and never invent a virtual path.

Use the full receipt to fetch only the pages needed; you do not need to read every historical log line for a routine status check. When full documents or diagnostics are required, read along the cursor to EOF while preserving `truncated`, `partial`, or `expired` states. Expired content must return `OUTPUT_EXPIRED` explicitly rather than substituting "original output" from a similar job.

#### Images and Non-Text Content

Outputs from this tool layer and its providers preserve typed content blocks; never flatten images into stdout or a huge text base64 blob. Codex's image normalization serves only as a data-type fidelity reference and does not import its Code Mode runtime; nor does it prove that Ego images render in the Web host.[C10][]

Preserve original MCP image blocks with their MIME type and binary payload rather than converting them to text base64 and hoping the model can see them. When a host requires attachments or resources, deliver them through its supported mechanism and record provenance. `structuredContent` and `content` may coexist; never choose text alone while dropping images or structured error payloads.

Track these states separately: image generated locally, verified or decoded, attached to receipt, visually seen by the model, and rendered on the user's host. The server can usually verify only the earlier stages; never fabricate later ones. When the model has not visually seen an image, report using actual visible text evidence and never describe expected visuals as seen.

Preserve original types or provide explicit retrievable artifacts for audio, resource links, binary resources, and extension content; never silently replace them with a one-line placeholder and claim full forwarding. If the Web host does not support a content type, state that it is unsupported along with any available fallback representation, and never equate a fallback representation with visually seeing or hearing the original media.

#### Job Inspection, Cancellation, and Recovery

`job` status, read, and cancel checks verify persisted authenticated owner, `operation_id`, and `job_id`, independent of whether the old context token is still valid. These recovery operations remain available after a context becomes stale, scope updates, the original connection drops, or the local tool service restarts; they never initiate new operations, wake other sessions, or auto-refresh credentials. Possessing an `operation_id` without matching owner must be denied; when an original receipt has expired, report that explicitly and never resend merely because the lookup missed.

Every job fixes its `cancel_scope` at creation time, and callers cannot expand it during cancellation. Canceling an observation job stops observation only. A Codex delivery may be canceled as `NOT_SENT` only before dispatch; once dispatched or accepted, stopping the wait must never interrupt the native turn. To actually stop Codex, invoke `codex_stop` with exact target verification and authorization. Canceling an MCP request applies only to that request and must never kill a shared provider. Only an independent owned-process job may stop its process tree per its creation contract without touching user services.

`job(action="input")` is a new side effect and requires a valid context, full coverage of required guides, a new `operation_id` for the input intent, and the process identity from the original receipt; re-verify generation and backend binding before sending. It cannot bypass the gate via stale-context recovery, read-only inspection, or a guessed PID, and cannot be used to answer an external MCP `input_required` prompt.

`status` uses a bounded wait; `read` fetches immutable output; `cancel` preserves `cancel_scope` and separately records requested, acknowledged, whether stopping was observed, and the underlying work outcome. Canceling a watch may confirm that watching stopped while the native turn continues `running`; never merge those two states into `cancelled`. Do not declare an owned child stopped until stopping is actually observed, and remember that stopping never rolls back downstream or file side effects. Non-cancelable work must report its explicit limitation rather than faking control success.

If work completes after its context has become stale, retain the original result so the user or agent can read it; never auto-rerun to obtain "results under the newer rules." Any follow-up verification or writes require a current ready context. `task_close` reports retained and canceled owned jobs plus released resources, keeping receipts until their declared expiry.

[C10]: https://github.com/openai/codex/blob/27065a91ccbf5ba8532844be3777fcf83b77820d/codex-rs/code-mode-runtime/src/runtime/value.rs#L47-L176
[C12]: https://github.com/openai/codex/blob/27065a91ccbf5ba8532844be3777fcf83b77820d/codex-rs/core/src/unified_exec/head_tail_buffer.rs#L5-L90
