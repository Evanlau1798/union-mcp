import {useLayoutEffect,useRef,useState} from 'react';
import type {Query,Range} from './query';
import {edgeSpring} from './useGlide';
import {timelineGesture} from './timelineGesture';

const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));

// Scale a single notch to 5% of the view. Only full, closely spaced notches
// build speed: a stream of tiny trackpad deltas must not act like a fast wheel.
function panCurve(){
  let direction=0,last=-Infinity,streak=0;
  return (steps:number,time:number)=>{
    const sign=Math.sign(steps);
    const gap=time-last;
    const full=Math.abs(steps)>=.8;
    if(!full||sign!==direction||gap<0||gap>=240)streak=0;
    else streak=Math.min(5,(streak+1)*clamp((240-gap)/100,0,1));
    direction=full?sign:0;
    last=time;
    const x=streak/5;
    return steps*(.25+.75*x*x*(3-2*x));
  };
}

// A full-speed pan unit moves a fifth of the span. Zoom stays independent.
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
  const [motion,setMotion]=useState<'drag'|'coast'|null>(null);
  const sent=useRef<Range>(undefined);
  const interrupt=useRef<()=>void>(undefined);
  const latest=useRef(q);
  const lastSent=useRef(-Infinity);
  const [pan]=useState(panCurve);
  useLayoutEffect(()=>{
    const old=latest.current;
    latest.current=q;
    // A gesture can span several query commits. Only navigation or an
    // independent change of filters, pause state, etc. should interrupt it.
    if(q.turn!==old.turn||q.paused!==old.paused){
      if(!sent.current||q.viewport!==sent.current||q.paused)interrupt.current?.();
      sent.current=undefined;
    }
  });
  const enabled=!!q.data?.range&&!q.hidden;
  const edge=useRef<ReturnType<typeof edgeSpring>>(undefined);
  useLayoutEffect(()=>{
    if(!enabled||!chart.current)return;
    const spring=edgeSpring(chart.current);
    edge.current=spring;
    return ()=>{spring.stop();edge.current=undefined;};
  },[enabled]);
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
      sent.current=next;
      adjust(next);
    }
    function queue(next:Range){
      pending=next;
      show(next);
      if(timer===undefined)timer=window.setTimeout(flush,Math.max(16,lastSent.current+150-performance.now()));
    }
    function current(){
      return pending??latest.current.viewport??latest.current.data?.range;
    }
    const gesture=timelineGesture(node,{
      read(){
        const range=current();
        const {data,custom,paused}=latest.current;
        if(!range||!data)return;
        // The server timestamp can be slightly ahead of the live window.
        const live=!pending&&!custom&&!paused;
        return {...range,end:live?range.to:Math.max(data.timestamp+1,range.to)};
      },
      update:queue,
      motion(mode){
        if(mode==='drag')edge.current?.stop();
        setMotion(mode);
      },
      pull:amount=>edge.current?.pull(amount),
    });
    interrupt.current=()=>{gesture.reset();clear();};
    function move(steps:number,anchor:number|null,pressure=1){
      const {data}=latest.current;
      const base=current();
      if(!data||!base||gesture.busy())return;
      if(anchor===null&&steps<0){
        const live=!pending&&!latest.current.custom&&!latest.current.paused;
        const gap=live?0:Math.max(0,data.timestamp+1-base.to);
        const excess=-steps-gap*5/(base.to-base.from);
        if(excess>0)edge.current?.pull(excess*pressure);
        if(!gap)return;
      }else edge.current?.stop();
      const next=shift(base,steps,anchor,data.timestamp);
      if(next.from===base.from&&next.to===base.to)return;
      queue(next);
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
      const steps=clamp(delta/unit,-4,4);
      const adjusted=pan(e.altKey?0:steps,e.timeStamp);
      if(e.altKey)move(steps,clamp((e.clientX-rect.left)/rect.width,0,1));
      else move(adjusted,null,steps/adjusted);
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
      interrupt.current=undefined;
      sent.current=undefined;
      gesture.dispose();
      clear();
      node.removeEventListener('wheel',wheel);
      node.removeEventListener('keydown',key);
    };
  },[enabled]);
  return {chart,preview,motion};
}
