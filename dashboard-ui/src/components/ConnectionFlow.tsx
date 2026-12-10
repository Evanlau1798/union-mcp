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
 const stage=(name:string,items:ConnectionTask[],icon:typeof ServerStack01Icon)=><section className="min-w-0 space-y-4">
  <h2 className="flex items-center gap-2 text-sm font-semibold"><HugeiconsIcon icon={icon} className="size-4 text-[#007AFF]"/>{name}<span className="ml-auto text-xs font-normal tabular-nums text-[#86868B]">{items.length}</span></h2>
  <div className="space-y-2">{items.map(task=><button key={task.key} type="button" aria-pressed={selected?.key===task.key} title={task.command} onClick={event=>{origin.current=event.currentTarget;setSelected(task);}}
   className={`flex h-20 w-full min-w-0 items-center gap-3 rounded-xl border px-4 text-left focus-visible:outline-2 focus-visible:outline-[#007AFF] ${selected?.key===task.key?'border-[#007AFF]/40 bg-[#007AFF]/8':'border-black/5 bg-[#F5F5F7] hover:bg-black/5 dark:border-white/5 dark:bg-[#252528] dark:hover:bg-white/10'}`}>
   <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[#007AFF]/10 text-[#007AFF]"><HugeiconsIcon icon={task.stage==='downstream'?Plug01Icon:ComputerTerminal01Icon} className="size-5"/></span>
   <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-xs"><strong className="truncate">{task.name}</strong><span className="truncate text-[11px] text-[#86868B]">{task.source} · {task.transport}</span></span><span className="mt-1.5 block truncate font-mono text-xs text-[#6E6E73] dark:text-[#AEAEB2]">{task.command}</span></span>
   <span className="size-1.5 shrink-0 rounded-full bg-[#007AFF]"/><HugeiconsIcon icon={ArrowRight01Icon} className="size-3 shrink-0 text-[#86868B]"/>
  </button>)}{!items.length&&<div className="grid h-20 place-items-center rounded-xl border border-dashed border-black/10 text-xs text-[#86868B] dark:border-white/10">無執行中的指令</div>}</div>
 </section>;
 return <div className={`grid min-h-0 gap-5 ${selected?'xl:grid-cols-[minmax(0,1fr)_380px]':''}`}>
  <section aria-label="即時連線與指令" className="min-w-0 rounded-2xl border border-black/5 bg-white p-5 sm:p-6 dark:border-white/10 dark:bg-[#1C1C1E]">
   <div className="grid items-start gap-6 lg:grid-cols-[minmax(180px,.8fr)_minmax(0,1fr)_minmax(0,1fr)]">
    <section className="min-w-0 space-y-4"><h2 className="flex items-center gap-2 text-sm font-semibold"><HugeiconsIcon icon={Globe02Icon} className="size-4 text-[#007AFF]"/>連線通道<span className="ml-auto text-xs font-normal tabular-nums text-[#86868B]">{view.channels.length}</span></h2>
     <div className="space-y-2">{view.channels.map(channel=><article key={channel.id} className="flex h-20 min-w-0 items-center gap-3 rounded-xl border border-black/5 bg-[#F5F5F7] px-4 dark:border-white/5 dark:bg-[#252528]">
      <HugeiconsIcon icon={channel.transport.includes('HTTP')?Globe02Icon:ComputerTerminal01Icon} className="size-5 shrink-0 text-[#007AFF]"/>
      <div className="min-w-0 flex-1"><p className="flex items-center gap-2 text-xs"><strong className="truncate" title={channel.name}>{channel.name}</strong><span role="img" aria-label={channel.status==='paused'?'已暫停':channel.status==='draining'?'正在結束連線':'已連線'} title={channel.status==='paused'?'已暫停':channel.status==='draining'?'正在結束連線':'已連線'} className={`ml-auto size-1.5 shrink-0 rounded-full ${channel.status==='online'?'bg-[#34C759]':'bg-[#FF9F0A]'}`}/></p><p className="mt-1 text-[11px] text-[#86868B]">{channel.transport}</p><p className="mt-1 truncate text-[11px] tabular-nums text-[#86868B]">執行 {channel.slots} · 排隊 {channel.queued} · 背景 {channel.background}</p></div>
     </article>)}{!view.channels.length&&<div className="grid h-20 place-items-center text-xs text-[#86868B]">目前沒有連線</div>}</div>
    </section>
    {stage('Union MCP 正在處理的指令',view.tasks.filter(t=>t.stage==='processing'),ServerStack01Icon)}
    {stage('下發到下游的指令',view.tasks.filter(t=>t.stage==='downstream'),Plug01Icon)}
   </div>
  </section>
  {selected&&<aside ref={inspector} tabIndex={-1} aria-label="指令執行狀態" className="flex min-h-80 min-w-0 flex-col rounded-2xl border border-black/5 bg-white p-5 outline-none dark:border-white/10 dark:bg-[#1C1C1E]" onKeyDown={event=>{if(event.key==='Escape')close();}}>
   <div className="mb-4 flex items-center justify-between"><h2 className="text-sm font-semibold">指令執行狀態</h2><button type="button" aria-label="關閉指令狀態" className="rounded-lg px-3 py-1 text-lg text-[#86868B] hover:bg-black/5 dark:hover:bg-white/5" onClick={close}>×</button></div>
   <TrafficInspector request={request} showDetails={false} observedOnly={!current&&!history}/>
  </aside>}
 </div>;
}
