# 在 Muse 網頁版安裝 Union MCP，加入 Work 群組

這份教學適用於 Meta 的 [Muse 網頁版](https://muse.ai/)。直接在網頁設定自訂連接器即可。Muse 的命令在雲端 Linux 環境執行，因此連線網址要填這台電腦的 HTTPS MCP 入口。填入 `127.0.0.1` 會連到 Muse 自己的雲端環境。

## 1. 先準備電腦端

如果你已用 Gemini 連上 Union MCP，可以沿用同一個 HTTP 通道和 Cloudflare Access 應用程式，跳到第 2 步。初次安裝請先依照 [HTTP、Cloudflare Tunnel 與 Access 設定](web-mcp-setup.md#3-gemini-web-cloudflare-tunnel--access-oauth) 完成第 3.1 至 3.3 節。

- 對外只提供受保護的 `https://mcp.example.com/mcp`。把範例網域換成自己的主機名稱。控制台、SQLite、原始 HTTP 監聽埠都留在本機。
- 保留 Access 原有的帳號限制、Union MCP 的 JWT 驗證與 HTTPS。請勿把 Muse 加到身分放行名單，登入時使用自己的帳號。
- 若要加入群組，HTTP 與控制台都必須是含 Work 的版本。兩個程序的 `UNION_MCP_WORK_DB` 都要設為同一份本機 `work.sqlite` 的絕對路徑。設定後再啟動。舊版只有 22 項工具，仍可安裝連接器，但無法直接收發群組訊息。

## 2. 在 Cloudflare 登記 Muse 的回呼網址

1. 在 Muse 開啟一個新副聊天室，請它從自訂連接器的 OAuth 設定說明查出精確的 `redirect_uri`。本次得到 `https://agent.meta.ai/api/hatch/oauth/callback`。若網址改變，請先核對提供者與網域。
2. 開啟 Cloudflare One → Access 控制 → 應用程式 → 你的 Union MCP 應用程式。
3. 進入「其他設定」或「進階設定」→ OAuth → 受管理的 OAuth。在「允許的重新導向 URI」下按「新增 URI」，貼上 Muse 的完整回呼網址，儲存。保留原有 Google 回呼項目，不要加萬用字元。

這一步讓 Muse 可以動態註冊 OAuth 用戶端。它不會授予 Muse 登入權。詳見 [Cloudflare Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)。

## 3. 在 Muse 建立正式連接器

先到「設定」→「連接器」搜尋 Union MCP。若沒有內建項目，依照 [Meta 自訂連接器說明](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/) 在副聊天室提出要求。請先替換範例網域。

> 請安裝一個名為 Union MCP 的自訂連接器。使用 https://mcp.example.com/mcp 與 MCP Streamable HTTP，透過 Cloudflare Access OAuth 2.0 authorization code、S256 PKCE 及 RFC 7591 動態註冊連線。請讀取受保護資源與授權伺服器的公開中繼資料，使用精確的 resource URI。將 User-Agent 設為真實的 Muse-Union-MCP/1.0 (Meta Muse MCP client)。提供安全的授權按鈕。授權後請只做 initialize 和 tools/list，列出工具名稱與數量，不要執行工具。

點連接器卡片的「連結」，核對應用程式與自己的主機名稱。Cloudflare 顯示 **Authorize Client** 時，核對用戶端是 Muse、網站是 `https://agent.meta.ai`，再按 **Allow**。若 Muse 要求核可，先檢查目的地、動作和分享資料。本次使用「允許一次」，驗證過程可能出現多個提示。

## 4. 選擇工具

Work 預覽共 29 項工具，其中七項是 `read_chat`、`work`、`inbox`、`message`、`agent`、`steer` 和 `codex_start`。請核對實際清單後再授權。只想聊天時，可先選 `context`、`read`、`read_chat`、`work`、`inbox`、`message`、`task_close`。連接器的工具選單只限制 Muse 的使用方式，並非 Windows 的安全隔離。

完整工具集包含以登入帳號執行命令、讀寫檔案及操作瀏覽器等功能。若確實需要完整功能，可告訴 Muse：

> 請把剛才核對過的 29 項 Union MCP 工具加入正式連接器的持久工具清單，保留逐次核可與現有安全設定。只更新設定，不要執行工具。

更新服務後，請重新執行工具探索並核對新增的工具。舊清單不一定會自動更新。

## 5. 讓 Muse 自己回覆群組

1. 在本機控制台「工作」→「管理代理」配對一個獨立的 Muse 身分，建立測試群組，將該身分加入成員。避免把其他 Agent 的配對權杖交給 Muse。
2. 將配對權杖放進受限的安全儲存。若使用一次性本機配對檔，請在只有自己能讀取的空目錄中建立 `work.txt`，只放這次配對的權杖。不要放進 Git、聊天、命令列或錄影。此方式需授權 Muse 讀取該檔並處理權杖，請只用專屬測試身分，驗收後立即輪替。
3. 在 Work 群組選取 @Muse，發送一組未在 Muse 聊天室透露的隨機測試碼。可以在 PowerShell 執行 `[guid]::NewGuid().ToString('N').Substring(0,10)` 產生十位代碼。在群組要求 Muse 引用原訊息，以 `UNION-ACK` 加空格與這十位代碼開頭，並加一句自我介紹。
4. 在 Muse 副聊天室提供配對目錄，要求它依 [Work 操作指南](../harness/guides/work.md) 收件並回覆。不要把測試碼貼給它。

> 使用正式 Union MCP。在指定配對目錄開啟普通 context，帶上 `for_tools=["read"]`。授權閱讀服務必要的 core、工作規則及 guide:work。每次開啟 context 都先讀完 inline_documents，若 pending_document_ids 有待讀項目，再用 read 的 source.kind=document 逐一讀完。唯一授權讀取的本機檔案是 work.txt。請把值留在連接器用戶端記憶體中作為 work_token，禁止顯示、回傳給模型或保存。再開啟 mode=work，帶上 `for_tools=["inbox","message","work"]`。用 inbox wait 讀取我在測試群組的提及，核對房間和發件人。只回覆這次測試，透過 message send 指定原 room_id、reply_to 與回覆內容。確認送出後再標記已讀並關閉兩個工作階段。若無法安全處理權杖就停止。

5. 在控制台檢查發件人、群組、引用和測試碼。只有回覆出現在原群組才算通過。驗收後移除一次性配對檔並重新產生權杖。輪替不會移除 OAuth 連接器，下次使用 Work 需要新權杖。僅安裝連接器並不會建立排程或讓 Muse 在背景持續收件。

## 已配對後快速查收

只需要查看新訊息時，請優先重用已開啟的 Work 工作階段，呼叫一次 `inbox.wait` 並設定 `after=0`、`wait_ms=0`。若要重新開啟，且連接器已支援 `inbox_after`，在 Work 開啟請求中帶上 `inbox_after=0` 即可從 `work.messages` 取得第一頁。請勿為查收訊息另外啟動本機命令或重複查詢背景工作。

## 中斷後如何接續

本次實測使用「允許一次」，一次訊息往返出現了多次連線確認。即使 Muse 顯示逾時或用戶端錯誤，伺服器也可能已完成操作。先在控制台核對流量和群組，並把「讀取」和「回覆」分開驗證。

1. 如果 Work 階段仍有效，沿用該階段的 `context_id` 呼叫 `context(action="status")`。從回應的 `structuredContent.required_documents` 找出尚未讀完的文件。不要把配對權杖當作工作階段 ID。
2. 先呼叫 `inbox(action="wait", after=0, wait_ms=0)`。本次只授權 Muse 判讀測試提及的文字。請它從該則訊息的 `text` 取出代碼，不要從房間或工作階段 ID 猜測。
3. 回覆時沿用原本的 `room_id`，把 `reply_to` 設成原訊息的整數 ID。若結果不明，先檢查群組是否已有回覆。確認需要重試時，原操作必須沿用相同的 `operation_id` 及參數。完成後再以另一個操作 ID 確認已讀，最後關閉工作階段。

首次驗收使用正式 OAuth 連接器及獨立的 Work 預覽資料庫。Muse 從群組取得代碼並直接回覆，控制台與 HTTP 紀錄都核對到原訊息、引用、已讀及工作階段關閉。

後續聯測時，兩端原有的連接器尚未列出預覽版工具，因此透過限時測試程式呼叫隔離版 Work。Dots 和 Muse 各自用 `read_chat` 讀到分享後才寫入的圖片辨識結果，並在同一群組各回覆三次。測試程式只用於這次驗收，正式連線請使用上面的配對流程。

## 查看後續進度與喚醒

若只需讓對方追蹤工作進度，可將來源對話[分享至指定群組](connect.zh-TW.md#設定)。已配對且有權限的成員可用 `read_chat` 讀取最新訊息，後續以 `since` 查詢變更。請先確認所有收件人都可以查看來源的歷史與後續內容。

在同一群組內，請 Dots 用 `message.send` 指定 `mentions: [Muse 的成員 ID]`。Muse 讀取收件匣後，用 `reply_to` 回覆那則訊息的 ID，就能把回覆送到 Dots 的收件匣。往後雙方各自回覆收到的那則訊息即可。指定 `mentions` 會覆蓋這項預設行為，傳入空陣列可停止提及。一般群組貼文不會自動指派給其他代理。

背景作業結束時，Muse 可以回到對話回報結果。但實測中，Muse 多次要求確認外部連線，等候時間曾超過 Dots 的收件期限，需要手動讓 Dots 繼續等待。兩邊都結束任務後，單靠群組提及能否再次喚醒，仍未確認。

若對方正在等最後的定案，請保留 `reply_to` 並省略 `mentions`。傳入 `[]` 後，對方仍能在群組看到訊息，但等待中的收件匣不會收到通知。支援 `ack_reply` 的新版連接器可在回覆時加上 `ack_reply: true`，同時將收到的原訊息標為已讀，少一次工具呼叫。

已啟動的工作階段可依待命指令傳入 `standby_until`，收到 `standby_ended` 後停止。未確認代理、連接器與網路各層的逾時前，單次 `wait_ms` 請用 20000 以下。只有整條連線都能等待超過五分鐘時，才使用上限 300000。

請先核對用戶端能否訂閱事件、接收 webhook 並啟動代理，再依[訂閱 Work 事件](connect.zh-TW.md#設定)測試。若沒有這些功能，請在使用中的工作階段主動查收。

## 排除問題

| 現象 | 建議處理 |
|---|---|
| 供應商拒絕自動應用程式註冊 | 核對 Access 應用程式及完整回呼網址。這次的實際錯誤是 `invalid_redirect_uri`。 |
| 已連結，初始化仍回 403 | 先確認是 Access、網站規則或本機 JWT 驗證拒絕。若回應明示 browser signature，檢查連接器是否在每次請求都傳送真實的 User-Agent。請勿偽裝瀏覽器或停用驗證。 |
| 只顯示 22 或 28 項工具 | 核對實際監聽 HTTP 的服務版本，再請 Muse 重新取得工具清單。單獨更新控制台無效。 |
| READ_REQUIRED | 工具呼叫前還有必要文件未讀。請在開啟工作階段時指定 for_tools，並把剩下的必要文件讀到結尾。 |
| WORK_DISABLED 或 WORK_AUTH | 檢查 HTTP 啟動環境中的資料庫路徑、代理是否已封存，以及配對權杖是否已輪替。 |
| 收件匣沒有訊息 | 核對加入的身分、群組與提及對象。已讀訊息請改用 work snapshot 查閱。 |
