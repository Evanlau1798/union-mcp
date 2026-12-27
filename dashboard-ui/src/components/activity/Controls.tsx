import {lazy,Suspense,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {HugeiconsIcon} from '@hugeicons/react';
import {FilterIcon,Search01Icon} from '@hugeicons/core-free-icons';
import {t} from '@/i18n';
import type {OverviewSnapshot} from '@/types';
import {workEnabled} from '@/features';
import {useVisitState} from '@/navigation';
import {GlassButton,GlassSelect,GlassInput} from '../liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogClose} from '../liquid-glass/glass-dialog';
import {BotDiagnostics} from '@/work-admin/BotDiagnostics';
import {a,stamp} from './labels';
import {clear,type Query} from './query';

const DateReel=lazy(()=>import('../liquid-glass/glass-date-reel'));

function civil(date:Date){
  return new Date(date.getTime()-60000*date.getTimezoneOffset()).toISOString().slice(0,16);
}

// Preserve the exact instant when reopening a range in a repeated local hour.
function useBoundary(initial:()=>number){
  const [value,setValue]=useState<string|number>(initial);
  const instant=typeof value==='number'?value:Date.parse(value);
  const text=typeof value==='number'?civil(new Date(value)):value;
  return {instant,text,setValue};
}

const shortcuts=[['今天',1],['昨天',-1],['近 7 天',7],['近 30 天',30]] as const;

function Dates({q,done}:{q:Query;done:()=>void}){
  const {instant:from,text:start,setValue:setStart}=useBoundary(()=>q.custom?.from??Math.floor(Date.now()/60000)*60000-3600000);
  const {instant:to,text:end,setValue:setEnd}=useBoundary(()=>q.custom?.to??Math.floor(Date.now()/60000)*60000+60000);
  // A submit can follow a native wheel event before React paints the disabled button.
  const pending=useRef({start:false,end:false});
  const [moving,setMoving]=useState(false);
  function motion(side:'start'|'end',active:boolean){
    pending.current[side]=active;
    setMoving(pending.current.start||pending.current.end);
  }
  const valid=from>=0&&from<to&&civil(new Date(from))===start&&civil(new Date(to))===end;
  const ready=valid&&!moving;
  function chooseDays(days?:number){
    if(pending.current.start||pending.current.end)return;
    const now=new Date();
    const midnight=(offset:number)=>new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset);
    if(days!==undefined)setStart(midnight(days===-1?-1:1-days).getTime());
    // End is exclusive. Include the current minute even during a repeated local hour.
    setEnd(days===-1?midnight(0).getTime():(Math.floor(now.getTime()/60000)+1)*60000);
  }
  return <form className="act-dates" onSubmit={e=>{
    e.preventDefault();
    if(!ready||pending.current.start||pending.current.end)return;
    q.drill({from,to});
    done();
  }}>
    <div className="act-date-body">
      <div className="act-days">
        {shortcuts.map(([label,days])=><button key={label} type="button" disabled={moving}
          onClick={()=>chooseDays(days)}>{a(label)}</button>)}
      </div>
      <div className="act-wheels" data-glass-skip="">
        <section>
          <h2>{a('開始')}</h2>
          <DateReel aria-label={a('開始')} required hourCycle={24} intro={false} value={start||null}
            onPendingChange={active=>motion('start',active)} onValueChange={v=>setStart(v??'')}/>
        </section>
        <section>
          <h2>{a('結束（不含）')}</h2>
          <button className="act-until" type="button" disabled={moving}
            onClick={()=>chooseDays()}>{a('到今天')}</button>
          <DateReel aria-label={a('結束（不含）')} required hourCycle={24} intro={false} value={end||null}
            onPendingChange={active=>motion('end',active)} onValueChange={v=>setEnd(v??'')}/>
        </section>
      </div>
    </div>
    {!valid&&<p className="text-xs" role="status">{a('請確認起訖時間，結束須晚於開始。')}</p>}
    <div className="act-date-actions">
      <GlassDialogClose>{t('取消')}</GlassDialogClose>
      <GlassDialogClose variant="solid" type="submit" disabled={!ready}>{a('套用區間')}</GlassDialogClose>
    </div>
  </form>;
}
const optics={shadow:.25};
export function Controls({q,snapshot,sources}:{q:Query;snapshot:OverviewSnapshot;sources:Map<string,string>}){
  const {data,filter:f,update,custom,minutes}=q;
  const [more,toggle]=useVisitState('advanced',false);
  const [dates,open]=useState(false);
  // The activity toolbar stays mounted offscreen. Only a new user action may reopen it.
  useLayoutEffect(()=>{if(q.hidden)open(false);},[q.hidden]);
  const header=useRef<HTMLDivElement>(null);
  const opener=useRef<HTMLElement|null>(null);
  const [position,place]=useState<CSSProperties>();
  function showDates(trigger?:HTMLElement){
    opener.current=trigger??header.current?.querySelector<HTMLElement>('.act-range [role=combobox]')??null;
    open(true);
  }
  useLayoutEffect(()=>{
    if(!dates||!header.current)return;
    const head=header.current;
    const align=()=>{
      const rect=head.querySelector('.act-range')?.getBoundingClientRect();
      if(rect)place({'--range-x':rect.right+'px','--range-y':rect.bottom+8+'px'} as CSSProperties);
    };
    align();
    const observer=new ResizeObserver(align);
    observer.observe(head);
    const scroller=head.closest('.act-page');
    scroller?.addEventListener('scroll',align);
    window.addEventListener('resize',align);
    return ()=>{
      observer.disconnect();
      scroller?.removeEventListener('scroll',align);
      window.removeEventListener('resize',align);
    };
  },[dates]);
  const channels=new Map(snapshot.channels.map(ch=>[ch.channel_id,ch.name]));
  const tools=new Set<string>();
  for(const item of [...snapshot.recent_requests??[],...data?.requests??[]]){
    tools.add(item.tool);
    if(!channels.has(item.channel_id))channels.set(item.channel_id,item.channel_name);
  }
  if(f.channelId&&!channels.has(f.channelId))channels.set(f.channelId,f.channelId);
  if(f.tool)tools.add(f.tool);
  const all=!custom&&!q.span;
  const count=[f.channelId,f.tool,f.status,f.bots,f.slow,f.images,f.showPolls].filter(Boolean).length;
  const options=[1,5,15,60,1440,-1,0].map((n,i)=>({value:String(n),label:[
    a('近 1 分鐘'),t('近 5 分鐘'),t('近 15 分鐘'),t('近 1 小時'),t('近 24 小時'),a('自訂區間'),a('全部紀錄')][i]}));
  const preset=q.following?options.find(({value})=>Number(value)>0&&Math.abs(Number(value)*60000-q.span)<=1)?.value:String(minutes);
  const chips=[
    {name:t('執行中'),active:f.status==='running',click:()=>update({status:f.status==='running'?'':'running'})},
    {name:t('異常'),active:f.status==='errors',click:()=>update({status:f.status==='errors'?'':'errors'})},
    ...(workEnabled?[{name:'Bots',active:f.bots,click:()=>update({bots:!f.bots})}]:[]),
    {name:t('慢請求'),active:f.slow,click:()=>update({slow:!f.slow})},
    {name:t('包含圖片'),active:f.images,click:()=>update({images:!f.images})},
    {name:t('輪詢')+(data?.polls?' '+data.polls:''),active:f.showPolls,click:()=>update({showPolls:!f.showPolls})},
  ];
  return <>
    <div className="page-head" ref={header}>
      <h1>{a('活動')}</h1>
      {!q.hidden&&<GlassSelect label={t('時間範圍')} hideLabel tempo="quick" className="act-range"
        placeholder={q.following?a('即時區間'):a('自訂區間')} value={dates?'-1':q.viewport&&!q.following?null:custom?'-1':preset??null} options={options}
        onValueChange={v=>{if(v==='-1')showDates();else if(v){open(false);q.range(Number(v));}}}/>}
      <GlassButton size="sm" title={!q.paused?a('暫停畫面更新，服務仍會繼續。'):undefined}
        onClick={()=>q.paused?q.latest():q.hold(true)}>
        {q.paused?t('回到最新'):t('暫停更新')}
      </GlassButton>
    </div>
    <GlassDialog open={dates&&!q.hidden} onOpenChange={open}>
      <GlassDialogContent className="act-date-dialog" tint={0.93} dim={0.23} style={position}
        finalFocus={()=>opener.current?.isConnected?opener.current:null}>
        <GlassDialogTitle>{a('自訂區間')}</GlassDialogTitle>
        <Suspense fallback={<p role="status">{t('載入中…')}</p>}>
          <Dates q={q} done={()=>open(false)}/>
        </Suspense>
      </GlassDialogContent>
    </GlassDialog>
    <div className="glass-tools act-tools">
      <div className="traffic-search flex min-w-0 items-center gap-2">
        <GlassInput type="search" aria-label={a('搜尋活動')} className="w-0 min-w-0 flex-1" clearLabel={t('清除搜尋')}
          maxLength={256} optics={optics} title={a('搜尋已去敏的摘要與預覽，不含完整輸出。')}
          start={<HugeiconsIcon icon={Search01Icon} className="size-4"/>}
          value={f.search} placeholder={a('搜尋工具、指令或錯誤代碼')} onValueChange={search=>update({search})}/>
        <GlassButton pull={false} material="tinted" className="chip act-all" aria-label={all?a('回到即時'):a('查全部紀錄')}
          onClick={()=>{open(false);q.range(all?q.liveLength:0);}}>
          {all?a('回到即時'):<><span className="sm:hidden">{a('查全部')}</span><span className="hidden sm:inline">{a('查全部紀錄')}</span></>}
        </GlassButton>
        <GlassButton pull={false} material="tinted" className="chip advanced-filter" aria-expanded={more}
          aria-label={t('進階篩選')+' '+count} aria-pressed={count>0||more} onClick={()=>toggle(!more)}>
          <HugeiconsIcon icon={FilterIcon} className="size-4"/><span className="hidden sm:inline">{t('篩選')}</span>{count||''}
        </GlassButton>
      </div>
      <div className="act-bar" data-more={more}>
        {!q.hidden&&<GlassSelect label={t('篩選通道')} hideLabel tempo="quick" className="act-source" value={f.channelId}
          options={[{value:'',label:t('全部通道')},...[...channels].map(([value,label])=>({value,label}))]}
          onValueChange={v=>update({channelId:v??''})}/>}
        {more&&!q.hidden&&<GlassSelect label={t('工具')} hideLabel tempo="quick" className="act-source" value={f.tool}
          options={[{value:'',label:t('所有工具')},...[...tools].sort().map(value=>({value,label:value}))]}
          onValueChange={v=>update({tool:v??''})}/>}
        {chips.map(c=><GlassButton key={c.name} size="sm" pull={false} material="tinted" className="chip"
          aria-pressed={c.active} onClick={c.click}>{c.name}</GlassButton>)}
        {workEnabled&&f.bots&&<BotDiagnostics rows={data?.requests??[]} names={sources}/>}
        {(count>0||f.search)&&<button className="act-link" onClick={()=>update(clear(q.defaults.polls))}>{a('清除條件')}</button>}
      </div>
      {!more&&(f.tool||chips.some(c=>c.active))&&<div className="act-filters">
        {f.tool&&<button onClick={()=>update({tool:''})}>{f.tool} ×</button>}
        {chips.filter(c=>c.active).map(c=><button className="min-[720px]:hidden" key={c.name} onClick={c.click}>{c.name} ×</button>)}
        <button className="act-link min-[720px]:hidden" onClick={()=>update(clear(q.defaults.polls))}>{a('清除條件')}</button>
      </div>}
      {custom&&q.period&&<div className="act-filters act-period"><button className="act-link" onClick={()=>q.drill()}>‹ {a('上層區間')}</button>
        <button onClick={e=>showDates(e.currentTarget)}><span>{stamp(custom.from)} – </span><span>{stamp(custom.to)}</span></button></div>}
    </div>
  </>;
}
