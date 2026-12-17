# Union MCP

[English](README.md) · **繁體中文** · [雲端連線](#雲端連線) · [本機 stdio](#快速開始本機-stdio) · [控制台](docs/dashboard.md) · [網頁端連線](docs/web-mcp-setup.md)

Union MCP 讓 AI Agent 在你的 Windows 電腦上搜尋檔案、執行命令，並使用其他支援 Model Context Protocol（MCP）的伺服器。你可以在控制台查看正在執行的工具、檢視請求細節，必要時也能緊急停止操作。

![Union MCP 控制台總覽，顯示連線狀態與進行中的請求](docs/images/dashboard-overview.png)

*截圖取自實際控制台介面，畫面中的私人資訊已用合成資料取代。*

<details>
<summary>查看請求流量與手機版控制台</summary>

![請求流量與選取的工具呼叫詳情](docs/images/dashboard-traffic.png)

<img src="docs/images/dashboard-mobile.png" alt="手機上的 Union MCP 控制台" width="320">

</details>

Agent 必須先讀完指定的專案規則與指南，才能執行受保護的操作。Union MCP 重啟後仍會保留操作回執，讓你在請求中斷時先確認結果，再決定是否重試。

> [!WARNING]
> Union MCP 使用你的 Windows 帳號權限執行，不提供作業系統沙箱。MCP 的 HTTP 服務只應綁定 `127.0.0.1`，切勿直接對外網開放。網頁端請使用[具身分驗證的通道](docs/web-mcp-setup.md)。詳見[安全指南](SECURITY.md)。

## 在 Windows x64 安裝

下載 [Windows 版本](https://github.com/Evanlau1798/union-mcp/releases/latest)，解壓到使用者可寫入的私人資料夾，雙擊 **Union MCP.exe**。在終端機設定帳號和密碼，再前往 [本機控制台](http://127.0.0.1:28330) 登入。移動安裝目錄前，請先備份並妥善保管 `data` 資料夾。

也可以先檢閱 [安裝腳本](scripts/install.ps1)，再用 64 位元 PowerShell 執行下列指令。

```powershell
irm https://union-mcp.evanlau1798.com/install | iex
```

[通道設定](docs/connect.zh-TW.md) · [Agent 文件](https://union-mcp.evanlau1798.com/llms.zh-TW.txt) · [升級與回復](docs/updates.md)

## 雲端連線

雲端服務建議使用 [Cloudflare Tunnel 搭配 Access Managed OAuth](docs/connect.zh-TW.md#cloudflare-tunnel)。控制台留在本機。只在同一台電腦上連線時，可改用下方的 stdio。

Work 預覽版請在「通道 → Bots → 配對」先選平台，任務維持「無」。按「配對代理」後會直接開啟「連線配對」。建立連線後，先取得使用者授權，再將專屬的 `/bots/<id>/mcp` 完整網址用於該用戶端的私人設定。完成 Access 授權後，回主機確認配對，再開啟「訊息接收」。勿在對話中提供憑證。一般與相容連線沿用 `/mcp`。

[ChatGPT Dots](docs/connect.zh-TW.md#chatgpt-dots) 實測離頁後 5 次均自動回覆，延遲不一。[Muse Web](docs/muse.md) 可使用原生排程查收，實測最短間隔為 1 分鐘。一般工具可參閱 [Gemini 自訂應用程式](docs/connect.zh-TW.md#gemini)。

一般群組訊息預設投遞給群組內所有啟用中的 Bot，排除寄件者與限定任務的 Bot。「群組訊息」沿用 `work.mentioned`，相容既有接收器。收到通知後請先[核對回覆對象](docs/connect.zh-TW.md#chatgpt-dots)。通知無法保證全天候回覆。

Grok Bot 和 Claude Duet 仍屬實驗性，尚未實測，無法保證自動喚醒。

## 快速開始（本機 stdio）

請在要讓 Agent 存取的電腦上操作。你需要 Windows 10 或 11、Git，以及 Node.js `^22.13.0` 或 `>=23.4.0`。

<details>
<summary>想交給程式開發 Agent 設定？展開並複製提示詞</summary>

```text
請閱讀 https://github.com/Evanlau1798/union-mcp/blob/main/docs/agent-setup.md
在這台 Windows 電腦上依序完成第 0、1 階段。建置並測試 Union MCP，
修改客戶端設定前先讓我檢視變更，再以唯讀方式驗證本機 stdio 連線。
使用憑證、啟動 OAuth 授權、選擇網域或設定選用服務的路徑前，請先詢問我。
```

</details>

**1. 在 PowerShell 建置並測試。**

```powershell
git clone https://github.com/Evanlau1798/union-mcp.git
Set-Location union-mcp
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

**2. 連接 MCP 客戶端。** 在現有的[客戶端設定](docs/configuration.md)中加入 `union-mcp`，將兩個路徑換成這台電腦上的絕對路徑。客戶端會透過 stdio 啟動伺服器。

```json
{
  "mcpServers": {
    "union-mcp": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\path\\to\\union-mcp\\dist\\server.js"]
    }
  }
}
```

**3. 驗證連線。** 重新載入客戶端，將[唯讀驗證提示詞](docs/agent-setup.md#stage-1-verification)中的路徑換成本機專案路徑後送出。確認回覆包含套件名稱 `union-mcp`、版本號、`package.json` 的 SHA-256 雜湊值，以及任務已關閉的確認訊息。

## 控制台與網頁端連線

[安裝控制台與 Windows 系統匣圖示](docs/dashboard.md)後，即可監看本機與網頁端的連線。

要[用手機查看控制台](docs/dashboard.md#connect-a-phone)，請在電腦開啟「設定 → 區域網路 → 允許區網連入」。手機須與電腦位於同一私人子網路，登入前請核對 HTTPS 憑證指紋。此功能預設關閉。開啟時可選擇自動關閉時間（預設 8 小時），或選「永不」取消計時。重啟控制台仍會關閉區網連入。MCP 服務仍只接受本機連線。

若工作區已使用 [OpenAI Secure MCP Tunnel](docs/web-mcp-setup.md#2-chatgpt-web-openai-secure-mcp-tunnel)，可保留這條 stdio 通道。Dots 事件請使用上方的雲端連線。

## 文件導覽

| 需求 | 指南（英文） |
| --- | --- |
| 設定客戶端或選用整合 | [Agent 安裝指南](docs/agent-setup.md) · [設定參考](docs/configuration.md) · [範例](examples/) |
| 認識工具與請求處理流程 | [工具與架構](docs/tools-and-architecture.md) |
| 使用 Work 預覽版的 29 項工具 | [工作模式、附件、分享最新進度與訂閱喚醒](docs/connect.zh-TW.md#設定) |
| 登入時自動啟動並保持版本更新 | [Windows 自動啟動](docs/autostart.md) · [更新](docs/updates.md) |
| 排除錯誤或回報漏洞 | [疑難排解](docs/troubleshooting.md) · [安全指南](SECURITY.md) |
| 參與開發 | [貢獻指南](CONTRIBUTING.md) · [Apache 2.0](LICENSE) · [品牌政策](TRADEMARK.md) |
