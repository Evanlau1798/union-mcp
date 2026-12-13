# Ego Browser

#### Purpose and Prerequisites

This capability operates genuine Ego Browser and preserves TaskSpace, Profile, page identity, ownership, and handoff semantics. Before calling `browser_use(action="run")`, read in full the operating core, applicable project rules, this guide, `guide:native-exec`, and the complete official Ego guide matching the currently installed build. The guide version is bound to the installed native bridge and SDK; a public SDK git ref alone does not prove the local native runtime matches.[B1][] [B2][]

`browser_use(action="guide")` requires only the operating core, applicable project rules, this short browser guide, and the `guide:native-exec` or `guide:mcp` guide required by the acquisition transport; it does not require the not-yet-acquired installed Ego guide. It uses only the fixed official guide-acquisition route and returns a registered `doc_id`; read the full body from `inline_documents` when delivered, otherwise retrieve it via `read(source.kind="document")` through EOF. `browser_use(action="run")` accepts JavaScript source plus explicit task and space identity. The Web Agent does not need to assemble CLI invocations, PowerShell quoting, or temporary scripts. In the initial version, the host may execute a verified official executable with `shell:false`, `argv`, and UTF-8 stdin; this simplifies the agent's invocation path and does not mean the underlying CLI has been removed.

For the first new round, copy the guide response’s `next_operation_id` exactly into `operation_id`. For each subsequent new round, including finish, use the preceding completed round’s `next_operation_id`. Never derive IDs from a task name, path or URL. Repeating a task in another context requires fresh IDs. If the outcome is uncertain, inspect the original ID with `job(action="status")`. Never switch IDs to replay an uncertain operation.

Copy `provider_instance_id` from the completed acquisition. Call `run` with an `operation_id`, `source`, and a `target` of `{kind:"new",name:...}` or `{kind:"existing",space_id:...}`. The existing target accepts `access:"claim"` for a user-owned retained Space or `access:"resume"` after an authorized handoff. The script receives the verified `task`. To attach a PNG, call `await captureImage(page)` with a Page from that TaskSpace. Use a dedicated capture round when a later click could fail. For a capture that may take a few seconds, set `yield_time_ms:15000`. If still queued or running, call `job(action="status",job_id=...,wait_ms=15000)` for the original result. Download artifacts needed later must be saved within the same Ego round as described by the installed guide.

#### Viewing screenshots

Handle images in the same tool invocation that obtains the result (`browser_use`, `job(status)`, or `job(image)`). In ChatGPT Web, **`result.content_items` can contain the PNG even when `result.content` is only a string**. Inspect both before reporting missing pixels. When the calling environment provides `image()`, use this on the full tool result, outside the Ego source:

```js
for (const items of [result.content_items, result.content]) {
  if (!Array.isArray(items)) continue;
  const images = items.filter(item => item.type === "image");
  if (!images.length) continue;
  for (const item of images) image(item);
  break;
}
```

Keep the text receipt for Space and operation IDs. Never log the raw result or base64. If your host renders native images automatically, inspect them directly.

#### Provider and Runtime

Plain Node, Codex's `node_repl`, Chrome/IAB/mcpapps, and Ego's embedded Node runtime are not the same capability. Only a provider whose provenance, native `ego` bindings, and TaskSpace behavior have been verified may be labeled as Ego. Never infer equivalence merely because another browser is Chromium-based or supports CDP.

The public Ego SDK depends on the installed native bridge, and public sources do not confirm that plain Node can directly establish an equivalent transport. This version does not promise CLI-free transport. Any candidate direct transport may replace the transport layer only after passing compatibility verification across versioning, ownership, events, cancellation, cleanup, and the full official guide API; public capability semantics remain unchanged.[B1][] [B2][] [B3][]

Codex's Code Mode in the inspected source runs a fresh V8 isolate per call whose tool contract explicitly provides no Node, filesystem, or network access; its serializable cross-cell store cannot hold live browser bindings. `node_repl`, `cua_repl`, and the browser connector show identity checks and cleanup-hook wiring in the repository, but do not expose a persistent Node kernel or Ego transport implementation. Those sources do not resolve the PoC for a genuine Ego direct-Node or CLI-free route. This project does not use that V8 route, PI QuickJS, or a custom persistent Node REPL; the fact that `run` can launch native Node does not mean plain Node inherently has Ego bindings.[C7][] [C8][] [C9][]

An Ego TaskSpace can persist across operations, but local JavaScript variables from a normal script round are not guaranteed to survive across rounds. On each round, re-acquire objects from the returned space and page identity. Never reference a previous round's `let tab` or assume REPL variables remain alive without a verified persistent-worker contract.

#### Operating Procedure

