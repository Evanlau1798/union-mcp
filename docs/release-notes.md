## Union MCP 1.2.2

This Windows maintenance release keeps the five dashboard pages and 22 standard MCP tools.

### Fixes and improvements

- Channel setup looks for installed Ego Browser and Tunnel clients. If detection fails, you can still choose the executable manually. New channels start by default.
- Windows service management now checks the startup receipt and exit status before reporting success.
- The Union icon adapts to light and dark backgrounds. Setup guides cover standard MCP connections for ChatGPT, Muse and Gemini.
- Adding or editing channels and installing a Tunnel client use your signed-in dashboard session without another password prompt. Keep dashboard access private.

### Availability

Work and Bots remain in the source tree for development. The stable build hides their controls and settings, disables the related endpoints, and ships without a Google mail client configuration. Existing preview data is left in place. If you rely on preview features, keep your preview installation separate.

### Install or update

From v1.2.1, use **Settings → Version & Updates** when your tools are idle. For a new installation, extract **Union-MCP-win-x64.zip** and run **Union MCP.exe**. The ZIP includes Node.js.

### Upgrading from v1.2.0 with OpenAI Tunnel

If a previous conversion rolled back, check that the old services are healthy. The v1.2.0 updater can lose Windows path separators when writing the Tunnel command. Use the corrected updater in this release for the first switch.

1. Back up the existing data folder. Wait for jobs to finish and leave the original dashboard running.
2. Extract **Union-MCP-win-x64.zip** to a separate folder. Open PowerShell there, alongside **Union MCP.exe**.
3. Replace the example path with the absolute path to your existing `union-update.json` and run the command locally.

```powershell
& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate
```

The updater checks the latest signed release and restarts the registered services. Sign back in and check each connection. If the previous result is unknown, check the [recovery guide](https://github.com/Evanlau1798/union-mcp/blob/v1.2.2/docs/updates.md) before retrying.

[繁體中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-TW#updates) · [简体中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-CN#updates) · [日本語](https://union-mcp.evanlau1798.com/docs/?lang=ja#updates)
