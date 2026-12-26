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
export type Result=Page&{range?:Range;criteria:string};
export const clear=(showPolls:boolean):Criteria=>({search:'',channelId:'',tool:'',status:'',bots:false,slow:false,images:false,showPolls});
const valid=(n:number)=>[1,5,15,60].includes(n)?n:5;
type Paging={stack:Cursor[];through:number;asOf:number;revision:string;range?:Range};
export function useQuery(snapshot:OverviewSnapshot,connected:boolean,onUnauthorized:()=>void){
  const {entry:{visit,selected},hidden}=useNavigation();
  const [defaults,saveDefaults]=useState(readPreferences);
  const [minutes,setMinutes]=useVisitState('minutes',valid(defaults.minutes));
  const [liveLength,remember]=useVisitState('live',valid(defaults.minutes));
  const [ranges,setRanges]=useVisitState<Range[]>('ranges',[]);
  const [filter,setFilter]=useVisitState<Criteria>('filter',{...clear(defaults.polls),channelId:visit.channel??'',search:visit.tool??''});
  const [paging,setPaging]=useVisitState<Paging|undefined>('paging',undefined);
  const [paused,hold]=useVisitState('hold',false);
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
  const custom=ranges.at(-1);
  const criteria=JSON.stringify({filter,minutes,custom,paging});
  const stale=!!data&&data.criteria!==criteria;
  const stopped=paused||!!paging||!!cluster||!!selected;
  const frozen=stopped&&!!data&&!stale;
  const [attempt,retry]=useState(0);
  function resetList(){
    group(null);visit.listScroll=0;
    reset(n=>n+1);changed(false);fail('');load(true);
  }
  function latest(){
    resetList();hold(false);setPaging(undefined);retry(n=>n+1);
  }
  function update(part:Partial<Criteria>){
    latest();setFilter(old=>({...old,...part}));
  }
  function range(n:number){
    latest();setRanges([]);setMinutes(n);
    if(n>0&&n<=60)remember(n);
  }
  function drill(next?:Range){
    latest();
    setRanges(next?[...ranges,next]:ranges.slice(0,-1));
  }
  function page(back=false){
    if(!data||loading||stale||drift)return;
    const stack=paging?.stack??[];
    if(back&&!stack.length||!back&&!data.next)return;
    resetList();hold(false);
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
  useEffect(()=>{
    if(hidden||!visible||frozen){if(frozen)load(false);return;}
    let timer:number;
    const abort=new AbortController();
    async function refresh(){
      const anchor=Math.floor(server.current.at+performance.now()-server.current.clock);
      const windowRange=paging?.range??custom??(minutes?{from:anchor-minutes*60000,to:anchor+1}:undefined);
      const payload={...filter,...windowRange,parts:innerWidth<720?24:60,before:paging?.stack.at(-1),
        asOf:paging?.asOf,through:paging?.through,revision:paging?.revision};
      try{
        const response=await request<Page>('/api/activity/query',{method:'POST',body:JSON.stringify(payload),
          signal:AbortSignal.any([abort.signal,AbortSignal.timeout(9000)])});
        if(abort.signal.aborted)return;
        fail('');
        if(response.changed){changed(true);return;}
        const result={...response,range:windowRange,criteria};
        visit.filters.set('lastPage',result);
        save(result);
      }catch(err){
        if(abort.signal.aborted)return;
        if(err instanceof ApiError&&err.status===401){logout.current();return;}
        fail(err instanceof ApiError&&err.status===503?a('查詢忙碌，請稍後重試。'):
          err instanceof Error&&err.name==='TimeoutError'?a('查詢逾時，請縮小範圍再試。'):a('無法載入活動'));
      }finally{
        if(!abort.signal.aborted)load(false);
      }
      if(!stopped&&connected)timer=window.setTimeout(refresh,minutes&&!custom?2500:12000);
    }
    timer=window.setTimeout(refresh,filter.search?240:60);
    return ()=>{window.clearTimeout(timer);abort.abort();};
  },[criteria,attempt,hidden,visible,frozen,connected,stopped,visit]);
  const fresh=data&&stopped?(snapshot.recent_requests??[]).filter(r=>r.seq>data.through).length:0;
  return {minutes,liveLength,custom,filter,update,range,drill,data,error,drift,stale,loading,latest,page,turn,
    defaults,depth:paging?.stack.length??0,paused:paused||!!paging,hold,cluster,
    select:(items:Activity[]|null)=>{visit.listScroll=0;reset(n=>n+1);group(items);},
    fresh,stopped,hidden,inspectable:!!data&&!stale&&!drift};
}
export type Query=ReturnType<typeof useQuery>;
