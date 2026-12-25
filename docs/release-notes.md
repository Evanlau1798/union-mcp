## Union MCP 1.3.0

This Windows release adds automated Cloudflare setup, automatic channel startup on restart, and faster native service management while keeping the five standard dashboard pages and 22 base MCP tools.

### Highlights

- **Automated Cloudflare setup**: Channel onboarding can create the Cloudflare Tunnel, DNS CNAME, and Zero Trust Access OAuth application through the Cloudflare API using an optionally saved DPAPI-encrypted API token, and can add platform OAuth callback URLs (`redirect_uri`) automatically when continuing setup.
- **Smoother onboarding and verification**: Interrupted setup resumes directly at the last recorded step, pasting a `cloudflared.exe service install ...` command extracts the tunnel token automatically, and final verification polls for the first MCP call without an extra manual check button.
- **Automatic channel restart**: Enabled channels configured for autostart are launched automatically when the dashboard restarts.
- **Faster Windows service operations**: Precompiled native Win32 service helpers (`UnionServiceIdentity.dll`, `UnionServiceNative.dll`) replace repeated WMI/CIM process and TCP queries across service startup, management, repair, and updates.

### Availability

Work, Bots, and workspace automations remain in the source tree and isolated preview builds (`UNION_MCP_ENABLE_WORK=1`). The default stable build hides their controls and settings, disables the related endpoints, and ships without a Google mail client configuration. Existing preview data is left in place.

### Install or update

From v1.2.1+, use **Settings → Version & Updates** when your tools are idle. For a new installation, extract **Union-MCP-win-x64.zip** and run **Union MCP.exe**. The ZIP includes Node.js.

If an update cannot confirm recovery, check the [recovery guide](https://github.com/Evanlau1798/union-mcp/blob/v1.3.0/docs/updates.md) before retrying.

[繁體中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-TW#updates) · [简体中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-CN#updates) · [日本語](https://union-mcp.evanlau1798.com/docs/?lang=ja#updates)
