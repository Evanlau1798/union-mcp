# Union MCP 連線指南

讓 ChatGPT、Gemini 和桌面 MCP 客戶端連到同一台 Windows 電腦。請勿將密碼或權杖貼到對話中。

請先確認使用者需要哪條通道，保留目前可以正常使用的連線。全文見 https://union-mcp.evanlau1798.com/docs.zh-TW.md ，章節索引見 https://union-mcp.evanlau1798.com/llms.zh-TW.txt 。

密碼、API 金鑰和 Tunnel 權杖只在電腦上的控制台輸入，不要貼到對話、終端機紀錄或版本庫。控制台僅供本機或受信任的私人網路使用。

## 安裝與登入

1. 首次安裝時，先檢閱 https://union-mcp.evanlau1798.com/install 的腳本，在 Windows x64 的 PowerShell 執行下方指令。程式會從 `%LOCALAPPDATA%\Union MCP` 啟動。也可從 https://github.com/Evanlau1798/union-mcp/releases/latest 下載 Windows x64 ZIP，解壓至可寫入的資料夾，雙擊 `Union MCP.exe`。啟動後請保留安裝目錄。已安裝者請直接閱讀「更新與遷移」。

`irm https://union-mcp.evanlau1798.com/install | iex`

2. 在終端機設定帳號，輸入兩次密碼。開啟 http://127.0.0.1:28330 登入。手機請使用電腦上「設定 → 區域網路」提供的 HTTPS 位址。
3. 選取「通道 → 新增通道」。若尚未安裝所需的 Tunnel 用戶端，確認來源與密碼後，可以在控制台下載。

## 本機 stdio

1. 選取本機 stdio，輸入通道名稱並儲存。
2. 將產生的 command、args 和 env 分別複製至桌面客戶端的 MCP 設定。每個通道使用獨立的狀態目錄，使用絕對路徑，避免設定 UNION_MCP_HTTP_CONFIG。
3. 重新啟動客戶端，確認 tools/list 包含 context。標準輸出僅供通訊協定使用。

## ChatGPT

1. 在 https://platform.openai.com/settings/organization/tunnels 確認組織、專案和工作區，建立 Secure MCP Tunnel。記下通道 ID，建立僅有 Tunnels Read + Use 權限的執行金鑰。
2. 在控制台新增 OpenAI 通道。選取官方的 openai-tunnel-client.exe，填入 ID 和金鑰並啟動。持續離線時，可用用戶端的 doctor 指令檢查產生的 YAML。
3. 在 ChatGPT 應用程式設定建立自訂 MCP 應用並選取隧道，在新對話中啟用並驗證工具。若沒有選單，請確認組織、方案和管理員權限。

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

## 總覽

從「在線通道」確認目前有哪些服務可用。想知道 AI 正在做什麼，點選工作階段的數字即可查看時間軸。

在耗時圖上點選特別高的長條，檢查該次請求的執行內容。若想知道同一工具的其他請求是否也偏慢，點選常用工具清單中的名稱，即可查看篩選後的流量。

## 流量

1. 先選通道，再輸入工具名稱或部分指令。搭配時間範圍、異常、慢請求或包含圖片等條件縮小範圍。找不到時先清除篩選。
2. 閱讀舊紀錄時可暫停更新。點選資料列或按 Enter，檢視指令、工作目錄、耗時、去敏後的請求與回應，以及可用的圖片。
3. 圖片逾期或未收集時，無法從回執還原原圖。分享排錯資料前請核對請求 ID、時間並遮蔽敏感內容。選擇「回到最新」繼續監控。

## 連線

選擇近 1、5、15 或 60 分鐘，同步調整時間軸和最近活動。點選密集的事件群組即可展開兩次更新之間完成的短指令。要調查重複的 `job.status` 時，再展開輪詢。

執行中和排隊中的指令會置頂，完成後回到原本開始的時間位置。暫停畫面可以仔細查看單筆紀錄，工作仍會繼續。更早的紀錄請到「流量」查閱。

## 通道

桌面應用程式選本機 stdio，ChatGPT 選 OpenAI Tunnel，遠端 HTTP 客戶端可使用 Cloudflare。需要分開查看歷史紀錄時，請為各客戶端建立獨立通道。

點選齒輪即可改名、指定顏色、置頂，或調整慢請求門檻與圖片收集。只有受管通道可以在此編輯啟動參數。外部通道請回到原本的客戶端設定。暫停通道會阻擋新請求。

## 設定

在「外觀」選擇語言。自動模式會跟隨 Windows 顯示語言。手動選擇後，已登入的裝置會共用偏好。登入頁依瀏覽器語言顯示。

檢查預設慢請求門檻與圖片保留時間。截圖可能包含私人資料，處理敏感內容前可關閉收集，並視需要清除已儲存的圖片。

手機連線時，先在電腦上選擇可信任的私人網路並開啟區網連入。以手機開啟顯示的 HTTPS 網址，核對憑證指紋後再登入。選擇「永不」後，支援交接的更新會在重新驗證原網路與連接埠後恢復連入，請再次核對指紋。限時分享或一般重啟後需手動重開。

## 更新與遷移

1. 等待執行中及排隊的工作完成，保留既有資料目錄與啟動設定。到「設定」檢查更新。v1.1.1 原始碼版會先編譯一次。使用修正後的更新器時，若出現「轉換為免編譯版」即可選取。已使用 ZIP 版者直接更新簽章套件。
2. 若 v1.2.0 原始碼版使用 OpenAI Tunnel，舊更新器可能移除 Windows 路徑中的反斜線。上次若已回復，請先確認原有服務正常。若結果不明，先核對紀錄，暫勿重試或手動刪除維護鎖。
3. 遇到上述 v1.2.0 情況時，從 https://github.com/Evanlau1798/union-mcp/releases/tag/v1.2.1 下載 `Union-MCP-win-x64.zip`，解壓到獨立暫存目錄，請勿另外啟動一套服務。保持原控制台運作，直接在電腦的解壓根目錄開啟 PowerShell（不要透過 MCP），將下列範例路徑換成既有資料目錄內 `union-update.json` 的絕對路徑。原始碼版通常位於原專案的 `.artifacts` 目錄。

`& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate`

指令會驗證最新正式套件，停止已確認身分的受管程序（含控制台），並在原資料區安裝，失敗時提供回復保護。重新登入後，逐條通道以唯讀操作驗證。若外部 stdio 客戶端仍指向舊路徑，請一併更新。確認全部正常前請保留備份。

## 控制台復原

1. 工作列選單會開啟 https://union-mcp.evanlau1798.com/dashboard 。若瀏覽器阻擋本機網路存取，可直接在電腦開啟 http://127.0.0.1:28330 或改用自訂連接埠。
2. 控制台無回應時，從官網選擇修復，允許 `union-mcp://repair` 開啟本機程式。依提示確認只重啟控制台。若正在更新、連接埠被占用或程序身分不明，請先排查原因，勿終止其他程序。
3. 忘記密碼時，使用本機登入頁顯示的指令。若使用 v1.2.1 啟動器，請在登入頁顯示的固定執行檔所在目錄開啟 PowerShell。原始碼版遷移後通常是 `.artifacts\updates\portable`，執行下方指令。只在本機提示時輸入新帳密。

`& '.\Union MCP.exe' init-auth`
