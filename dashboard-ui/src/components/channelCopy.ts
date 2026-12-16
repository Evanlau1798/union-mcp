import { languageState } from '@/i18n';

const copy = {
  browser: ['使用 Ego Browser（選填）','Use Ego Browser (optional)','使用 Ego Browser（选填）','Ego Browser を使う（任意）'],
  found: ['使用偵測到的路徑','Use detected path','使用检测到的路径','検出したパスを使用'],
  browserHint: ['填入路徑即允許此通道操作已登入的瀏覽器。只在信任連線端時啟用。','Adding a path lets this channel use your signed-in browser. Enable only for trusted clients.','填写路径即允许此通道操作已登录的浏览器。仅在信任客户端时启用。','パスを指定すると、ログイン中のブラウザーをこのチャンネルから操作できます。信頼できる接続先にのみ許可してください。'],
  next: ['下一步', 'Next', '下一步', '次へ'],
  back: ['上一步', 'Back', '上一步', '戻る'],
  changeWake: [
    '更改通知設定後需重新啟用 Muse 通知。清空來源並儲存即可停用。',
    'Re-enable Muse notifications after changing these settings. Clear the origin and save to disable them.',
    '更改通知设置后需重新启用 Muse 通知。清空来源并保存即可停用。',
    '設定変更後は Muse の通知を再度有効にしてください。オリジンを消して保存すると無効になります。',
  ],
  first: [
    '新增通道，讓雲端用戶端透過 Cloudflare 連線，或讓這台電腦上的應用程式使用 stdio。',
    'Add a channel for cloud clients via Cloudflare or use stdio for apps on this computer.',
    '新增通道，让云端客户端通过 Cloudflare 连接，或让这台电脑上的应用使用 stdio。',
    'クラウドからは Cloudflare 経由で、この PC のアプリからは stdio で接続できます。チャンネルを追加してください。',
  ],
  route: ['1 · 指定 Tunnel 路由', '1 · Tunnel route', '1 · 指定 Tunnel 路由', '1 · Tunnel のルート'],
  access: ['2 · 設定 Cloudflare Access', '2 · Cloudflare Access', '2 · 设置 Cloudflare Access', '2 · Cloudflare Access の設定'],
  tunnel: ['3 · 啟動與通知', '3 · Startup and notifications', '3 · 启动与通知', '3 · 起動と通知'],
  public_url: [
    '填入 Access 保護的公開主機網址，只填 https:// 與主機名稱，省略 /mcp。',
    'Use the public hostname protected by Access. Include https:// and omit /mcp.',
    '填写 Access 保护的公开主机网址，只填 https:// 和主机名，省略 /mcp。',
    'Access で保護する公開ホスト名を https:// から入力します。/mcp は不要です。',
  ],
  port: [
    '選空閒埠，讓 Tunnel 的 HTTP 服務指向下方位址。請勿使用控制台的 28330。',
    'Choose a free port and point the tunnel’s HTTP service to the address below. Avoid dashboard port 28330.',
    '选择空闲端口，将 Tunnel 的 HTTP 服务指向下方地址。请勿使用控制台的 28330。',
    '空きポートを選び、Tunnel の HTTP サービスを下記の宛先に向けます。管理画面の 28330 は使わないでください。',
  ],
  allowed_email: [
    '填入此應用程式的 Allow 原則允許、且你用來登入 Access 的信箱。此處無需信箱密碼。',
    'Use the email you sign in to Access with. The app’s Allow policy must include it. No email password is needed here.',
    '填写此应用的 Allow 策略允许且你用来登录 Access 的邮箱。此处无需邮箱密码。',
    'このアプリの Allow ポリシーで許可した Access ログイン用メールアドレスを入力します。メールのパスワードは不要です。',
  ],
  otp: [
    '想免密碼登入？在 Zero Trust → Integrations → Identity providers 新增 One-time PIN，並允許此應用程式使用。登入時到信箱收取一次性驗證碼。',
    'For passwordless login, add One-time PIN under Zero Trust → Integrations → Identity providers and allow it for this app. Access emails you a code at sign-in.',
    '想免密码登录？在 Zero Trust → Integrations → Identity providers 添加 One-time PIN，并允许此应用使用。登录时到邮箱收取一次性验证码。',
    'パスワードなしでログインするには、Zero Trust → Integrations → Identity providers で One-time PIN を追加し、このアプリで許可します。ログイン時にメールでコードを受け取ります。',
  ],
  issuer: [
    '到 Zero Trust → Settings → Team name and domain 取得團隊網域，前面加上 https://。',
    'Find the team domain under Zero Trust → Settings → Team name and domain. Prefix it with https://.',
    '到 Zero Trust → Settings → Team name and domain 获取团队域名，前面加上 https://。',
    'Zero Trust → Settings → Team name and domain のチームドメインに https:// を付けます。',
  ],
  audience: [
    '到 Zero Trust → Access controls → Applications，編輯此主機的應用程式，在 Additional settings 複製 Application Audience (AUD) Tag。',
    'Go to Zero Trust → Access controls → Applications. Edit the app for this hostname and copy the Application Audience (AUD) Tag from Additional settings.',
    '到 Zero Trust → Access controls → Applications，编辑此主机的应用，在 Additional settings 复制 Application Audience (AUD) Tag。',
    'Zero Trust → Access controls → Applications で対象ホストのアプリを編集し、Additional settings から Application Audience (AUD) Tag をコピーします。',
  ],
  external: ['使用現有的外部 Tunnel', 'Use an existing external tunnel', '使用现有的外部 Tunnel', '既存の外部 Tunnel を使う'],
  externalHelp: [
    '讓現有路由指向第 1 步的本機位址。此通道只管理 HTTP 服務，無需權杖，也不會啟動另一個 cloudflared。',
    'Point the existing route to the local address in step 1. This channel manages only HTTP. It needs no token and won’t start another cloudflared.',
    '将现有路由指向第 1 步的本机地址。此通道只管理 HTTP 服务，无需令牌，也不会启动另一个 cloudflared。',
    '既存のルートを手順 1 のローカルアドレスに向けます。このチャンネルは HTTP のみを管理します。トークンは不要で、別の cloudflared は起動しません。',
  ],
  managed: [
    '若要由控制台啟動 Tunnel，請指定主機上的官方執行檔。從 Tunnel 的安裝指令取得權杖，只在此填入權杖本身。',
    'To start the tunnel here, choose the official executable on the host. From the tunnel installation command, enter only the token in the field below.',
    '若要由控制台启动 Tunnel，请指定主机上的官方可执行文件。从 Tunnel 的安装命令获取令牌，只在此填写令牌本身。',
    'ここから Tunnel を起動するには、ホスト上の公式実行ファイルを指定します。Tunnel のインストールコマンドからトークンだけを下の欄に入力します。',
  ],
  supplied: [
    '已指定路徑。儲存時會檢查主機上的檔案。',
    'Path provided. The host will check the file when you save.',
    '已指定路径。保存时会检查主机上的文件。',
    'パスを指定しました。保存時にホスト上のファイルを確認します。',
  ],
  detect: [
    '未自動偵測到路徑。可自行貼上，或從官方 GitHub 安裝。',
    'No path detected. Paste a path or install from the official GitHub release.',
    '未自动检测到路径。可自行粘贴，或从官方 GitHub 安装。',
    'パスを検出できません。直接貼り付けるか、公式 GitHub からインストールしてください。',
  ],
  wake: ['設定 Muse 主動通知（選填）', 'Set up Muse notifications (optional)', '设置 Muse 主动通知（选填）', 'Muse の通知を設定（任意）'],
  wakeHost: ['通知專用 HTTPS 來源', 'Dedicated HTTPS origin', '通知专用 HTTPS 来源', '通知専用の HTTPS オリジン'],
  wakePort: ['通知連接埠', 'Notification port', '通知端口', '通知ポート'],
  wakeHelp: [
    '選填。使用另一個主機名稱，不加埠號或路徑。只把 /event 轉送到下方位址，保留原始 Host，維持 MCP 的 Access 限制。',
    'Optional. Use a separate hostname without a port or path. Forward only /event to the address below. Preserve the original Host and keep MCP Access restrictions in place.',
    '选填。使用另一个主机名，不加端口或路径。只把 /event 转发到下方地址，保留原始 Host，维持 MCP 的 Access 限制。',
    '任意です。別のホスト名をポートとパスなしで指定し、/event だけを下記に転送します。元の Host と MCP の Access 制限を維持してください。',
  ],
  invalidWake: [
    '請使用不同於 MCP 的 HTTPS 主機和空閒的通知埠。',
    'Use a separate HTTPS host and a free port for notifications.',
    '请使用不同于 MCP 的 HTTPS 主机和空闲通知端口。',
    'MCP とは別の HTTPS ホストと空きポートを指定してください。',
  ],
  guide: ['GitHub 連線指南', 'GitHub setup guide', 'GitHub 连接指南', 'GitHub 接続ガイド'],
  agent: ['請 Agent 協助設定', 'Get help from an agent', '请 Agent 协助设置', 'エージェントに設定を依頼'],
  copy: ['複製給 Agent 的提示', 'Copy agent prompt', '复制给 Agent 的提示', 'エージェント用の指示をコピー'],
  copied: ['已複製提示', 'Prompt copied', '已复制提示', '指示をコピーしました'],
  prompt: [
    '請依下方 GitHub 指南，使用 Ego Browser 在獨立 TaskSpace 開啟本機 Union MCP 控制台，協助我新增通道。先核對現有設定，變更或啟動前請先取得我的確認。',
    'Follow the GitHub guide below. Use Ego Browser in a dedicated TaskSpace to open the local Union MCP dashboard and help me add a channel. Check existing settings and ask before changes or startup.',
    '请按下方 GitHub 指南，使用 Ego Browser 在独立 TaskSpace 打开本机 Union MCP 控制台，协助我新增通道。先核对现有设置，更改或启动前请先征得我的同意。',
    '下記の GitHub ガイドに沿って、Ego Browser の専用 TaskSpace でローカルの Union MCP 管理画面を開き、チャンネルの追加を手伝ってください。既存の設定を確認し、変更や起動の前に私の許可を得てください。',
  ],
  routePrompt: [
    '在 Cloudflare Zero Trust 核對 Access 的登入信箱、Issuer、AUD 與 Tunnel 的本機埠。保留 Access 限制，勿公開控制台。',
    'Use Cloudflare Zero Trust to check the Access sign-in email, Issuer, AUD and tunnel’s local port. Keep Access restrictions and the dashboard private.',
    '在 Cloudflare Zero Trust 核对 Access 的登录邮箱、Issuer、AUD 与 Tunnel 的本机端口。保留 Access 限制，勿公开控制台。',
    'Cloudflare Zero Trust で Access のメールアドレス、Issuer、AUD と Tunnel のローカルポートを確認します。Access の制限を維持し、管理画面は公開しないでください。',
  ],
  musePrompt: [
    '另為 Muse 使用獨立的 HTTPS 主機，只把 /event 轉送到指定的本機通知埠，保留原始 Host。',
    'For Muse, use a separate HTTPS host. Forward only /event to the selected loopback notification port and preserve the original Host.',
    '另为 Muse 使用独立的 HTTPS 主机，只把 /event 转发到指定的本机通知端口，保留原始 Host。',
    'Muse には専用の HTTPS ホストを使い、/event だけを指定のループバック通知ポートに転送します。元の Host を維持してください。',
  ],
  reuse: [
    '沿用現有外部 Tunnel，勿啟動第二個 cloudflared 或索取權杖。',
    'Reuse the external tunnel. Never start another cloudflared or request a token.',
    '沿用现有外部 Tunnel，勿启动第二个 cloudflared 或索取令牌。',
    '既存の外部 Tunnel を使い、別の cloudflared を起動したりトークンを求めたりしないでください。',
  ],
  secrets: [
    '遇到登入或顯示憑證時請暫停並交給我操作。不要索取、讀取、截圖、記錄或傳送密碼、驗證碼、Cookie、JWT、API 金鑰或權杖。完成後請用不含機密的結果確認連線。',
    'Pause and hand control to me for login or credential screens. Never request, read, capture, log or transmit passwords, codes, cookies, JWTs, API keys or tokens. Verify connectivity and report only non-sensitive results.',
    '遇到登录或显示凭据时请暂停并交给我操作。不要索取、读取、截图、记录或传送密码、验证码、Cookie、JWT、API 密钥或令牌。完成后请用不含机密的结果确认连接。',
    'ログインや認証情報の画面では操作を私に戻してください。パスワード、認証コード、Cookie、JWT、API キー、トークンを要求、閲覧、撮影、記録、送信しないでください。接続を確認し、機密情報を含まない結果だけを報告してください。',
  ],
} satisfies Record<string, [string, string, string, string]>;

export function channelText(key: keyof typeof copy) {
  return copy[key][{ 'zh-TW': 0, en: 1, 'zh-CN': 2, ja: 3 }[languageState().resolved]];
}
