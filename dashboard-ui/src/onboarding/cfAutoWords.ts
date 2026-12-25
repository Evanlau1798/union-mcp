import { languageState } from '@/i18n';

export const CLOUDFLARE_TOKEN_TEMPLATE_URL =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' +
  encodeURIComponent(JSON.stringify([
    { key: 'argotunnel', type: 'edit' },
    { key: 'access', type: 'edit' },
    { key: 'access_acct', type: 'read' },
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
  ])) +
  '&accountId=*&zoneId=all&name=Union%20MCP%20Setup';

export const CLOUDFLARE_TOKENS_MANAGE_URL = 'https://dash.cloudflare.com/profile/api-tokens';

const phrases = {
  autoChoice: [
    '自動設定 Cloudflare（開啟登入授權，由 Union 代辦）',
    'Set up Cloudflare automatically (sign in and let Union configure)',
    '自动设置 Cloudflare（打开登录授权，由 Union 代办）',
    'Cloudflare を自動設定（ログインして Union に任せる）',
  ],
  autoHint: [
    '開啟 Cloudflare 登入並預勾 5 項最小權限。填寫子網域與信箱後，自動建立 Access、Managed OAuth、Tunnel 與 DNS。',
    'Opens Cloudflare sign-in with 5 minimal permissions pre-selected. Enter a subdomain and email to create Access, Managed OAuth, Tunnel and DNS.',
    '打开 Cloudflare 登录并预选 5 项最小权限。填写子域名和邮箱后，自动创建 Access、Managed OAuth、Tunnel 与 DNS。',
    '5 つの最小権限を選択済みの Cloudflare 画面を開きます。サブドメインとメールを入力すると Access・OAuth・Tunnel・DNS を自動作成します。',
  ],
  manualChoice: [
    '手動在 Cloudflare 逐步設定',
    'Set up manually in Cloudflare',
    '手动在 Cloudflare 逐步设置',
    'Cloudflare で手動設定する',
  ],
  manualHint: [
    '保留原本手動步驟，不建立 Cloudflare API Token。',
    'Follow the step-by-step manual guide without creating an API token.',
    '沿用原有手动步骤，不创建 Cloudflare API Token。',
    'API トークンを作らず従来の手動手順で進めます。',
  ],
  autoTitle: [
    '由 Union 自動設定 Cloudflare',
    'Automatic Cloudflare setup',
    '由 Union 自动设置 Cloudflare',
    'Cloudflare 自動設定',
  ],
  step1Title: [
    '步驟 1：開啟 Cloudflare 登入並取得一次性設定權杖',
    'Step 1: Sign in to Cloudflare and create a one-time setup token',
    '步骤 1：打开 Cloudflare 登录并获取一次性设置令牌',
    '手順 1：Cloudflare にログインして一時設定トークンを作成',
  ],
  openCfLogin: [
    '開啟 Cloudflare 登入並產生權杖',
    'Open Cloudflare sign-in and create token',
    '打开 Cloudflare 登录并生成令牌',
    'Cloudflare にログインしてトークンを作成',
  ],
  tokenNote: [
    '點擊後會開啟 Cloudflare 登入畫面，並已預先勾選 5 項最小權限（Tunnel、Access、Zero Trust 讀取、網域讀取、DNS）。建議將效期設為 1 天；權杖僅存於本次視窗記憶體，不會寫入磁碟。',
    'Opens Cloudflare sign-in with 5 minimal permissions pre-selected (Tunnel, Access, Zero Trust read, Zone read, DNS). A 1-day TTL is recommended; the token stays only in memory and is never written to disk.',
    '点击后会打开 Cloudflare 登录页，并已预选 5 项最小权限（Tunnel、Access、Zero Trust 读取、域名读取、DNS）。建议有效期设为 1 天；令牌仅存于本次窗口内存，不写入磁盘。',
    '5 つの最小権限が選択された Cloudflare ログイン画面を開きます。有効期限は 1 日がおすすめです。トークンはメモリのみに保持されディスクには保存されません。',
  ],
  tokenLabel: [
    'Cloudflare 一次性設定權杖（API Token）',
    'Cloudflare one-time API token',
    'Cloudflare 一次性设置令牌（API Token）',
    'Cloudflare 一時設定 API トークン',
  ],
  tokenPlaceholder: [
    '貼上剛建立的 Cloudflare API Token',
    'Paste the Cloudflare API token you just created',
    '粘贴刚创建的 Cloudflare API Token',
    '作成した Cloudflare API トークンを貼り付け',
  ],
  connectBtn: [
    '下一步：讀取網域',
    'Next: Load domains',
    '下一步：读取域名',
    '次へ：ドメインを取得',
  ],
  connecting: [
    '正在連線 Cloudflare…',
    'Connecting to Cloudflare…',
    '正在连接 Cloudflare…',
    'Cloudflare に接続中…',
  ],
  changeToken: [
    '更換權杖',
    'Change token',
    '更换令牌',
    'トークンを変更',
  ],
  step2Title: [
    '步驟 2：填寫子網域與本人登入信箱',
    'Step 2: Choose your subdomain and owner email',
    '步骤 2：填写子域名与本人登录邮箱',
    '手順 2：サブドメインと本人メールアドレスを入力',
  ],
  account: ['Cloudflare 帳號', 'Cloudflare account', 'Cloudflare 账号', 'Cloudflare アカウント'],
  teamDomain: ['Zero Trust 團隊網址', 'Zero Trust team domain', 'Zero Trust 团队域名', 'Zero Trust チームドメイン'],
  noZeroTrust: [
    '此帳號尚未啟用 Zero Trust 團隊。請先點擊下方連結啟用免費 Zero Trust 並設定團隊名稱，再按「重新檢查」。',
    'Zero Trust is not enabled on this account yet. Open the link below to create a free Zero Trust team, then select Check again.',
    '此账号尚未启用 Zero Trust 团队。请先点击下方链接启用免费 Zero Trust 并设置团队名称，再点“重新检查”。',
    'このアカウントでは Zero Trust がまだ有効ではありません。下のリンクから無料チームを作成し、「再確認」を押してください。',
  ],
  openZeroTrust: ['前往啟用 Cloudflare Zero Trust', 'Open Cloudflare Zero Trust', '前往启用 Cloudflare Zero Trust', 'Cloudflare Zero Trust を開く'],
  domain: ['選擇啟用中的網域', 'Active domain', '选择启用中的域名', '有効なドメインを選択'],
  noZones: [
    '此帳號尚無狀態為「使用中（Active）」的網域。請先於 Cloudflare 啟用網域後再重試。',
    'No active domain was found on this account. Activate a domain in Cloudflare first.',
    '此账号暂无状态为“使用中（Active）”的域名。请先在 Cloudflare 激活域名后重试。',
    '有効なドメインが見つかりません。先に Cloudflare でドメインを有効化してください。',
  ],
  subdomain: ['自訂子網域名稱（小寫英數與 -）', 'Subdomain (lowercase letters, digits and -)', '自定义子域名前缀（小写字母、数字和 -）', 'サブドメイン（小文字英数字と -）'],
  subdomainPlaceholder: ['例如：muse-mcp', 'e.g. muse-mcp', '例如：muse-mcp', '例：muse-mcp'],
  previewUrl: ['將建立的受保護網址', 'Protected URL to create', '将创建的受保护网址', '作成される保護付き URL'],
  ownerEmail: ['本人允許登入信箱（僅允許此信箱登入）', 'Owner email (sole Allow policy)', '本人允许登录邮箱（仅允许此邮箱登录）', '許可する本人メールアドレス'],
  channelName: ['通道名稱（選填）', 'Channel name (optional)', '通道名称（选填）', 'チャンネル名（任意）'],
  localPort: ['自動配發本機連接埠', 'Assigned local port', '自动分配本地端口', '自動割り当てローカルポート'],
  provisionBtn: ['自動建立並啟動通道', 'Create and start automatically', '自动创建并启动通道', '自動で作成して起動'],
  installAndProvision: ['安裝 cloudflared 並自動建立通道', 'Install cloudflared and create channel', '安装 cloudflared 并自动创建通道', 'cloudflared を入れて自動作成'],
  provisioning: ['正在依序建立 Access 保護、Managed OAuth、Tunnel 與 DNS…', 'Creating Access app, Managed OAuth, Tunnel and DNS…', '正在依次创建 Access 保护、Managed OAuth、Tunnel 与 DNS…', 'Access・OAuth・Tunnel・DNS を順番に作成中…'],
  switchManual: ['改用手動逐步設定', 'Switch to manual steps', '改用手动逐步设置', '手動設定に切り替える'],
  redirectTitle: ['一鍵寫入 OAuth 回呼網址（Allowed redirect URIs）', 'Add OAuth callback URI automatically', '一键写入 OAuth 回调地址（Allowed redirect URIs）', 'OAuth コールバック URL を自動登録'],
  redirectHint: [
    '複製平台（如 Muse／ChatGPT）顯示的完整 https:// 回呼網址貼在下方，即可自動寫入剛建立的 Cloudflare Access 應用程式，保留既有項目。',
    'Paste the exact https:// callback URL shown by the platform below to append it to your new Cloudflare Access app.',
    '复制平台（如 Muse／ChatGPT）显示的完整 https:// 回调地址粘贴在下方，即可自动写入刚创建的 Cloudflare Access 应用并保留已有条目。',
    'サービスに表示された https:// コールバック URL を下に貼り付けると、作成した Cloudflare Access アプリへ自動で追加できます。',
  ],
  redirectPlaceholder: ['https://…/callback', 'https://…/callback', 'https://…/callback', 'https://…/callback'],
  redirectBtn: ['自動加入 Cloudflare Access', 'Add to Cloudflare Access', '自动加入 Cloudflare Access', 'Cloudflare Access に追加'],
  redirectSaving: ['正在寫入 Cloudflare Access…', 'Updating Cloudflare Access…', '正在写入 Cloudflare Access…', 'Cloudflare Access を更新中…'],
  redirectSaved: ['已自動加入 Cloudflare Access 允許清單，現在可回平台點擊登入授權。', 'Added to Cloudflare Access. Return to the platform to sign in.', '已自动加入 Cloudflare Access 允许列表，现在可回平台点击登录授权。', 'Cloudflare Access に追加しました。サービスに戻ってログインしてください。'],
  revokeHint: ['完成驗證後，建議回到 Cloudflare 撤銷本次一次性設定權杖（本機不保留）。', 'Once verified, you can revoke the one-time setup token in Cloudflare (not stored locally).', '完成验证后，建议回到 Cloudflare 撤销本次一次性设置令牌（本机不保留）。', '確認完了後は、一時設定トークンを Cloudflare で取り消すことをおすすめします（ローカルには保存されません）。'],
  openTokens: ['前往 Cloudflare 撤銷／管理權杖', 'Manage / revoke tokens in Cloudflare', '前往 Cloudflare 撤销／管理令牌', 'Cloudflare でトークンを管理'],
  clearToken: ['清除記憶體中的暫時權杖', 'Clear token from memory', '清除内存中的临时令牌', 'メモリからトークンを消去'],
  errUnauthorized: ['Cloudflare 拒絕了這組 API Token，請確認是否複製完整或已過期。', 'Cloudflare rejected this API token. Check that it is complete and active.', 'Cloudflare 拒绝了此 API Token，请确认是否复制完整或已过期。', 'Cloudflare がこの API トークンを拒否しました。内容と有効期限を確認してください。'],
  errForbidden: ['此 API Token 權限不足，請透過上方連結保留全部 5 項權限重新建立。', 'This API token is missing required permissions. Re-create it using the link above with all 5 permissions.', '此 API Token 权限不足，请通过上方链接保留全部 5 项权限重新创建。', '必要な権限が不足しています。上のリンクから 5 つの権限を含めて再作成してください。'],
  errHostnameUsed: ['此子網域在 Cloudflare 已有 DNS 紀錄或 Access 應用程式，請換一個全新子網域名稱。', 'This subdomain already has a DNS record or Access app in Cloudflare. Choose an unused subdomain.', '此子域名在 Cloudflare 已有 DNS 记录或 Access 应用，请换一个全新子域名前缀。', 'このサブドメインはすでに Cloudflare で使用中です。別の名前を指定してください。'],
  errInvalidSubdomain: ['子網域名稱請使用小寫英數與連字號（開頭與結尾須為英數）。', 'Use lowercase letters, digits and hyphens for the subdomain.', '子域名前缀请使用小写字母、数字与连字符（首尾须为字母或数字）。', 'サブドメインには小文字の英数字とハイフンを使用してください。'],
  errInvalidEmail: ['請輸入有效的本人登入信箱。', 'Enter a valid owner email address.', '请输入有效的本人登录邮箱。', '有効なメールアドレスを入力してください。'],
} as const;

export function cfLabel(key: keyof typeof phrases): string {
  const index = { 'zh-TW': 0, en: 1, 'zh-CN': 2, ja: 3 }[languageState().resolved];
  return phrases[key][index];
}