1. Copy this task's TaskSpace and page identity verbatim from the receipt; never guess an existing private tab by index.
2. Capture a fresh snapshot or locator data and select a unique target per the official guide; narrow the scope first if the target is ambiguous.
3. Perform the minimal necessary action. Serialize actions that depend on the same space or mutate the current space; never interleave them with blind `Promise.all`.
4. Read the full native receipt, page changes, and any required visual evidence before deciding the next step.
5. Close out according to the official ownership and finish contract; after handoff, wait for the user to return control and never continue via raw CDP.

Track control separately from creation: `created_by_context` records resources newly created by the current context, `native_control_owner` records who Ego currently permits to operate, and `keep` marks resources the user asked to preserve. Claiming an existing TaskSpace or page grants current control only and does not authorize deleting the user's pre-existing tabs. Cleanup applies only to resources created by this context and not marked `keep`; before finishing, verify per the official guide that borrowed tabs are preserved, and never treat "I control the whole space" as permission to close everything. If pre-existing tabs cannot be preserved by a verified method, leave the resource intact and report its state rather than deleting them just to finish.

Use `task.finish({keep:[...]})` in its own last round. The wrapper preserves pre-existing tabs in a borrowed Space even when a claim assigns new Page labels. `task_close` may cancel the owned CLI job and leaves any existing native Space for explicit verification or finish.

The installed Ego guide defines native Page behavior. Union runs round JavaScript with the already-bound `task`, its Page handles, `captureImage(page)`, and `console.log()`. Browser-side callbacks in `page.evaluate()` and `page.waitForFunction()` keep Ego's usual JSON argument behavior. Native TaskSpace selectors, raw CDP, and Node modules are outside the round JavaScript surface. Use a separate authorized `run` for native programs.

Round `console.log()` output is stored in the job's `stdout`. Native Ego/SES warnings and failure diagnostics retain `stderr`; warnings do not turn a completed round into a failure. Read the requested stream through `job(action:"read")` when the preview is incomplete.

Use `task.tabs()` and `task.adopt()` to work with an unmanaged tab from this Space. Closing a Page requires a native agent-created tab that was not borrowed. Settle in-flight Page calls before handoff or finish. File chooser and upload APIs accept regular files within the declared context scope. Download `saveAs()` and `page.fetch()` with `saveAs` require an in-scope destination that does not already exist. Use `captureImage(page)` to return a typed screenshot.

#### Failures and Recovery

Preserve stdout, stderr, the original error type, any available source line/column, and whether the operation was already dispatched. A timeout or worker exit does not prove the page was untouched. Verify state using the original operation or job receipt and the same TaskSpace; never resend side effects such as submit, delete, or send.

Use `job` for status, bounded waiting, output pages, and cancellation. The `ego_wrapper_only` scope stops the local CLI child. An unknown native outcome requires observing the original Space before any follow-up action. Browser screenshots are returned as typed PNG blocks and long stdout or stderr is paged via `job(action="read")`.[B4][]

`attachments_available` indicates local retention only. If you see only metadata, use `job(action="image",job_id=...,index=0)` for the PNG alone (zero-based index in the returned images list). If your client lacks that action, request the original job status once. Never re-run the browser source or read text streams to recover pixels. Report a visual result only if you actually see the image. Even if the client cannot show it, use the completed receipt to finish your Space before closing the context.

If an element is covered, inspect a fresh snapshot and the visible obstruction before trying another interaction. Do not force clicks or replay an uncertain action. For dynamic pages, catch a blocked click in the round, log its diagnostic and capture the current page so the round can return the Space identity for observation and cleanup. A caught click error is still a failed click.

[B1]: https://github.com/citrolabs/ego-lite/blob/56589ea8b98fd3b17a5d2316bfd8ff7b803d3293/package/ego-browser/README.md
[B2]: https://github.com/citrolabs/ego-lite/blob/56589ea8b98fd3b17a5d2316bfd8ff7b803d3293/docs/local-runtime-development.md
[B3]: https://github.com/citrolabs/ego-lite/wiki/Ego-Browser-CLI-Architecture
[B4]: https://github.com/citrolabs/ego-lite/blob/56589ea8b98fd3b17a5d2316bfd8ff7b803d3293/docs/native-sdk-lifecycle-requirement.md
[C7]: https://github.com/openai/codex/blob/27065a91ccbf5ba8532844be3777fcf83b77820d/codex-rs/code-mode-protocol/src/description.rs#L23-L55
[C8]: https://github.com/openai/codex/blob/27065a91ccbf5ba8532844be3777fcf83b77820d/codex-rs/protocol/src/mcp.rs#L41-L64
[C9]: https://github.com/openai/codex/blob/27065a91ccbf5ba8532844be3777fcf83b77820d/codex-rs/plugin/src/bundled_hooks.rs#L26-L110
