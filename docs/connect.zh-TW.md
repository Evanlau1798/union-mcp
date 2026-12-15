# Union MCP 連線指南

讓 ChatGPT、Gemini 和桌面 MCP 客戶端連到同一台 Windows 電腦。請先確認使用者需要哪條通道，保留目前可以正常使用的連線。

密碼、API 金鑰和 Tunnel 權杖只在電腦上的控制台輸入，不要貼到對話、終端機紀錄或版本庫。控制台僅供本機或受信任的私人網路使用。

## 安裝與登入

1. 開啟 Windows PowerShell，執行下方指令。也可從 https://github.com/Evanlau1798/union-mcp/releases/latest 下載 Windows x64 ZIP，解壓至可寫入的資料夾，雙擊 Union MCP.exe。
`irm https://union-mcp.evanlau1798.com/install | iex`
2. 在終端機設定帳號，輸入兩次密碼。開啟 http://127.0.0.1:28330 登入。手機請使用電腦上「設定 → 區網連入」提供的 HTTPS 位址。
3. 選取「通道 → 新增通道」。若尚未安裝所需的 Tunnel 用戶端，確認來源與密碼後，可以在控制台下載。

## 本機 stdio

1. 選取本機 stdio，輸入通道名稱並儲存。
2. 將產生的 command、args 和 env 分別複製至桌面客戶端的 MCP 設定。每個通道使用獨立的狀態目錄，使用絕對路徑，避免設定 UNION_MCP_HTTP_CONFIG。
3. 重新啟動客戶端，確認 tools/list 包含 context。標準輸出僅供通訊協定使用。

## ChatGPT

1. 在 https://platform.openai.com/settings/organization/tunnels 確認組織、專案和工作區，建立 Secure MCP Tunnel。記下通道 ID，建立僅有 Tunnels Read + Use 權限的執行金鑰。
2. 在控制台新增 OpenAI 通道。選取官方用戶端，填入 ID 和金鑰並啟動。持續離線時，可用用戶端的 doctor 指令檢查產生的 YAML。
3. 在 ChatGPT 應用程式設定建立自訂 MCP 應用並選取隧道。若沒有選單，請確認組織、方案和管理員權限。

## Cloudflare Tunnel 與 HTTP

1. 在 Cloudflare Zero Trust 建立自架 Access 應用，使用專屬的主機名稱，例如 mcp.example.com。Allow 原則只允許本人信箱，請勿啟用 Bypass。設定身分提供者與 MCP 所需的 Access OAuth。
2. 記下簽發者 https://TEAM.cloudflareaccess.com 和應用程式 AUD。建立具名 Tunnel，將公開主機名稱指向 http://127.0.0.1:28329 。請勿使用控制台的 28330 連接埠。
3. 在控制台新增 HTTP Cloudflare 通道。輸入 https://mcp.example.com 、簽發者、AUD、信箱和連接埠。公開位址不加路徑或末尾斜線。選取 cloudflared.exe，在本機輸入權杖並啟動。
4. 未認證連線應收到 Access 登入提示或被拒絕。若匿名呼叫成功，立即停用路由。若授權後仍失敗，核對 RS256、簽發者、AUD、信箱和系統時間。

## Gemini

1. 先完成 Cloudflare Tunnel 章節。前往 Gemini 設定，在已連結應用程式中新增自訂應用。
2. 輸入 https://mcp.example.com/mcp 並經 Access 授權。用自動模式開新對話，選取應用並驗證工具。
3. 升級後若有同步選項，請重新同步工具結構。確認替代連線通過驗證後才移除原本連線。

如果 Gemini 提示重新導向網址遭拒，先複製 Gemini 顯示的重新導向 URI，將完整網址加入該應用的受管理 OAuth 清單。保留 Access 身分限制。自動註冊仍失敗時，從經核對的 OAuth 伺服器中繼資料取得註冊端點，只登錄這個回呼網址。在 Gemini 的其他設定直接填入用戶端 ID 和密鑰，不要經由模型傳遞密鑰。確認 MCP 網址、同步時間和工具清單後才停用舊連線。

## 驗證與排錯

請 AI 開啟 Union MCP 工作階段、列出工具名稱並關閉該工作階段，不讀寫任何檔案。在流量頁比對通道與時間。Tunnel 程序上線後，仍需確認身分驗證成功。

分享驗收紀錄時，請遮蓋主機名稱和個人資料。更多設定可參考 https://github.com/Evanlau1798/union-mcp/blob/main/docs/web-mcp-setup.md
