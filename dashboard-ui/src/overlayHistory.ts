import { useLayoutEffect, useRef } from 'react';

// Transient surfaces get a single back stop, never a replayable action.
// Explicit route dialogs (setup and request detail) already have entries.
export function useOverlayHistory(enabled:boolean, mark:()=>void, release:()=>void) {
  const stack=useRef<HTMLElement[]>([]);
  useLayoutEffect(()=>{
    if(!enabled)return;
    const watched=new Map<HTMLElement,MutationObserver>();
    let disposed=false;
    const sync=()=>{
      if(disposed)return;
      for(const [element,observer] of watched){
        if(element.isConnected&&element.hasAttribute('data-open'))continue;
        observer.disconnect();
        watched.delete(element);
      }
      stack.current=[...watched.keys()];
      if(stack.current.length)mark();
      else release();
    };
    const opened=(event:Event)=>{
      const node=event.target;
      if((event as ToggleEvent).newState!=='open'||!(node instanceof HTMLElement)||
         !node.matches('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')||
         node.matches('.setup-dialog,.request-history,.channel-history,.picture-history')||watched.has(node))return;
      const observer=new MutationObserver(sync);
      watched.set(node,observer);
      observer.observe(node,{attributes:true,attributeFilter:['data-open']});
      // Some mobile drawers unmount without a closing transition.
      for(let el=node.parentElement;el;el=el.parentElement)observer.observe(el,{childList:true});
      queueMicrotask(sync);
    };
    document.addEventListener('beforetoggle',opened,true);
    return ()=>{
      disposed=true;
      document.removeEventListener('beforetoggle',opened,true);
      watched.forEach(observer=>observer.disconnect());
      stack.current=[];
    };
  },[enabled,mark,release]);
  return stack;
}

export function dismissLayer(top:HTMLElement){
  if(!top.isConnected)return;
  const focus=document.activeElement;
  const target=focus&&top.contains(focus)?focus:top;
  target.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}));
}
