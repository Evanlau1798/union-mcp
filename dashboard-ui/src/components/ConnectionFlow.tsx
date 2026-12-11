import {useEffect,useRef,useState} from 'react';
import {HugeiconsIcon} from '@hugeicons/react';
import {Globe02Icon,ComputerTerminal01Icon,ArrowRight01Icon,ServerStack01Icon,Plug01Icon} from '@hugeicons/core-free-icons';
import {buildConnectionView,type ConnectionTask} from '../../../src/dashboard-connections';
import type {OverviewSnapshot} from '@/types';
import {TrafficInspector} from './TrafficInspector';

export function ConnectionFlow({snapshot}:{snapshot:OverviewSnapshot}){
 const [selected,setSelected]=useState<ConnectionTask|null>(null);
 const inspector=useRef<HTMLElement>(null),origin=useRef<HTMLButtonElement|null>(null);
 const view=buildConnectionView(snapshot);
 const current=selected?view.tasks.find(t=>t.key===selected.key):undefined;
 const history=selected?snapshot.recent_requests?.find(r=>r.backend_instance===selected.request.backend_instance&&r.request_id===selected.request.request_id):undefined;
 const request=current?.request??history??selected?.request??null;
 useEffect(()=>{if(!selected)return;inspector.current?.focus({preventScroll:true});if(innerWidth<1280)inspector.current?.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});},[selected?.key]);
 const close=()=>{setSelected(null);origin.current?.focus({preventScroll:true});};
 const stage=(name:string,items:ConnectionTask[],icon:typeof ServerStack01Icon,empty:string)=><section className="min-w-0 space-y-4">
  <h2 className="flex items-center gap-2 text-sm font-semibold"><HugeiconsIcon icon={icon} className="size-4 text-[#007AFF]"/>{name}<span className="ml-auto text-xs font-normal tabular-nums text-[#86868B]">{items.length}</span></h2>
  <div className="space-y-2">{items.map(task=><button key={task.key} type="button" aria-pressed={selected?.key===task.key} title={task.command} onClick={event=>{origin.current=event.currentTarget;setSelected(task);}}
   className={`flex h-24 w-full min-w-0 items-center gap-3 rounded-xl border px-4 text-left focus-visible:outline-2 focus-visible:outline-[#007AFF] ${selected?.key===task.key?'border-[#007AFF]/40 bg-[#007AFF]/8':'border-black/5 bg-[#F5F5F7] hover:bg-black/5 dark:border-white/5 dark:bg-[#252528] dark:hover:bg-white/10'}`}>
   <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#007AFF]/10 text-[#007AFF]"><HugeiconsIcon icon={task.stage==='downstream'?Plug01Icon:ComputerTerminal01Icon} className="size-5"/></span>
   <span className="min-w-0 flex-1 space-y-1">
    <strong className="block truncate text-[13px]" title={task.name}>{task.name}</strong>
    <span className="muted block truncate text-xs" title={task.source}>{task.source} · {task.transport}</span>
    <span className="block truncate font-mono text-xs">{task.command}</span>
   </span>
   <span className="size-1.5 shrink-0 rounded-full bg-[#007AFF]"/><HugeiconsIcon icon={ArrowRight01Icon} className="size-3 shrink-0 text-[#86868B]"/>
  </button>)}{!items.length&&<div className="muted grid h-24 place-items-center rounded-xl bg-black/3 text-sm dark:bg-white/4">{empty}</div>}</div>
 </section>;
 return <div className={`grid min-h-0 items-start gap-5 ${selected?'xl:grid-cols-[minmax(0,1fr)_380px]':''}`}>
  <section aria-label="即時連線與指令" className="panel min-w-0 p-4 sm:p-5">
   <div className="grid items-start gap-5 lg:grid-cols-3">
    <section className="min-w-0 space-y-4"><h2 className="flex items-center gap-2 text-sm font-semibold"><HugeiconsIcon icon={Globe02Icon} className="size-4 text-[#007AFF]"/>連線通道<span className="ml-auto text-xs font-normal tabular-nums text-[#86868B]">{view.channels.length}</span></h2>
     <div className="space-y-2">{view.channels.map(channel=><article key={channel.id} className="flex h-24 min-w-0 items-center gap-3 rounded-xl border border-black/5 bg-[#F5F5F7] px-4 dark:border-white/5 dark:bg-[#252528]">
      <HugeiconsIcon icon={channel.transport.includes('HTTP')?Globe02Icon:ComputerTerminal01Icon} className="size-5 shrink-0 text-blue-600 dark:text-blue-400"/>
      <div className="min-w-0 flex-1"><p className="flex items-center gap-2 text-[13px]"><strong className="truncate" title={channel.name}>{channel.name}</strong><span role="img" aria-label={channel.status==='paused'?'已暫停':channel.status==='draining'?'正在結束連線':'已連線'} title={channel.status==='paused'?'已暫停':channel.status==='draining'?'正在結束連線':'已連線'} className={`ml-auto size-1.5 shrink-0 rounded-full ${channel.status==='online'?'bg-[#34C759]':'bg-[#FF9F0A]'}`}/></p><p className="mt-1 text-xs text-[#86868B]">{channel.transport}</p><p className="muted mt-2 flex flex-wrap gap-x-3 text-xs tabular-nums"><span>執行 {channel.slots}</span><span>排隊 {channel.queued}</span><span>背景 {channel.background}</span></p></div>
     </article>)}{!view.channels.length&&<div className="grid h-24 place-items-center text-xs text-[#86868B]">目前沒有連線</div>}</div>
    </section>
    {stage('Union MCP 處理中',view.tasks.filter(t=>t.stage==='processing'),ServerStack01Icon,'暫無待處理指令')}
    {stage('下游執行中',view.tasks.filter(t=>t.stage==='downstream'),Plug01Icon,'暫無下游指令')}
   </div>
  </section>
  {selected&&<aside ref={inspector} tabIndex={-1} aria-label="指令執行狀態" className="panel flex min-h-80 min-w-0 flex-col p-5 outline-none" onKeyDown={event=>{if(event.key==='Escape')close();}}>
   <div className="mb-4 flex items-center justify-between"><h2 className="text-sm font-semibold">指令執行狀態</h2><button type="button" aria-label="關閉指令狀態" className="rounded-lg px-3 py-1 text-lg text-[#86868B] hover:bg-black/5 dark:hover:bg-white/5" onClick={close}>×</button></div>
   <TrafficInspector request={request} showDetails={false} observedOnly={!current&&!history}/>
  </aside>}
 </div>;
}
