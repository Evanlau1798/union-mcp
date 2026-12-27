import { useEffect, useRef, useState } from 'react';
import { link, t, useMedia } from './preferences';

const demos=[
  ['channels', t('AI connections','AI 連接','AI 连接','AI 接続'),
    t('Start with the AI you use.','先選你常用的 AI','先选你常用的 AI','いつもの AI を選ぶ'),
    t('Open Settings → AI connections and add a channel. ChatGPT can use OpenAI Tunnel without a domain. For a desktop client on this PC, choose local stdio.',
      '到「設定 → AI 連接」新增通道。想讓 ChatGPT 操作電腦，可以用 OpenAI Tunnel，不必自備網域。若 AI 程式就裝在這台電腦上，選本機 stdio 即可。',
      '在“设置 → AI 连接”中添加通道。用 OpenAI Tunnel 连接 ChatGPT，无需自备域名。要连接这台电脑上的 AI 客户端，可以选择本地 stdio。',
      '「設定 → AI 接続」でチャンネルを追加します。ChatGPT は独自ドメインがなくても OpenAI Tunnel で接続できます。同じ PC のアプリにはローカル stdio を選びます。')],
  ['overview', t('Overview','總覽','总览','概要'),
    t('Did the tests pass?','測試跑完了嗎？','测试跑完了吗？','テストの結果は？'),
    t('Ask your AI to run the tests in your project. Open the latest request to see the command, how long it ran and the result it returned.',
      '請 AI 在專案裡跑一次測試。回到總覽，點開最近一筆請求，就能核對它下了什麼指令、跑了多久，以及測試結果。',
      '让 AI 在项目里跑一次测试。在总览里打开最近的请求，核对它执行的命令、耗时和测试结果。',
      'AI にプロジェクトのテストを頼んだら、概要から直近のリクエストを開きます。実行したコマンドと所要時間、返ってきた結果を確認できます。')],
  ['connections', t('Activity · Timeline','活動 · 時間軸','活动 · 时间轴','アクティビティ · タイムライン'),
    t('See what ran together.','哪些指令同時在跑？','哪些命令在同时运行？','同時に動いた処理を探す'),
    t('Hover over a block to bring its request to the top of the list. Hover over a row to find it on the timeline. Drag to look back, then pan to the right edge to follow live activity.',
      '游標停在時間軸的色塊上，對應的指令會暫時排到清單最上方。反過來指向清單，圖上也會亮起來。左右拖曳查看先前的紀錄，回到最右端就能追蹤最新進度。',
      '把鼠标停在时间轴的色块上，对应的命令会暂时排到列表顶部。指向列表中的一行，图上也会高亮。左右拖动可回看记录，回到最右侧即可跟踪实时进度。',
      '色の付いた枠にカーソルを合わせると、該当するリクエストが一覧の先頭に移ります。一覧の行からも図の位置を確認できます。ドラッグで過去に戻り、右端でライブ表示に戻れます。')],
  ['traffic', t('Activity · Search','活動 · 搜尋','活动 · 搜索','アクティビティ · 検索'),
    t('Find a command from yesterday.','找回昨天那行指令','找回昨天的命令','昨日のコマンドを探す'),
    t('Type part of a command, such as npm. Start with the time on screen, then search all history if you need to go further back. Open a result to inspect the output.',
      '記得指令裡有 npm 就夠了。搜尋會先查畫面上的時間範圍，找不到就按「查全部紀錄」。點開結果，看看當時回傳了什麼。',
      '只记得命令里有 npm 也能搜。搜索会先查当前时间范围，找不到就点“查全部记录”。打开结果即可查看当时的输出。',
      'npm など、覚えている部分だけで検索できます。表示中の期間に見つからなければ「全履歴を検索」を選び、該当する行を開いて出力を確認します。')],
  ['work', t('Work','工作區','工作区','ワーク'),
    t('Give the next AI the context.','把數字交給另一位 AI','让另一个 AI 接着做','別の AI に続きを頼む'),
    t('Pair each bot in Settings, then start a group in Work. Ask one to compare monthly orders and mention the other with @ to make a table. Background replies depend on the platform.',
      '先在設定裡配對 Bot，再到工作區開群組。請一位 AI 比較兩個月的訂單數，再用 @ 指名另一位整理成表格。離開網頁後能否自動回覆，取決於平台支援與收件設定。',
      '先在设置里配对 Bot，再到工作区创建群聊。请一个 AI 比较两个月的订单量，再用 @ 请另一个整理成表格。离开网页后能否自动回复，取决于平台支持和收件设置。',
      '設定で Bot をペアリングし、グループを作ります。月別の注文数を比較してもらい、別の AI を @ で指定して表にまとめてもらえます。ページを閉じた後の返信は、各サービスの対応状況と受信設定によります。')],
  ['settings', t('Settings · Storage','設定 · 儲存空間','设置 · 存储空间','設定 · ストレージ'),
    t('Choose what to keep.','截圖要留多久？','截图要保留多久？','画像をいつまで残す？'),
    t('Keep screenshots long enough to review a run, set a storage limit or turn collection off. Work attachments have their own retention policy.',
      '想在下班前回看 AI 的操作，可以保留幾小時的截圖，再設個容量上限。也可以關閉圖片收集。工作區附件有獨立的保存期限。',
      '想在下班前回顾 AI 的操作，可以保留几小时的截图，再设置容量上限。也可以关闭图片收集。工作区附件有独立的保留期限。',
      '作業を振り返る時間に合わせて、スクリーンショットの保存期間と容量の上限を選べます。収集をオフにすることもできます。添付ファイルの保存期間は別に設定します。')],
];

