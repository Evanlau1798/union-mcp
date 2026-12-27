import {lazy,Suspense,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {t} from '@/i18n';
import type {OverviewSnapshot} from '@/types';
import {GlassButton,GlassSelect} from '../liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogClose} from '../liquid-glass/glass-dialog';
import {a,stamp} from './labels';
import {Search} from './Search';
import type {Query} from './query';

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
export function Controls({q,snapshot,sources}:{q:Query;snapshot:OverviewSnapshot;sources:Map<string,string>}){
  const {custom,minutes}=q;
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
  const options=[1,5,15,60,1440,-1,0].map((n,i)=>({value:String(n),label:[
    a('近 1 分鐘'),t('近 5 分鐘'),t('近 15 分鐘'),t('近 1 小時'),t('近 24 小時'),a('自訂區間'),a('全部紀錄')][i]}));
  const preset=q.following?options.find(({value})=>Number(value)>0&&Math.abs(Number(value)*60000-q.span)<=1)?.value:String(minutes);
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
    <div className="act-tools">
      {!q.hidden&&<Search q={q} snapshot={snapshot} sources={sources}/>}
      {custom&&q.period&&<div className="act-filters act-period"><button className="act-link" onClick={()=>q.drill()}>‹ {a('上層區間')}</button>
        <button onClick={e=>showDates(e.currentTarget)}><span>{stamp(custom.from)} – </span><span>{stamp(custom.to)}</span></button></div>}
    </div>
  </>;
}
