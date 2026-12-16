import {useState} from 'react';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogFooter,GlassDialogClose} from '../components/liquid-glass/glass-dialog';
import {GlassSelect} from '../components/liquid-glass';
import type {Snapshot} from '../develop/data';
import {roomName,useFeed} from './data';
import {w} from './words';
import {quote} from './quote';

type Props={disabled:boolean;remaining:number;exclude?:string;onInsert:(text:string)=>void};
const failed=()=>{}; // useFeed exposes failures for the dialog's retry button.

function Library({exclude,onInsert,remaining,disabled,close}:Props & {close:()=>void}){
  const [room,pick]=useState('');
  const [version,retry]=useState(0);
  const catalog=useFeed('',String(version),failed,true);
  const data=catalog.data as Snapshot|undefined;
  const names=new Map(data?.agents.map(a=>[a.id,a.name]));
  names.set('user',w('我')); names.set('codex',w('本機 AI'));
  const entries=[
    ...(data?.sessions??[]).filter(s=>s.id!==exclude).map(s=>({value:s.room_id,label:s.name})),
    ...(data?.rooms??[]).filter(r=>r.kind!=='development'&&r.id!==exclude)
      .map(r=>({value:r.id,label:(r.kind==='dm'?'@':'#')+' '+roomName(r,names)}))
  ];
  const selected=entries.find(r=>r.value===room)??entries[0];
  const page=useFeed(selected?JSON.stringify({room_id:selected.value}):null,String(version),failed,true);
  const [id,select]=useState<number>();
  const messages=(page.data?.messages??[]).filter(m=>m.state!=='cancelled'&&m.text&&['plan','result','message','commentary','steer'].includes(m.kind));
  const chosen=messages.find(m=>m.id===id);
  const by=(sender:string)=>names.get(sender)??sender;
  const content=chosen&&selected?quote(selected.label,by(chosen.sender_id),chosen.text):'';
  return <GlassDialogContent>
    <GlassDialogTitle>{w('引用對話')}</GlassDialogTitle>
    {selected&&<GlassSelect hideLabel label={w('工作階段')} tempo="quick" options={entries} value={selected.value}
      onValueChange={v=>{if(v){pick(v);select(undefined)}}}/>}
    {catalog.failed||page.failed?<button className="wk-link" onClick={()=>retry(n=>n+1)}>{w('重新載入')}</button>
      :!data||selected&&!page.data?<p role="status">{w('載入中')}</p>:
      <div key={selected?.value} className="max-h-[44dvh] overflow-auto grid gap-2 text-sm">
        {!messages.length&&<p>{w('尚無訊息')}</p>}
        {messages.reverse().map(m=><button key={m.id} className="text-left rounded-xl p-3 bg-black/5 dark:bg-white/5 aria-pressed:bg-blue-500/20"
          aria-pressed={m.id===id} onClick={()=>select(m.id===id?undefined:m.id)}>
          <strong>{by(m.sender_id)}</strong>
          <span className="block whitespace-pre-wrap wrap-anywhere">{m.text}</span>
        </button>)}
        {page.more&&<button className="wk-link" disabled={page.paging} onClick={page.earlier}>{w('更早的訊息')}</button>}
      </div>}
    {content.length>remaining&&<small role="alert">{w('超過訊息長度')}</small>}
    <GlassDialogFooter>
      <GlassDialogClose>{w('取消')}</GlassDialogClose>
      <GlassDialogClose type="submit" variant="solid" disabled={disabled||!content||content.length>remaining}
        onClick={()=>{onInsert(content);close()}}>{w('加入草稿')}</GlassDialogClose>
    </GlassDialogFooter>
  </GlassDialogContent>;
}

export function SessionPicker(props:Props){
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className="wk-icon shrink-0" disabled={props.disabled} title={w('引用對話')}
      aria-label={w('引用對話')} onClick={()=>setOpen(true)}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
        <path d="M21 12a9 9 0 0 1-12.3 8.4L3 22l1.5-5A9 9 0 1 1 21 12Z"/><path d="M8 9h3l-2 5H7zm6 0h3l-2 5h-2z" fill="currentColor"/>
      </svg>
    </button>
    {open&&<GlassDialog open onOpenChange={setOpen}><Library {...props} close={()=>setOpen(false)}/></GlassDialog>}
  </>;
}
