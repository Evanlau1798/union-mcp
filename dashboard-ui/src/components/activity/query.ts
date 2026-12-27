import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ApiError,request} from '@/api';
import {readPreferences} from '@/preferences';
import {useNavigation,useVisitState} from '@/navigation';
import type {Activity,OverviewSnapshot} from '@/types';
import {a} from './labels';

export type Criteria={search:string;channelId:string;tool:string;status:string;bots:boolean;slow:boolean;images:boolean;showPolls:boolean};
export type Range={from:number;to:number};
type Cursor={live:number;started_at:number;seq:number};
type Page={
  requests:Activity[];events:Activity[];bots?:{id:string;name:string}[];
  bins:(Range&{starts:number;carry:number})[];
  revision:string;changed:boolean;next:Cursor|null;through:number;timestamp:number;
  earliest:number|null;latest:number|null;total:number;polls:number;running:number;queued:number;
};
export type Result=Page&{range?:Range;criteria:string;liveOrigin?:Range};
export const clear=(showPolls:boolean):Criteria=>({search:'',channelId:'',tool:'',status:'',bots:false,slow:false,images:false,showPolls});
const valid=(n:number)=>[1,5,15,60].includes(n)?n:5;
type Paging={stack:Cursor[];through:number;asOf:number;revision:string;range?:Range};
export function useQuery(snapshot:OverviewSnapshot,connected:boolean,onUnauthorized:()=>void){
  const {entry:{visit,selected},hidden}=useNavigation();
  const [defaults,saveDefaults]=useState(readPreferences);
  const [minutes,setMinutes]=useVisitState('minutes',valid(defaults.minutes));
  const [liveLength,remember]=useVisitState('live',valid(defaults.minutes));
  const [ranges,setRanges]=useVisitState<Range[]>('ranges',[]);
  const [view,setView]=useVisitState<{range:Range;live:boolean}|undefined>('viewport',undefined);
  const viewport=view?.range;
  const following=!!view?.live;
  const [filter,setFilter]=useVisitState<Criteria>('filter',{...clear(defaults.polls),channelId:visit.channel??'',search:visit.tool??''});
  const [paging,setPaging]=useVisitState<Paging|undefined>('paging',undefined);
  const [paused,hold]=useVisitState('hold',false);
  const [reading,readHistory]=useVisitState('reading',false);
  const [cluster,group]=useVisitState<Activity[]|null>('cluster',null);
  const [data,save]=useState<Result|undefined>(()=>visit.filters.get('lastPage') as Result|undefined);
  const [turn,reset]=useState(0);
  const [loading,load]=useState(!data);
  const [error,fail]=useState('');
  const [drift,changed]=useState(false);
  const [visible,show]=useState(!document.hidden);
  const server=useRef({at:snapshot.timestamp,clock:performance.now()});
  if(snapshot.timestamp!==server.current.at)server.current={at:snapshot.timestamp,clock:performance.now()};
  const logout=useRef(onUnauthorized);
  logout.current=onUnauthorized;
  const custom=following?undefined:viewport??ranges.at(-1);
  // Reuse the last live window during a filter change, but never use the
  // previous gesture's result as the destination of a new gesture.
  const rolling=following&&data?.liveOrigin===viewport?data?.range:undefined;
  // Preserve the zoom level, even for spans not offered by the preset menu.
  const span=following&&viewport?viewport.to-viewport.from:minutes?minutes*60000+1:0;
  const criteria=JSON.stringify({filter,minutes,custom,paging,span});
  const stale=!!data&&data.criteria!==criteria;
  const stopped=paused||reading||!!paging||!!cluster||!!selected;
  const frozen=stopped&&!!data&&!stale;
  const [attempt,retry]=useState(0);
  function resetList(panning=false){
    // Reuse the visible rows and their ResizeObserver during a continuous
    // pan. A list away from the top still needs a fresh scroll position.
    if(!panning||visit.listScroll||reading||paging||cluster)reset(n=>n+1);
    group(null);readHistory(false);visit.listScroll=0;
    changed(false);fail('');load(true);
  }
  function resume(panning=false){
    resetList(panning);hold(false);setPaging(undefined);retry(n=>n+1);
  }
  function latest(){resume();}
  function update(part:Partial<Criteria>){
    latest();setFilter(old=>({...old,...part}));
  }
  function range(n:number){
    latest();setView(undefined);setRanges([]);setMinutes(n);
    if(n>0&&n<=60)remember(n);
  }
  function drill(next?:Range){
    latest();
    setView(undefined);
    if(next)setRanges(viewport&&custom?[...ranges,custom,next]:[...ranges,next]);
    else if(!viewport)setRanges(ranges.slice(0,-1));
  }
  function adjust(next:Range,live:boolean){
    resume(true);setView({range:next,live});
  }
  function page(back=false){
    if(back&&paging?.stack.length===1&&!paused){latest();return;}
    if(!data||loading||stale||drift)return;
    const stack=paging?.stack??[];
    if(back&&!stack.length||!back&&!data.next)return;
    resetList();
    setPaging({through:data.through,asOf:data.timestamp,revision:data.revision,range:data.range,
      stack:back?stack.slice(0,-1):[...stack,data.next!]});
  }
  useLayoutEffect(()=>{
    if(hidden)return;
    const next=readPreferences();
    if(defaults.minutes!==next.minutes)range(valid(next.minutes));
    if(defaults.polls!==next.polls)update({showPolls:next.polls});
    saveDefaults(next);
  },[hidden]);
  useEffect(()=>{
    const notify=()=>show(!document.hidden);
    notify();document.addEventListener('visibilitychange',notify);
    return ()=>document.removeEventListener('visibilitychange',notify);
  },[]);
  // The overview stream announces traffic changes. Query the authoritative
  // filtered snapshot once for both the table and chart, never in parallel.
  const wake=useRef<(() => void)|null>(null);
  const warmup=useRef<AbortController|null>(null);
  const head=snapshot.recent_requests?.[0];
  const liveIds=snapshot.active_requests?.map(r=>r.seq).join(',');
  useEffect(()=>{wake.current?.();},[head?.seq,head?.status,liveIds]);
  useEffect(()=>{
    if(hidden||!visible||frozen){if(frozen)load(false);return;}
    let timer:number;
    const abort=new AbortController();
    async function refresh(){
      // A live tick may arrive while the idle read is finishing. Cancelling
      // a running SQLite worker here would force a cold restart on every tick.
      // Explicit navigation still aborts the buffer immediately via its effect.
      if(warmup.current){timer=window.setTimeout(refresh,40);return;}
      // Coalesce stream changes arriving after this request's snapshot.
      let pending=false;
      wake.current=()=>{pending=true;};
      const started=performance.now();
      let ok=false;
      const anchor=Math.floor(server.current.at+performance.now()-server.current.clock);
      const windowRange=paging?.range??custom??(span?{from:Math.max(0,anchor+1-span),to:anchor+1}:undefined);
      const payload={...filter,...windowRange,parts:innerWidth<720?24:60,before:paging?.stack.at(-1),
        asOf:paging?.asOf,through:paging?.through,revision:paging?.revision};
      try{
        const response=await request<Page>('/api/activity/query',{method:'POST',body:JSON.stringify(payload),
          signal:AbortSignal.any([abort.signal,AbortSignal.timeout(9000)])});
        if(abort.signal.aborted)return;
        fail('');
        if(response.changed){changed(true);return;}
        const result={...response,range:windowRange,criteria,liveOrigin:following?viewport:undefined};
        visit.filters.set('lastPage',result);
        save(result);
        ok=true;
      }catch(err){
        if(abort.signal.aborted)return;
        if(err instanceof ApiError&&err.status===401){logout.current();return;}
        fail(err instanceof ApiError&&err.status===503?a('查詢忙碌，請稍後重試。'):
          err instanceof Error&&err.name==='TimeoutError'?a('查詢逾時，請縮小範圍再試。'):a('無法載入活動'));
      }finally{
        if(!abort.signal.aborted){
          wake.current=null;
          load(false);
        }
      }
      if(stopped||!connected)return;
      timer=window.setTimeout(refresh,span&&!custom?2500:12000);
      if(ok&&!custom&&span>0&&span<=3600001&&!filter.search){
        const earliest=Math.max(started+700,performance.now()+150);
        wake.current=()=>{
          wake.current=null;
          window.clearTimeout(timer);
          timer=window.setTimeout(refresh,Math.max(0,earliest-performance.now()));
        };
        if(pending)wake.current();
      }
    }
    timer=window.setTimeout(refresh,filter.search?240:viewport?0:60);
    return ()=>{wake.current=null;window.clearTimeout(timer);abort.abort();};
  },[criteria,attempt,hidden,visible,frozen,connected,stopped,visit]);
  const fresh=data&&stopped?(snapshot.recent_requests??[]).filter(r=>r.seq>data.through).length:0;
  return {minutes,liveLength,custom,filter,update,range,drill,data,error,drift,stale,loading,latest,page,turn,
    viewport,following,rolling,span,adjust,period:ranges.length>0,warmup,online:connected&&visible,
    moving:connected&&visible&&!hidden&&!stopped&&!custom&&!stale&&!error&&!drift,
    defaults,depth:paging?.stack.length??0,paused:paused||reading||!!paging,hold,cluster,
    canReturnLive:!paused&&paging?.stack.length===1,
    onReadHistory:(away:boolean)=>{if(!hidden&&!paging&&!cluster&&!selected&&!paused)readHistory(away);},
    select:(items:Activity[]|null)=>{readHistory(false);visit.listScroll=0;reset(n=>n+1);group(items);},
    fresh,stopped,hidden,inspectable:!!data&&!stale&&!drift};
}
export type Query=ReturnType<typeof useQuery>;
