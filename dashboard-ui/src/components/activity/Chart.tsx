import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {t} from '@/i18n';
import {useNavigation} from '@/navigation';
import type {Activity,ChannelView} from '@/types';
import {activityDuration,channelColor,failed,formatTime,requestStatus,toolLabel} from '@/request-display';
import {timelineGroups} from '../../../../src/dashboard-connections';
import {workEnabled} from '@/features';
import {botLabel} from '../ActivityTable';
import {a,stamp} from './labels';
import type {Query,Range,Result} from './query';
import {useTimeline} from './useTimeline';
import {useChartBuffer,drawing} from './chartBuffer';
import {useGlide} from './useGlide';
import {TimeRuler} from './TimeRuler';
import {useStrip,useStripClock,type StripClock} from './useStrip';

// Project only the visible part of each existing bar while a new snapshot
// is pending. Counts always come from the server, never from interpolation.
function project(bin:Range,axis:Range){
  const percent=(time:number)=>Math.max(-100,Math.min(200,100*(time-axis.from)/(axis.to-axis.from)));
  const left=percent(bin.from),right=percent(bin.to);
  return {left:left+'%',width:`max(0px, calc(${right-left}% - min(2px, ${(right-left)*.2}%)))`};
}

// During navigation events are not actionable until the requested snapshot
// arrives. Batch their rounded bars by color instead of laying out hundreds
// of disabled buttons on each input. Idle buttons retain the real labels.
function previewBars(groups:ReturnType<typeof timelineGroups<Activity>>,origin:number,color:(rows:Activity[])=>string){
  const paths=new Map<string,string>();
  const labels=[];
  for(const {left,width:w,lane,events} of groups){
    const x=left-origin,y=lane*18+2,fill=color(events);
    const path=`M${x+5} ${y}h${w-10}q5 0 5 5v5q0 5 -5 5h-${w-10}q-5 0 -5 -5v-5q0 -5 5 -5Z`;
    paths.set(fill,(paths.get(fill)??'')+path);
    if(events.length>1)labels.push(<text key={events[0].request_id} x={x+w/2} y={y+11}>{events.length}</text>);
  }
  return <svg aria-hidden="true" className="act-preview" width="100%" height="100%">
    {Array.from(paths,([fill,d])=><path key={fill} fill={fill} d={d}/>)}
    <g fill="white" textAnchor="middle">{labels}</g>
  </svg>;
}

function touchCandidates(track:HTMLElement,x:number,y:number){
  const bounds=track.getBoundingClientRect();
  if(x<bounds.left||x>=bounds.right||y<bounds.top||y>=bounds.bottom)return [];
  const nearby:string[]=[];
  for(const button of track.querySelectorAll<HTMLButtonElement>('.event')){
    const box=button.getBoundingClientRect();
    if(box.right<=bounds.left||box.left>=bounds.right)continue;
    const key=button.dataset.eventSeq??button.dataset.eventGroup!;
    const dx=Math.max(box.left-x,x-box.right),dy=Math.max(box.top-y,y-box.bottom);
    if(dx<=0&&dy<=0)return [key];
    if(dx<=8&&dy<=8)nearby.push(key);
  }
  return nearby;
}

function isTouchTap(event:MouseEvent){
  return event.detail!==0&&'pointerType' in event&&event.pointerType==='touch';
}

