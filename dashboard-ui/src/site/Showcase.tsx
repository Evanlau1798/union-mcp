import { useEffect, useRef, useState } from 'react';
import { link, t, useMedia } from './preferences';

const demos=[
  ['overview', t('Overview','總覽','总览','概要'),
    t('Start with the big picture.','哪筆請求花的時間最長？','哪条请求耗时最长？','時間がかかった処理を探す'),
    t('See which channels are online and how many tools are running. Pick a spike in the latency chart to inspect the call behind it.',
      '總覽會列出目前在線的通道和執行中的工具。點一下「請求耗時」圖上最高的那根長條，就能看當時執行了什麼。',
      '在总览里查看哪些通道在线、哪些工具正在运行。点击「请求耗时」图中最高的柱子，就能看到当时执行的命令。',
      '「概要」には、オンラインのチャンネルと実行中のツールが表示されます。「リクエスト時間」のグラフで一番高い棒を選ぶと、そのときの処理内容を確認できます。')],
  ['traffic', t('Activity · History','活動 · 歷史紀錄','活动 · 历史记录','アクティビティ · 履歴'),
    t('Follow a single request.','對照指令和執行結果','对照命令和执行结果','コマンドと結果を見比べる'),
    t('Filter by tool, channel or response time. Open a row to compare the command with its result, including captured images when available.',
      '記得指令裡的幾個字就能搜尋，也可以按工具或通道篩選。點開一筆紀錄，就能看到回傳內容和當時存下來的截圖。',
      '输入命令中的几个字就能搜索，也可以按工具或通道筛选。点开一条记录，就能查看返回结果和当时保存的截图。',
      'コマンドの一部を入力して検索したり、ツールやチャンネルで絞り込んだりできます。行を選ぶと、実行結果と保存済みのスクリーンショットが開きます。')],
  ['connections', t('Activity · Live','活動 · 即時','活动 · 实时','アクティビティ · ライブ'),
    t('Catch even the shortest jobs.','剛才有哪些指令同時在跑？','刚才哪些命令在同时运行？','同時に動いていた処理を確認'),
    t('Watch running commands light up in the activity list. Compare overlapping jobs on the timeline and revisit completed calls.',
      '時間軸會依通道排出每筆指令的起訖時間。清單會標出還在執行的指令，一閃而過的短指令也能點開看結果。',
      '时间轴按通道显示每条命令的起止时间。列表会高亮正在运行的命令。即使一条命令瞬间就执行完了，也能在这里查看结果。',
      'タイムラインには、チャンネルごとに処理の開始から終了までが表示されます。一覧では実行中のコマンドが強調され、すぐに終わった処理も後から開けます。')],
  ['channels', t('Settings · AI connections','設定 · AI 連接','设置 · AI 连接','設定 · AI 接続'),
    t('Give each service a place.','用顏色分辨不同的 AI','用颜色区分不同的 AI','接続先ごとに色分け'),
    t('Add a desktop client or a secure tunnel. Give each channel a name and color, then pin the ones you use most.',
      '桌面程式可以用 stdio，網頁版 AI 則透過隧道連線。替每個通道取個好認的名字、選個顏色，再把常用的放到最上面。',
      '桌面客户端可以用 stdio 连接，网页版 AI 则通过隧道连接。为每个通道取个容易辨认的名字，选好颜色，再把常用的通道置顶。',
      'デスクトップアプリは stdio で、Web 版の AI はトンネル経由で接続します。チャンネルに名前と色を付けて、よく使うものを一番上に固定できます。')],
  ['settings', t('Settings','設定','设置','設定'),
    t('Decide what stays on your PC.','截圖要留多久？','截图要保留多久？','スクリーンショットの保存期間を設定'),
    t('Set image retention and storage limits. Change the interface language, manage private network access and check for updates.',
      '你可以限制截圖的保存時間和占用空間，也可以關閉收集。想換介面語言、讓手機連上控制台或檢查更新，都在這裡設定。',
      '你可以设置截图的保留时间和存储上限，也可以关闭截图收集。切换界面语言、允许手机访问控制台和检查更新也都在这里。',
      '画像の保存期間と容量の上限を指定できます。画像を残したくないときは収集をオフにしてください。表示言語の変更、スマートフォンからの接続設定、更新の確認もここで行えます。')],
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
  return <><small>{t('Videos show the earlier layout. Find Traffic and Connections in Activity, and Channels in Settings → AI connections.',
    '示範影片沿用舊版畫面。「流量」和「連線」已合併為「活動」，通道管理移至「設定 → AI 連接」。',
    '演示视频沿用旧版界面。“流量”和“连接”已合并为“活动”，通道管理移至“设置 → AI 连接”。',
    '動画は旧版の画面です。「通信」と「接続」は「アクティビティ」に統合され、チャンネルは「設定 → AI 接続」に移りました。')}</small>{demos.map(([slug,label,title,body])=><article className="feature" id={slug} key={slug}>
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
