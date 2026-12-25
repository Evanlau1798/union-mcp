import { languageState } from '@/i18n';

export const CLOUDFLARE_TOKEN_TEMPLATE_URL =
  'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' +
  encodeURIComponent(JSON.stringify([
    { key: 'argotunnel', type: 'edit' },
    { key: 'access', type: 'edit' },
    { key: 'access_acct', type: 'read' },
    { key: 'zone', type: 'read' },
    { key: 'dns', type: 'edit' },
    { key: 'user_details', type: 'read' },
  ])) +
  '&accountId=*&zoneId=all&name=Union%20MCP%20Setup';

export const CLOUDFLARE_TOKENS_MANAGE_URL = 'https://dash.cloudflare.com/profile/api-tokens';

const phrases = {
  autoChoice: [
    '自動設定 Cloudflare（由 Union 代辦）',
    'Set up Cloudflare automatically',
    '自动设置 Cloudflare（由 Union 代办）',
    'Cloudflare を自動設定する',
  ],
  autoHint: [
    '開啟 Cloudflare 授權 6 項最小權限。填寫或確認自動帶入的子網域與信箱後，自動建立 Access、Managed OAuth、Tunnel 與 DNS。',
    'Authorize 6 minimal permissions in Cloudflare. Confirm the auto-filled subdomain and email to create Access, Managed OAuth, Tunnel and DNS.',
    '打开 Cloudflare 授权 6 项最小权限。填写或确认自动填入的子域名和邮箱后，自动创建 Access、Managed OAuth、Tunnel 与 DNS。',
    '6 つの最小権限を許可すると、自動入力されたサブドメインとメールを確認するだけで Access・OAuth・Tunnel・DNS を自動作成します。',
  ],
  manualChoice: [
    '手動在 Cloudflare 逐步設定',
    'Set up manually in Cloudflare',
    '手动在 Cloudflare 逐步设置',
    'Cloudflare で手動設定する',
  ],
  manualHint: [
    '保留原本手動步驟，不建立 Cloudflare API 金鑰。',
    'Follow the step-by-step manual guide without creating a Cloudflare API token.',
    '沿用原有手动步骤，不创建 Cloudflare API 密钥。',
    'API トークンを作らず従来の手動手順で進めます。',
  ],
  keyTitle: [
    '連結 Cloudflare 帳號',
    'Connect Cloudflare account',
    '连接 Cloudflare 账号',
    'Cloudflare アカウントを接続',
  ],
  configTitle: [
    '設定子網域與登入信箱',
    'Choose subdomain and email',
    '设置子域名与登录邮箱',
    'サブドメインとメールを設定',
  ],
  openCfLogin: [
    '開啟 Cloudflare 登入並產生金鑰',
    'Open Cloudflare sign-in and create key',
    '打开 Cloudflare 登录并生成密钥',
    'Cloudflare にログインしてキーを作成',
  ],
  tokenNote: [
    '點擊後會開啟 Cloudflare 並預勾 6 項最小權限（Tunnel、Access、Zero Trust 讀取、網域讀取、DNS、帳號信箱讀取）。建議將金鑰以本機 DPAPI 加密儲存，方便之後新增或接續通道時直接使用，隨時可在設定頁移除。',
    'Opens Cloudflare with 6 minimal permissions pre-selected (Tunnel, Access, Zero Trust read, Zone read, DNS, User details read for your email). Storing the key encrypted locally with DPAPI is recommended for adding or resuming channels later, and you can remove it anytime in Settings.',
    '点击后会打开 Cloudflare 并预选 6 项最小权限（Tunnel、Access、Zero Trust 读取、域名读取、DNS、账号邮箱读取）。建议将密钥以本机 DPAPI 加密保存，方便之后新增或接续通道时直接使用，随时可在设置页移除。',
    '6 つの最小権限（Tunnel・Access・Zero Trust 読み取り・ドメイン読み取り・DNS・メールアドレス読み取り）が選択された Cloudflare 画面を開きます。ローカルに DPAPI 暗号化保存しておくと、今後のチャンネル追加や再開にそのまま使え、設定画面からいつでも削除できます。',
  ],
  expiredBanner: [
    '已儲存的 Cloudflare API 金鑰已過期或失效，請更新後自動返回先前進度。',
    'Your saved Cloudflare API key has expired or is no longer valid. Update it to return to your previous step.',
    '已保存的 Cloudflare API 密钥已过期或失效，请更新后自动返回先前进度。',
    '保存済みの Cloudflare API キーの有効期限切れ、または無効です。更新すると元の手順に戻ります。',
  ],
  missingBanner: [
    '此步驟需要 Cloudflare API 金鑰才能自動處理，驗證後將自動返回先前進度。',
    'A Cloudflare API key is needed for this step. Verify a key to return automatically.',
    '此步骤需要 Cloudflare API 密钥才能自动处理，验证后将自动返回先前进度。',
    'この手順には Cloudflare API キーが必要です。確認後に元の画面へ戻ります。',
  ],
  tokenLabel: [
    'Cloudflare API 金鑰（API Token）',
    'Cloudflare API key (API Token)',
    'Cloudflare API 密钥（API Token）',
    'Cloudflare API キー（API Token）',
  ],
  tokenPlaceholder: [
    '貼上剛建立的 Cloudflare API Token',
    'Paste the Cloudflare API token you just created',
    '粘贴刚创建的 Cloudflare API Token',
    '作成した Cloudflare API トークンを貼り付け',
  ],
  saveKeyOpt: [
    '加密儲存此金鑰，之後新增或接續通道可直接使用（建議）',
    'Save this key encrypted for future channels and resuming (recommended)',
    '加密保存此密钥，之后新增或接续通道可直接使用（建议）',
    'このキーを暗号化保存し、今後の追加や再開に使う（推奨）',
  ],
  saveKeySessionHint: [
    '取消儲存時，金鑰僅保留在本次視窗記憶體，關閉視窗後即清除。',
    'When unchecked, the key stays in memory for this window only and clears on close.',
    '取消保存时，密钥仅保留在本次窗口内存，关闭窗口后即清除。',
    'オフにするとこのウィンドウのメモリ内のみに保持され、閉じると消去されます。',
  ],
  connectBtn: [
    '驗證並繼續',
    'Verify and continue',
    '验证并继续',
    '確認して次へ',
  ],
  connecting: [
    '正在驗證金鑰…',
    'Verifying key…',
    '正在验证密钥…',
    'キーを確認中…',
  ],
  loadingZones: [
    '正在讀取 Cloudflare 網域…',
    'Loading Cloudflare domains…',
    '正在读取 Cloudflare 域名…',
    'Cloudflare ドメインを読み込み中…',
  ],
  changeToken: [
    '更換金鑰',
    'Change key',
    '更换密钥',
    'キーを変更',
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
  subdomainPlaceholder: ['例如：union-mcp-gemini', 'e.g. union-mcp-gemini', '例如：union-mcp-gemini', '例：union-mcp-gemini'],
  previewUrl: ['將建立的受保護網址', 'Protected URL to create', '将创建的受保护网址', '作成される保護付き URL'],
  ownerEmail: ['本人允許登入信箱（僅允許此信箱登入）', 'Owner email (sole Allow policy)', '本人允许登录邮箱（仅允许此邮箱登录）', '許可する本人メールアドレス'],
  channelName: ['通道名稱（選填）', 'Channel name (optional)', '通道名称（选填）', 'チャンネル名（任意）'],
  localPort: ['自動配發本機連接埠', 'Assigned local port', '自动分配本地端口', '自動割り当てローカルポート'],
  provisionBtn: ['自動建立並啟動通道', 'Create and start automatically', '自动创建并启动通道', '自動で作成して起動'],
  installAndProvision: ['安裝 cloudflared 並自動建立通道', 'Install cloudflared and create channel', '安装 cloudflared 并自动创建通道', 'cloudflared を入れて自動作成'],
  provisioning: ['正在建立…', 'Creating…', '正在创建…', '作成中…'],
  switchManual: ['改用手動逐步設定', 'Switch to manual steps', '改用手动逐步设置', '手動設定に切り替える'],
  skipManualAttach: ['略過更新，改為手動處理回呼網址', 'Skip and add callback manually', '跳过更新，改为手动处理回调地址', '更新せず手動でコールバックを設定する'],
  redirectTitle: ['OAuth 回呼網址（redirect_uri）', 'OAuth callback URL (redirect_uri)', 'OAuth 回调地址（redirect_uri）', 'OAuth コールバック URL（redirect_uri）'],
  redirectHint: [
    '若平台顯示回呼網址，貼到這裡後直接按下方按鈕，Union 會自動加入允許清單並前往驗證。',
    'If the platform shows a callback URL, paste it here and select the button below to add it automatically and continue.',
    '若平台显示回调地址，贴到这里后直接按下方按钮，Union 会自动加入允许列表并前往验证。',
    'サービスにコールバック URL が表示されたらここに貼り、下のボタンを押すと自動で許可リストに追加して次へ進みます。',
  ],
  redirectPlaceholder: ['https://…/callback', 'https://…/callback', 'https://…/callback', 'https://…/callback'],
  redirectNextBtn: ['加入允許清單並下一步', 'Allow callback and continue', '加入允许列表并下一步', '許可リストに追加して次へ'],
  redirectSaving: ['正在加入允許清單…', 'Adding callback…', '正在加入允许列表…', '許可リストに追加中…'],
  redirectAddedStep4: [
    '已將回呼網址加入 Cloudflare 允許清單。請先回 {0} 點擊登入授權，再傳送下方驗證訊息。',
    'Callback URL added to Cloudflare. Complete sign-in in {0}, then send the verification message below.',
    '已将回调地址加入 Cloudflare 允许列表。请先回 {0} 点击登录授权，再发送下方验证消息。',
    'コールバック URL を Cloudflare の許可リストに追加しました。{0} でログインを完了してから、下の確認メッセージを送ってください。',
  ],
  errInvalidRedirect: [
    '請貼上完整的 HTTPS 回呼網址（不可包含萬用字元或 localhost）。',
    'Paste an exact HTTPS callback URL without wildcards or localhost.',
    '请粘贴完整的 HTTPS 回调地址（不可包含通配符或 localhost）。',
    'ワイルドカードや localhost を含まない完全な HTTPS コールバック URL を入力してください。',
  ],
  revokeEphemeralHint: [
    '本次金鑰未寫入本機磁碟，完成後可視需要回到 Cloudflare 管理或撤銷。',
    'This key was not saved to disk. You can manage or revoke it in Cloudflare anytime.',
    '本次密钥未写入本机磁盘，完成后可视需要回到 Cloudflare 管理或撤销。',
    'このキーはローカルに保存されていません。必要に応じて Cloudflare 側で管理できます。',
  ],
  openTokens: ['前往 Cloudflare 管理金鑰', 'Manage keys in Cloudflare', '前往 Cloudflare 管理密钥', 'Cloudflare でキーを管理'],
  manualCallback: ['改為手動在 Cloudflare 新增', 'Or add manually in Cloudflare', '改为手动在 Cloudflare 添加', 'Cloudflare で手動追加する'],
  useApiCallback: ['改由 Union 透過 Cloudflare API 自動加入', 'Add automatically via Cloudflare API', '改由 Union 通过 Cloudflare API 自动添加', 'Cloudflare API で自動追加する'],
  errUnauthorized: ['Cloudflare 拒絕了這組 API 金鑰，請確認是否複製完整或已過期。', 'Cloudflare rejected this API key. Check that it is complete and active.', 'Cloudflare 拒绝了此 API 密钥，请确认是否复制完整或已过期。', 'Cloudflare がこの API キーを拒否しました。内容と有効期限を確認してください。'],
  errForbidden: ['此 API 金鑰權限不足，請透過上方連結保留全部 6 項權限重新建立。', 'This API key is missing required permissions. Re-create it using the link above with all 6 permissions.', '此 API 密钥权限不足，请通过上方链接保留全部 6 项权限重新创建。', '必要な権限が不足しています。上のリンクから 6 つの権限を含めて再作成してください。'],
  errHostnameUsed: ['此子網域在 Cloudflare 已有 DNS 紀錄或 Access 應用程式，請換一個全新子網域名稱。', 'This subdomain already has a DNS record or Access app in Cloudflare. Choose an unused subdomain.', '此子域名在 Cloudflare 已有 DNS 记录或 Access 应用，请换一个全新子域名前缀。', 'このサブドメインはすでに Cloudflare で使用中です。別の名前を指定してください。'],
  errInvalidSubdomain: ['子網域名稱請使用小寫英數與連字號（開頭與結尾須為英數）。', 'Use lowercase letters, digits and hyphens for the subdomain.', '子域名前缀请使用小写字母、数字与连字符（首尾须为字母或数字）。', 'サブドメインには小文字の英数字とハイフンを使用してください。'],
  errInvalidEmail: ['請輸入有效的本人登入信箱。', 'Enter a valid owner email address.', '请输入有效的本人登录邮箱。', '有効なメールアドレスを入力してください。'],
  settingsKeyTitle: ['Cloudflare API 金鑰', 'Cloudflare API key', 'Cloudflare API 密钥', 'Cloudflare API キー'],
  settingsValid: ['已加密儲存 · 有效', 'Encrypted · Active', '已加密保存 · 有效', '暗号化保存済み・有効'],
  settingsExpired: ['已加密儲存 · 已過期或失效', 'Encrypted · Expired or invalid', '已加密保存 · 已过期或失效', '暗号化保存済み・期限切れまたは無効'],
  settingsForbidden: ['已加密儲存 · 權限不足', 'Encrypted · Missing permissions', '已加密保存 · 权限不足', '暗号化保存済み・権限不足'],
  settingsUnreachable: ['已加密儲存 · 暫無法連線檢查', 'Encrypted · Could not verify now', '已加密保存 · 暂无法连线检查', '暗号化保存済み・確認できません'],
  settingsConfigured: ['已加密儲存', 'Encrypted locally', '已加密保存', '暗号化保存済み'],
  settingsMissing: ['尚未儲存', 'Not saved', '尚未保存', '未保存'],
  settingsExpires: ['到期：{0}', 'Expires: {0}', '到期：{0}', '有効期限：{0}'],
  settingsCheckBtn: ['檢查狀態', 'Check status', '检查状态', '状態を確認'],
  settingsUpdateBtn: ['更新金鑰', 'Update key', '更新密钥', 'キーを更新'],
  settingsAddBtn: ['設定金鑰', 'Add key', '设置密钥', 'キーを設定'],
  settingsRemoveBtn: ['移除金鑰', 'Remove key', '移除密钥', 'キーを削除'],
  settingsRemoveTitle: ['移除已儲存的 Cloudflare API 金鑰？', 'Remove saved Cloudflare API key?', '移除已保存的 Cloudflare API 密钥？', '保存済みの Cloudflare API キーを削除しますか？'],
  settingsRemoveDesc: [
    '此操作只會刪除本機儲存的設定用 API 金鑰，不會影響現已建立並運作中的 Cloudflare 通道。之後使用自動設定時需重新輸入金鑰。',
    'This only deletes the locally saved setup API key. Running Cloudflare channels keep working normally. You will be asked for a key the next time you use automatic setup.',
    '此操作只会删除本机保存的设置用 API 密钥，不会影响现已建立并运行中的 Cloudflare 通道。之后使用自动设置时需重新输入密钥。',
    'ローカルに保存された設定用 API キーのみを削除します。稼働中の Cloudflare チャンネルには影響しません。次回自動設定時に再入力が必要になります。',
  ],
  settingsRemoved: ['已移除 Cloudflare API 金鑰', 'Cloudflare API key removed', '已移除 Cloudflare API 密钥', 'Cloudflare API キーを削除しました'],
  settingsSaved: ['已驗證並加密儲存 Cloudflare API 金鑰', 'Cloudflare API key verified and saved', '已验证并加密保存 Cloudflare API 密钥', 'Cloudflare API キーを確認して保存しました'],
  settingsLocalOnly: ['請在主機上管理 Cloudflare API 金鑰', 'Manage Cloudflare API key on the host computer', '请在主机上管理 Cloudflare API 密钥', 'ホスト PC 上で Cloudflare API キーを管理してください'],
} as const;

export function cfLabel(key: keyof typeof phrases, arg?: string): string {
  const index = { 'zh-TW': 0, en: 1, 'zh-CN': 2, ja: 3 }[languageState().resolved];
  const raw = phrases[key][index];
  return arg === undefined ? raw : raw.replace('{0}', arg);
}
