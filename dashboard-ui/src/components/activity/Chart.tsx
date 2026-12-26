import {useEffect,useRef,useState} from 'react';
import {t} from '@/i18n';
import {useNavigation} from '@/navigation';
import type {Activity,ChannelView} from '@/types';
import {activityDuration,channelColor,failed,formatTime,requestStatus,toolLabel} from '@/request-display';
import {timelineGroups} from '../../../../src/dashboard-connections';
import {workEnabled} from '@/features';
import {botLabel} from '../ActivityTable';
import {a,stamp} from './labels';
import type {Query} from './query';

function Lane({
  events,
  sources,
  ch,
  from,
  to,
  pick,
  group,
  queued,
}: {
  events: Activity[];
  sources: Map<string,string>;
  queued: Set<string>;
  ch?: ChannelView;
  from: number;
  to: number;
  pick: (r: Activity) => void;
  group: (r: Activity[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(300);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="time-track">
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
  );
}


export function Chart({q,names,sources}:{q:Query;names:Map<string,ChannelView>;sources:Map<string,string>}){
  const {inspect}=useNavigation();
  const {data}=q;
  if(!data?.range||!data.total)return null;
  const {events,bins,range:{from,to}}=data;
  const lanes=new Map<string,Activity[]>();
  const queued=new Set<string>();
  for(const r of events){
    if(!lanes.has(r.channel_id))lanes.set(r.channel_id,[]);
    lanes.get(r.channel_id)!.push(r);
    if(r.job_status==='queued'&&r.status==='running')queued.add(r.request_id);
  }
  const max=Math.max(...bins.map(b=>b.starts+b.carry),1);
  const showDate=to-from>3600000||new Date(from).toDateString()!==new Date(to).toDateString()||
    new Date(from).getTimezoneOffset()!==new Date(to).getTimezoneOffset();
  return <div className="act-chart" data-glass-skip="">
    {bins.length>0?<div className="act-bins" role="group" aria-label={a('分段統計')}>
      {bins.map(b=>{
        const label=stamp(b.from)+' – '+stamp(b.to)+' · '+a('此段開始')+' '+b.starts+' · '+a('跨段')+' '+b.carry;
        return <button key={b.from} type="button" title={label} aria-label={label} disabled={!b.starts&&!b.carry}
          onClick={()=>q.drill({from:b.from,to:b.to})}>
          {b.starts>0&&<i style={{height:100*b.starts/max+'%'}}/>}
          {b.carry>0&&<i className="act-carried" style={{height:100*b.carry/max+'%'}}/>}
        </button>;
      })}
    </div>:<div className="act-lanes">
      {[...lanes].map(([id,items])=>{
        const ch=names.get(id);
        return <div key={id} className="act-lane">
          <b className="truncate text-xs" title={ch?.name??id}>{ch?.name??items[0].channel_name??id}</b>
          <Lane events={items} sources={sources} queued={queued} ch={ch} from={from} to={to} pick={inspect} group={q.select}/>
        </div>;
      })}
    </div>}
    <div className="act-scale muted"><span>{stamp(from,showDate)}</span>
      {!!bins.length&&<span className="act-legend">{a('此段開始')} {bins.reduce((sum,v)=>sum+v.starts,0)} · {a('跨段')} {bins[0].carry}</span>}
      <span>{stamp(to,showDate)}</span></div>
  </div>;
}
