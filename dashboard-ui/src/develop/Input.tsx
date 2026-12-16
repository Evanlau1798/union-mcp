import { useEffect, useRef, useState } from 'react';
import { Folder01Icon, PlusSignIcon, Shield01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { toast } from '../components/liquid-glass/glass-toast';
import { ConfirmFull, FlatSelect } from './Access';
import { ChatBox, SendButton } from '../work/ChatBox';
import { SessionPicker } from '../work/SessionPicker';
import { ConfirmHome } from './Projects';
import { chip, primary } from '../work/Composer';
import type { Change, Room, Session } from '../work/data';
import { w } from '../work/words';
import { active, type Approval, type Conversation, type Model, type Pending, type Project, type Turn } from './data';
import { request } from '../api';
import { d } from './labels';
import './input.css';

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
  local:boolean; session:Session; change:Change; open:(id?:string)=>void;
  turn?:Turn; conversation?:Conversation; queue?:Pending[];
  project?:Project; rooms?:Room[]; models?:Model[];
  onProject?:()=>void;
  status?:'ready'|'signed_out'|'unavailable'|'loading';
};
type Draft = {text:string; image?:string; room?:string; title?:string; model?:string; effort?:string};

function reasoning(model:Model, preferred?:string) {
  if (preferred && model.efforts.includes(preferred)) return preferred;
  return model.efforts.includes(model.defaultEffort) ? model.defaultEffort : model.efforts[0];
}

