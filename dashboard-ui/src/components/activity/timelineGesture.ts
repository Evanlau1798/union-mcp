import type {Range} from './query';

type Point={x:number;y:number};
type WindowRange=Range&{end:number};
type Gesture={
  read:()=>WindowRange|undefined;
  update:(range:Range)=>void;
  drag:(active:boolean)=>void;
  pull:(amount:number)=>void;
};

// The time under the initial midpoint follows the fingers. Always measure
// against the start of the gesture, even if a new server snapshot arrives.
export function timelineGesture(node:HTMLElement,actions:Gesture){
  const points=new Map<number,Point>();
  let start:WindowRange|undefined;
  let drawn:Range|undefined;
  let left=0,width=0,origin=0,top=0,distance=0,excess=0;
  let active=false,suppress=false,kind='',frame=0;
  const position=()=>{
    const [a,b]=points.values();
    return b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,gap:Math.hypot(b.x-a.x,b.y-a.y)}
      :{x:a.x,y:a.y,gap:0};
  };
  function anchor(){
    drawn=start;
    const {x,y,gap}=position();
    origin=x;
    top=y;
    distance=gap;
    excess=0;
  }
  function capture(){
    for(const id of points.keys())if(!node.hasPointerCapture(id)){
      try{node.setPointerCapture(id);}catch{/* The pointer may already have ended. */}
    }
  }
  function draw(){
    frame=0;
    if(!start||!active||!points.size)return;
    const {x,gap}=position();
    const span=start.to-start.from;
    const size=distance?Math.min(start.end,Math.max(Math.min(10000,span),
      Math.round(span*distance/Math.max(1,gap)))):span;
    const desired=Math.round(start.from+((origin-left)*span-(x-left)*size)/width);
    const from=Math.max(0,Math.min(desired,start.end-size));
    const over=Math.max(0,(desired-from)*width/size);
    if(!distance&&over>excess)actions.pull((over-excess)/60);
    excess=over;
    // A live tick may have advanced since pointerdown. An outward pull
    // still at the original boundary must not turn live mode into history.
    if(drawn?.from===from&&drawn.to===from+size)return;
    drawn={from,to:from+size};
    actions.update(drawn);
  }
  function flush(){
    if(frame){cancelAnimationFrame(frame);draw();}
  }
  function reset(){
    cancelAnimationFrame(frame);
    frame=0;
    for(const id of points.keys())if(node.hasPointerCapture(id))node.releasePointerCapture(id);
    points.clear();
    start=undefined;
    if(active)actions.drag(false);
    active=false;
  }
  function down(e:PointerEvent){
    if(!points.size)suppress=false;
    if(e.button!==0||e.defaultPrevented||!(e.target instanceof Element)||!e.target.closest('.act-plot'))return;
    if(points.size){
      if(kind!=='touch'||e.pointerType!==kind||points.size>1)return;
      flush();
    }else{
      const rect=node.querySelector('.time-track,.act-bins')?.getBoundingClientRect();
      if(!rect?.width)return;
      left=rect.left;
      width=rect.width;
      kind=e.pointerType;
    }
    start=actions.read();
    if(!start){reset();return;}
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    anchor();
    if(points.size===2){
      active=suppress=true;
      capture();
      actions.drag(true);
    }
  }
  function move(e:PointerEvent){
    if(!points.has(e.pointerId))return;
    if(kind==='mouse'&&!(e.buttons&1)){reset();return;}
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(!active){
      const dx=Math.abs(e.clientX-origin),dy=Math.abs(e.clientY-top);
      if(Math.max(dx,dy)<(kind==='touch'?7:4))return;
      if(dy>dx){reset();return;}
      active=suppress=true;
      capture();
      actions.drag(true);
    }
    if(!frame)frame=requestAnimationFrame(draw);
  }
  function end(e:PointerEvent){
    if(!points.has(e.pointerId))return;
    if(e.type==='pointercancel'){reset();return;}
    if(active){
      points.set(e.pointerId,{x:e.clientX,y:e.clientY});
      cancelAnimationFrame(frame);
      draw();
    }
    points.delete(e.pointerId);
    if(!points.size){reset();return;}
    start=actions.read();
    anchor();
  }
  function click(e:MouseEvent){
    if(suppress&&e.detail){e.preventDefault();e.stopPropagation();}
  }
  node.addEventListener('pointerdown',down);
  node.addEventListener('click',click,true);
  window.addEventListener('pointermove',move,true);
  window.addEventListener('pointerup',end,true);
  window.addEventListener('pointercancel',end,true);
  window.addEventListener('blur',reset);
  return {reset,busy:()=>!!points.size,dispose(){
    reset();
    node.removeEventListener('pointerdown',down);
    node.removeEventListener('click',click,true);
    window.removeEventListener('pointermove',move,true);
    window.removeEventListener('pointerup',end,true);
    window.removeEventListener('pointercancel',end,true);
    window.removeEventListener('blur',reset);
  }};
}
