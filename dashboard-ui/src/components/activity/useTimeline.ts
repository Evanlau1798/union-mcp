import {useLayoutEffect,useRef,useState} from 'react';
import type {Query,Range} from './query';

const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));

// One mouse notch moves a fifth of the span, or changes scale by 25%.
function shift(range:Range,steps:number,anchor:number|null,now:number):Range {
  const {from,to}=range;
  const span=to-from;
  const end=Math.max(now+1,to);
  const size=anchor===null?span:clamp(Math.round(span*1.25**steps),Math.min(span,10000),end);
  const delta=anchor===null?-steps*span/5:anchor*(span-size);
  const start=clamp(Math.round(from+delta),0,end-size);
  return {from:start,to:start+size};
}

export function useTimeline(q:Query){
  const chart=useRef<HTMLDivElement>(null);
  const [preview,show]=useState<Range>();
  const latest=useRef(q);
  const lastSent=useRef(-Infinity);
  useLayoutEffect(()=>{latest.current=q;});
  const enabled=!!q.data?.range&&!q.hidden;
  useLayoutEffect(()=>{
    const node=chart.current;
    if(!node||!enabled)return;
    let pending:Range|undefined;
    let timer:number|undefined;
    const clear=()=>{
      window.clearTimeout(timer);
      timer=undefined;
      pending=undefined;
      show(undefined);
    };
    function flush(){
      timer=undefined;
      if(!pending)return;
      const {loading,viewport,stale,adjust}=latest.current;
      // Let the previous window finish even on slow links. Keep only the
      // newest gesture position instead of queueing every intermediate query.
      if(viewport&&loading&&stale){
        timer=window.setTimeout(flush,32);
        return;
      }
      const next=pending;
      clear();
      lastSent.current=performance.now();
      adjust(next);
    }
    function move(steps:number,anchor:number|null){
      const {data,viewport}=latest.current;
      const base=pending??viewport??data?.range;
      if(!data||!base)return;
      const next=shift(base,steps,anchor,data.timestamp);
      if(next.from===base.from&&next.to===base.to)return;
      pending=next;
      show(next);
      // Start on the first frame. Trackpad inertia must not postpone loading.
      if(timer===undefined)timer=window.setTimeout(flush,Math.max(16,lastSent.current+150-performance.now()));
    }
    function wheel(e:WheelEvent){
      if(e.defaultPrevented||!e.cancelable||e.ctrlKey||e.metaKey||e.shiftKey)return;
      const target=e.target;
      if(!(target instanceof Element))return;
      // Channel names remain a native vertical scroll area for long lists.
      if(target.closest('.act-lanes')&&!target.closest('.time-track'))return;
      const track=target.closest('.time-track,.act-bins')??node!.querySelector('.time-track,.act-bins')??node!;
      const rect=track.getBoundingClientRect();
      const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?-e.deltaX:e.altKey?e.deltaY:-e.deltaY;
      if(!rect.width||!delta)return;
      e.preventDefault();
      const unit=e.deltaMode===1?3:e.deltaMode===2?1:100;
      move(clamp(delta/unit,-4,4),e.altKey?clamp((e.clientX-rect.left)/rect.width,0,1):null);
    }
    function key(e:KeyboardEvent){
      if(e.target!==node||e.ctrlKey||e.metaKey||e.altKey)return;
      switch(e.key){
        case 'ArrowLeft':move(1,null);break;
        case 'ArrowRight':move(-1,null);break;
        case '+':case '=':move(-1,.5);break;
        case '-':move(1,.5);break;
        default:return;
      }
      e.preventDefault();
    }
    node.addEventListener('wheel',wheel,{passive:false});
    node.addEventListener('keydown',key);
    return ()=>{
      clear();
      node.removeEventListener('wheel',wheel);
      node.removeEventListener('keydown',key);
    };
  },[enabled,q.turn,q.paused]);
  return {chart,preview};
}
