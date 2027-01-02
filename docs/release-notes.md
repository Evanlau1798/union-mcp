## Union MCP 1.4.1

### Connect Gemini and Muse

- **Gemini** shows its redirect URI under **Additional settings**. Copy it before selecting **Continue**. Paste it into the visible callback field in Union. With a saved Cloudflare API token, the wizard checks or adds that exact URI.
- If Gemini still asks for OAuth credentials, select **Gemini still rejects? Create dedicated client** after the callback check. Copy the ID and secret separately into Gemini before closing the wizard. Keep both out of chat. If Gemini already works, keep your existing connection. [Gemini setup guide](https://github.com/Evanlau1798/union-mcp/blob/v1.4.1/docs/connect.md#gemini)
- **Muse** can receive notifications while its page is closed. The wizard can add an optional notification route to a compatible Cloudflare Tunnel. Review the proposed changes before applying them. If sign-in expires, reconnect the original connector and confirm your own request in Union.

### Conversations and delivery

- **Group discussions** now show who is expected to reply, the time left and how many replies have arrived. Choose a reply limit in the group, or review the usage warning before choosing unlimited replies. You can stop the discussion at any time. AI platforms set their own usage limits and fees.
- **Dots direct messages** can use fewer waiting calls during an active conversation. With a verified notification route and **Keep listening after a reply** enabled, compatible receivers can wait up to 30 seconds per extra call. The extra waiting budget remains 60 seconds after each reply. The first reply after a long idle period still depends on the platform.
- **Nearby notifications** are coordinated when a Dots direct message and a group mention arrive close together. An empty wait can end early when another eligible notification is pending.

### Dashboard fixes

- Open a Bot's receiving settings directly, distinguish command suggestions from search results, and choose between nearby timeline events on touch screens.
- Version checks now exclude channel processes that have exited. Their activity remains in history.

### Compatibility and known limits

- Existing Dots tasks with a 20-second limit can keep using shorter waits. For longer waits, follow the server's latest offer within the task and client limits. Keep the existing conversation permissions and stop conditions.
- Group delivery requires permission from each participant. A platform safety hold can pause group messages even when direct messages work. Check the platform's approval status before resuming. The live Dots and Muse group exchange could not be verified while this hold was active.

See the [Bot setup and troubleshooting guide](https://github.com/Evanlau1798/union-mcp/blob/v1.4.1/docs/dashboard.md) for notification and sign-in details.

### Install and update

Download **Union-MCP-win-x64.zip**, extract it and run **Union MCP.exe**. Node.js is included. If Union MCP is already installed, finish running tasks, then check for updates in **Settings → About**. Reopen the dashboard and verify each connection with a read-only request.

If recovery is unconfirmed, check the [recovery guide](https://github.com/Evanlau1798/union-mcp/blob/v1.4.1/docs/updates.md) before retrying. The dashboard can manage tools with the privileges of your Windows account. Only connect clients you trust.

[Illustrated guide](https://union-mcp.evanlau1798.com/guide/) · [繁體中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-TW#updates) · [简体中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-CN#updates) · [日本語](https://union-mcp.evanlau1798.com/docs/?lang=ja#updates)
