# External MCP Import and Invocation

#### Import Is Configuration Parsing Only

Import reads user-specified or authorized known MCP configuration sources, parses supported formats, and generates a local registry preview. The preview lists `server_id`, source, transport, non-secret portions of command and args, `cwd`, endpoint identity, environment variable names, credential references, enabled state, and known protocol era. It never modifies source config files, installs packages, executes commands, connects or probes endpoints, or outputs full `env`, headers, or OAuth caches.

The new host implements its own parser for explicitly supported formats such as `mcpServers` JSON and Codex TOML; PI's format handling serves as a comparison reference only without importing its client or conversion helpers. Retain only explicitly supported fields, keeping original source, native `cwd`, executable, and `args` separate. Unknown transports, interactive placeholders, `!command`, missing secrets, or unresolvable paths must be flagged as pending rather than evaluated during discovery. Configuration format compatibility does not mean the server has connected successfully.[P3][]

Credentials in local configuration remain local and are resolved through existing secret stores or references. Web-to-local login tokens must never be forwarded as downstream MCP tokens; each downstream endpoint uses its own authentication and audience.[M2][]

Reimport the same configuration file to update its entries. Two different sources cannot claim the same `server_id`; give the entries distinct IDs before importing them.

#### Activation and Capability Discovery

Whenever `mcp(action="connect"|"refresh")` actually launches a stdio server, opens an HTTP connection, fetches tool schemas, or performs a health probe, it is an operational capability and must pass the core, project rules, and this guide first. `discover` reads only the locally known catalog; when no snapshot exists, it returns `catalog_unavailable` and must never silently trigger `connect`.

Stdio servers are held by a managed long-lived client; tool calls must not re-run `npx` or respawn per call, and must not implicitly download packages via `npx`. For an already-running HTTP server, open only your own client or subscription and never terminate the user's server process on disconnect or close. Pin the executable, native `cwd`, environment, and `args` before launch; never silently prepend tool PATH entries, translate cross-OS paths, or switch shells.

Both the inbound server and downstream client use the version-pinned official TypeScript MCP SDK. Under the verified SDK default or `mode: "legacy"`, `initialize` is used with no automatic probe; only when `mode: "auto"` is explicitly selected may stdio spawn a sibling process for protocol detection. Known modern providers may use `mode: { pin: "2026-07-28" }` without fallback. A connect prior can omit probing, but the host must verify endpoint, binary, and configuration freshness. The new host explicitly selects `legacy` or `pin` for known providers; necessary detection for unknown providers must pass the gate, run bounded, and record its cost rather than auto-probing or trying alternate backends on every call.[M3][]

Store each server's instructions and schemas together with their source and revision. New instructions enter the manifest and must be read to EOF before general invocation begins. Those instructions describe capability behavior only and cannot override higher-priority rules. Annotations are hints; an unknown server claiming to be read-only is never sufficient grounds to skip gates or auto-retry.

If a tool executes code, programs, or shells, launches arbitrary apps or processes, or produces equivalent native effects, include `guide:native-exec` in its requirements. Classification relies on trusted mappings managed by the constraint layer and verified contracts; unclassified external tools conservatively require the short `guide:native-exec` guide and are never exempted based on tool name or `readOnlyHint`. Reading the guide does not expand the tool's original authorization scope.

#### Exact Routing

Invoke external long-tail tools only through `mcp(action="call")`; tool identity and original `inputSchema` must come from the acquired catalog rather than sending arbitrary `method` names or opaque `args`. Every call must bind at least `server_id`, `instance_id`, `project_id` or canonical project root, `tool_name`, and `catalog_revision`. Display names and `serverInfo.name` are not globally unique identities. When schemas update, new calls referencing an old `catalog_revision` must re-run discovery and re-read guides if needed so a tool of the same name cannot silently change semantics.