function Demo({src,label}:{src:string;label:string}){
  const ref=useRef<HTMLVideoElement>(null);
  useEffect(()=>{
    const video=ref.current!;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let visible=false;
    function update(){
      if(!visible||document.hidden||reduced.matches){
        video.pause();
        return;
      }
      if(!video.src)video.src=src+'.mp4';
      void video.play().catch(()=>{ /* Keep the poster when autoplay is unavailable. */ });
    }
    const observer=new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;
      update();
    });
    observer.observe(video);
    reduced.addEventListener('change',update);
    document.addEventListener('visibilitychange',update);
    return ()=>{
      observer.disconnect();
      reduced.removeEventListener('change',update);
      document.removeEventListener('visibilitychange',update);
      video.pause();
    };
  },[src]);
  return <video ref={ref} className="demo" aria-label={label} muted loop playsInline
    disablePictureInPicture disableRemotePlayback preload="none" poster={src+'.jpg'}/>;
}

export function Showcase(){
  const media=useMedia();
  const [stills,setStills]=useState(()=>
    (navigator as Navigator & {connection?:{saveData?:boolean}}).connection?.saveData===true);
  return <><section className="principle">
    <h2>{t('Different assistants. The same files.','換個 AI，接著做。','换个 AI，接着做。','AI を替えても、同じファイルで。')}</h2>
    <p>{t('Ask one AI to edit a file and another to run the tests in the same folder. Union MCP runs tools on your Windows PC and returns the results to the connected AI. You can check each request and pause a channel at any time.',
      '讓一個 AI 修改檔案，再請另一個到同一個資料夾跑測試。Union MCP 在你的 Windows 電腦上執行工具，將結果傳回呼叫它的 AI。每一步都能回到控制台核對，想暫停時也能單獨停用一條通道。',
      '让一个 AI 修改文件，再请另一个在同一目录里运行测试。Union MCP 在你的 Windows 电脑上执行工具，把结果发回调用它的 AI。你可以在控制台核对每一步，也能随时暂停某条通道。',
      'ある AI にファイルを編集してもらい、別の AI に同じフォルダーでテストを頼めます。Union MCP は手元の Windows PC でツールを実行し、呼び出した AI に結果を返します。操作の確認やチャンネルの一時停止はダッシュボードから行えます。')}</p>
    <small>{t('Recorded with sample data','以下操作使用示範資料','以下操作使用示例数据','デモにはサンプルデータを使用しています')}</small>
  </section>{demos.map(([slug,label,title,body])=><article className="feature" id={slug} key={slug}>
    <div>
      <strong>{label}</strong>
      <h2>{title}</h2>
      <p>{body}</p>
      <a href={link('docs')+'#'+slug}>{t('Explore '+label,'查看'+label,'查看'+label,label+'の使い方')} →</a>
    </div>
    {stills?<img className="demo" src={media(slug)+'.jpg'} alt={label} loading="lazy"/>:<Demo key={media(slug)} src={media(slug)} label={label}/>}
  </article>)}
    <button type="button" className="mx-auto block cursor-pointer text-sm underline underline-offset-4 motion-reduce:hidden"
      onClick={()=>setStills(!stills)}>
      {stills?t('Show videos','顯示影片','显示视频','動画を表示'):t('Show screenshots','改看靜態圖片','改看静态图片','静止画を表示')}
    </button>
  </>;
}
