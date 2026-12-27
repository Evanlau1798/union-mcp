import {useEffect,useRef,useState} from 'react';
import {activityBins} from '../../../../src/activity-bins';
import {request} from '@/api';
import type {Query,Range,Result} from './query';

type Drawing=Pick<Result,'events'|'bins'>;
type Buffer=Drawing & {filter:Query['filter'];range:Range;at:number;through:number;step:number};
const resolution=(bins:Drawing['bins'])=>Math.max(0,...bins.map(b=>b.to-b.from));

// One disposable drawing per visible chart. Never use it for counts, actions,
// pagination or the table. Search scans and paused snapshots stay single-read.
export function useChartBuffer(q:Query){
  const {data,filter,stale,error,stopped,hidden,warmup}=q;
  const [buffer,save]=useState<Buffer>();
  const step=resolution(data?.bins??[]);
  const blocked=hidden||stopped||!!error||!!filter.search||q.drift||!q.online;
  const usable=!blocked&&buffer?.filter===filter&&buffer.through<=(data?.through??0)
    &&buffer.step===step&&data&&data.timestamp-buffer.at<60000?buffer:undefined;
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
    // Up to two visible spans, with partial columns on the edges.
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
        if(!controller.signal.aborted)save({events,bins,range,step,at:data.timestamp,filter,through:data.through});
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
  },[data,filter,stale,blocked,warmup,buffer,usable,q.viewport,step]);
  return usable;
}

// Keep the current snapshot authoritative on the overlap. A neighbouring
// read can cross either the duration or event-count threshold independently.
function summarize(buffer:Buffer,width:number){
  const {from,to}=buffer.range;
  const histogram=activityBins(from,to,Math.max(width,Math.ceil((to-from)/120)));
  for(const row of buffer.events)histogram.add(row.started_at,row.finished_at??buffer.at+1);
  return histogram.result();
}

export function drawing(data:Result,buffer:Buffer|undefined,axis:Range):Drawing&{density?:Result['bins']}{
  const current=data.range;
  if(!buffer||!current||axis.from>=current.from&&axis.to<=current.to)return data;
  if(data.bins.length||buffer.bins.length){
    if(data.bins.length&&buffer.bins.length&&resolution(buffer.bins)!==buffer.step)return data;
    const source=buffer.bins.length?buffer.bins:summarize(buffer,buffer.step);
    // When panning reveals the rest of a clipped edge, use exactly one
    // full cached column instead of drawing two mismatched partial counts.
    if(data.bins.length){
      const bins=data.bins.slice();
      const left=source.filter(b=>b.from<current.from&&b.to>axis.from&&b.to<=bins[0].to);
      const right=source.filter(b=>b.to>current.to&&b.from<axis.to&&b.from>=bins[bins.length-1].from);
      // Older neighbours may extend the plot but must never displace
      // newer data, even if their grid boundaries still match.
      if(buffer.at===data.timestamp&&buffer.through===data.through){
        if(left.at(-1)?.to===bins[0].to)bins.shift();
        if(right[0]&&right[0].from===bins.at(-1)?.from)bins.pop();
      }
      return {bins:[...left.filter(b=>b.to<=(bins[0]?.from??current.from)),...bins,
        ...right.filter(b=>b.from>=(bins.at(-1)?.to??current.to))],events:[]};
    }
    const left=source.filter(b=>b.from<current.from&&b.to>axis.from)
      .map(b=>({...b,to:Math.min(b.to,current.from)}));
    const right=source.filter(b=>b.to>current.to&&b.from<axis.to)
      .map(b=>({...b,from:Math.max(b.from,current.to)}));
    // Aggregate data has no channel identity. Draw its density once behind
    // the tracks, never invent per-channel events or change the lane layout.
    return {...data,density:[...left,...right]};
  }
  const ids=new Set(data.events.map(e=>e.request_id));
  const extra=buffer.events.filter(e=>!ids.has(e.request_id)&&e.started_at<axis.to&&
    (e.started_at>=current.to||e.finished_at!==null&&e.finished_at<=current.from&&e.finished_at>axis.from));
  return {events:[...data.events,...extra],bins:[]};
}
