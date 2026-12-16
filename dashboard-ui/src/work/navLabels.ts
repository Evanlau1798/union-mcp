import { languageState } from '../i18n';

const text = {
  開啟側欄: ['Open sidebar','打开侧栏','サイドバーを開く'],
  關閉側欄: ['Close sidebar','关闭侧栏','サイドバーを閉じる'],
  更多操作: ['More actions','更多操作','その他の操作'],
  刪除: ['Delete','删除','削除'],
  刪除對話: ['Delete conversation?','删除对话？','会話を削除しますか？','刪除對話？'],
  刪除說明: [
    'This permanently deletes the conversation, messages and attachments for all members. Project files and copies in other chats are kept.',
    '此操作会永久为所有成员删除这段对话、消息和附件，不影响项目文件或其他对话中的副本。',
    '全員の会話、メッセージ、添付ファイルを削除します。元に戻せません。プロジェクトのファイルや他の会話のコピーは残ります。',
    '這會永久刪除所有成員在此對話的訊息和附件。專案檔案與其他對話中的副本會保留。',
  ],
  重新命名: ['Rename','重命名','名前を変更'],
  複製連結: ['Copy deeplink','Copy deeplink','Copy deeplink','Copy deeplink'],
  分享至: ['Share to…','分享到…','共有先を選択'],
  管理分享: ['Manage sharing','管理共享','共有を管理'],
  分享: ['Share','分享','共有'],
  撤銷分享: ['Revoke access','撤销共享','共有を解除'],
  尚未分享: ['No shared access','尚未共享','共有先はありません'],
  關閉: ['Close','关闭','閉じる'],
  分享說明: [
    'Members of the destination chat can read past and future messages until you revoke access.',
    '目标会话的成员可以读取历史和后续消息，直到你撤销共享。',
    '共有先のメンバーは、共有を解除するまで過去と今後のメッセージを読めます。',
    '目標對話的成員可讀取過去與後續訊息，直到你撤銷分享。',
  ],
  無法顯示差異: ['Diff unavailable','无法显示差异','差分を表示できません'],
  檔案清單: ['File list','文件列表','ファイル一覧'],
} as const;
export function nav(key:keyof typeof text) {
  const {resolved}=languageState();
  return resolved==='zh-TW' ? text[key][3]??key : text[key][{en:0,'zh-CN':1,ja:2}[resolved]];
}