export function Input({local,session,change,open,turn,conversation,queue,project,rooms,models,onProject,status='ready'}:Props) {
  const [full,setFull]=useState(false);
  const [prompt,setPrompt]=useState(false);
  const access=local&&full?'full':'project';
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
  const disabled=busy || (!turn && !project) || !!turn?.stop_requested || turn?.status==='unknown' || (!!turn && !running && !turn.thread_id);
  const cannotSend=disabled || status!=='ready';
  const text=draft.text.trim();
  const model=models?.find(m=>m.model===draft.model)??models?.find(m=>m.isDefault)??models?.[0];
  const effort=model && reasoning(model,draft.effort);
  const source=project && !project.archived ? project : undefined;
  const homeApproval=source?.registered===false && !conversation;
  const [matches,setMatches]=useState<string[]>([]);
  const [selected,select]=useState(0);
  const [dismissed,dismiss]=useState(false);
  const field=useRef<HTMLTextAreaElement>(null);
  const query=source && source.id!=='home' && draft.text.startsWith('/file ')?draft.text.slice(6).trim():null;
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
      ...(source && source.id!=='home'?[{label:'/file · '+d('參照檔案'),value:'/file '}]:[])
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
  async function send(action:string,password?:string) {
    if (disabled || (action!=='steer' && action!=='stop' && cannotSend) ||
      (action!=='stop' && (menu || !valid || (running && draft.image)))) return;
    if (action==='develop' && !conversation && !source) return;
    if(action==='develop' && (access==='full'||homeApproval) && !password){setPrompt(true);return}
    setBusy(true);
    const input=action==='develop'
      ? conversation ? {session_id:conversation.id,title:text,image:draft.image}
        : {title:text,cwd:source?.root,model:model?.model,effort,room_id:draft.room||undefined,
          public_title:draft.room?draft.title?.trim():undefined,image:draft.image}
      : action==='enqueue'?{session_id:conversation?.id,text}
      : {task_id:turn?.id,text:action==='stop'?undefined:text};
    const result=await change(action==='develop'?{action,...input,access}:{action,...input},password);
    if(result){setFull(false);setPrompt(false)}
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
    {prompt && access==='full' && !running && <ConfirmFull busy={busy} cwd={source?.root??conversation?.cwd??''}
      cancel={()=>setPrompt(false)} submit={password=>send('develop',password)}/>}
    {prompt && access==='project' && homeApproval && <ConfirmHome busy={busy} cwd={source.root}
      cancel={()=>setPrompt(false)} submit={password=>send('develop',password)}/>}
    {!!queue?.length && <Queue change={change} items={queue} steer={running}/>}
    {turn?.status==='unknown' && <p role="status" className="wk-empty">{d('等待確認結果')}</p>}
    <ChatBox onDragOver={e=>e.preventDefault()}
      onDrop={e=>{e.preventDefault();attach(e.dataTransfer.files[0]);}}
      header={!conversation && <>
        <button type="button" className="dev-flat min-w-0 flex-1" title={source?.root} aria-haspopup="dialog"
          aria-label={d('選擇專案')+(source?' · '+source.name:'')} disabled={busy||!onProject} onClick={onProject}>
          <HugeiconsIcon icon={Folder01Icon} size={16} className="shrink-0" aria-hidden/>
          <span className="truncate">{source && source.id!=='home'?source.name:d('選擇專案')}</span>
          <span aria-hidden="true">⌄</span>
        </button>
        {(!!groups.length || draft.room) &&
          <GlassSelect className="max-w-[44%] flex-1" label={d('群組連結')} hideLabel tempo="quick"
            disabled={busy} value={draft.room||'-'} placeholder={d('群組連結')}
            options={[{value:'-',label:d('私人對話')},...groups.map(r=>({value:r.id,label:r.name}))]}
            onValueChange={room=>update({room:room==='-'?'':room??'',title:''})}/>}
      </>}
      tools={<>
        {!running && <>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden
            onChange={e=>{attach(e.target.files?.[0]);e.target.value='';}}/>
          <button className="wk-icon" disabled={disabled} aria-label={w('加入圖片')} onClick={()=>file.current?.click()}>
            <HugeiconsIcon icon={PlusSignIcon} size={18} aria-hidden/>
          </button>
          <SessionPicker disabled={disabled} remaining={4096-draft.text.length} exclude={conversation?.id}
            onInsert={text=>update({text:draft.text+text})}/>
        </>}
        {!running ? <FlatSelect label={d('權限')} className={access==='full'?'dev-access dev-full':'dev-access'}
          icon={<HugeiconsIcon icon={Shield01Icon} size={16} className="shrink-0" aria-hidden/>}
          value={access} disabled={!local||disabled} onValueChange={value=>setFull(value==='full')}
          options={[{value:'project',label:d('專案內可寫')},{value:'full',label:d('完整存取')}]}
          hint={access==='project'?d('僅能列出、讀取和編輯專案文字檔。'):d('AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。')}/>
          : <small className="mr-auto">{turn?.access==='full' && d('佇列中的下一輪使用專案權限。')}</small>}
        {!turn && model && models && <>
          <FlatSelect label={d('模型')} className="dev-model"
            disabled={busy} value={model.model}
            options={models.map(m=>({value:m.model,label:m.model}))}
            onValueChange={value=>{
              const next=models.find(m=>m.model===value);
              if(next)update({model:next.model,effort:reasoning(next,effort)});
            }}/>
          {effort && <FlatSelect label={d('思考程度')} className="dev-effort"
            disabled={busy} value={effort} options={model.efforts.map(v=>({value:v,label:v}))}
            onValueChange={value=>{if(value)update({effort:value});}}/>}
        </>}
        {running && confirm ? <>
          <GlassButton {...chip} disabled={busy} onClick={()=>ask(false)}>{w('取消')}</GlassButton>
          <GlassButton {...chip} className="chip danger" disabled={busy} onClick={()=>send('stop')}>{w('確認停止')}</GlassButton>
        </> : <>
          {running && <>
            <GlassButton {...chip} disabled={busy} onClick={()=>ask(true)}>{w('停止工作')}</GlassButton>
            <GlassButton {...chip} disabled={menu||disabled||!valid||!!draft.image} onClick={()=>send('steer')}>{d('立即引導')}</GlassButton>
          </>}
          <SendButton disabled={menu||cannotSend||!valid||(running&&!!draft.image)} onClick={()=>send(action)}
            label={running?d('排隊'):w(turn?'傳送':'啟動')}/>
        </>}
      </>}>
      {!conversation && draft.room && <label className="wk-form">
        {d('公開任務標題')}<input required maxLength={100} value={draft.title??''}
          disabled={busy} onChange={e=>update({title:e.target.value})}/>
      </label>}
      {draft.image && <button className="wk-preview" disabled={busy} onClick={()=>update({image:undefined})}>
        <img width={48} alt={w('圖片')} src={draft.image}/>{w('移除圖片')} ×
      </button>}
      {menu&&<div role="listbox" aria-label={d('參照檔案')} className="grid max-h-32 overflow-y-auto">
        {!options.length&&<small>{query?d('沒有符合的檔案'):d('查找檔案')}</small>}
        {options.map((o,n)=><button key={o.label} type="button" role="option" aria-selected={selected===n}
          className="text-left rounded-xl px-3 py-2 truncate aria-selected:bg-blue-500/20"
          onMouseDown={e=>e.preventDefault()} onClick={()=>pick(o.value)}>{o.label}</button>)}
      </div>}
      <textarea ref={field} rows={2} disabled={busy||disabled} maxLength={4096} aria-label={placeholder} placeholder={placeholder}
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
    </ChatBox>
  </>;
}
