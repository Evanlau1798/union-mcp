# 使用 Muse Web 連接 Union MCP

[Muse Web](https://muse.ai/) 在雲端執行。請使用受 Cloudflare Access 保護的 HTTPS 端點，勿公開控制台或將電腦的本機位址提供給 Muse。

## 1. 準備電腦端

依[安裝與登入](connect.zh-TW.md#安裝與登入)啟動 Union MCP，按「開始連線」或「設定 → AI 連接」裡的新增通道，選擇 Muse，依[Cloudflare 連線指南](connect.zh-TW.md#cloudflare-tunnel)完成設定。若已經有可用的 HTTP 通道，可沿用原有的 Tunnel 和 Access 應用程式，保留原有的登入限制、AUD 和 JWT 驗證。

確認未授權的請求會被拒絕。用戶端網址為 `https://mcp.example.com/mcp`，請將主機名稱換成自己的網域。

## 2. 向 Muse 取得回呼網址

在 Muse Web 開啟私人「新副聊天室」。「設定 → 連接器」可能只能搜尋。取得本人同意後，將精靈準備的訊息貼到私人對話。若手動操作，可參考以下範例。只提供受保護的網址，不附密碼、金鑰或權杖。

> 請建立 Union MCP 私人連接器，端點為 `https://mcp.example.com/mcp`。使用 Streamable HTTP，自動探索 OAuth 設定，使用 PKCE S256 和動態用戶端註冊（DCR）。請先提供這次連接器的完整 `redirect_uri` 讓我加入允許清單，再提供登入按鈕。先不要讀檔。

## 3. 在 Cloudflare 登記回呼並登入

1. 核對 Muse 顯示的回呼主機和完整路徑。請勿沿用其他連接器的網址。
2. 開啟 Cloudflare One → Access 控制 → 應用程式 → 這次的 Union MCP 應用程式。
3. 進入「其他設定 → 受管理的 OAuth」，在「允許的重新導向 URI」下按「新增 URI」，貼上完整回呼並儲存。保留其他用戶端原有的回呼項目，不加萬用字元。使用網頁版 Muse 不需要本機回呼，新建的專用應用程式可關閉 localhost 與 127.0.0.1 選項。詳見 [Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)。
4. 回到剛才的 Muse 私人對話，按連接器的「連結」。

核對目的地主機與帳號，在瀏覽器完成授權。若重新導向遭拒，回到上一步核對完整的回呼網址，請勿放寬登入限制。

## 4. 驗證連線

在精靈複製完整測試訊息，回到 Muse 選取新連接器並送出。以控制台顯示「連線已確認」為準。如果 Muse 只回覆驗證碼，請確認已選取正確的連接器，再貼上含 `context` 與 `verify` 的整段指令。到控制台的「活動」核對通道與時間，詳見[驗證與排錯](connect.zh-TW.md#驗證與排錯)。

若還想在工作區收發訊息，請到「設定 → Bots」選擇剛驗證的 Cloudflare 通道並指定 Muse。使用專用連接器送出一次性認領指令，再回電腦核對要求。詳見[收件設定](connect.zh-TW.md#muse)。
