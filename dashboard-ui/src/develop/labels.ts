import { languageState } from '../i18n';

const labels = {
  登入提示:['Run codex login on this computer, then retry.','请在这台电脑上运行 codex login，然后重试。','このコンピュータで codex login を実行してから再試行してください。'],
  連線提示:['Unable to connect. Check that the Codex CLI is installed on this computer.','无法连接，请检查这台电脑上是否已安装 Codex CLI。','接続できません。このコンピュータに Codex CLI がインストールされているか確認してください。'],
  重試:['Retry','重试','再試行'],
  選擇專案:['Choose project','选择项目','プロジェクトを選択'],
  權限:['Permissions','权限','権限'],
  專案內可寫:['Project files','项目内可写','プロジェクト内の編集'],
  完整存取:['Full access','完全访问','フルアクセス'],
  '僅能列出、讀取和編輯專案文字檔。':['List, read and edit project text files only.','只能列出、读取和编辑项目文本文件。','プロジェクト内のテキストファイルの一覧表示・読み取り・編集のみ。'],
  '允許這一輪完整存取？':['Allow full access for this turn?','允许本轮完全访问？','今回のみフルアクセスを許可しますか？'],
  'AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。':['The AI can run commands, access the network and change files outside this project without asking again.','AI 可以执行命令、联网和修改项目外的文件，无需再次确认。','AI は確認なしでコマンドの実行、ネットワークへの接続、プロジェクト外のファイル変更ができます。'],
  '佇列中的下一輪使用專案權限。':['Queued turns use project access.','排队的下一轮使用项目权限。','次のキューはプロジェクト内の編集に戻ります。'],
  '想在 {0} 做些什麼？':['What should we work on in {0}?','想在 {0} 做些什么？','{0} で何をしますか？'],
  開始新對話:['Start a conversation','开始新对话','会話を始める'],
  新對話:['New chat','新对话','新しいチャット'],
  未分類:['Unfiled','未分类','未分類'],
  專案:['Projects','项目','プロジェクト'],
  新增專案:['Add project','添加项目','プロジェクトを追加'],
  本機密碼:['Dashboard password','控制台密码','ダッシュボードのパスワード'],
  置頂:['Pin','置顶','固定'],
  取消置頂:['Unpin','取消置顶','固定を解除'],
  變更:['Changes','更改','変更'],
  工作目錄與HEAD的差異:['Working tree vs HEAD · includes pre-existing changes','工作区与 HEAD 的差异，包含已有改动','HEAD との差分（既存の変更を含む）'],
  部分內容已省略:['Some content omitted','已省略部分内容','一部省略'],
  執行前已存在:['Pre-existing','执行前已存在','実行前から存在'],
  '執行期間有變更（來源未確認）':['Changed during turn (source unconfirmed)','执行期间有更改（来源未确认）','実行中に変更（変更元未確認）'],
  來源未知:['Unknown origin','来源未知','変更元不明'],
  調整寬度:['Resize panel','调整宽度','幅を変更'],
  上移:['Move up','上移','上へ'],
  下移:['Move down','下移','下へ'],
  立即引導:['Steer now','立即引导','今すぐ指示'],
  排隊:['Queue','排队','キューに追加'],
  此命令可能在沙盒外執行:['This command may run outside the sandbox.','此命令可能在沙盒外执行','このコマンドはサンドボックスの外で実行される可能性があります。'],
  允許:['Allow','允许','許可'],
  拒絕:['Deny','拒绝','拒否'],
  回到最新一輪:['Latest turn','回到最新一轮','最新のターンへ'],
  這一輪:['Turn','轮次','ターン'],
  模型:['Model','模型','モデル'],
  思考程度:['Reasoning','推理强度','推論レベル'],
  私人對話:['Private session','私密会话','非公開セッション'],
  公開任務標題:['Public task title','公开任务标题','公開用のタスク名'],
  公開摘要:['Public summary','公开摘要','公開用の要約'],
  發佈到群組:['Post to group','发送到群组','グループに投稿'],
  參照檔案:['Reference a file','引用文件','ファイルを参照'],
  檢查變更:['Review changes','检查更改','変更をレビュー'],
  擬定計畫:['Plan the work','制定计划','計画を作成'],
  查找檔案:['Find a file…','查找文件…','ファイルを検索…'],
  沒有符合的檔案:['No matching files','没有匹配的文件','該当するファイルがありません'],
  群組連結:['Linked group','关联群组','連携グループ'],
  子任務:['Subtasks','子任务','サブタスク'],
  新增子任務:['Create subtask','创建子任务','サブタスクを作成'],
  允許委派給:['Allow delegation to','允许委派给','委任を許可する相手'],
  同時執行上限:['Max concurrent subtasks','最大并发子任务数','同時実行数の上限'],
  上層任務:['Parent task','父任务','親タスク'],
  工作群組:['Open chat','查看聊天','チャットを開く'],
  指令佇列:['Queued instructions','指令队列','実行待ちの指示'],
  續接提示:['Continue this session…','继续此会话…','このセッションを続ける…'],
  等待確認結果:['Outcome unknown. Check the previous turn first.','结果未知，请先核对上一轮。','結果が不明です。前のターンを確認してください。'],
  結束後執行:['Next instruction…','下一条指令…','次の指示を入力…'],
} satisfies Record<string,[string,string,string]>;

export function d(key:keyof typeof labels) {
  const {resolved} = languageState();
  if (resolved === 'zh-TW') {
    if (key === '登入提示') return '請在這部電腦執行 codex login，登入後重試。';
    if (key === '連線提示') return '無法連線，請確認這部電腦已安裝 Codex CLI。';
    return key;
  }
  return labels[key][{en:0,'zh-CN':1,ja:2}[resolved]];
}
