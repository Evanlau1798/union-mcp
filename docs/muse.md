# 使用 Muse Web 連接 Union MCP

[Muse Web](https://muse.ai/) 在雲端執行。請使用受 Cloudflare Access 保護的 HTTPS 端點，勿公開控制台或將電腦的本機位址提供給 Muse。

## 1. 準備電腦端

依[安裝與登入](connect.zh-TW.md#安裝與登入)啟動 Union MCP，接著依[Cloudflare 連線指南](connect.zh-TW.md#cloudflare-tunnel)設定「HTTP 遠端」。若已經有可用的 HTTP 通道，可沿用原有的 Tunnel 和 Access 應用程式，保留原有的登入限制、AUD 和 JWT 驗證。

確認未授權的請求會被拒絕。用戶端網址為 `https://mcp.example.com/mcp`，請將主機名稱換成自己的網域。

## 2. 在 Cloudflare 登記 Muse 的回呼網址

1. 在 Muse 的私人連接器設定對話，先請 Muse 確認自訂連接器目前使用的完整 `redirect_uri`。核對提供者、主機與路徑，不要借用 Dots 或 Gemini 的回呼網址。
2. 開啟 Cloudflare One → Access 控制 → 應用程式 → 你的 Union MCP 應用程式。
3. 進入「其他設定」或「進階設定」→ OAuth → 受管理的 OAuth。在「允許的重新導向 URI」下按「新增 URI」，貼上 Muse 的完整回呼網址，儲存。保留其他用戶端原有的回呼項目，不要加萬用字元。

這一步讓 Muse 可以動態註冊 OAuth 用戶端。它不會授予 Muse 登入權。詳見 [Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)。

## 3. 在 Muse 建立私人連接器

如果 Muse 沒有獨立的網址欄位，請先取得使用者明確同意，再於本人的私人連接器設定對話中提供上述 HTTPS 端點。網址不可包含憑證。請勿在對話中提供密碼、金鑰或權杖。

> 請建立 Union MCP 私人連接器，端點為 `https://mcp.example.com/mcp`。使用 Streamable HTTP、Cloudflare Access OAuth、PKCE S256 和動態用戶端註冊（DCR）。提供授權按鈕，先確認工具清單，暫不執行工具。

核對目的地主機與帳號，在瀏覽器完成授權。若重新導向遭拒，回到上一步核對完整的回呼網址，請勿放寬登入限制。

## 4. 驗證連線

選取新連接器，請 Muse 開啟 Union MCP 工作階段、列出可用工具，再關閉工作階段，全程不讀寫檔案。到控制台的「流量」核對通道與時間，詳見[驗證與排錯](connect.zh-TW.md#驗證與排錯)。
