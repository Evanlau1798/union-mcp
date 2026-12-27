import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import type {Range} from './query';

export type WheelMotion={
  duration:number;
  direction:number;
  position?:()=>Range;
};

export function reduced(){
  return document.documentElement.dataset.reduced==='true'||matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Mechanical feedback only. The time domain and the live clock do not move.
export function edgeSpring(node:HTMLElement){
  let frame=0,position=0,velocity=0,force=0,at=0;
  function stop(){
    cancelAnimationFrame(frame);
    frame=position=velocity=force=0;
    node.style.removeProperty('--act-pull');
  }
  function tick(time:number){
    if(reduced()){stop();return;}
    // Integrate elapsed time even when a busy frame arrives late.
    if(time-at>650){stop();return;}
    const elapsed=Math.max(0,time-at);
    at=time;
    for(let ms=0;ms<elapsed;ms+=8){
      const dt=Math.min(8,elapsed-ms)/1000;
      force*=Math.exp(-dt*13);
      velocity+=(force-position)*760*dt;
      velocity*=Math.exp(-dt*21);
      position+=velocity*dt;
    }
    if(force<.05&&Math.abs(position)<.1&&Math.abs(velocity)<2){stop();return;}
    node.style.setProperty('--act-pull',-position+'px');
    frame=requestAnimationFrame(tick);
  }
  function pull(amount:number){
    if(reduced())return;
    force=Math.min(42,force+amount*30);
    if(!frame){at=performance.now();frame=requestAnimationFrame(tick);}
  }
  return {pull,stop};
}

// Project the whole strip on the compositor. Never regroup all events for
// each animation frame. A new gesture starts at the current visual position.
export function useGlide(chart:RefObject<HTMLDivElement|null>,target:Range|undefined,active:boolean,wheel:RefObject<WheelMotion>,rolling?:Range){
  const last=useRef<Range>(undefined);
  const [moving,setMoving]=useState(false);
  const from=target?.from,to=target?.to;
  useLayoutEffect(()=>{
    const start=last.current;
    last.current=target;
    const layers=chart.current?.querySelectorAll<HTMLElement>('.act-strip,.act-bins,.act-ruler-strip');
    if(!active||!start||!layers?.length||from===undefined||to===undefined||reduced()){
      setMoving(false);
      return;
    }
    const span=start.to-start.from;
    const x=(from-start.from)/span,scale=(to-from)/span;
    if((x===0&&scale===1)||Math.abs(x)>2||scale>4||scale<.25){
      setMoving(false);
      return;
    }
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    const motion=wheel.current;
    const inertia=motion.duration>155&&scale===1;
    const animations=Array.from(layers,layer=>layer.animate([
      {transform:`translateX(${100*x}%) scaleX(${scale})`},
      {transform:'translateX(0%) scaleX(1)'},
    ],{id:'activity-glide',duration:inertia?motion.duration:155,
      easing:inertia?'cubic-bezier(.19,.68,.32,1)':'cubic-bezier(.2,.75,.35,1)'}));
    const position=()=>{
      const progress=animations[0].effect?.getComputedTiming().progress??1;
      const ratio=(1-progress)*scale+progress;
      const left=from-(1-progress)*x*(to-from)/ratio;
      return {from:Math.round(left),to:Math.round(left+(to-from)/ratio)};
    };
    if(inertia)motion.position=position;
    setMoving(true);
    const stop=()=>{
      motion.position=undefined;
      animations[0].oncancel=null;
      for(const animation of animations)animation.cancel();
      setMoving(false);
    };
    animations[0].onfinish=stop;
    animations[0].oncancel=stop;
    reduce.addEventListener('change',stop);
    return ()=>{
      if(animations[0].playState!=='idle')last.current=position();
      motion.position=undefined;
      reduce.removeEventListener('change',stop);
      animations[0].onfinish=null;
      animations[0].oncancel=null;
      for(const animation of animations)animation.cancel();
    };
  },[chart,from,to,active,wheel]);
  // A live refresh moves the origin of the next gesture, without restarting
  // the glide that brought the chart back to the right edge.
  useLayoutEffect(()=>{if(rolling)last.current=rolling;},[rolling]);
  return moving;
}
