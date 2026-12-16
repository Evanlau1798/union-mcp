import { useEffect, useRef, useState } from 'react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { toast } from '../components/liquid-glass/glass-toast';
import { chip, primary } from '../work/Composer';
import type { Change, Room, Session } from '../work/data';
import { w } from '../work/words';
import { active, type Approval, type Conversation, type Model, type Pending, type Project, type Turn } from './data';
import { request } from '../api';
import { d } from './labels';

export function Approvals({items,change}:{items:Approval[];change:Change}) {
  const [busy,setBusy] = useState(false);
  async function decide(id:string,allow:boolean) {
    setBusy(true);
    await change({action:'native_approve',id,allow});
    setBusy(false);
  }
  return items.length ? <div className="dev-pending">
    {items.map(item => <section key={item.id}>
      <strong>{w('等待核准')}</strong>
      <p role="alert">{d('此命令可能在沙盒外執行')}</p>
      <pre dir="ltr">{item.summary}</pre>
      <div className="wk-tools">
        <GlassButton {...chip} disabled={busy} onClick={() => decide(item.id,false)}>{d('拒絕')}</GlassButton>
        <GlassButton {...primary} disabled={busy} onClick={() => decide(item.id,true)}>{d('允許')}</GlassButton>
      </div>
    </section>)}
  </div> : null;
}

function Queue({items,change,steer}:{items:Pending[];change:Change;steer:boolean}) {
  const [edit,setEdit] = useState<Pending>();
  const [busy,setBusy] = useState(false);
  async function act(action:string,id:number,position?:number) {
    if (busy) return;
    setBusy(true);
    const result = await change({action,id,position,text:action==='queue_edit'?edit?.text.trim():undefined});
    if (result && id===edit?.id) setEdit(undefined);
    setBusy(false);
  }
  return <details open className="dev-pending">
    <summary>{d('指令佇列')} · {items.length}</summary>
    {items.map((item,i) => <div key={item.id} className="wk-tools">
      {item.id===edit?.id ? <>
        <textarea aria-label={w('編輯')} maxLength={4096} value={edit.text} onChange={e=>setEdit({...edit,text:e.target.value})}/>
        <button disabled={busy} onClick={()=>setEdit(undefined)}>{w('取消')}</button>
        <button disabled={busy||!edit.text.trim()} onClick={()=>act('queue_edit',item.id)}>{w('儲存')}</button>
      </> : <>
        <button className="dev-preview" title={item.text} disabled={busy} onClick={()=>setEdit(item)}>{item.text}</button>
        {items.length>1 && <>
          <button disabled={busy||!i} aria-label={d('上移')} onClick={()=>act('queue_move',item.id,i-1)}>↑</button>
          <button disabled={busy||i===items.length-1} aria-label={d('下移')} onClick={()=>act('queue_move',item.id,i+1)}>↓</button>
        </>}
        {steer && <button disabled={busy} onClick={()=>act('queue_steer',item.id)}>{d('立即引導')}</button>}
        <button disabled={busy} onClick={()=>setEdit(item)}>{w('編輯')}</button>
        <button disabled={busy} aria-label={w('取消')} onClick={()=>act('queue_cancel',item.id)}>×</button>
      </>}
    </div>)}
  </details>;
}

