import {useEffect,useRef,useState} from 'react';
import {request} from '@/api';
import type {Query,Range,Result} from './query';

type Drawing=Pick<Result,'events'|'bins'>;
type Buffer=Drawing & {filter:Query['filter'];range:Range;at:number;through:number};

// One disposable drawing per visible chart. Never use it for counts, actions,
// pagination or the table. Search scans and paused snapshots stay single-read.
export function useChartBuffer(q:Query){
  const {data,filter,stale,error,stopped,hidden,warmup}=q;
  const [buffer,save]=useState<Buffer>();
  const blocked=hidden||stopped||!!error||!!filter.search||q.drift||!q.online;
  const usable=!blocked&&buffer?.filter===filter&&buffer.through<=(data?.through??0)
    &&data&&data.timestamp-buffer.at<60000?buffer:undefined;
  const retryAt=useRef(0);
  useEffect(()=>{
    if(blocked||buffer?.filter!==filter)save(undefined);
    if(stale||blocked||!data?.range||data.earliest===null||performance.now()<retryAt.current)return;
    const {from,to}=data.range;
    const span=to-from;
    const padding=Math.floor(span/2);
    // A wider query would switch detailed tracks to aggregate bins. In that
    // case spend the buffer on the preceding half-window instead.
    const preceding=!data.bins.length&&(span>1800000||data.total>1000);
    if(usable&&usable.range.to-usable.range.from<=span*4&&
      usable.range.from<=Math.max(0,from-span/5)&&
      usable.range.to>=(preceding?from-span/10:Math.min(8640000000000000,to+span/5)))return;
    // At most twice the visible span, and at most 120 aggregate columns.
    // Limit table hydration to one row and pin the same request watermark.
    const range={from:Math.max(0,from-padding),to:preceding?from:Math.min(8640000000000000,to+padding)};
    if(range.from>=range.to)return;
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      if(controller.signal.aborted||document.hidden)return;
      warmup.current=controller;
      try{
        const {events,bins}=await request<Drawing>('/api/activity/query',{
          method:'POST',body:JSON.stringify({...filter,...range,limit:1,parts:innerWidth<720?48:120,
            asOf:data.timestamp,through:data.through}),
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(900)]),
        });
        if(!controller.signal.aborted)save({events,bins,range,at:data.timestamp,filter,through:data.through});
      }catch{
        // Speculation must not replace a successful chart with an error.
        if(!controller.signal.aborted)retryAt.current=performance.now()+30000;
      }finally{
        if(warmup.current===controller)warmup.current=null;
      }
    },q.viewport?300:50);
    return ()=>{
      window.clearTimeout(timer);
      controller.abort();
      if(warmup.current===controller)warmup.current=null;
    };
  },[data,filter,stale,blocked,warmup,buffer,usable,q.viewport]);
  return usable;
}

// Keep the current snapshot authoritative on the overlap. A neighbouring
// read can cross either the duration or event-count threshold independently.
function summarize(buffer:Buffer,width:number){
  const {from,to}=buffer.range;
  const size=Math.max(width,Math.ceil((to-from)/120));
  const bins=Array.from({length:Math.ceil((to-from)/size)},(_,i)=>({
    from:from+i*size,to:Math.min(to,from+(i+1)*size),starts:0,carry:0,
  }));
  const carry=new Int32Array(bins.length+1);
  for(const event of buffer.events){
    const index=Math.floor((event.started_at-from)/size);
    if(index>=0&&index<bins.length)bins[index].starts++;
    const first=Math.max(0,index+1);
    const stop=Math.min(bins.length,Math.ceil(((event.finished_at??buffer.at+1)-from)/size));
    if(first<stop){carry[first]++;carry[stop]--;}
  }
  let active=0;
  bins.forEach((bin,i)=>{active+=carry[i];bin.carry=active;});
  return bins;
}

export function drawing(data:Result,buffer:Buffer|undefined,axis:Range):Drawing&{density?:Result['bins']}{
  const current=data.range;
  if(!buffer||!current||axis.from>=current.from&&axis.to<=current.to)return data;
  if(data.bins.length||buffer.bins.length){
    const source=buffer.bins.length?buffer.bins:summarize(buffer,data.bins[0].to-data.bins[0].from);
    const left=source.filter(b=>b.from<current.from&&b.to>axis.from)
      .map(b=>({...b,to:Math.min(b.to,current.from)}));
    const right=source.filter(b=>b.to>current.to&&b.from<axis.to)
      .map(b=>({...b,from:Math.max(b.from,current.to)}));
    // Aggregate data has no channel identity. Draw its density once behind
    // the tracks, never invent per-channel events or change the lane layout.
    if(!data.bins.length)return {...data,density:[...left,...right]};
    return {bins:[...left,...data.bins,...right],events:[]};
  }
  const ids=new Set(data.events.map(e=>e.request_id));
  const extra=buffer.events.filter(e=>!ids.has(e.request_id)&&e.started_at<axis.to&&
    (e.started_at>=current.to||e.finished_at!==null&&e.finished_at<=current.from&&e.finished_at>axis.from));
  return {events:[...data.events,...extra],bins:[]};
}