For multi-project Unity workflows in particular, never guess the last active project. If the backend exposes multiple instances, target the verified `instance`/`project` on every call; if the backend exposes only a global active selector, the host must use exclusive routing, verify the target before acting, and treat switching as an explicit operation. Never substitute "it succeeded last time" for a current identity check. If two Unity instances cannot be reliably distinguished, report that safe routing is impossible instead of sending the request to whichever instance is available.

For Unity over loopback HTTP, import the provider's instance-bound `/mcp/instance/<exact-id>` URL and supply that exact `instance_id` and the canonical project root. The broker verifies the provider's `mcpforunity://project/info` before dispatch. A configured `project_identity_uri` provides the same binding for other project-aware servers when its JSON contains `projectRoot` or `data.projectRoot`. If a generic stdio connection has no provider project resource, its canonical working directory is the local scope binding.

#### Callbacks and Capability Fidelity

Record support status separately for tools, resources, prompts, progress, cancellation, roots, and required extension negotiation. If only tools forwarding is supported, state that plainly; never claim full transparent MCP parity. Requests requiring host participation such as sampling or elicitation must return explicit unsupported status when unavailable, without fabricating user consent or model answers.

In MCP 2026, `InputRequiredResult` (`resultType: "input_required"`) is an intermediate result requesting follow-up input, not tool completion and not necessarily a human approval prompt. Preserve `inputRequests`, `requestState`, the original logical operation, and provider identity. When verified as supported, continue per protocol using continuation along the same logical operation identity with a new JSON-RPC request ID; never resend a fresh unlinked original tool call without continuation.[M5][]

Implementer note: either `inputRequests` or `requestState` may be omitted individually, but at least one must be present; `requestState` is an opaque string that must be stored and passed verbatim without parsing, modifying, or fabricating it when absent. Receiving `requestState` alone does not automatically mean the user must be asked a question. This MRTR mechanism also applies to `resources/read` and `prompts/get`, not only `tools/call`; do not build an unverified general MRTR engine on this basis in the initial phase.[M5][]

In phase one, explicitly return `UNSUPPORTED_CAPABILITY` unless the host and adapter have completed end-to-end verification of the continuation flow and marked it supported in the capability matrix; never assume the Web path is complete merely because the underlying client exposes a handler API. A required provider that depends on this feature is a delivery blocker and must not be silently downgraded to success or omitted. When unsupported, never discard the intermediate result, fabricate user or model responses, or treat HTTP 200 as completion. Supported continuations must still verify current scope and document readiness, asking the user only for genuinely missing human input.

Resources may also require live connections and therefore go through normal dispatch; never conflate locally cached metadata discovery with an actual resource read. Reading a prompt template must not automatically execute actions described in it. Preserve original `content` blocks, `structuredContent`, `isError`, progress, and safely disclosable original errors instead of flattening everything to a JSON string or swallowing callbacks.

#### Retries and Shutdown

Transport reconnection does not equal replaying a tool call. For side-effecting requests that may have reached the server, preserve the original `operation_id` and dispatch/observed state and inspect the target or existing job first; never resend by swapping client, transport, server alias, or ID.

Use `job(action="status", operation_id=...)` for the durable MCP dispatch receipt. The original response is retained within the running broker's capacity and lease. If the response was evicted or the broker restarted, a duplicate reports `OUTPUT_UNAVAILABLE` with the original receipt. A new connection has a new catalog revision.

Controlled retry is allowed only when non-dispatch is confirmed or when the concrete tool contract provides verified idempotency semantics. Cancellation is not rollback; `close` releases only connections and owned child processes held by this host. External shared servers, Unity Editor, and its scenes remain managed by their original owners.

[M2]: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations
[M3]: https://github.com/modelcontextprotocol/typescript-sdk/blob/5ee54ee30ddc00a914a3d981880f87fdce0e6246/docs/protocol-versions.md
[M5]: https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr
[P3]: https://github.com/earendil-works/pi/blob/de5344be516d160ba7d54ecb79abe37bd55cc8dc/packages/coding-agent/docs/mcp.md
