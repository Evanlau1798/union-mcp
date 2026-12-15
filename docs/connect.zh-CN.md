# Union MCP 连接指南

让 ChatGPT、Gemini 和桌面 MCP 客户端连到同一台 Windows 电脑。请勿将密码或令牌贴到对话中。

请先确认用户需要哪条通道，保留目前可以正常使用的连接。全文见 https://union-mcp.evanlau1798.com/docs.zh-CN.md ，章节索引见 https://union-mcp.evanlau1798.com/llms.zh-CN.txt 。

密码、API 密钥和 Tunnel 令牌只在电脑上的控制台输入，不要贴到对话、终端记录或版本库。控制台仅供本机或受信任的私人网络使用。

## 安装与登录

1. 首次安装时，先检查 https://union-mcp.evanlau1798.com/install 的脚本，在 Windows x64 的 PowerShell 执行下方命令。程序会从 `%LOCALAPPDATA%\Union MCP` 启动。也可从 https://github.com/Evanlau1798/union-mcp/releases/latest 下载 Windows x64 ZIP，解压至可写入的文件夹，双击 `Union MCP.exe`。启动后请保留安装目录。已安装者请直接阅读“更新与迁移”。

`irm https://union-mcp.evanlau1798.com/install | iex`

2. 在终端设置账号，输入两次密码。开启 http://127.0.0.1:28330 登录。手机请使用电脑上“设置 → 区域网络”提供的 HTTPS 地址。
3. 选择“通道 → 新增通道”。若尚未安装所需的 Tunnel 客户端，确认来源与密码后，可以在控制台下载。

## 本机 stdio

1. 选择本机 stdio，输入通道名称并保存。
2. 将生成的 command、args 和 env 分别复制至桌面客户端的 MCP 设置。每个通道使用独立的状态目录，使用绝对路径，避免设置 UNION_MCP_HTTP_CONFIG。
3. 重新启动客户端，确认 tools/list 包含 context。标准输出仅供通信协议使用。

## ChatGPT

1. 在 https://platform.openai.com/settings/organization/tunnels 确认组织、项目和工作区，创建 Secure MCP Tunnel。记下通道 ID，创建仅有 Tunnels Read + Use 权限的执行密钥。
2. 在控制台新增 OpenAI 通道。选择官方的 openai-tunnel-client.exe，填入 ID 和密钥并启动。持续离线时，可用客户端的 doctor 命令检查生成的 YAML。
3. 在 ChatGPT 应用程序设置创建自定义 MCP 应用并选择隧道，在新对话中启用并验证工具。若没有菜单，请确认组织、方案和管理员权限。

## Cloudflare Tunnel 与 HTTP

1. 在 Cloudflare Zero Trust 创建自托管 Access 应用，使用专属的主机名，例如 mcp.example.com。Allow 策略只允许本人邮箱，请勿启用 Bypass。设置身份提供者与 MCP 所需的 Access OAuth。
2. 记下签发者 https://TEAM.cloudflareaccess.com 和应用程序 AUD。创建具名 Tunnel，将公开主机名指向 http://127.0.0.1:28329 。请勿使用控制台的 28330 端口。
3. 在控制台新增 HTTP Cloudflare 通道。输入 https://mcp.example.com 、签发者、AUD、邮箱和端口。公开地址不加路径或末尾斜线。选择 cloudflared.exe，在本机输入令牌并启动。
4. 未认证连接应收到 Access 登录提示或被拒绝。若匿名调用成功，立即停用路由。若授权后仍失败，核对 RS256、签发者、AUD、邮箱和系统时间。

## Gemini

1. 先完成 Cloudflare Tunnel 章节。前往 Gemini 设置，在已关联应用程序中新增自定义应用。
2. 输入 https://mcp.example.com/mcp 并经 Access 授权。用自动模式开新对话，选择应用并验证工具。
3. 升级后若有同步选项，请重新同步工具结构。确认替代连接通过验证后才移除原本连接。

如果 Gemini 提示重定向网址遭拒，先复制 Gemini 显示的重定向 URI，将完整网址加入该应用的受管理 OAuth 列表。保留 Access 身份限制。自动注册仍失败时，从经核对的 OAuth 服务器元数据取得注册端点，仅注册该回调地址。在 Gemini 的其他设置直接填入客户端 ID 和密钥，不要经由模型传递密钥。确认 MCP 网址、同步时间和工具列表后才停用旧连接。

## 验证与排错

请 AI 开启 Union MCP 会话、列出工具名称并关闭该会话，不读写任何文件。在流量页比对通道与时间。Tunnel 程序上线后，仍需确认身份验证成功。

