import {useEffect,useLayoutEffect,useState,type RefObject} from 'react';
import {api} from '@/api';
import type {Activity} from '@/types';
import {timelineSummary} from '../../../../src/dashboard-request-summary';
import {activityCwd} from '../../../../src/dashboard-connections';

// Subscribe in the table, so moving across a dense timeline doesn't cause
// the chart to rebuild its groups or restart its gesture handlers.
export function useEventPreview(timeline:RefObject<HTMLElement|null>|undefined,events:Activity[]|undefined,rows:Activity[]){
  const [seq,select]=useState<number>();
  const enabled=!!events?.length;
  useLayoutEffect(()=>{
    const root=timeline?.current;
    // React Activity preserves state when the page is hidden, even if
    // pointerout never fired. Discard that preview on reactivation.
    select(undefined);
    if(!root||!enabled)return;
    let active:HTMLElement|undefined;
    let identity:string|undefined;
    const clear=()=>{
      if(!active)return;
      observer.disconnect();
      active=undefined;
      select(undefined);
    };
    const observer=new MutationObserver(()=>{
      if(active&&(!root.contains(active)||active.dataset.eventSeq!==identity))clear();
    });
    function enter(e:PointerEvent|FocusEvent){
      const target=e.target;
      if(e instanceof PointerEvent&&(e.pointerType==='touch'||e.buttons))return;
      if(!(target instanceof HTMLElement)||!target.dataset.eventSeq||
        (e.type==='focusin'&&!target.matches(':focus-visible')))return;
      if(active===target)return;
      clear();
      active=target;
      identity=target.dataset.eventSeq;
      select(Number(identity));
      // A live tick can remove a hovered node or turn it into a group
      // without dispatching pointerout or blur.
      observer.observe(target,{attributes:true,attributeFilter:['data-event-seq']});
      for(let node=target.parentElement;node;node=node.parentElement){
        observer.observe(node,{childList:true});
        if(node===root)break;
      }
    }
    const leave=(e:Event)=>{if(active===e.target)clear();};
    const controller=new AbortController();
    const options={signal:controller.signal,capture:true};
    root.addEventListener('pointerover',enter,options);
    root.addEventListener('pointerout',leave,options);
    root.addEventListener('focusin',enter,options);
    root.addEventListener('focusout',leave,options);
    root.addEventListener('pointerdown',clear,options);
    root.addEventListener('pointercancel',clear,options);
    window.addEventListener('blur',clear,{signal:controller.signal});
    document.addEventListener('visibilitychange',clear,{signal:controller.signal});
    return ()=>{controller.abort();observer.disconnect();};
  },[timeline,enabled]);
  const local=seq===undefined?undefined:rows.find(r=>r.seq===seq);
  const event=seq===undefined||local?undefined:events?.find(r=>r.seq===seq);
  const [summary,save]=useState<Partial<Activity>>();
  const id=event?.request_id;
  useEffect(()=>{
    if(!id)return;
    // Off-page events contain only timing and tool metadata. Fetch their
    // display summary after a dwell, never on every pointer crossing.
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      void api.detail(id,controller.signal).then(r=>{
        if(!controller.signal.aborted&&r.seq===seq&&r.request_id===id)
          save({seq,request_id:id,...timelineSummary(r),cwd:activityCwd(r)?.slice(0,1024)});
      }).catch(()=>{/* Retain the timeline's metadata if the record expired. */});
    },180);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[id,seq]);
  if(!enabled)return;
  if(event&&summary?.seq===seq&&summary?.request_id===id)return {...event,...summary,cwd:event.cwd??summary?.cwd};
  return local??event;
}
