import { useEffect, useRef, useState } from 'react';
import { link, t, useMedia } from './preferences';

const demos=[
  ['overview', t('Overview','總覽','总览','概要'),
    t('Start with the big picture.','先掌握全局。','先掌握全局。','全体をひと目で。'),
    t('See which channels are online and how many tools are running. Pick a spike in the latency chart to inspect the call behind it.',
      '查看在線通道和執行中的工具。在耗時圖上點選尖峰，直接查看是哪一筆請求拖慢了速度。',
      '查看在线通道和正在运行的工具。点击耗时图上的峰值，直接查看是哪次请求拖慢了速度。',
      'オンラインのチャンネルと実行中のツールを確認。処理時間のグラフでピークを選ぶと、該当するリクエストを開けます。')],
  ['traffic', t('Traffic','流量','流量','通信'),
    t('Follow a single request.','追蹤每一次請求。','追踪每一次请求。','リクエストをたどる。'),
    t('Filter by tool, channel or response time. Open a row to compare the command with its result, including captured images when available.',
      '依工具、通道或耗時篩選。點選一列，比對指令與執行結果，也能檢視已保存的圖片。',
      '按工具、通道或耗时筛选。点击一行，对比命令与执行结果，还能查看已保存的图片。',
      'ツール、チャンネル、処理時間で絞り込み。行を選んでコマンドと結果を見比べ、保存された画像も確認できます。')],
  ['connections', t('Connections','連線','连接','接続'),
    t('Catch even the shortest jobs.','再短的指令也能回看。','再短的命令也能回看。','短い処理も見逃さない。'),
    t('Watch running commands light up in the activity list. Compare overlapping jobs on the timeline and revisit completed calls.',
      '最近活動會醒目標示執行中的指令。從時間軸比對同時進行的工作，完成後仍能回看結果。',
      '最近活动会高亮正在运行的命令。从时间轴对比并行任务，完成后仍能回看结果。',
      '実行中のコマンドは履歴で強調表示されます。タイムラインで同時進行の作業を比較し、終了後も結果を確認できます。')],
  ['channels', t('Channels','通道','通道','チャンネル'),
    t('Give each service a place.','每個服務，各有通道。','每个服务，各有通道。','サービスごとに接続を管理。'),
    t('Add a desktop client or a secure tunnel. Give each channel a name and color, then pin the ones you use most.',
      '新增桌面客戶端或安全隧道。為各通道設定名稱與識別色，把常用通道置頂。',
      '添加桌面客户端或安全隧道。为每个通道设置名称和颜色，置顶常用通道。',
      'デスクトップクライアントや安全なトンネルを追加。接続ごとに名前と色を設定し、よく使うチャンネルを上部に固定できます。')],
  ['settings', t('Settings','設定','设置','設定'),
    t('Decide what stays on your PC.','掌握資料的保存方式。','掌握数据的保存方式。','保存方法を自分で決める。'),
    t('Set image retention and storage limits. Change the interface language, manage private network access and check for updates.',
      '調整圖片保存時間與容量上限。切換介面語言、管理區網存取，並檢查版本更新。',
      '调整图片保存时间与容量上限。切换界面语言、管理局域网访问，并检查版本更新。',
      '画像の保存期間と容量を指定。表示言語の変更、ローカルネットワークからのアクセス管理、更新の確認もできます。')],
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
  return <>{demos.map(([slug,label,title,body])=><article className="feature" id={slug} key={slug}>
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
