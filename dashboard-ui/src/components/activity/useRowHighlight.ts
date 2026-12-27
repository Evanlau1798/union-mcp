import {useLayoutEffect,type RefObject} from 'react';

// Mark only the matching button. Hovering rows must not rebuild the timeline,
// change the query or trigger the opposite (event-to-table) preview.
export function useRowHighlight(list:RefObject<HTMLElement|null>,timeline?:RefObject<HTMLElement|null>){
  useLayoutEffect(()=>{
    const box=list.current,root=timeline?.current;
    if(!box||!root)return;
    // The most recent input wins until it leaves. A pointer crossing a
    // focused row must not cancel the keyboard user's selection.
    const active=new Map<'pointer'|'focus',HTMLElement>();
    let marked:HTMLElement|null=null;
    const clear=()=>{
      observer.disconnect();
      marked?.removeAttribute('data-row-highlight');
      marked=null;
      active.clear();
    };
    const sync=()=>{
      let row:HTMLElement|undefined;
      for(const [source,target] of active){
        if(box.contains(target))row=target;
        else active.delete(source);
      }
      const seq=row?.dataset.rowSeq;
      if(!seq||!/^\d+$/.test(seq))return clear();
      const next=root.querySelector<HTMLElement>(
        `[data-event-seq="${seq}"],[data-event-group~="${seq}"]`);
      if(marked===next)return;
      marked?.removeAttribute('data-row-highlight');
      marked=next;
      marked?.setAttribute('data-row-highlight','');
    };
    // Live updates can regroup events or remove a virtualized row without
    // firing a pointerout. Only watch the DOM while a row is active.
    const observer=new MutationObserver(sync);
    const find=(node:EventTarget|null)=>node instanceof Element?node.closest<HTMLElement>('[data-row-seq]'):null;
    const source=(e:Event)=>e instanceof PointerEvent?'pointer':'focus';
    const enter=(e:PointerEvent|FocusEvent)=>{
      if(e instanceof PointerEvent&&(e.pointerType==='touch'||e.buttons))return;
      const next=find(e.target),key=source(e);
      if(!next||active.get(key)===next||(key==='focus'&&!next.matches(':focus-visible')))return;
      if(!active.size){
        observer.observe(box,{childList:true});
        observer.observe(root,{subtree:true,childList:true,attributeFilter:['data-event-seq','data-event-group']});
      }
      active.delete(key);
      active.set(key,next);
      sync();
    };
    function leave(e:PointerEvent|FocusEvent){
      const key=source(e),row=active.get(key);
      if(row&&find(e.target)===row&&find(e.relatedTarget)!==row){
        active.delete(key);
        sync();
      }
    }
    const controller=new AbortController();
    const options={signal:controller.signal};
    box.addEventListener('pointerover',enter,options);
    box.addEventListener('pointerout',leave,options);
    box.addEventListener('focusin',enter,options);
    box.addEventListener('focusout',leave,options);
    box.addEventListener('pointercancel',leave,options);
    window.addEventListener('blur',clear,options);
    document.addEventListener('visibilitychange',clear,options);
    return ()=>{controller.abort();clear();};
  },[list,timeline]);
}
