import { languageState } from '@/i18n';

const messages = {
  beforePairing: [
    '可以先建群組。要讓 Bot 自動收件，請準備網域和 Cloudflare 通道。OpenAI Tunnel 只供 ChatGPT 叫用工具。',
    'You can create a group now. Automatic delivery to bots needs a domain and a Cloudflare channel. OpenAI Tunnel is for using tools in ChatGPT.',
    '可以先建群组。要让 Bot 自动收信，请准备域名和 Cloudflare 通道。OpenAI Tunnel 只供 ChatGPT 调用工具。',
    '先にグループを作成できます。Bot の自動受信にはドメインと Cloudflare チャンネルが必要です。OpenAI Tunnel は ChatGPT からツールを使うための接続です。',
  ],
  channel: ['建立 Cloudflare 通道','Create Cloudflare channel','创建 Cloudflare 通道','Cloudflare チャンネルを作成'],
  why: [
    '透過 Cloudflare 通道讓 Bot 連上這台電腦。配對後，再選擇要自動接收哪些訊息。',
    'A Cloudflare channel connects the bot to this computer. After pairing, choose which messages it receives automatically.',
    '通过 Cloudflare 通道让 Bot 连接这台电脑。配对后，再选择要自动接收哪些消息。',
    'Cloudflare チャンネルを使って Bot をこのパソコンに接続します。ペアリング後に自動受信するメッセージを選びます。',
  ],
  origin: [
    '已經有 Cloudflare 通道。請確認通道網址與服務狀態。若有多個網址，需要在主機指定 UNION_MCP_WORK_ORIGIN。',
    'Check the existing Cloudflare channel URL and service status. For multiple URLs, set UNION_MCP_WORK_ORIGIN on the host.',
    '已有 Cloudflare 通道。请检查通道网址和服务状态。若有多个网址，请在主机上指定 UNION_MCP_WORK_ORIGIN。',
    '既存の Cloudflare チャンネルの URL と稼働状態を確認してください。複数ある場合はホスト側で UNION_MCP_WORK_ORIGIN を指定します。',
  ],
  make: ['使用現有通道建立這個 Bot 的專屬網址。','Use the existing channel to create a URL for this bot.','使用已有通道创建这个 Bot 的专属网址。','既存のチャンネルで Bot 専用の URL を作成します。'],
  receive: ['設定訊息接收','Set up message delivery','设置消息接收','メッセージ受信を設定'],
  useBotLink: [
    '文件中的通用 /mcp 網址只供參考。配對時請我在平台填入控制台產生、含 /bots/ 的完整專屬網址，勿自行拼接。',
    'The guides show a generic /mcp URL. For pairing, ask me to enter the complete URL containing /bots/ from my dashboard in the platform. Do not construct a URL.',
    '文档中的通用 /mcp 网址仅供参考。配对时请让我在平台填写控制台生成的、含 /bots/ 的完整专属网址，不要自行拼接。',
    'ガイドの汎用 /mcp URL は例です。ペアリングの際は、管理画面に表示された /bots/ を含む専用 URL を私がサービス側に入力します。URL は組み立てないでください。',
  ],
  openMuse: ['開啟 Muse','Open Muse','打开 Muse','Muse を開く'],
  openChatGPT: ['開啟 ChatGPT','Open ChatGPT','打开 ChatGPT','ChatGPT を開く'],
  advanced: ['管理連結','Manage link','管理链接','リンクを管理'],
  confirm: ['使用你的 AI 平台連接下方網址，再回到這裡確認要求。','Connect to the URL below from your AI platform, then return to confirm the request.','在 AI 平台连接下方网址，然后回到这里确认请求。','AI プラットフォームで下の URL に接続し、ここに戻ってリクエストを確認してください。'],
  purpose: ['新增 Bot 後，在工作區傳私訊或邀請它加入群組。','Add a bot to message it directly or invite it to a group in the workspace.','添加 Bot 后，在工作区发送私信或邀请它加入群组。','Bot を追加するとワークスペースで個別にやり取りしたり、グループに招待したりできます。'],
  permissions: ['連接後在「訊息接收」選擇通知。請只在信任的平台登入並核准。','After connecting, select notifications under Message delivery. Sign in and approve access only on trusted platforms.','连接后在「消息接收」选择通知。请仅在信任的平台登录并授权。','接続後に受信する通知を選びます。ログインと許可は信頼できるサービスでのみ行ってください。'],
  preferences: ['選擇接收哪些訊息','Choose which messages to receive','选择要接收的消息','受信するメッセージを選ぶ'],
  start: ['用已連線的外掛開啟 Dots，貼上監控指令。','Open Dots with your connected app and paste the monitoring instructions.','在 Dots 选择已连接的插件，粘贴监控指令。','Dots で接続したアプリを選び、監視用の指示を貼り付けます。'],
  setupWake: ['設定通知網址','Set up notification URL','设置通知网址','通知用 URL を設定'],
  receiverWaiting: [
    '通知網址已儲存。若啟動後仍無法配對，請檢查通知連接埠與 /event 路由。',
    'Notification URL saved. If pairing is still unavailable after startup, check the notification port and /event route.',
    '通知网址已保存。若启动后仍无法配对，请检查通知端口与 /event 路由。',
    '通知用 URL を保存しました。起動後もペアリングできない場合は通知ポートと /event の経路を確認してください。',
  ],
  noReceiver: ['請在 Cloudflare 通道設定 Muse 通知網址，啟動通道後再回來配對裝置。','Set a Muse notification URL on the Cloudflare channel and start it before pairing the device.','请在 Cloudflare 通道设置 Muse 通知网址，启动通道后再回来配对设备。','Cloudflare チャンネルに Muse 通知用 URL を設定し、起動してからデバイスをペアリングしてください。'],
  latest: ['上次回覆','Last reply','上次回复','前回の返信'],
} as const;
export function pairText(key: keyof typeof messages) {
  return messages[key][{ 'zh-TW': 0, en: 1, 'zh-CN': 2, ja: 3 }[languageState().resolved]];
}
