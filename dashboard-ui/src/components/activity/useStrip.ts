import {useLayoutEffect,useRef} from 'react';

// Move a single strip per channel between snapshots. Project the clock only,
// never request outcomes, and stop if the next snapshot doesn't arrive.
const horizon=3000;
export function useStripClock(){
  return useRef<{at:number;to:number;offset:number;span:number} | null>(null);
}
export type StripClock=ReturnType<typeof useStripClock>;

export function useStrip(clock:StripClock,live:boolean,from:number,to:number,width:number){
  const strip=useRef<HTMLDivElement>(null);
  // Keep the contents in one local coordinate system across live ticks.
  // Rebase occasionally so long-running sessions don't grow the paint area.
  const basis=useRef<{from:number;span:number} | null>(null);
  const span=to-from;
  const last=basis.current;
  const origin=live&&last&&last.span===span&&from>=last.from&&from-last.from<span?last.from:from;
  const travel=span>0?(from-origin)*width/span:0;
  useLayoutEffect(()=>{
    basis.current=live?{from:origin,span}:null;
  },[live,origin,span]);
  useLayoutEffect(()=>{
    const node=strip.current;
    if(!node)return;
    node.style.setProperty('--act-travel',travel+'px');
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    if(!live||document.documentElement.dataset.reduced==='true'||media.matches){
      clock.current=null;
      return;
    }
    // All lanes and the ruler use one phase, including a newly mounted lane
    // whose measured width may not be available until the following frame.
    const previous=clock.current;
    const same=previous&&previous.to===to&&previous.span===span;
    const at=same?previous.at:Number(document.timeline.currentTime??performance.now());
    let offset=same?previous.offset:0;
    if(!same&&previous&&previous.span===span){
      const elapsed=at-previous.at;
      // Carry unfinished motion across the commit and ease out small timing
      // differences. A large jump is a different window, not a catch-up run.
      const residual=to-previous.to-elapsed+previous.offset*(1-elapsed/horizon);
      if(elapsed<horizon&&to>=previous.to&&Math.abs(residual)<horizon)offset=residual;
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
  },[from,to,width,live,travel,span,clock]);
  return {strip,travel};
}
