## Union MCP 1.2.1

### Upgrading from v1.2.0 with OpenAI Tunnel

If a previous conversion rolled back, check that the old services are healthy. The v1.2.0 updater can lose Windows path separators when writing the Tunnel command. Use the corrected updater in this release for the first switch.

1. Back up the existing data folder. Wait for jobs to finish and leave the original dashboard running.
2. Extract **Union-MCP-win-x64.zip** to a separate folder. Open PowerShell there, alongside **Union MCP.exe**.
3. Replace the example path with the absolute path to your existing `union-update.json` and run the command locally.

```powershell
& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate
```

The updater checks the latest signed release and restarts the registered services. Sign back in and check each connection. If the previous result is unknown, check the [recovery guide](https://github.com/Evanlau1798/union-mcp/blob/v1.2.1/docs/updates.md) before retrying.

### What's new

- Choose English, Traditional Chinese, Simplified Chinese, Japanese or the Windows display language in Settings. Signed-in dashboards share the same preference.
- Open the [dashboard](https://union-mcp.evanlau1798.com/dashboard/) from the Windows tray. If it stops responding, the local launcher can check it and ask before restarting it. Other MCP channels can keep running.
- Reset your account from PowerShell with the installed **Union MCP.exe** and `init-auth`. The login page shows the command for your installation.
- The [website](https://union-mcp.evanlau1798.com/) includes five recorded walkthroughs per video language, light and dark themes and [four-language setup guides](https://union-mcp.evanlau1798.com/docs/). Simplified Chinese pages use Traditional Chinese recordings.
- Failed updates retain the original failure stage after rollback. Both new and migrated OpenAI channels preserve Windows paths containing spaces.

For a new installation, extract the Windows x64 ZIP and run **Union MCP.exe**. The ZIP includes Node.js.

[繁體中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-TW#updates) · [简体中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-CN#updates) · [日本語](https://union-mcp.evanlau1798.com/docs/?lang=ja#updates)
