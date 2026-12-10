import {useState} from 'react';
import type {RequestView} from '@/types';
import {summarizeRequest,type SummaryField} from '../../../src/dashboard-request-summary';
import {GlassButton} from './liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogDescription,GlassDialogFooter,GlassDialogClose} from './liquid-glass/glass-dialog';

const states:Record<string,string>={running:'執行中',completed:'成功',error:'失敗',aborted:'已中止',blocked_frozen:'急停阻擋',blocked_paused:'已熔斷'};
const json=(value:string|null)=>{try{return JSON.stringify(JSON.parse(value??''),null,2);}catch{return value??'—';}};
function Information({title,fields}:{title:string;fields:SummaryField[]}){
 return <section className="space-y-3"><h3 className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">{title}</h3>
  {fields.length?<dl className="space-y-3">{fields.map((field,index)=><div key={index} className="min-w-0">
   <dt className="text-[11px] text-[#86868B]">{field.label}</dt>
   <dd className="mt-1 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-[#1D1D1F] dark:text-[#F5F5F7]">{field.value}</dd>
  </div>)}</dl>:<p className="text-xs text-[#86868B]">此請求沒有可顯示的內容。</p>}
 </section>;
}
export function TrafficInspector({request,onOpenSettings}:{request:RequestView|null;onOpenSettings:()=>void}){
 const [open,setOpen]=useState(false);
 const [copyState,setCopyState]=useState('');
 if(!request)return <div className="grid flex-1 place-items-center text-xs text-[#86868B]">點選請求列以檢視指令與結果</div>;
 const summary=summarizeRequest(request.args_preview,request.result_preview);
 return <>
  <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
   <header className="flex items-center justify-between gap-3 border-b border-black/10 pb-3 dark:border-white/10">
    <h2 className="truncate font-mono text-sm font-semibold">{request.tool}{request.action?`.${request.action}`:''}</h2>
    <span className="shrink-0 text-xs text-[#86868B]">{states[request.status]??request.status}</span>
   </header>
   <dl className="grid grid-cols-2 gap-3 text-xs"><div><dt className="text-[#86868B]">通道</dt><dd className="mt-1 break-words">{request.channel_name}</dd></div>
    <div><dt className="text-[#86868B]">耗時／大小</dt><dd className="mt-1">{request.duration_ms===null?'進行中':`${request.duration_ms} ms`} · {request.response_bytes} B</dd></div></dl>
   <Information title="指令與參數" fields={summary.parameters}/>
   <div className="border-t border-black/10 dark:border-white/10"/>
   <Information title="執行結果" fields={summary.results}/>
   {request.error_code&&<p role="status" className="text-xs text-red-500">錯誤：{request.error_code}</p>}
   <p className="mt-auto text-[11px] text-[#86868B]">以上為去敏預覽，較長內容可能截斷。</p>
   <div className="flex flex-wrap gap-2"><GlassButton size="sm" material="tinted" onClick={()=>setOpen(true)}>展開詳細資訊</GlassButton>
    <button className="px-2 text-xs text-[#007AFF]" onClick={onOpenSettings}>進階控制</button></div>
  </div>
  <GlassDialog open={open} onOpenChange={setOpen}><GlassDialogContent className="w-[min(42rem,calc(100%-2rem))]!">
   <GlassDialogTitle>請求詳細資訊</GlassDialogTitle><GlassDialogDescription>識別碼與原始去敏資料，供進階診斷使用。</GlassDialogDescription>
   <div className="max-h-[60dvh] space-y-4 overflow-y-auto text-xs"><dl className="space-y-2 break-all">
    {[['Context ID',request.context_id],['Operation ID',request.operation_id],['Request ID',request.request_id]].filter(([,value])=>value).map(([label,value])=><div key={label}><dt className="text-[#86868B]">{label}</dt><dd className="font-mono">{value}</dd></div>)}
   </dl><h3>請求參數</h3><pre className="overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.args_preview)}</pre>
    <h3>回傳結果（包含 Job ID 等識別碼）</h3><pre className="overflow-auto whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{json(request.result_preview)}</pre></div>
   <p role="status" className="text-xs">{copyState}</p>
   <div className="flex gap-2">{[['複製參數',request.args_preview],['複製結果',request.result_preview]].map(([label,value])=><GlassButton key={label} size="sm" disabled={!value} onClick={()=>void navigator.clipboard.writeText(json(value)).then(()=>setCopyState('已複製'),()=>setCopyState('無法使用剪貼簿，請手動複製。'))}>{label}</GlassButton>)}</div>
   <GlassDialogFooter><GlassDialogClose>關閉</GlassDialogClose></GlassDialogFooter>
  </GlassDialogContent></GlassDialog>
 </>;
}
