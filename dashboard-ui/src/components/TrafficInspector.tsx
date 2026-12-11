import { formatTime, requestStatus } from '@/request-display';
import {useState} from 'react';
import type {RequestView} from '@/types';
import {describeRequest} from '../../../src/dashboard-request-summary';
import {sanitizeRequestPreviews} from '../../../src/telemetry-display-redact';
import {GlassButton} from './liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogDescription,GlassDialogFooter,GlassDialogClose} from './liquid-glass/glass-dialog';
const json=(value:string|null)=>{try{return JSON.stringify(JSON.parse(value??''),null,2);}catch{return value??'—';}};
export function TrafficInspector({request,showDetails=true,observedOnly=false}:{request:RequestView|null;showDetails?:boolean;observedOnly?:boolean}){
 const [open,setOpen]=useState(false),[copyState,setCopyState]=useState('');
 if(!request)return <div className="grid flex-1 place-items-center text-xs text-[#86868B]">選擇一筆請求</div>;
 request=sanitizeRequestPreviews(request);
 const summary=describeRequest(request);
 return <>
  <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
   <header className="space-y-2 border-b border-black/5 pb-4 dark:border-white/10">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <h3 className="break-all font-mono text-base font-semibold">{request.tool}{request.action ? `.${request.action}` : ''}</h3>
     <span className="muted text-xs">{observedOnly ? '最近觀察' : requestStatus[request.status]?.label ?? request.status}</span>
    </div>
    <p className="muted break-words text-[13px]">{request.channel_name}</p>
    <p className="muted text-xs tabular-nums">
     {formatTime(request.started_at)}
     {!observedOnly && ` · ${request.duration_ms ?? Math.max(0,Date.now()-request.started_at)} ms`}
     {request.response_bytes > 0 && ` · ${request.response_bytes.toLocaleString()} B`}
    </p>
   </header>
   <section className="min-w-0 space-y-2"><h3 className="text-xs font-semibold text-[#86868B]">執行內容</h3><p className="whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-sm leading-relaxed">{summary.command}</p></section>
   <section className="min-w-0 space-y-2 border-t border-black/5 pt-4 dark:border-white/10"><h3 className="text-xs font-semibold text-[#86868B]">回傳</h3><p className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed">{observedOnly?'此指令已不在運行清單。':summary.response}</p></section>
   {request.error_code&&request.error_code!==summary.response&&<p role="status" className="text-xs text-red-500">{request.error_code}</p>}
   {showDetails&&<div className="pt-1"><GlassButton size="sm" material="tinted" className="bg-blue-600 text-white" onClick={()=>setOpen(true)}>顯示詳細資訊</GlassButton></div>}
  </div>
  {showDetails&&<GlassDialog open={open} onOpenChange={setOpen}><GlassDialogContent tint={0.9} className="w-[calc(100vw_-_2rem)]! max-w-2xl!">
   <GlassDialogTitle>請求詳細資訊</GlassDialogTitle><GlassDialogDescription>已遮蔽敏感資料，長內容可能截斷。</GlassDialogDescription>
   <div className="min-h-0 max-h-[60dvh] space-y-4 overflow-auto text-xs"><dl className="space-y-2 break-all">
    {[['Context ID',request.context_id],['Operation ID',request.operation_id],['Request ID',request.request_id],['時間',new Date(request.started_at).toLocaleString()],['回傳大小',`${request.response_bytes} B`]].filter(([,value])=>value).map(([label,value])=><div key={label}><dt className="text-[#86868B]">{label}</dt><dd className="font-mono">{value}</dd></div>)}
   </dl><h3>原始請求</h3><pre className="whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.args_preview)}</pre><h3>原始回傳</h3><pre className="whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.result_preview)}</pre></div>
   {copyState&&<p role="status" className="text-xs">{copyState}</p>}<div className="flex gap-2">{[['複製參數',request.args_preview],['複製回傳',request.result_preview]].map(([label,value])=><GlassButton key={label} size="sm" disabled={!value} onClick={()=>void navigator.clipboard.writeText(json(value)).then(()=>setCopyState('已複製'),()=>setCopyState('無法使用剪貼簿，請手動複製。'))}>{label}</GlassButton>)}</div>
   <GlassDialogFooter><GlassDialogClose>關閉</GlassDialogClose></GlassDialogFooter>
  </GlassDialogContent></GlassDialog>}
 </>;
}
