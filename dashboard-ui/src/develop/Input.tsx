import { useEffect, useRef, useState } from 'react';
import { Folder01Icon, Shield01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { GlassButton } from '../components/liquid-glass';
import { c } from '../work/composerWords';
import { useFiles } from '../work/ComposerFiles';
import { ConfirmFull, FlatSelect } from './Access';
import { ChatBox, SendButton } from '../work/ChatBox';
import { usePicker, useShare } from '../work/SessionPicker';
import { sessionLinks } from '../work/quote';
import { ConfirmHome } from './Projects';
import { chip, primary } from '../work/Composer';
import type { Change, Session } from '../work/data';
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
  const share=useShare();
  async function act(action:string,id:number,position?:number) {
    if (busy) return;
    setBusy(true);
    try {
      const text=action==='queue_edit'?edit?.text.trim():undefined;
      const message=action==='queue_steer'?items.find(i=>i.id===id)?.text:text;
      if (message && sessionLinks(message).length && !await share.ask()) return;
      const result = await change({action,id,position,text});
      if (result && id===edit?.id) setEdit(undefined);
    } finally {
      setBusy(false);
    }
  }
  return <details open className="dev-pending">
    <summary>{d('指令佇列')} · {items.length}</summary>
    {share.dialog}
    {items.map((item,i) => <div key={item.id} className="wk-tools">
      {item.id===edit?.id ? <>
        <textarea aria-label={w('編輯')} disabled={busy} maxLength={4096} value={edit.text} onChange={e=>setEdit({...edit,text:e.target.value})}/>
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
  project?:Project; defaultAccess?:'project'|'full'; models?:Model[];
  onProject?:()=>void;
  status?:'ready'|'signed_out'|'unavailable'|'loading';
};
type Draft = {text:string; files?:File[]; model?:string; effort?:string};

function reasoning(model:Model, preferred?:string) {
  if (preferred && model.efforts.includes(preferred)) return preferred;
  return model.efforts.includes(model.defaultEffort) ? model.defaultEffort : model.efforts[0];
}

export function Input({local,session,change,open,turn,conversation,queue,project,defaultAccess,models,onProject,status='ready'}:Props) {
  const [selectedAccess,setAccess]=useState<'project'|'full'>();
  const [prompt,setPrompt]=useState<'home'|'full'>();
  const access=local?(selectedAccess??conversation?.access??defaultAccess??'project'):'project';
  const key='dev-draft:'+(conversation?.id??('new:'+(project?.id??'')));
  const [draft,set] = useState<Draft>(()=>session.get(key) as Draft ?? {text:''});
  const [busy,setBusy] = useState(false);
  const [confirm,ask] = useState(false);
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
  const picker=usePicker(draft,update,disabled,conversation?.id);
  const files=useFiles(draft.files,files=>update({files}),disabled||running,()=>send('develop'));
  const field=picker.box;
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
  const attached=!!draft.files?.length;
  const valid=running ? !!text&&!attached : !!(text||attached)&&!!(conversation||source);
  async function send(action:string,approved=false) {
    if (disabled || (action!=='steer' && action!=='stop' && cannotSend) ||
      (action!=='stop' && (menu || !valid || picker.composing.current))) return;
    if (action==='develop' && (!conversation && !source || running)) return;
    if (action==='develop' && access==='project' && homeApproval && !approved) {
      setPrompt('home');
      return;
    }
    setPrompt(undefined);
    setBusy(true);
    try {
      if (action!=='stop' && !await picker.confirm()) return;
      const attachments=action==='develop'?await files.upload():[];
      if (!mounted.current || !attachments) return;
      const input=action==='develop'
        ? {title:text||c('附件'),access,attachments,...(conversation ? {session_id:conversation.id}
          : {cwd:source?.root,model:model?.model,effort})}
        : action==='enqueue'?{session_id:conversation?.id,text}
        : {task_id:turn?.id,text:action==='stop'?undefined:text};
      const result=await change({action,...input});
      if (result && action!=='stop') {
        if (session.get(key)===draft) session.delete(key);
        if (mounted.current) {
          set({text:''});
          picker.dismiss();
          if (result.task_id && action==='develop') open(result.task_id);
        }
      }
    } finally {
      ask(false);
      setBusy(false);
    }
  }
  const action=running?'enqueue':'develop';
  const placeholder=turn ? d(running?'結束後執行':'續接提示') : w('工作內容');
  return <>
    {prompt==='full' && local && !running && <ConfirmFull cwd={source?.root??conversation?.cwd??''}
      cancel={()=>setPrompt(undefined)} submit={()=>{setAccess('full');setPrompt(undefined)}}/>}
    {prompt==='home' && homeApproval && <ConfirmHome busy={busy} cwd={source.root}
      cancel={()=>setPrompt(undefined)} submit={()=>send('develop',true)}/>}
    {!!queue?.length && <Queue change={change} items={queue} steer={running}/>}
    {turn?.status==='unknown' && <p role="status" className="wk-empty">{d('等待確認結果')}</p>}
    <ChatBox {...files.drop}
      header={!conversation &&
        <button type="button" className="dev-flat min-w-0 flex-1" title={source?.root} aria-haspopup="dialog"
          aria-label={d('選擇專案')+(source?' · '+source.name:'')} disabled={busy||!onProject} onClick={onProject}>
          <HugeiconsIcon icon={Folder01Icon} size={16} className="shrink-0" aria-hidden/>
          <span className="truncate">{source && source.id!=='home'?source.name:d('選擇專案')}</span>
          <span aria-hidden="true">⌄</span>
        </button>
      }
      tools={<>
        {!running && files.button}
        {picker.button}
        {!running ? <FlatSelect label={d('權限')} className={access==='full'?'dev-access dev-full':'dev-access'}
          icon={<HugeiconsIcon icon={Shield01Icon} size={16} className="shrink-0" aria-hidden/>}
          value={access} disabled={!local||disabled} onValueChange={value=>{
            if (local && value==='full' && access!=='full') setPrompt('full');
            if (value==='project') setAccess('project');
          }}
          options={[{value:'project',label:d('專案內可寫')},{value:'full',label:d('完整存取')}]}
          hint={access==='project'?d('僅能列出、讀取和編輯專案文字檔。'):d('AI 可執行命令、連網及修改專案外的檔案，執行前不會再詢問。')}/>
          : <small className="mr-auto">{(access==='full'||turn?.access==='full') && d('佇列中的下一輪使用專案權限。')}</small>}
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
            <GlassButton {...chip} disabled={menu||disabled||!valid} onClick={()=>send('steer')}>{d('立即引導')}</GlassButton>
          </>}
          <SendButton disabled={menu||cannotSend||!valid} onClick={()=>send(action)}
            label={running?d('排隊'):w(turn?'傳送':'啟動')}/>
        </>}
      </>}>
      {files.preview}
      {picker.preview}
      {menu&&<div role="listbox" aria-label={d('參照檔案')} className="grid max-h-32 overflow-y-auto">
        {!options.length&&<small>{query?d('沒有符合的檔案'):d('查找檔案')}</small>}
        {options.map((o,n)=><button key={o.label} type="button" role="option" aria-selected={selected===n}
          className="text-left rounded-xl px-3 py-2 truncate aria-selected:bg-blue-500/20"
          onMouseDown={e=>e.preventDefault()} onClick={()=>pick(o.value)}>{o.label}</button>)}
      </div>}
      <div className="wk-editor">
        {picker.mirror}
        <textarea {...picker.props} rows={1} disabled={disabled} maxLength={4096} aria-label={placeholder} placeholder={placeholder}
          onChange={e=>{
            dismiss(false);
            select(0);
            update({text:e.target.value});
            picker.suggest(e.currentTarget,'typing');
          }}
          onPaste={files.onPaste}
          onKeyDown={e=>{
            if(picker.handled(e)) return;
            if(menu){
              if(e.key==='Escape'){e.preventDefault();dismiss(true);return}
              if(options.length && ['ArrowUp','ArrowDown'].includes(e.key)){
                e.preventDefault();
                const n=(selected+(e.key==='ArrowUp'?-1:1)+options.length)%options.length;
                select(n);
                e.currentTarget.parentElement?.previousElementSibling?.children[n]?.scrollIntoView({block:'nearest'});
                return;
              }
              if((e.key==='Enter'||e.key==='Tab')&&options[selected]){
                e.preventDefault();pick(options[selected].value);return;
              }
            }
            if (e.key!=='Enter'||e.shiftKey||matchMedia('(pointer: coarse)').matches) return;
            e.preventDefault();
            if (!confirm && !e.repeat) void send(action);
          }}/>
      </div>
    </ChatBox>
  </>;
}