type Props = {
  session:Session; change:Change; open:(id?:string)=>void;
  turn?:Turn; conversation?:Conversation; queue?:Pending[];
  project?:Project; projects?:Project[]; rooms?:Room[]; models?:Model[];
};
type Draft = {text:string; image?:string; cwd?:string; room?:string; title?:string; model?:string; effort?:string};
export function Input({session,change,open,turn,conversation,queue,project,projects,rooms,models}:Props) {
  const key='dev-draft:'+(conversation?.id??('new:'+(project?.id??'')));
  const [draft,set] = useState<Draft>(()=>session.get(key) as Draft ?? {text:''});
  const [busy,setBusy] = useState(false);
  const [confirm,ask] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{ mounted.current=false; }; },[]);
  function update(fields:Partial<Draft>) {
    const next={...draft,...fields};
    set(next);
    session.set(key,next);
  }
  const running=!!turn && active(turn);
  const disabled=busy || !!turn?.stop_requested || turn?.status==='unknown' || (!!turn && !running && !turn.thread_id);
  const text=draft.text.trim();
  const cwd=draft.cwd??project?.root??'';
  const model=models?.find(m=>m.model===draft.model)??models?.find(m=>m.isDefault)??models?.[0];
  const effort=model?.efforts.includes(draft.effort??'')?draft.effort:model?.defaultEffort;
  const source=project??projects?.find(p=>p.root===cwd);
  const [matches,setMatches]=useState<string[]>([]);
  const [selected,select]=useState(0);
  const [dismissed,dismiss]=useState(false);
  const field=useRef<HTMLTextAreaElement>(null);
  const query=source&&text.startsWith('/file ')?text.slice(6):source&&draft.text==='/file '?'':null;
  useEffect(()=>{
    select(0);
    setMatches([]);
    if(query===null||!source||dismissed)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void request<{files:string[]}>('/api/work/projects/'+source.id+'/files?q='+encodeURIComponent(query),
        {signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setMatches(data.files)}).catch(()=>{});
    },250);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[source?.id,query,dismissed]);
  const options=query!==null?matches.map(name=>({label:name,value:'`'+name+'` '})):
    /^\/[a-z]*$/i.test(draft.text)?[
      {label:'/plan · '+d('擬定計畫'),value:d('擬定計畫')+' '},
      {label:'/review · '+d('檢查變更'),value:d('檢查變更')+' '},
      ...(source?[{label:'/file · '+d('參照檔案'),value:'/file '}]:[])
    ].filter(o=>o.label.startsWith(text)):[];
  const menu=!dismissed && (options.length>0||query!==null);
  function pick(value:string) {
    update({text:value});
    field.current?.focus();
    select(0);
  }
  const groups=rooms?.filter(r=>r.kind==='group'&&!r.archived)??[];
  const valid=!!text && (!!conversation || (!!source && (!draft.room ||
    (groups.some(g=>g.id===draft.room) && !!draft.title?.trim()))));
  async function send(action:string) {
    if (disabled || (menu && action!=='stop') || (action!=='stop' && !valid)) return;
    setBusy(true);
    const input=action==='develop'
      ? conversation ? {session_id:conversation.id,title:text,image:draft.image}
        : {title:text,cwd:cwd.trim(),model:model?.model,effort,room_id:draft.room||undefined,
          public_title:draft.room?draft.title?.trim():undefined,image:draft.image}
      : action==='enqueue'?{session_id:conversation?.id,text}
      : {task_id:turn?.id,text:action==='stop'?undefined:text};
    const result=await change({action,...input});
    if (result && action!=='stop') {
      if (session.get(key)===draft) session.delete(key);
      if (mounted.current) {
        set({text:''});
        if (result.task_id && action==='develop') open(result.task_id);
      }
    }
    ask(false);
    setBusy(false);
  }
  function attach(image?:File) {
    if (!image || running || disabled) return;
    if (!['image/png','image/jpeg','image/webp'].includes(image.type) || image.size>2*1024*1024) {
      toast.error(w('圖片限制')); return;
    }
    const reader=new FileReader();
    setBusy(true);
    reader.onload=()=>{ if(mounted.current) update({image:String(reader.result)}); };
    reader.onerror=()=>toast.error(w('圖片限制'));
    reader.onloadend=()=>setBusy(false);
    reader.readAsDataURL(image);
  }
  const action=running?'enqueue':'develop';
  const placeholder=turn ? d(running?'結束後執行':'續接提示') : w('工作內容');
  return <>
    {!!queue?.length && <Queue change={change} items={queue} steer={running}/>}
    {turn?.status==='unknown' && <p role="status" className="wk-empty">{d('等待確認結果')}</p>}
    {!conversation && <div className="dev-setup wk-form">
      {!!projects?.length && <GlassSelect label={d('專案')} placeholder={d('專案')} value={cwd||undefined}
        options={projects.map(p=>({value:p.root,label:p.name}))} disabled={busy}
        onValueChange={next=>update({cwd:next??''})}/>}
      {source?<label>{w('工作目錄')}<code className="block break-all">{source.root}</code></label>:
        <p role="status">{d('請先選擇或登記專案')}</p>}
      {!!groups.length && <GlassSelect label={d('群組連結')} disabled={busy} value={draft.room||'-'}
        options={[{value:'-',label:d('私人對話')},...groups.map(r=>({value:r.id,label:r.name}))]}
        onValueChange={room=>update({room:room==='-'?'':room??'',title:''})}/>}
      {draft.room && <label>{d('公開任務標題')}<input required maxLength={100} value={draft.title??''}
        disabled={busy} onChange={e=>update({title:e.target.value})}/></label>}
    </div>}
    <div className="wk-compose glass-tools" onDragOver={e=>e.preventDefault()}
      onDrop={e=>{e.preventDefault();attach(e.dataTransfer.files[0]);}}>
      {draft.image && <button className="wk-preview" disabled={busy} onClick={()=>update({image:undefined})}>
        <img width={48} alt={w('圖片')} src={draft.image}/>{w('移除圖片')} ×
      </button>}
      {menu&&<div role="listbox" aria-label={d('參照檔案')} className="grid max-h-32 overflow-y-auto">
        {!options.length&&<small>{query?d('沒有符合的檔案'):d('查找檔案')}</small>}
        {options.map((o,n)=><button key={o.label} type="button" role="option" aria-selected={selected===n}
          className="text-left rounded-xl px-3 py-2 truncate aria-selected:bg-blue-500/20"
          onMouseDown={e=>e.preventDefault()} onClick={()=>pick(o.value)}>{o.label}</button>)}
      </div>}
      <textarea ref={field} rows={3} disabled={busy||disabled} maxLength={4096} aria-label={placeholder} placeholder={placeholder}
        value={draft.text} onChange={e=>{dismiss(false);select(0);update({text:e.target.value})}}
        onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();attach(e.clipboardData.files[0]);}}}
        onKeyDown={e=>{
          if(menu&&!e.nativeEvent.isComposing&&e.keyCode!==229){
            if(e.key==='Escape'){e.preventDefault();dismiss(true);return}
            if(options.length && ['ArrowUp','ArrowDown'].includes(e.key)){
              e.preventDefault();
              const n=(selected+(e.key==='ArrowUp'?-1:1)+options.length)%options.length;
              select(n);
              e.currentTarget.previousElementSibling?.children[n]?.scrollIntoView({block:'nearest'});
              return;
            }
            if((e.key==='Enter'||e.key==='Tab')&&options[selected]){
              e.preventDefault();pick(options[selected].value);return;
            }
          }
          if (e.key!=='Enter'||e.shiftKey||e.nativeEvent.isComposing||e.keyCode===229) return;
          e.preventDefault();
          if (!confirm && !e.repeat && !(running && draft.image)) void send(action);
        }}/>
      <div className="wk-tools justify-end">
        {!running && <>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden
            onChange={e=>{attach(e.target.files?.[0]);e.target.value='';}}/>
          <button className="wk-icon" disabled={disabled} aria-label={w('加入圖片')} onClick={()=>file.current?.click()}>＋</button>
        </>}
        {!turn && model && models && <>
          <GlassSelect label={d('模型')} hideLabel value={model.model} disabled={busy}
            options={models.map(m=>({value:m.model,label:m.model}))} onValueChange={m=>update({model:m??undefined,effort:undefined})}/>
          {!!model.efforts.length && <GlassSelect label={d('思考程度')} hideLabel value={effort} disabled={busy}
            options={model.efforts.map(value=>({value,label:value}))} onValueChange={v=>update({effort:v??undefined})}/>}
        </>}
        <span className="grow"/>
        {running && confirm ? <>
          <GlassButton {...chip} disabled={busy} onClick={()=>ask(false)}>{w('取消')}</GlassButton>
          <GlassButton {...chip} className="chip danger" disabled={busy} onClick={()=>send('stop')}>{w('確認停止')}</GlassButton>
        </> : <>
          {running && <>
            <GlassButton {...chip} disabled={busy} onClick={()=>ask(true)}>{w('停止工作')}</GlassButton>
            <GlassButton {...chip} disabled={menu||disabled||!valid||!!draft.image} onClick={()=>send('steer')}>{d('立即引導')}</GlassButton>
          </>}
          <GlassButton {...primary} disabled={menu||disabled||!valid||(running&&!!draft.image)} onClick={()=>send(action)}>
            {running?d('排隊'):w(turn?'傳送':'啟動')}
          </GlassButton>
        </>}
      </div>
    </div>
  </>;
}
