# Union MCP

[English](README.md) | [繁體中文](README.zh-TW.md)

[![Node.js](https://img.shields.io/badge/node-%3E%3D22.13%20%7C%7C%20%3E%3D23.4-339933)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6)](https://www.typescriptlang.org/)
[![MCP Tools](https://img.shields.io/badge/MCP-22%20fixed%20tools-111827)](https://modelcontextprotocol.io/)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D4)](docs/configuration.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> [!NOTE]
> Union MCP 在您的 Windows 電腦上執行。請依照 [Windows 安裝指南](docs/agent-setup.md)完成設定，透過本機 stdio 連線，再執行[唯讀連線檢查](docs/agent-setup.md#stage-1-verification)。
>
> 託管服務操作的是其所在的主機。若要讓 ChatGPT 或 Gemini 連接您的電腦，請在該電腦執行 Union MCP，並依照[具備認證的網頁端設定指南](docs/web-mcp-setup.md)完成串接。

獨立、輕量的原生本機 Model Context Protocol（MCP）宿主。在執行任何受保護操作前強制完整交付專案規則與能力指南，具備跨重啟持久操作回執與輸出緩衝，不依賴虛擬 OS、WSL 或容器沙箱，讓本機與網頁端 AI Agent（ChatGPT、Gemini、Claude、Cursor、Codex）安全且可控地操作您的 Windows 電腦。

> [!WARNING]
> **安全邊界**：Union MCP 直接以執行 `node dist/server.js` 的本機作業系統帳號權限運作，**不是**作業系統沙箱。切勿將本機 HTTP 服務直接暴露到公開網路；HTTP 模式僅綁定 `127.0.0.1`，並須搭配 Cloudflare Tunnel 與 Cloudflare Access OAuth（或在 ChatGPT 端使用 OpenAI Secure MCP Tunnel 串接 stdio）。詳見 [SECURITY.md](SECURITY.md)。

---

## 交由 AI Agent 自動安裝與設定

GitHub 正式 Release 更新提示、手動發佈 workflow 與具備啟動失敗回退的更新腳本，請參閱 [docs/updates.md](docs/updates.md)（英文）。

如果您使用程式碼 Agent（Claude Code、Codex、Cursor、Antigravity 等），可直接複製以下提示詞，讓 Agent 依精簡設定手冊自動完成下載、建置、測試與本機設定：

```text
請閱讀 https://github.com/Evanlau1798/union-mcp/blob/main/docs/agent-setup.md（或在 clone 後閱讀 docs/agent-setup.md），並逐步在此 Windows 電腦上完成 Union MCP 的安裝、建置、測試與設定。遇到需要帳號憑證、OAuth 授權、網域或可選 Provider 路徑時，請先停下來詢問我。
```

完整 Agent 操作流程請參閱 [docs/agent-setup.md](docs/agent-setup.md)（英文）。

---

## 核心特色

- **文件優先閱讀門檻（Document-First Gate）**：Agent 必須先開啟任務 `context`，並透過游標完整讀完核心規則、專案規則（`AGENTS.md`／`AGENTS.override.md`）與對應能力指南至 EOF，才允許執行受保護的檔案、程序或外部 Provider 操作。每次續讀與操作准入皆以 SHA-256 驗證實際檔案內容。
- **原生 Windows 執行、零虛擬層**：直接在原生 Node.js 上支援 Windows 磁碟機與 UNC 路徑、精確可執行檔＋參數啟動、已發現 PowerShell／Shell 指令、互動式 `stdin`、完整輸出 spool 與所屬程序樹取消，不啟動 WSL、Bash 模擬或額外沙箱。
- **持久回執與操作去重**：所有具副作用操作均須提供穩定的 `operation_id`，以內建 SQLite（`node:sqlite`）程序間鎖持久化保存回執，杜絕 `unknown` 結果被靜默重送，並支援服務重啟後查詢原回執。
- **固定 22 工具介面**：公開 9 個唯讀工具與 13 個寫入／動作工具，涵蓋檔案、原生程序、Skills、下游 MCP 伺服器（stdio 與限定 loopback 的 Streamable HTTP，含多專案 Unity 綁定）、Codex 既有會話、Ego Browser、Desktop 操作以及 Antigravity 唯讀歷史查詢。
- **本機 stdio 與受認證遠端 HTTP**：預設透過 `stdio` 供本機 MCP Client 與 OpenAI Secure MCP Tunnel 使用；設定 `UNION_MCP_HTTP_CONFIG` 後則啟動僅監聽 `127.0.0.1` 的 stateless Streamable HTTP 伺服器（`POST /mcp`），驗證 Cloudflare Access RS256 JWT，供 Gemini 網頁端安全連線。
- **防重複 Windows 登入自動啟動**：內附原生 PowerShell 工作排程器腳本，以跨 session 使用者 mutex、可執行檔＋參數識別、程序樹 port 檢查與 Windows DPAPI 憑證解密，僅補啟缺少的服務元件。
- **本機監控、緊急控制 Dashboard 與 Windows 工作列常駐圖示**：獨立綁定 `127.0.0.1` 的本機認證控制面板（`node dist/dashboard.js`）搭配原生編譯極輕量工作列圖示（`dist/union-tray.exe`，零額外依賴），支援 `npm.cmd run tray:install` 一鍵完成帳密初始化、開機常駐與開始功能表回復捷徑；透過共享 SQLite WAL 即時聚合所有獨立 HTTP 與 `stdio` 實例的活躍 `context`、背景工作與脫敏請求流，並具備持久化全域急停、單通道熔斷、Write-Only DPAPI 憑證寫入與平行兄弟服務通道管理。詳見 [docs/dashboard.md](docs/dashboard.md)。

---

## 系統架構

```mermaid
flowchart LR
    subgraph Clients["MCP 客戶端"]
        Local["本機 MCP 客戶端 (Claude / Cursor / Codex)"]
        ChatGPT["ChatGPT 網頁端"]
        Gemini["Gemini 網頁端"]
    end

    subgraph Transports["安全傳輸層"]
        Stdio["本機 stdio"]
        OpenAITunnel["OpenAI Secure MCP Tunnel (stdio)"]
        CFTunnel["Cloudflare Tunnel + Access OAuth (RS256 JWT)"]
    end

    subgraph Host["Union MCP Host (Node.js)"]
        Gate["文件優先門檻 + Context 狀態管理"]
        Store["持久回執 + SQLite 鎖 + 輸出 Spool"]
    end

    subgraph Capabilities["內建與可選 Provider"]
        Native["檔案、搜尋、原生程序、工作、Skills"]
        Downstream["下游 MCP (stdio / loopback HTTP)"]
        History["Antigravity 唯讀歷史"]
        Optional["可選：Codex、Ego Browser、agent-desktop / cua-driver"]
    end

    Local --> Stdio --> Gate
    ChatGPT --> OpenAITunnel --> Gate
    Gemini --> CFTunnel --> Gate
    Gate <--> Store
    Gate --> Native
    Gate --> Downstream
    Gate --> History
    Gate --> Optional
```

---

## 快速開始（本機 stdio）

### 環境需求

- **作業系統**：Windows 10 或 Windows 11（主要測試平台；非 Windows 環境尚未完整驗證）
- **Node.js**：`^22.13.0` 或 `>=23.4.0`（需使用免旗標內建 `node:sqlite`；不支援 Node 20）

### 1. 下載、建置與測試

於原生 PowerShell 執行：

```powershell
git clone https://github.com/Evanlau1798/union-mcp.git
cd union-mcp
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

### 2. 設定本機 MCP 客戶端

在您的 MCP 客戶端設定檔中指向編譯完成的 `dist\server.js` 絕對路徑（範本見 [examples/mcp-client.example.json](examples/mcp-client.example.json)）：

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

> [!NOTE]
> 未設定 `UNION_MCP_HTTP_CONFIG` 時直接執行 `node dist\server.js` 會啟動 stdio MCP 伺服器並等待來自 `stdin` 的 JSON-RPC 請求，請勿當作互動式命令列使用。`stdout` 僅保留協定內容，診斷輸出會寫至 `stderr`。

### 3. 以唯讀提示詞驗證連線

連線完成後，於 MCP 客戶端送出以下提示詞（將路徑改為您本機的專案路徑）：

```text
請透過 Union MCP 驗證連線，這次只執行唯讀操作，不修改檔案或啟動程式：

1. 呼叫 context(action="open", cwd="C:/path/to/union-mcp", task="Read-only setup check")。
2. 依回傳的 required_documents 使用 read 搭配 next_cursor 完整讀到 EOF。
3. 讀取 C:/path/to/union-mcp/package.json，回報套件名稱、版本號與完整 snapshot 的 SHA-256。
4. 呼叫 task_close 關閉此 context，回報 context_id、closed 與 owned_jobs。

請勿執行命令、寫入檔案或操作桌面／瀏覽器工具。
```

成功時應取得真實 `context_id`、正確的套件欄位與 SHA-256 雜湊值，以及 `closed: true`。

---

## 工具目錄（固定 22 個工具）

Union MCP 公開固定工具目錄（`catalog_revision: union-mcp-0.7.0`）。未設定對應環境變數的可選外部 Provider 會保持停用狀態，不會在啟動時擅自拉起外部程式。

| 分類 | 工具名稱 | 存取性質 | 必讀指南 | 說明 |
|---|---|---|---|---|
| **Context 與門檻** | `context`、`read`、`task_close` | 混合 | `core` ＋ 專案規則 | 開啟任務範圍、透過游標續讀文件與檔案、釋放 snapshot 與專屬資源 |
| **探索與 Skills** | `discover` | 唯讀 | `core`（＋ `guide:skills`） | 查詢工具 schema、本機與自訂 skill 目錄、匯入 MCP 預覽，不啟動 Provider |
| **原生檔案** | `search`、`write`、`edit` | 讀寫 | `core` ＋ 專案規則 | UTF-8 搜尋與原子寫入／編輯，支援 `operation_id` 去重與 `expected_sha256` 衝突保護 |
| **原生程序** | `run`、`job` | 動作 | `guide:native-exec`、`guide:output` | 執行精確可執行檔或已發現 Shell（`oneshot`／`interactive`／`service`），含輸出 spool 與程序樹取消 |
| **下游 MCP** | `mcp` | 動作 | `guide:mcp` | 無副作用預覽 JSON／TOML 設定；連線 stdio 或 loopback Streamable HTTP 伺服器（含多專案 Unity） |
| **Codex 會話** | `codex_list`、`codex_status`、`codex_read`、`codex_send`、`codex_resume`、`codex_stop`、`codex_watch` | 讀／控 | `guide:codex` | 可選；查詢與控制既有 Codex Desktop 與 Windows daemon thread，不觸發自動 Compact |
| **瀏覽器** | `browser_use` | 動作 | `guide:browser`、`guide:native-exec` | 可選；讀完安裝版指南後，於明確指定的 Ego Browser TaskSpace 執行受控 JavaScript |
| **桌面操作** | `computer_use` | 動作 | `guide:desktop`、`guide:native-exec`、`guide:mcp` | 可選；固定版本 `agent-desktop`（1.3.1）與輔助 `cua-driver`（0.70.7），明確區分背景與前景通道 |
| **Antigravity 歷史** | `antigravity_list`、`antigravity_status`、`antigravity_read` | 唯讀 | `guide:antigravity` | 讀取本機 SQLite WAL 已提交公開訊息（涵蓋 `app`、`ide`、`cli`）；不連線、不喚醒、不控制會話 |

完整工具契約、容量上限與協定細節請見 [docs/tools-and-architecture.md](docs/tools-and-architecture.md)。

---

## 網頁端遠端連線（ChatGPT 與 Gemini）

Union MCP 同時支援兩大網頁端 AI 平台，採各自對應的私有安全連線方案：

| 平台 | 建議傳輸方案 | 本機後端模式 | 設定教學 |
|---|---|---|---|
| **ChatGPT 網頁端** | OpenAI Secure MCP Tunnel | `stdio` 後端 | [docs/web-mcp-setup.md](docs/web-mcp-setup.md#2-chatgpt-web-openai-secure-mcp-tunnel) |
| **Gemini 網頁端** | Cloudflare Tunnel ＋ Cloudflare Access OAuth | Loopback HTTP（`POST /mcp`） | [docs/web-mcp-setup.md](docs/web-mcp-setup.md#3-gemini-web-cloudflare-tunnel--access-oauth) |

上述服務可搭配內建的 Windows 登入自動啟動腳本運作，詳見 [docs/autostart.md](docs/autostart.md)。

---

## 說明文件導覽

完整文件以英文維護，位於 `docs/` 與 `examples/`：

| 文件 | 說明 |
|---|---|
| [docs/agent-setup.md](docs/agent-setup.md) | 供 AI Agent 使用的精簡分階段安裝與設定手冊（含憑證與安全邊界） |
| [docs/configuration.md](docs/configuration.md) | 完整環境變數參考、本機 MCP 客戶端設定、Skills 與所有可選 Provider 設定 |
| [docs/web-mcp-setup.md](docs/web-mcp-setup.md) | ChatGPT（OpenAI Tunnel）與 Gemini（Cloudflare Tunnel＋Access）從零開始完整教學、驗證提示詞與已知平台限制 |
| [docs/autostart.md](docs/autostart.md) | Windows 工作排程器登入自動啟動、防重複啟動腳本與 DPAPI 憑證加密教學 |
| [docs/dashboard.md](docs/dashboard.md) | 本機監控與控制 Dashboard 安裝、認證初始化、急停熔斷與通道管理指南 |
| [docs/tools-and-architecture.md](docs/tools-and-architecture.md) | 22 工具詳細契約、文件優先門檻流程、持久回執、輸出 spool 與容量／安全上限 |
| [docs/troubleshooting.md](docs/troubleshooting.md) | 常見錯誤碼、遠端連線、Schema 同步與各 Provider 排錯對照表 |
| [examples/](examples/) | 去識別化設定範本（MCP Client、HTTP、Skill 來源、啟動腳本、Windows 自啟動） |
| [SECURITY.md](SECURITY.md) | 信任模型、認證機制與安全漏洞私密回報流程 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 開發環境、測試規範與 Pull Request 檢查清單 |

---

## 開發與測試

```powershell
npm.cmd run typecheck        # 嚴格 TypeScript 型別檢查
npm.cmd run build            # 編譯 TypeScript 至 dist/
npm.cmd run dashboard:build  # 編譯 Liquid Glass Dashboard 前端至 dist/dashboard-public/
npm.cmd test                 # 快速核心測試套件（34 支檔案，平行執行）
npm.cmd run test:ops         # Windows 自啟動／DPAPI／原生 UIA／GUI／更新器實機測試（序列化）
npm.cmd run test:all         # 完整執行快速套件與 Windows 實機維運套件
```

---

## 授權條款

本專案採用 [MIT License](LICENSE) 授權。