function Lane({
  clock,
  events,
  sources,
  ch,
  from,
  to,
  pick,
  group,
  queued,
  filter,
  live,
  updating,
}: {
  clock: StripClock;
  events: Activity[];
  sources: Map<string,string>;
  queued: Set<string>;
  filter: Query['filter'];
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
  const touch=useRef<string[]>([]);
  const {strip,travel}=useStrip(clock,live,from,to,width);
  const previous=useRef<{from:number;to:number;width:number;filter:Query['filter'];groups:ReturnType<typeof timelineGroups<Activity>>}>(undefined);
  const last=previous.current;
  const reuse=last&&last.filter===filter&&last.width===width&&last.to-last.from===to-from
    &&(from===last.from||(live&&from>last.from&&from<last.to));
  const groups=updating?undefined:timelineGroups(events,from,to,width,reuse?last.groups:undefined);
  useLayoutEffect(()=>{
    if(groups)previous.current={from,to,width,filter,groups};
  },[groups,from,to,width,filter]);
  const color=(rows:Activity[])=>rows.some(failed)?'#ee534d':queued.has(rows[0].request_id)?'#d98816':
    rows[0].status==='running'?'#17a478':channelColor(ch);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.target.clientWidth));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="time-track" onPointerDown={event=>{
      if(event.isPrimary&&event.pointerType==='touch'){
        touch.current=touchCandidates(event.currentTarget,event.clientX,event.clientY);
      }
    }} onClick={event=>{
      if(!isTouchTap(event.nativeEvent))return;
      const keys=touch.current;
      touch.current=[];
      if(!keys.length||!groups)return;
      // Chromium can move a touch click onto a nearby button. Resolve the
      // original coordinates, after the chart has suppressed any drag click.
      const candidates=groups.filter(({events})=>keys.includes(events.map(item=>item.seq).join(' ')));
      if(candidates.length!==keys.length)return;
      const rows=candidates.flatMap(({events})=>events);
      if(rows.length===1)pick(rows[0]);else group(rows);
    }}>
      <div ref={strip} className="act-strip">
      {!groups?previewBars(timelineGroups(events,from-(to-from),to+(to-from),3*width),width-travel,color):
      groups.map(({ key, left, width:barWidth, lane, events }) => {
        const item = events[0],
          multi = events.length > 1;
        const label = multi
          ? events.length + t(' 筆活動')
          : (workEnabled && item.bot_id ? botLabel(item.bot_id,sources) + ' · ' : '') + toolLabel(item) + ' · ' + formatTime(item.started_at) + ' · ' +
            (queued.has(item.request_id) ? t('排隊中') : item.duration_ms === null ? requestStatus[item.status].label : activityDuration(item.duration_ms));
        return (
          <button
            key={key}
            title={label}
            aria-label={label}
            className="event"
            data-event-seq={multi?undefined:item.seq}
            data-event-group={multi?events.map(event=>event.seq).join(' '):undefined}
            data-running={events.some(r=>r.status==='running')||undefined}
            onClick={event => {
              if(!isTouchTap(event.nativeEvent))(multi ? group(events) : pick(item));
            }}
            style={{
              left:left+travel,
              width:barWidth,
              top: lane * 18 + 2,
              backgroundColor:color(events),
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


// A fixed vertical scale keeps a quiet interval unchanged when a large
// spike enters or leaves the window. Keep each stack's actual proportions.
function Bars({bins,axis,live,clock,updating,drill}:{
  bins:Result['bins'];
  axis:Range;live:boolean;clock:StripClock;updating:boolean;drill:(range:Range)=>void;
}){
  const [width,measure]=useState(0);
  const {strip,travel}=useStrip(clock,live,axis.from,axis.to,width);
  useLayoutEffect(()=>{
    const el=strip.current!;
    const observer=new ResizeObserver(()=>measure(el.clientWidth));
    observer.observe(el);
    return ()=>observer.disconnect();
  },[strip]);
  return <div className="act-bins" ref={strip} role="group" aria-label={a('分段統計')+' · '+a('對數刻度')}>
    {bins.map(b=>{
      const label=updating?undefined:stamp(b.from)+' – '+stamp(b.to)+' · '+a('此段開始')+' '+b.starts+' · '+a('跨段')+' '+b.carry;
      const total=b.starts+b.carry;
      const unit=total?100*Math.min(1,Math.log1p(total)/Math.log1p(10000))/total:0;
      const pos=project(b,axis);
      return <button key={b.from} type="button" title={label} aria-label={label} disabled={updating||!total}
        style={{...pos,left:`calc(${pos.left} + ${travel}px)`}} onClick={()=>drill({from:b.from,to:b.to})}>
        {b.starts>0&&<i style={{height:unit*b.starts+'%'}}/>}
        {b.carry>0&&<i className="act-carried" style={{height:unit*b.carry+'%'}}/>}
      </button>;
    })}
  </div>;
}

export function Chart({q,names,sources}:{q:Query;names:Map<string,ChannelView>;sources:Map<string,string>}){
  const {inspect}=useNavigation();
  const clock=useStripClock();
  const {chart,preview,motion,wheelMotion}=useTimeline(q);
  const {data}=q;
  const buffer=useChartBuffer(q);
  const target=preview??(!q.error?q.viewport:undefined)??data?.range;
  const rolling=preview?undefined:q.rolling;
  const moving=useGlide(chart,target,!motion&&!!(preview||q.viewport)&&!q.hidden&&!q.error,wheelMotion,rolling);
  if(!data?.range)return null;
  const axis=rolling??target??data.range;
  const {events,bins,density}=drawing(data,buffer,axis);
  const {from,to}=axis;
  const projecting=from!==data.range.from||to!==data.range.to;
  const updating=!!preview||motion==='coast'||moving||q.stale;
  const lanes=new Map<string,Activity[]>();
  const queued=new Set<string>();
  for(const r of events){
    if(!lanes.has(r.channel_id))lanes.set(r.channel_id,[]);
    if(projecting&&(r.started_at>=to+(to-from)||(r.finished_at!==null&&r.finished_at<from-(to-from))))continue;
    lanes.get(r.channel_id)!.push(r);
    if(r.job_status==='queued'&&r.status==='running')queued.add(r.request_id);
  }
  const showDate=to-from>3600000||new Date(from).toDateString()!==new Date(to).toDateString()||
    new Date(from).getTimezoneOffset()!==new Date(to).getTimezoneOffset();
  return <div className="act-chart" data-glass-skip="" ref={chart} tabIndex={0} role="group"
    aria-busy={updating} data-dragging={motion==='drag'||undefined}
    aria-label={[a('時間軸'),a('拖曳或滾輪平移，Alt＋滾輪縮放'),a('單指平移，雙指縮放'),a('左右鍵平移，＋／－縮放')].join(' · ')}>
    <div className="act-plot">
    <TimeRuler clock={clock} from={from} to={to} live={q.moving&&!projecting} detailed={!bins.length&&!!lanes.size}
      density={density}/>
    {bins.length>0?<Bars bins={bins} axis={axis} live={q.moving&&!projecting} clock={clock}
      updating={updating} drill={q.drill}/>:<div className="act-lanes">
      {!lanes.size&&<div className="act-lane" aria-hidden="true">
        <span/><div className="time-track act-empty-track"/>
      </div>}
      {Array.from(lanes.keys()).sort().map(id=>{
        const items=lanes.get(id)!;
        const ch=names.get(id);
        return <div key={id} className="act-lane">
          <b className="truncate text-xs" title={ch?.name??id}>{ch?.name??items[0]?.channel_name??id}</b>
          <Lane clock={clock} events={items} sources={sources} queued={queued} filter={q.filter} ch={ch} from={from} to={to} pick={inspect} group={q.select}
            live={q.moving&&!projecting} updating={updating}/>
        </div>;
      })}
    </div>}
    </div>
    <div className="act-scale muted"><span>{stamp(from,showDate)}</span>
        <span className="act-hint">{a('拖曳或滾輪平移，Alt＋滾輪縮放')}</span>
        <span className="act-keys">{a('左右鍵平移，＋／－縮放')}</span>
        {!updating&&!!bins.length&&<span className="act-legend">{a('對數刻度')} · {a('此段開始')} {bins.reduce((sum,v)=>sum+v.starts,0)} · {a('跨段')} {bins[0].carry}</span>}
      <span>{stamp(to,showDate)}</span></div>
  </div>;
}
