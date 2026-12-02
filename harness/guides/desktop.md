# Computer Use

#### Provider and Parity Goals

The primary provider is a version-pinned `agent-desktop` native stdio MCP server. The Node host runs a verified native executable instead of asking the Web Agent to invoke a CLI per step. Having an upstream native MCP server does not mean zero child processes; each MCP call may still cause the native server to spawn the same executable to handle the action.[D1][] [D2][]

Full computer-use capability parity matters across providers. Windows background operation, SOM, text input, screen capture, and physical drag cannot be treated as equivalent merely because tool names look similar. When `agent-desktop` lacks a capability required by a workflow, use an explicitly configured `cua-driver` MCP server as a supplemental provider over stdio. Configuring a supplemental provider does not mean its version, authorization, runtime, or parity is automatically assumed across all actions.

The public `computer_use` tool retains all 14 existing typed actions: `capture`, `click`, `double_click`, `right_click`, `middle_click`, `drag`, `scroll`, `type`, `key`, `set_value`, `wait`, `list_apps`, `list_windows`, and `focus_app`. `capture` retains `som`, `vision`, and `ax`; `wait` keeps a 30-second cap; and `background`/`foreground` plus `capture_after` semantics are preserved. Adding `guide` provides the host's fixed guide-acquisition action and is not counted among the original 14 actions. Having an action in the enum does not prove every provider supports it; each action must still pass parity verification.

Every provider selection must be explicit in the receipt. Never silently switch to `cua-driver` to redo the same side effect after `agent-desktop` fails, and never treat an observation from a second provider as proof that the original action did not execute.

Acquire and read only the installed guides returned for the selected provider: agent-desktop 1.3.1 returns its general and Windows guides; cua-driver 0.70.7 returns its own instructions without requiring the primary guides. The host's fixed primary window-identity queries are internal metadata routes. The primary provider offers AX and vision. Request SOM or pixel input through an explicit cua-driver binding. SOM maps verified proportional thumbnails and the native one-pixel border into screenshot pixels, and refuses unaligned or transparently padded images. `coordinate` uses pixels in the returned PNG, not screen coordinates. Capture a fresh observation before each input.

For background AX clicks, select a supplemental `element`. The primary provider can bring a previously inactive window forward on click. Supplemental background pixel clicks, double/right/middle clicks, drag and wheel paths cannot guarantee window-only delivery and are refused before dispatch. Background canvas painting is unsupported by the pinned provider; never retry it through global input or switch to foreground automatically. Foreground pixel input remains available with explicit authorization and a fresh focused-window observation. A dispatch marked `accepted` records the provider's acknowledgement, not a verified application effect. Native unknown/mismatched delivery stays `unknown`, including on receipt replay.

On the tested WinUI Paint shape picker, pointer activation did not reliably establish the selected drawing tool; a toggled AX state alone also did not prove activation. The verified route is to open the picker through a background AX click, capture its current elements in the authorized foreground lane, then use `key` with the exact shape `element` and `keys:"Space"`. Capture again before the foreground canvas drag and verify the resulting pixels. This uses the existing element-scoped keyboard interface; it is not an automatic retry or escalation, and it does not establish that every popup accepts the same key.

`capture` defaults to `detail:"compact"`, returning indexed elements without a duplicate tree. Use `detail:"full"` when the original tree is needed. Element `value`, `enabled` and `selected` retain the provider's current AX fields. `set_value` passes a native value unchanged and returns `value_semantics:"provider_native"`; a Slider's native units can differ from its displayed pixels or percentage. Request `capture_after:"ax"` or a fresh capture to read the displayed value. An unchanged or different display does not prove the requested application value was set; no generic unit conversion is assumed.

For numeric supplemental Slider writes through accessibility, a bounded, read-only Windows RangeValue probe can return `postcondition` with the requested and observed native values and range. `status:"satisfied"` proves the current native state; it does not establish delivery or causality. The original `native_result`, unknown delivery and durable dispatch state remain unchanged. Ambiguous, moved, unavailable or timed-out controls cannot produce a satisfied postcondition. A satisfied readback permits `capture_after`; never replay uncertain input merely to obtain a better delivery receipt.

Supplemental `set_window_frame` moves and resizes the exact observed window. Use desktop coordinates from the capture's `window_frame`, the provider's visible frame; `window.bounds` is the primary provider's outer frame and can differ by borders. The native system API verifies resulting geometry. Background geometry changes must preserve foreground; obtain a new observation after each change. Maximizing, minimizing and restoring remain ordinary fresh AX control clicks, with exact-window foreground focus available when restoring a minimized test window is explicitly authorized.

