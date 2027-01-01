import { languageState } from '@/i18n';

const phrases = {
  section: ['Gemini 專用用戶端', 'Gemini dedicated client', 'Gemini 专用客户端', 'Gemini 専用クライアント'],
  create: ['Gemini 仍拒絕？建立專用用戶端', 'Gemini still rejects? Create dedicated client', 'Gemini 仍拒绝？创建专用客户端', 'Gemini が拒否する場合は専用クライアントを作成'],
  confirmFirst: ['Gemini 仍拒絕？返回核對回呼網址', 'Gemini still rejects? Go back to check the callback URL', 'Gemini 仍拒绝？返回核对回调地址', 'Gemini が拒否する場合は戻ってコールバック URL を確認'],
  creating: ['正在建立專用用戶端…', 'Creating dedicated client…', '正在创建专用客户端…', '専用クライアントを作成中…'],
  ready: ['專用用戶端已建立', 'Dedicated client created', '专用客户端已创建', '専用クライアントを作成しました'],
  paste: ["只貼到 Gemini「其他設定」，不要貼到聊天。關閉精靈後將無法再查看。","Paste only into Gemini Additional settings, never into chat. Closing this wizard clears both values.","只粘贴到 Gemini“其他设置”，不要粘贴到聊天。关闭向导后将无法再查看。","Gemini の「その他の設定」にのみ貼り付けてください。チャットには入力しないでください。閉じると再表示できません。"],
  continue: ['按「繼續」，完成 Gemini 登入授權後回到精靈驗證。連線尚待驗證。', 'Select Continue, finish sign-in in Gemini, then return here to verify the connection.', '点击“继续”，完成 Gemini 登录授权后返回向导验证连接。', '「続行」を押し、Gemini で認証を済ませてからここに戻り、接続を確認します。'],
  id: ['OAuth 用戶端 ID', 'OAuth client ID', 'OAuth 客户端 ID', 'OAuth クライアント ID'],
  secret: ['OAuth 用戶端密鑰', 'OAuth client secret', 'OAuth 客户端密钥', 'OAuth クライアント シークレット'],
  copyId: ['複製 OAuth 用戶端 ID', 'Copy OAuth client ID', '复制 OAuth 客户端 ID', 'OAuth クライアント ID をコピー'],
  copySecret: ['複製 OAuth 用戶端密鑰', 'Copy OAuth client secret', '复制 OAuth 客户端密钥', 'OAuth クライアント シークレットをコピー'],
  copy: ['複製', 'Copy', '复制', 'コピー'],
  copied: ['已複製', 'Copied', '已复制', 'コピーしました'],
  manualCopyId: ['無法使用剪貼簿，請選取 ID 手動複製。', 'Clipboard unavailable. Select the ID and copy it manually.', '无法使用剪贴板，请选取 ID 手动复制。', 'クリップボードを利用できません。ID を選択して手動でコピーします。'],
  manualCopySecret: ['無法使用剪貼簿，請顯示密鑰後手動選取複製。', 'Clipboard unavailable. Show the secret and select it to copy manually.', '无法使用剪贴板，请显示密钥后手动选择复制。', 'クリップボードを利用できません。シークレットを表示して手動でコピーします。'],
  show: ['顯示密鑰', 'Show secret', '显示密钥', 'シークレットを表示'],
  hide: ['隱藏密鑰', 'Hide secret', '隐藏密钥', 'シークレットを非表示'],
  key: ['請更新 Cloudflare API 金鑰後再建立。', 'Update the Cloudflare API key, then try again.', '请更新 Cloudflare API 密钥后再创建。', 'Cloudflare API キーを更新してから再試行します。'],
  updateKey: ['更新 API 金鑰', 'Update API key', '更新 API 密钥', 'API キーを更新'],
  callback: ['請從 Gemini 重新複製完整回呼網址，再核對 Cloudflare 設定。', 'Copy the full callback URL from Gemini again and recheck the Cloudflare settings.', '请从 Gemini 重新复制完整回调地址，再核对 Cloudflare 设置。', 'Gemini から完全なコールバック URL を再度コピーし、Cloudflare の設定を確認してください。'],
  recheck: ['重新核對回呼', 'Recheck callback', '重新核对回调', 'コールバックを再確認'],
  busy: ['通道忙碌中，尚未送出申請。請稍後再試。', 'This channel is busy. No registration was sent. Try again shortly.', '通道正忙，尚未提交申请。请稍后再试。', 'チャンネルが使用中のため登録は未送信です。少し待ってから再試行してください。'],
  unavailable: ['目前無法建立專用用戶端。請確認 Managed OAuth 與動態用戶端註冊已開啟，或使用手動設定。', 'Could not create a dedicated client. Check that Managed OAuth and dynamic client registration are enabled, or use manual setup.', '目前无法创建专用客户端。请确认托管 OAuth 与动态客户端注册已启用，或使用手动配置。', '専用クライアントを作成できません。Managed OAuth と動的クライアント登録が有効か確認するか、手動設定を使用してください。'],
  uncertain: ['專用用戶端可能已建立。請先在 Cloudflare 核對結果，再使用已有用戶端資料或手動設定。', 'A dedicated client may have been created. Check the result in Cloudflare first, then use existing client credentials or manual setup.', '专用客户端可能已创建。请先在 Cloudflare 核对结果，再使用已有客户端信息或手动配置。', '専用クライアントが作成された可能性があります。まず Cloudflare で結果を確認し、既存の認証情報または手動設定を使用してください。'],
  previous: ['此回呼已建立過專用用戶端。請使用已複製的資料，或在 Cloudflare 核對後手動設定。', 'A dedicated client was already created for this callback. Use the copied credentials, or check Cloudflare and configure manually.', '此回调已创建过专用客户端。请使用已复制的信息，或在 Cloudflare 核对后手动配置。', 'このコールバックには専用クライアントを作成済みです。コピーした認証情報を使うか、Cloudflare で確認して手動設定してください。'],
  manual: ['若已有專用用戶端，可直接將 ID 和密鑰貼入 Gemini 對應欄位。', 'If you already have a dedicated client, paste its ID and secret into the matching Gemini fields.', '若已有专用客户端，可直接将 ID 和密钥粘贴到 Gemini 对应字段。', '専用クライアントがある場合は、ID とシークレットを Gemini の対応する欄に入力します。'],
  auto: ['以自動模式開啟新對話，輸入 @ 選取剛連接的應用程式，再傳送下方訊息。', 'Start a new chat in Auto mode, use @ to select the connected app, then send the message below.', '以自动模式新建对话，输入 @ 选择刚连接的应用，再发送下方消息。', '自動モードで新しいチャットを開き、@ から接続したアプリを選んで下のメッセージを送ります。'],
} as const;

export function geminiClientLabel(key: keyof typeof phrases) {
  return phrases[key][{ 'zh-TW': 0, en: 1, 'zh-CN': 2, ja: 3 }[languageState().resolved]];
}
