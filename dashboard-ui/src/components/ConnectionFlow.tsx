import {HugeiconsIcon} from '@hugeicons/react';
import {Globe02Icon,ComputerTerminal01Icon,ServerStack01Icon,Plug01Icon} from '@hugeicons/core-free-icons';
import type {OverviewSnapshot} from '@/types';

export function ConnectionFlow({snapshot}:{snapshot:OverviewSnapshot}){
 const live=snapshot.instances.filter(i=>i.status!=='offline');
 const channels=[...new Set(live.map(i=>i.channel_id))].map(id=>({id,instances:live.filter(i=>i.channel_id===id),name:snapshot.channels.find(c=>c.channel_id===id)?.name??live.find(i=>i.channel_id===id)!.channel_name}));
 const active=live.reduce((sum,i)=>sum+i.metrics.in_flight_tools,0);
 return <section aria-label="正在運行的連線流程" className="rounded-2xl border border-black/5 bg-white p-5 dark:border-white/10 dark:bg-[#1C1C1E]">
  <div className="mb-5 flex flex-wrap justify-between gap-2"><h2 className="text-sm font-semibold">正在運行</h2><span className="text-xs text-[#86868B]">{channels.length} 個通道 · {live.length} 個實例 · {active} 個工具執行中</span></div>
  {live.length===0?<p className="py-8 text-center text-xs text-[#86868B]">目前沒有運行中的通道。通道啟動後會自動出現在這裡。</p>:<div className="grid items-center gap-4 md:grid-cols-[minmax(0,1fr)_64px_200px_64px_minmax(0,1fr)]">
   <div className="space-y-3">{channels.map(channel=><article key={channel.id} className="rounded-xl border border-black/5 bg-[#F5F5F7] p-3 dark:border-white/5 dark:bg-[#252528]">
    <div className="flex items-center gap-2"><HugeiconsIcon icon={channel.instances[0].transport==='http'?Globe02Icon:ComputerTerminal01Icon} className="size-5 text-[#007AFF]"/><h3 className="min-w-0 truncate text-xs font-semibold" title={channel.name}>{channel.name}</h3>
     <span className={`ml-auto size-2 shrink-0 rounded-full ${channel.instances.some(i=>i.status==='paused')?'bg-amber-500':'bg-green-500'}`}/></div>
    {channel.instances.map(i=><div key={i.backend_instance} className="mt-2 space-y-1 text-[11px] text-[#86868B]">
     <p>{i.transport.toUpperCase()} · PID {i.pid} · {i.status==='paused'?'已暫停':i.status==='draining'?'結束中':i.metrics.in_flight_tools?'處理工具請求':'等候請求'}</p>
     <p>執行名額 {i.metrics.active_run_slots}/{i.metrics.max_concurrent_runs} · 排隊 {i.metrics.queued_jobs} · 背景 {i.metrics.live_jobs}</p>
     <p className="break-words">已載入：{Object.entries(i.providers).filter(([,enabled])=>enabled).map(([name])=>name).join('、')||'原生檔案／執行'}</p>
    </div>)}
   </article>)}</div>
   <svg aria-hidden viewBox="0 0 64 30" className="hidden h-8 w-full text-[#007AFF] md:block"><path d="M0 15H60" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" className={active?'connection-flow':''}/><path d="m54 10 6 5-6 5" fill="none" stroke="currentColor"/></svg>
   <div className="flex flex-col items-center gap-2 rounded-2xl border border-[#007AFF]/20 bg-[#007AFF]/5 p-5"><HugeiconsIcon icon={ServerStack01Icon} className="size-8 text-[#007AFF]"/><span className="text-sm font-semibold">Union MCP</span><span className="text-xs text-[#86868B]">驗證範圍 · 必讀文件 · 工具路由</span><span className="text-xs">{snapshot.active_contexts.filter(c=>c.state==='active'&&c.expires_at>Date.now()&&live.some(i=>i.backend_instance===c.backend_instance)).length} 個工作階段</span></div>
   <svg aria-hidden viewBox="0 0 64 30" className="hidden h-8 w-full text-[#007AFF] md:block"><path d="M0 15H60" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" className={active?'connection-flow':''}/><path d="m54 10 6 5-6 5" fill="none" stroke="currentColor"/></svg>
   <div className="space-y-3"><div className="rounded-xl bg-[#F5F5F7] p-4 text-xs dark:bg-[#252528]"><div className="mb-2 flex items-center gap-2"><HugeiconsIcon icon={Plug01Icon} className="size-5 text-[#007AFF]"/><strong>工具與下游服務</strong></div><p>背景工作 {snapshot.active_jobs.filter(j=>['running','queued'].includes(j.status)).length}</p><p className="mt-1">下游 MCP {snapshot.downstream_connections.filter(c=>live.some(i=>i.backend_instance===c.backend_instance)).length}</p></div>
    <p className="text-[11px] leading-relaxed text-[#86868B]">流程與階段隨實際回報更新；沒有請求時，連線保持等候，動效停止。</p></div>
  </div>}
 </section>;
}
