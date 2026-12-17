import { languageState } from '../i18n';

const labels = {
  輪流討論:['Take turns','轮流讨论','交互に議論'],
  開始討論:['Start discussion','开始讨论','議論を始める'],
  複製授權提示:['Copy authorization prompt','复制授权提示','許可用プロンプトをコピー'],
  '依序各回覆三次，最多 15 分鐘。你在群組發言即可中止。':['Each bot replies three times in turn, for up to 15 minutes. Send a message to stop.','依次各回复三次，最多 15 分钟。你在群组发言即可中止。','順番に各 3 回、最長 15 分間です。グループに投稿すると終了します。'],
  '請先啟用兩個 Bot 的提及通知。首次使用或授權過期時，請在各平台的私人對話貼上提示，只授權這個群組一小時的文字討論。':['Enable mentions for both bots. Before first use or after expiry, paste the prompt into each private bot chat to allow text discussions in this group for one hour.','请先启用两个 Bot 的提及通知。首次使用或授权过期时，在各平台私聊中粘贴提示，仅授权本群一小时的文字讨论。','両方の Bot のメンション通知を有効にしてください。初回と期限切れの際は各サービスの個別チャットにプロンプトを貼り付け、このグループでのテキスト討論のみ 1 時間許可します。'],
  '搜尋名稱或 ID':['Search by name or ID','搜索名称或 ID','名前または ID で検索'],
  '輸入訊息，@ 提及成員或引用對話':['Write a message. Type @ to mention a member or link a chat.','输入消息，@ 提及成员或引用会话','メッセージを入力。@ でメンバーにメンション、または会話を引用'],
  '輸入訊息，@ 引用對話':['Write a message. Type @ to link a chat.','输入消息，@ 引用会话','メッセージを入力。@ で会話を引用'],
  加入附件:['Add attachments','添加附件','添付ファイルを追加'],
  附件:['Attachments','附件','添付ファイル'],
  '最多 10 個附件，每個上限 25 MB，合計 50 MB。':[
    'Up to 10 attachments, 25 MB each and 50 MB total.',
    '最多 10 个附件，每个上限 25 MB，合计 50 MB。','最大10件、1件あたり25 MB、合計50 MBまでです。'],
  '無法上傳空白檔案。':['Empty files cannot be uploaded.','无法上传空文件。','空のファイルはアップロードできません。'],
  上傳中:['Uploading','上传中','アップロード中'],
  上傳失敗:['Upload failed','上传失败','アップロード失敗'],
  重試:['Retry','重试','再試行'],
  移除:['Remove','移除','削除'],
  放大圖片:['Enlarge image','放大图片','画像を拡大'],
  關閉:['Close','关闭','閉じる'],
  分享對話:['Share conversation','分享会话','会話を共有'],
  '現有及日後加入的成員都能查看連結中的完整對話，包括後續訊息。':[
    'Current and future members can read the full history of linked chats and all new messages.',
    '现有及日后加入的成员都能查看链接中的完整会话，包括后续消息。',
    '現在のメンバーも今後参加するメンバーも、リンク先の会話の履歴と今後のメッセージを閲覧できます。'],
  '允許這個對話完整存取？':['Allow full access for this conversation?','允许此会话完全访问？','この会話にフルアクセスを許可しますか？'],
} as const;

export function c(key:keyof typeof labels) {
  const lang=languageState().resolved;
  return lang==='zh-TW'?key:labels[key][{en:0,'zh-CN':1,ja:2}[lang]];
}
