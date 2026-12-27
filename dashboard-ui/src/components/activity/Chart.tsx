import {useEffect,useRef,useState} from 'react';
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
import {useChartBuffer,drawing} from './chartBuffer';
import {useGlide} from './useGlide';
import {TimeRuler} from './TimeRuler';
import {useStrip} from './useStrip';

// Project only the visible part of each existing bar while a new snapshot
// is pending. Counts always come from the server, never from interpolation.
function project(bin:Range,axis:Range){
  const percent=(time:number)=>Math.max(-100,Math.min(200,100*(time-axis.from)/(axis.to-axis.from)));
  const left=percent(bin.from),right=percent(bin.to);
  return {left:left+'%',width:`max(0px, calc(${right-left}% - 2px))`};
}

// During navigation events are not actionable until the requested snapshot
// arrives. Batch their rounded bars by color instead of laying out hundreds
// of disabled buttons on each input. Idle buttons retain the real labels.
function previewBars(groups:ReturnType<typeof timelineGroups<Activity>>,width:number,color:(rows:Activity[])=>string){
  const paths=new Map<string,string>();
  const labels=[];
  for(const {left,width:w,lane,events} of groups){
    const x=left-width,y=lane*18+2,fill=color(events);
    const path=`M${x+5} ${y}h${w-10}q5 0 5 5v5q0 5 -5 5h-${w-10}q-5 0 -5 -5v-5q0 -5 5 -5Z`;
    paths.set(fill,(paths.get(fill)??'')+path);
    if(events.length>1)labels.push(<text key={events[0].request_id} x={x+w/2} y={y+11}>{events.length}</text>);
  }
  return <svg aria-hidden="true" className="act-preview" width="100%" height="100%">
    {Array.from(paths,([fill,d])=><path key={fill} fill={fill} d={d}/>)}
    <g fill="white" textAnchor="middle">{labels}</g>
  </svg>;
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
  const color=(rows:Activity[])=>rows.some(failed)?'#ee534d':queued.has(rows[0].request_id)?'#d98816':
    rows[0].status==='running'?'#17a478':channelColor(ch);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="time-track">
      <div ref={strip} className="act-strip">
      {updating?previewBars(timelineGroups(events,from-(to-from),to+(to-from),3*width),width,color):
      timelineGroups(events,from,to,width).map(({ left, width:barWidth, lane, events }) => {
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
            data-running={events.some(r=>r.status==='running')||undefined}
            onClick={() => (multi ? group(events) : pick(item))}
            style={{
              left,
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


export function Chart({q,names,sources}:{q:Query;names:Map<string,ChannelView>;sources:Map<string,string>}){
  const {inspect}=useNavigation();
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
  const max=Math.max(...bins.map(b=>b.starts+b.carry),1);
  const showDate=to-from>3600000||new Date(from).toDateString()!==new Date(to).toDateString()||
    new Date(from).getTimezoneOffset()!==new Date(to).getTimezoneOffset();
  return <div className="act-chart" data-glass-skip="" ref={chart} tabIndex={0} role="group"
    aria-busy={updating} data-dragging={motion==='drag'||undefined}
    aria-label={[a('時間軸'),a('拖曳或滾輪平移，Alt＋滾輪縮放'),a('單指平移，雙指縮放'),a('左右鍵平移，＋／－縮放')].join(' · ')}>
    <div className="act-plot">
    <TimeRuler from={from} to={to} live={q.moving&&!projecting} detailed={!bins.length&&!!lanes.size}
      density={density}/>
    {bins.length>0?<div className="act-bins" role="group" data-projecting={projecting||undefined} aria-label={a('分段統計')}>
      {bins.map((b,index)=>{
        const label=updating?undefined:stamp(b.from)+' – '+stamp(b.to)+' · '+a('此段開始')+' '+b.starts+' · '+a('跨段')+' '+b.carry;
        // Each slot represents a position in the rolling window. Its exact
        // timestamp advances on every tick; keep the control and its focus.
        return <button key={index} type="button" title={label} aria-label={label} disabled={updating||(!b.starts&&!b.carry)}
          style={projecting?project(b,axis):undefined} onClick={()=>q.drill({from:b.from,to:b.to})}>
          {b.starts>0&&<i style={{height:100*b.starts/max+'%'}}/>}
          {b.carry>0&&<i className="act-carried" style={{height:100*b.carry/max+'%'}}/>}
        </button>;
      })}
    </div>:<div className="act-lanes">
      {!lanes.size&&<div className="act-lane" aria-hidden="true">
        <span/><div className="time-track act-empty-track"/>
      </div>}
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
    </div>
    <div className="act-scale muted"><span>{stamp(from,showDate)}</span>
        <span className="act-hint">{a('拖曳或滾輪平移，Alt＋滾輪縮放')}</span>
        <span className="act-keys">{a('左右鍵平移，＋／－縮放')}</span>
        {!updating&&!!bins.length&&<span className="act-legend">{a('此段開始')} {bins.reduce((sum,v)=>sum+v.starts,0)} · {a('跨段')} {bins[0].carry}</span>}
      <span>{stamp(to,showDate)}</span></div>
  </div>;
}
