import { w } from '@/work/words';
import { type Locale } from '@/i18n';
import { workEnabled } from '@/features';

const categories = {
  'zh-TW': ['一般','AI 連接','圖片與儲存空間','進階','讓 AI 使用這台電腦的工具','讓 AI 主動收件與回覆','外觀、語言、監控與帳號','工作權限與連續回覆上限','保留時間與容量上限','區網、服務、急停與診斷','版本、更新與解除安裝','從 Windows 開始選單開啟「Union MCP」可找回控制台。「Union MCP 維護」可離線檢查或修復。','共用金鑰變更會影響使用它的所有 Cloudflare 連線。'],
  'zh-CN': ['常规','AI 连接','图片与存储空间','高级','让 AI 使用这台电脑的工具','让 AI 主动接收并回复消息','外观、语言、监控与账号','工作权限与连续回复上限','保留时间与容量上限','局域网、服务、急停与诊断','版本、更新与卸载','在 Windows 开始菜单中打开“Union MCP”可重新启动控制台。“Union MCP 维护”支持离线检查或修复。','修改共享密钥会影响所有使用它的 Cloudflare 连接。'],
  en: ['General','AI connections','Images & storage','Advanced','Let AI use tools on this computer','Receive and reply to messages automatically','Display, language, monitoring and account','Permissions and reply limits','Retention and capacity','LAN, services, emergency stop and diagnostics','Version, updates and uninstall','Open Union MCP from Windows Start to recover the dashboard. Use Union MCP Maintenance for offline checks and repairs.','Changing the shared key affects every Cloudflare connection that uses it.'],
  ja: ['一般','AI 接続','画像とストレージ','詳細設定','このパソコンのツールを AI に許可','メッセージの自動受信と返信','外観、言語、モニタリング、アカウント','作業権限と連続返信の上限','保存期間と容量の上限','LAN、サービス、緊急停止、診断','バージョン、更新、アンインストール','Windows のスタートメニューから「Union MCP」を開くと管理画面を復旧できます。オフラインの点検や修復には「Union MCP メンテナンス」を使います。','共有キーの変更は、そのキーを使うすべての Cloudflare 接続に影響します。'],
} as const;

const labels = {
  'zh-TW': ['功能', '關於', '慢請求門檻和圖片設定會一起儲存。'],
  'zh-CN': ['功能', '关于', '慢请求阈值和图片设置会一起保存。'],
  en: ['Features', 'About', 'The slow request threshold and image settings are saved together.'],
  ja: ['機能', '情報', '低速リクエストのしきい値と画像設定は一緒に保存されます。'],
} as const;

export function settingsLabels(locale: Locale) {
  const [, about, saveNote] = labels[locale];
  const [features,connections,images,advanced,ai,bot,general,workspace,storage,tools,version,recovery,key] = categories[locale];
  return {
    groups: [
      {id:'features', label:features, note:general},
      {id:'connections', label:connections, note:ai},
      ...(workEnabled ? [{id:'bots',label:'Bots',note:bot},{id:'work',label:w('工作區'),note:workspace}] as const : []),
      {id:'images',label:images,note:storage},
      {id:'advanced',label:advanced,note:tools},
      {id:'about',label:about,note:version},
    ] as const,
    saveNote, recovery, key,
  };
}
