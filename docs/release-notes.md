## Union MCP 1.2.0

### Windows x64

- Extract **Union-MCP-win-x64.zip** in a private, writable directory and run **Union MCP.exe**. The runtime is included. Set your username and password in the first-run terminal, then sign in to the local dashboard.
- The dashboard looks for installed OpenAI and Cloudflare Tunnel clients and offers to download verified Windows binaries after local confirmation.
- The new dashboard updater verifies signed packages, checks managed services and can restore the previous launch settings after a failed switch.

### Monitoring and access

- Finished jobs with expired output no longer trigger repeated disk checks every second. Existing receipts and the history format are preserved.
- Dashboard updates preserve permanent LAN access on the same verified private network. Timed sharing still ends. Check the new certificate fingerprint before signing back in.
- New setup guides include bilingual Markdown and agent-readable indexes. The project now uses Apache 2.0 with a separate brand policy. Third-party licenses remain in effect.

### Upgrading from v1.1.1

Allow the existing updater to compile once. Sign back in, check for updates and choose **轉換為免編譯版**. Expect a short interruption. The first upgrade from v1.1.1 cannot transfer an active LAN session. Re-enable it on the PC. Refresh standalone stdio client paths if they reference an earlier version.

[English instructions](https://github.com/Evanlau1798/union-mcp/blob/v1.2.0/docs/connect.md) · [繁體中文設定指南](https://github.com/Evanlau1798/union-mcp/blob/v1.2.0/docs/connect.zh-TW.md)
