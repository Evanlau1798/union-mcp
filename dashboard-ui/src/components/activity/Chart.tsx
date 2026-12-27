import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {t} from '@/i18n';
import {useNavigation} from '@/navigation';
import type {Activity,ChannelView} from '@/types';
import {activityDuration,channelColor,failed,formatTime,requestStatus,toolLabel} from '@/request-display';
import {timelineGroups} from '../../../../src/dashboard-connections';
import {workEnabled} from '@/features';
import {botLabel} from '../ActivityTable';
import {a,stamp} from './labels';
import type {Query,Range} from './query';
import {useTimeline} from './useTimeline';

// Project only the visible part of each existing bar while a new snapshot
// is pending. Counts always come from the server, never from interpolation.
function project(bin:Range,axis:Range){
  const percent=(time:number)=>Math.max(0,Math.min(100,100*(time-axis.from)/(axis.to-axis.from)));
  const left=percent(bin.from),right=percent(bin.to);
  return {left:left+'%',width:`max(0px, calc(${right-left}% - 2px))`};
}

// Move a single strip per channel between snapshots. Project the clock only,
// never request outcomes, and stop if the next snapshot doesn't arrive.
const horizon=3000;
function useStrip(live:boolean,from:number,to:number,width:number){
  const strip=useRef<HTMLDivElement>(null);
  const clock=useRef<{at:number;to:number;offset:number;span:number} | null>(null);
  useLayoutEffect(()=>{
    const node=strip.current;
    const previous=clock.current;
    clock.current=null;
    if(!node||!live||document.documentElement.dataset.reduced==='true')return;
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    if(media.matches)return;
    const at=Number(document.timeline.currentTime??performance.now());
    const span=to-from;
    let offset=0;
    if(previous&&previous.span===span){
      const elapsed=at-previous.at;
      // Carry unfinished motion across the commit and ease out small timing
      // differences. A large jump is a different window, not a catch-up run.
      const residual=to-previous.to-elapsed+previous.offset*(1-elapsed/horizon);
      if(elapsed<horizon&&Math.abs(residual)<300)offset=residual;
    }
    clock.current={at,to,offset,span};
    const shift=(ms:number)=>({transform:`translateX(${ms*width/span}px)`});
    const slide=node.animate([shift(offset),shift(-horizon)],
      {duration:horizon,fill:'forwards',easing:'linear',id:'activity-window'});
    slide.startTime=at;
    const stop=()=>{slide.cancel();node.style.removeProperty('--active-tail');};
    const reduce=()=>{clock.current=null;stop();};
    node.style.setProperty('--active-tail',4+horizon*width/span+'px');
    media.addEventListener('change',reduce);
    return ()=>{media.removeEventListener('change',reduce);stop();};
  },[from,to,width,live]);
  return strip;
}