`focus_app` requires explicit foreground delivery and verifies focus on the exact window after dispatch. The supplemental provider uses its native `bring_to_front` system route. A native acknowledgement without matching foreground readback stays `unknown`. When a task is authorized to use a test window in the foreground, retain the original exact window identity, restore it explicitly at completion, and verify the result. Across local brokers, only one foreground input may hold the Windows delivery lane. Capturing a minimized window is supported in AX mode. Preserve the original operation ID for a matching request; changing its text, selector, coordinates, or capture mode requires a new operation ID.

#### Background Lane and Physical Lane

Default to the headless/background lane, operating through Windows UIA and concrete element references whenever possible. Headed mode touches the real foreground, mouse, keyboard, or focus; its necessity must be backed by actual capability limits and existing user authorization. Unsupported background actions, missing UIA patterns, or unreadable snapshots must never trigger automatic escalation to headed mode.

Flags such as `--headed` and `--session` on `agent-desktop` are fixed at server startup rather than toggled freely per MCP tool call. The tool service manages the background and physical lanes separately and returns fixed mode and namespace metadata. Never allow arbitrary scripts to inject unverified launch flags, and never leave all servers permanently running in headed mode.[D1][] [D3][]

When a physical action is required, verify the exact window, a fresh screenshot, the display, and the coordinate system first, then execute in a single headed queue. Mixed DPI, multi-monitor layouts, minimized windows, higher integrity levels, and custom-drawn UI can all restrict actions; judge by the current provider's concrete receipt and never assume a control visible in the background can be clicked.

#### Namespace, Windows, and Snapshots

Each task or agent uses an explicit provider namespace. `desktop_session_start` only creates a session/namespace; use `desktop_session_list` to list existing sessions. Creating a session does not automatically switch the namespace of subsequent calls on an already-running server. The host must launch the provider with the matching `--session` or equivalent verified configuration. If a server was not bound to a namespace at startup, never call `desktop_session_start` once and claim subsequent actions are isolated.[D4][]

Before acting, retrieve the window list and a fresh snapshot, recording provider, namespace, window identity, snapshot ID, and element ref. An element ref is not a universal cross-session control ID and must not be reused indefinitely after the UI changes. Whenever a snapshot is stale, same-title windows are ambiguous, or focus has shifted, re-acquire the current state before choosing the next action.

Headless and headed lanes serving the same task may share the same explicit namespace; different tasks must never share an implicit latest snapshot. Global physical input must still be serialized because namespaces do not isolate the physical mouse and keyboard of the same user desktop.

#### Input, Visuals, and Capability Gaps

For text entry, prefer a provider's explicitly supported background `set_value` or UIA pattern, then read back to verify Unicode, line breaks, and the actual value. `type`, right-click, drag, or coordinate input may require headed mode; never assume background equivalence merely because a task is described as "filling a form." SOM images, AX trees, and image screenshots are distinct forms of evidence—preserve each source separately.

Upstream-marked unsupported capabilities such as held-input commands or long-text read limits must be explicitly reflected in the capability catalog and receipts. Never present missing key-hold/release support as full support, and never claim full-text equality after reading only a truncated string. Before migration, verify against real WPF, Win32, and general app fixtures actually used by the user rather than passing parity on a single click test.[D3][]

#### Completion, Cancellation, and Cleanup

After every side-effecting action, read back the control state or capture a fresh screen; deliver real images per `guide:output`. Cancellation may terminate a provider child process, but it cannot roll back text already typed or clicks already delivered. Required input release and pending-call cleanup must be judged by actual verified support; keep `unknown` whenever state cannot be confirmed.

Terminate only provider processes and namespaces created by the local tool service and owned by the current context. Never close apps the user is actively working in, Unity Editor, browsers, or other shared services. If uncertain desktop side effects remain when the context closes, preserve the receipt and last snapshot identity for follow-up verification.

[D1]: https://github.com/vercel-labs/agent-desktop/blob/e3d65c25fd9a5271b6cbc0c98b7761a4815377c0/apps/docs/content/docs/guides/mcp.mdx
[D2]: https://github.com/vercel-labs/agent-desktop/blob/e3d65c25fd9a5271b6cbc0c98b7761a4815377c0/src/mcp/call.rs
[D3]: https://github.com/vercel-labs/agent-desktop/blob/e3d65c25fd9a5271b6cbc0c98b7761a4815377c0/apps/docs/content/docs/platforms/windows.mdx
[D4]: https://github.com/vercel-labs/agent-desktop/blob/e3d65c25fd9a5271b6cbc0c98b7761a4815377c0/apps/docs/content/docs/sessions.mdx
