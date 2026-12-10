import {useState} from 'react';
import type {RequestView} from '@/types';
import {describeRequest} from '../../../src/dashboard-request-summary';
import {sanitizeRequestPreviews} from '../../../src/telemetry-display-redact';
import {GlassButton} from './liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogDescription,GlassDialogFooter,GlassDialogClose} from './liquid-glass/glass-dialog';
const states:Record<string,string>={running:'執行中',completed:'已完成',error:'失敗',aborted:'已中止',blocked_frozen:'急停阻擋',blocked_paused:'已熔斷'};
const json=(value:string|null)=>{try{return JSON.stringify(JSON.parse(value??''),null,2);}catch{return value??'—';}};
export function TrafficInspector({request,showDetails=true,observedOnly=false}:{request:RequestView|null;showDetails?:boolean;observedOnly?:boolean;onOpenSettings?:()=>void}){
 const [open,setOpen]=useState(false),[copyState,setCopyState]=useState('');
 if(!request)return <div className="grid flex-1 place-items-center text-xs text-[#86868B]">選擇一筆請求</div>;
 request=sanitizeRequestPreviews(request);
 const summary=describeRequest(request);
 return <>
  <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
   <header className="flex flex-wrap items-start justify-between gap-2 border-b border-black/5 pb-4 dark:border-white/10"><div><p className="text-xs text-[#86868B]">{request.channel_name}</p><h3 className="mt-1 font-mono text-sm font-semibold">{request.tool}{request.action?`.${request.action}`:''}</h3></div><span className="text-xs text-[#86868B]">{observedOnly?'最近觀察':states[request.status]??request.status} · {request.duration_ms??Math.max(0,Date.now()-request.started_at)} ms</span></header>
   <section className="min-w-0 space-y-2"><h3 className="text-xs font-semibold text-[#86868B]">執行內容</h3><p className="whitespace-pre-wrap break-words font-mono text-sm leading-relaxed">{summary.command}</p></section>
   <section className="min-w-0 space-y-2 border-t border-black/5 pt-4 dark:border-white/10"><h3 className="text-xs font-semibold text-[#86868B]">回傳</h3><p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{observedOnly?'此指令已不在運行清單。':summary.response}</p></section>
   {request.error_code&&<p role="status" className="text-xs text-red-500">{request.error_code}</p>}
   {showDetails&&<div className="mt-auto pt-3"><GlassButton size="sm" material="tinted" onClick={()=>setOpen(true)}>顯示詳細資訊</GlassButton></div>}
  </div>
  {showDetails&&<GlassDialog open={open} onOpenChange={setOpen}><GlassDialogContent className="w-[calc(100vw_-_2rem)]! max-w-2xl!">
   <GlassDialogTitle>請求詳細資訊</GlassDialogTitle><GlassDialogDescription>識別碼、時間與原始去敏資料；較長預覽可能截斷。</GlassDialogDescription>
   <div className="max-h-[60dvh] space-y-4 overflow-auto text-xs"><dl className="space-y-2 break-all">
    {[['Context ID',request.context_id],['Operation ID',request.operation_id],['Request ID',request.request_id],['時間',new Date(request.started_at).toLocaleString()],['回傳大小',`${request.response_bytes} B`]].filter(([,value])=>value).map(([label,value])=><div key={label}><dt className="text-[#86868B]">{label}</dt><dd className="font-mono">{value}</dd></div>)}
   </dl><h3>原始請求</h3><pre className="whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.args_preview)}</pre><h3>原始回傳</h3><pre className="whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.result_preview)}</pre></div>
   <p role="status" className="text-xs">{copyState}</p><div className="flex gap-2">{[['複製參數',request.args_preview],['複製回傳',request.result_preview]].map(([label,value])=><GlassButton key={label} size="sm" disabled={!value} onClick={()=>void navigator.clipboard.writeText(json(value)).then(()=>setCopyState('已複製'),()=>setCopyState('無法使用剪貼簿，請手動複製。'))}>{label}</GlassButton>)}</div>
   <GlassDialogFooter><GlassDialogClose>關閉</GlassDialogClose></GlassDialogFooter>
  </GlassDialogContent></GlassDialog>}
 </>;
}