function Lane({
  events,
  sources,
  ch,
  from,
  to,
  pick,
  group,
  queued,
  live,
  updating,
}: {
  events: Activity[];
  sources: Map<string,string>;
  queued: Set<string>;
  live:boolean;
  updating:boolean;
  ch?: ChannelView;
  from: number;
  to: number;
  pick: (r: Activity) => void;
  group: (r: Activity[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(300);
  const strip=useStrip(live,from,to,width);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="time-track">
      <div ref={strip} className="act-strip">
      {timelineGroups(events, from, to, width).map(({ left, width, lane, events }) => {
        const item = events[0],
          multi = events.length > 1;
        const label = multi
          ? events.length + t(' 筆活動')
          : (workEnabled && item.bot_id ? botLabel(item.bot_id,sources) + ' · ' : '') + toolLabel(item) + ' · ' + formatTime(item.started_at) + ' · ' +
            (queued.has(item.request_id) ? t('排隊中') : item.duration_ms === null ? requestStatus[item.status].label : activityDuration(item.duration_ms));
        return (
          <button
            key={item.request_id}
            title={label}
            aria-label={label}
            className="event"
            disabled={updating}
            data-running={events.some(r=>r.status==='running')||undefined}
            onClick={() => (multi ? group(events) : pick(item))}
            style={{
              left,
              width,
              top: lane * 18 + 2,
              backgroundColor: events.some(failed) ? '#ee534d' : queued.has(item.request_id) ? '#d98816' :
                item.status === 'running' ? '#17a478' : channelColor(ch),
            }}
          >
            {multi ? events.length : ''}
          </button>
        );
      })}
      </div>
    </div>
  );
}


export function Chart({q,names,sources}:{q:Query;names:Map<string,ChannelView>;sources:Map<string,string>}){
  const {inspect}=useNavigation();
  const {chart,preview}=useTimeline(q);
  const {data}=q;
  if(!data?.range)return null;
  const {events,bins}=data;
  const axis=preview??(q.stale&&!q.error?q.viewport:undefined)??data.range;
  const {from,to}=axis;
  const projecting=axis!==data.range;
  const updating=!!preview||q.stale;
  const lanes=new Map<string,Activity[]>();
  const queued=new Set<string>();
  for(const r of events){
    if(!lanes.has(r.channel_id))lanes.set(r.channel_id,[]);
    if(projecting&&(r.started_at>=to||(r.finished_at!==null&&r.finished_at<from)))continue;
    lanes.get(r.channel_id)!.push(r);
    if(r.job_status==='queued'&&r.status==='running')queued.add(r.request_id);
  }
  const max=Math.max(...bins.map(b=>b.starts+b.carry),1);
  const showDate=to-from>3600000||new Date(from).toDateString()!==new Date(to).toDateString()||
    new Date(from).getTimezoneOffset()!==new Date(to).getTimezoneOffset();
  return <div className="act-chart" data-glass-skip="" ref={chart} tabIndex={0} role="group"
    aria-busy={updating}
    aria-label={a('時間軸')+' · '+a('滾輪平移，Alt＋滾輪縮放')+' · '+a('左右鍵平移，＋／－縮放')}>
    {bins.length>0?<div className="act-bins" role="group" data-projecting={projecting||undefined} aria-label={a('分段統計')}>
      {bins.map(b=>{
        const label=stamp(b.from)+' – '+stamp(b.to)+' · '+a('此段開始')+' '+b.starts+' · '+a('跨段')+' '+b.carry;
        return <button key={b.from} type="button" title={label} aria-label={label} disabled={updating||(!b.starts&&!b.carry)}
          style={projecting?project(b,axis):undefined} onClick={()=>q.drill({from:b.from,to:b.to})}>
          {b.starts>0&&<i style={{height:100*b.starts/max+'%'}}/>}
          {b.carry>0&&<i className="act-carried" style={{height:100*b.carry/max+'%'}}/>}
        </button>;
      })}
    </div>:<div className="act-lanes">
      {!lanes.size&&<div className="time-track act-empty-track"/>}
      {Array.from(lanes.keys()).sort().map(id=>{
        const items=lanes.get(id)!;
        const ch=names.get(id);
        return <div key={id} className="act-lane">
          <b className="truncate text-xs" title={ch?.name??id}>{ch?.name??items[0]?.channel_name??id}</b>
          <Lane events={items} sources={sources} queued={queued} ch={ch} from={from} to={to} pick={inspect} group={q.select}
            live={q.moving&&!projecting} updating={updating}/>
        </div>;
      })}
    </div>}
    <div className="act-scale muted"><span>{stamp(from,showDate)}</span>
      {updating?<span>{t('更新中…')}</span>:<>
        <span className="act-hint">{a('滾輪平移，Alt＋滾輪縮放')}</span>
        <span className="act-keys">{a('左右鍵平移，＋／－縮放')}</span>
        {!!bins.length&&<span className="act-legend">{a('此段開始')} {bins.reduce((sum,v)=>sum+v.starts,0)} · {a('跨段')} {bins[0].carry}</span>}
      </>}
      <span>{stamp(to,showDate)}</span></div>
  </div>;
}
