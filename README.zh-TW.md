# Union MCP

[English](README.md) · **繁體中文** · [雲端連線](#雲端連線) · [本機 stdio](#快速開始本機-stdio) · [控制台](docs/dashboard.md) · [網頁端連線](docs/web-mcp-setup.md)

Union MCP 讓 AI Agent 在你的 Windows 電腦上搜尋檔案、執行命令，並使用其他支援 Model Context Protocol（MCP）的伺服器。你可以在控制台查看正在執行的工具、檢視請求細節，必要時也能緊急停止操作。

![Union MCP 控制台總覽，顯示連線狀態與進行中的請求](docs/images/dashboard-overview.png)

*以下截圖及上方總覽取自舊版控制台，畫面中的私人資訊已用合成資料取代。*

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

將 `https://mcp.example.com/mcp` 換成自己受保護的網址，再依 [ChatGPT Dots](docs/connect.zh-TW.md#chatgpt-dots)、[Muse Web](docs/muse.md) 或 [Gemini](docs/connect.zh-TW.md#gemini) 的步驟連線。請勿在對話中提供密碼、金鑰或權杖。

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

在「設定 → AI 連接」管理通道。要查昨天的指令，請到「活動」輸入關鍵字並選「查全部紀錄」。控制台關閉時，從 Windows 開始選單開啟「Union MCP」即可恢復，無須重開機。若仍無法使用，請開啟「Union MCP 維護」檢查安裝。

要[用手機查看控制台](docs/dashboard.md#connect-a-phone)，請在電腦開啟「設定 → 進階 → 區域網路 → 允許區網連入」。手機須與電腦位於同一私人子網路，登入前請核對 HTTPS 憑證指紋。此功能預設關閉。開啟時可選擇自動關閉時間（預設 8 小時），或選「永不」取消計時。重啟控制台仍會關閉區網連入。MCP 服務仍只接受本機連線。

ChatGPT 也能透過 [OpenAI Secure MCP Tunnel](docs/web-mcp-setup.md#2-chatgpt-web-openai-secure-mcp-tunnel) 連接本機 stdio 服務，無須準備網域。使用網頁版時，請在外掛程式[新增自訂 MCP 伺服器並選取通道](docs/connect.zh-TW.md#chatgpt--openai-tunnel)。

## 文件導覽

| 需求 | 指南（英文） |
| --- | --- |
| 設定客戶端或選用整合 | [Agent 安裝指南](docs/agent-setup.md) · [設定參考](docs/configuration.md) · [範例](examples/) |
| 認識工具與請求處理流程 | [工具與架構](docs/tools-and-architecture.md) |
| 登入時自動啟動並保持版本更新 | [Windows 自動啟動](docs/autostart.md) · [更新](docs/updates.md) |
| 排除錯誤或回報漏洞 | [疑難排解](docs/troubleshooting.md) · [安全指南](SECURITY.md) |
| 參與開發 | [貢獻指南](CONTRIBUTING.md) · [Apache 2.0](LICENSE) · [品牌政策](TRADEMARK.md) |
