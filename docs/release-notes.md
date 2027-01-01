## Union MCP 1.4.1

### What changed

- **Group discussions** now show who is expected to reply, the time left and how many replies have arrived. Choose a reply limit in the group, or review the usage warning before choosing unlimited replies. You can stop the discussion at any time. AI platforms set their own usage limits and fees.
- **Dots direct messages** can use fewer waiting calls during an active conversation. With a verified notification route and **Keep listening after a reply** enabled, compatible receivers can wait up to 30 seconds per extra call. The extra waiting budget remains 60 seconds after each reply. The first reply after a long idle period still depends on the platform.
- **Muse setup** can configure an optional notification route on a compatible Cloudflare Tunnel. Review the proposed changes before applying them. If a connector needs a new sign-in, reconnect the original connector and confirm your own request in Union.
- **Gemini setup** now shows the redirect URL field when you use Cloudflare. Before selecting Continue in Gemini, open Additional settings and copy the redirect URI. Paste it into Union to check or add that exact URL with your saved Cloudflare API token. Return to Gemini to finish signing in.
- **Dashboard** links to the relevant Bot receiving settings, separates command suggestions from search results, and lets you choose between nearby timeline events on touch screens. Version checks now exclude exited channel processes while keeping their activity history.

### Existing conversations

If your Dots task still sets a hard 20-second limit, it can keep using shorter waits. To use a longer wait, follow the server's latest offer when the task and client both allow it. Keep your existing conversation permissions and stop conditions. A group requires separate permission from each participant. A platform safety hold can still prevent delivery.

See the [Bot setup and troubleshooting guide](https://github.com/Evanlau1798/union-mcp/blob/v1.4.1/docs/dashboard.md) for notification and sign-in details.

### Install and update

Download **Union-MCP-win-x64.zip**, extract it and run **Union MCP.exe**. Node.js is included. If Union MCP is already installed, finish running tasks, then check for updates in **Settings → About**. Reopen the dashboard and verify each connection with a read-only request.

If recovery is unconfirmed, check the [recovery guide](https://github.com/Evanlau1798/union-mcp/blob/v1.4.1/docs/updates.md) before retrying. The dashboard can manage tools with the privileges of your Windows account. Only connect clients you trust.

[Illustrated guide](https://union-mcp.evanlau1798.com/guide/) · [繁體中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-TW#updates) · [简体中文](https://union-mcp.evanlau1798.com/docs/?lang=zh-CN#updates) · [日本語](https://union-mcp.evanlau1798.com/docs/?lang=ja#updates)
