import {useLayoutEffect,useRef} from 'react';

// Move a single strip per channel between snapshots. Project the clock only,
// never request outcomes, and stop if the next snapshot doesn't arrive.
const horizon=3000;
export function useStrip(live:boolean,from:number,to:number,width:number){
  const strip=useRef<HTMLDivElement>(null);
  const clock=useRef<{at:number;to:number;offset:number;span:number} | null>(null);
  useLayoutEffect(()=>{
    const node=strip.current;
    const previous=clock.current;
    clock.current=null;
    if(!node||!live||document.documentElement.dataset.reduced==='true')return;
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    if(media.matches)return;
    const at=Number(document.timeline.currentTime??performance.now());
    const span=to-from;
    let offset=0;
    if(previous&&previous.span===span){
      const elapsed=at-previous.at;
      // Carry unfinished motion across the commit and ease out small timing
      // differences. A large jump is a different window, not a catch-up run.
      const residual=to-previous.to-elapsed+previous.offset*(1-elapsed/horizon);
      if(elapsed<horizon&&Math.abs(residual)<300)offset=residual;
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
  },[from,to,width,live]);
  return strip;
}