分享验收记录时，请遮盖主机名和个人数据。更多设置可参考 https://github.com/Evanlau1798/union-mcp/blob/main/docs/web-mcp-setup.md

## 总览

从“在线通道”确认目前有哪些服务可用。想知道 AI 正在做什么，点击会话的数字即可查看时间轴。

在耗时图上点击特别高的长条，检查该次请求的执行内容。若想知道同一工具的其他请求是否也偏慢，点击常用工具列表中的名称，即可查看筛选后的流量。

## 流量

1. 先选通道，再输入工具名称或部分命令。搭配时间范围、异常、慢请求或包含图片等条件缩小范围。找不到时先清除筛选。
2. 阅读旧记录时可暂停更新。点击数据行或按 Enter，查看命令、工作目录、耗时、脱敏后的请求与响应，以及可用的图片。
3. 图片过期或未收集时，无法从回执还原原图。分享排错数据前请核对请求 ID、时间并遮蔽敏感内容。选择“回到最新”继续监控。

## 连接

选择近 1、5、15 或 60 分钟，同步调整时间轴和最近活动。点击密集的事件群组即可展开两次更新之间完成的短命令。要调查重复的 `job.status` 时，再展开轮询。

执行中和排队中的命令会置顶，完成后回到原本开始的时间位置。暂停画面可以仔细查看单笔记录，工作仍会继续。更早的记录请到“流量”查阅。

## 通道

桌面应用程序选本机 stdio，ChatGPT 选 OpenAI Tunnel，远程 HTTP 客户端可使用 Cloudflare。需要分开查看历史记录时，请为各客户端创建独立通道。

点击齿轮即可改名、指定颜色、置顶，或调整慢请求阈值与图片收集。只有受管通道可以在此编辑启动参数。外部通道请回到原本的客户端设置。暂停通道会阻挡新请求。

## 设置

在“外观”选择语言。自动模式会跟随 Windows 显示语言。手动选择后，已登录的设备会共用偏好。登录页依浏览器语言显示。

检查默认慢请求阈值与图片保留时间。截图可能包含私人数据，处理敏感内容前可关闭收集，并视需要清除已保存的图片。

手机连接时，先在电脑上选择可信任的私人网络并开启局域网连入。以手机开启显示的 HTTPS 网址，核对证书指纹后再登录。选择“永不”后，支持交接的更新会在重新验证原网络与端口后恢复连入，请再次核对指纹。限时分享或一般重启后需手动重开。

## 更新与迁移

1. 等待正在执行和排队的任务完成，保留既有数据目录与启动设置。到“设置”检查更新。v1.1.1 源码版会先编译一次。使用修正后的更新器时，若出现“转换为免编译版”即可选择。已使用 ZIP 版者直接更新签名安装包。
2. 若 v1.2.0 源码版使用 OpenAI Tunnel，旧更新器可能移除 Windows 路径中的反斜杠。上次若已回滚，请先确认原有服务正常。若结果不明，先核对记录，暂勿重试或手动删除维护锁。
3. 遇到上述 v1.2.0 情况时，从 https://github.com/Evanlau1798/union-mcp/releases/tag/v1.2.1 下载 `Union-MCP-win-x64.zip`，解压到独立临时目录，不要再启动一套服务。保持原控制台运行，直接在电脑上的解压根目录打开 PowerShell（不要通过 MCP），将下列示例路径换成既有数据目录内 `union-update.json` 的绝对路径。源码版通常位于原项目的 `.artifacts` 目录。

`& '.\runtime\node.exe' '.\runtime\scripts\update.mjs' 'C:\union-mcp\.artifacts\union-update.json' --migrate`

命令会验证最新正式安装包，停止已确认身份的受管程序（含控制台），并在原数据区安装，失败时提供回滚保护。重新登录后，逐条通道以只读操作验证。若外部 stdio 客户端仍指向旧路径，请一并更新。确认全部正常前请保留备份。

## 控制台恢复

1. 任务栏菜单会开启 https://union-mcp.evanlau1798.com/dashboard 。若浏览器阻挡本机网络访问，可直接在电脑开启 http://127.0.0.1:28330 或改用自定义端口。
2. 控制台无响应时，从官网选择修复，允许 `union-mcp://repair` 开启本机程序。依提示确认只重启控制台。若正在更新、端口被占用或程序身份不明，请先排查原因，勿终止其他程序。
3. 忘记密码时，使用本机登录页显示的命令。若使用 v1.2.1 启动器，请在登录页显示的固定可执行文件所在目录打开 PowerShell。源码版迁移后通常是 `.artifacts\updates\portable`，执行下方命令。只在本机提示时输入新账号和密码。

`& '.\Union MCP.exe' init-auth`
