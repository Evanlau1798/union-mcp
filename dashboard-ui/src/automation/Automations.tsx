import {useEffect,useRef,useState} from 'react';
import {GlassButton} from '../components/liquid-glass';
import {GlassDialog,GlassDialogContent,GlassDialogTitle,GlassDialogFooter,GlassDialogDescription} from '../components/liquid-glass/glass-dialog';
import {ApiError,request} from '../api';
import {chip,primary} from '../work/Composer';
import {DrawerButton} from '../work/Navigation';
import type {Session} from '../work/data';
import {Editor} from './Editor';
import {languageState} from '../i18n';
import {a,format,type Word} from './words';
import {base,post,errorText,useList,stateLabel,result,stepResult,type AgentPermission,type Rule,type Run,type Route,type useMeta} from './data';
import './automation.css';

const allPermissions:readonly AgentPermission[]=['pause','resume','run','cancel','update','delete'];
const permWord=(p:AgentPermission)=>('權限_'+p) as Word;

type Props={
 route:Route;open:(route:Route,mode?:import("../navigation").RouteMode)=>void;drawer:()=>void;message:(room:string,id:number)=>void;
 session:Session;names:Map<string,string>;rooms?:Map<string,{name:string}>;version:string;reload:()=>void;meta:ReturnType<typeof useMeta>;
 onUnauthorized:()=>void;
};
type Revision=Pick<Rule,'title'|'trigger'|'target'|'misfire'>&{limit?:number;expires?:number};
type Prompt={replacement?:{input:Revision;enable:boolean;next?:number};title:Word;detail:Word;rule?:Rule;run?:Run;password?:boolean;grant?:boolean;submit:(password?:string,permissions?:AgentPermission[])=>Promise<void>};
const group=(r:Rule)=>r.unseen?0:r.state==='active'?1:r.state==='draft'?2:r.state==='paused'?3:4;
const isNonCalendar=(t?:Rule['trigger'])=>t?.type==='event'||t?.type==='condition';
const isExternal=(r?:Rule)=>!!(r?.target||r?.steps?.length);

function cadence({trigger:t}:Pick<Rule,'trigger'>){
 if(t.type==='event'||t.type==='condition')return t.source;
 if(t.type==='interval')return [a('每隔'),t.minutes,a('分')].join(' ');
 const days=new Intl.DateTimeFormat(languageState().resolved,{weekday:'short',timeZone:'UTC'});
 const label=t.type==='once'?t.date:t.type==='daily'?a('每天'):a('每週')+' · '+t.days.map(day=>days.format(Date.UTC(2024,0,day))).join(' ');
 const time=t.type==='once'&&t.offset?t.time+' (UTC'+t.offset+')':t.time;
 return [label,time,t.zone].join(' · ');
}

function Consent({prompt,busy,error,close,recipient,stepTarget}:{
 prompt:Prompt;busy:boolean;error:string;close:()=>void;recipient:(r:Rule)=>string;stepTarget:(s:{actor?:string|null;room:string})=>string;
}){
 const {replacement,rule,run,password,grant,title,detail,submit}=prompt;
 const showRecovery = replacement && rule && replacement.input.misfire !== rule.misfire;
 const [selectedPerms,setSelectedPerms]=useState<AgentPermission[]>([]);
 const toggle=(p:AgentPermission)=>setSelectedPerms(prev=>prev.includes(p)?prev.filter(x=>x!==p):[...prev,p]);
 return <GlassDialog open onOpenChange={open=>{if(!open&&!busy)close()}}>
   <GlassDialogContent>
    <GlassDialogTitle>{a(title)}</GlassDialogTitle>
    <GlassDialogDescription>{a(detail)}</GlassDialogDescription>
    <form className="au-confirm" onSubmit={e=>{
      e.preventDefault();
      const field=e.currentTarget.elements.namedItem('password') as HTMLInputElement|null;
      if(!busy)void submit(field?.value,grant&&(selectedPerms.length||rule?.agent_grant)?selectedPerms:undefined);
      if(field)field.value='';
    }}>
     {rule&&<div className="au-confirm-rule">
      {replacement&&<h4>{a('原本')}</h4>}
      <strong>{recipient(rule)}</strong>
      {rule.agent_grant?.proposed&&<p>{a('代理提案')}</p>}
      <p>{rule.target?.text??(rule.private_target?a('私訊提醒'):rule.title)}</p>
      {rule.steps?.map(s=><p key={s.step_key}>{stepTarget(s)} · {s.text}</p>)}
      {replacement&&rule.next_at!=null&&<p>{a('下一次')} · {format(rule.next_at)}</p>}
      {run&&<p>{a('本次')} · {format(run.scheduled_at)}</p>}
      {run?rule.next_at!=null&&<p>{a('下一次')} · {format(rule.next_at)}</p>:<p>{cadence(rule)}</p>}
      {showRecovery&&<p>{a(rule.misfire==='latest'?'補最近一次':'略過')}</p>}
      {rule.quota!=null&&<p>{a('執行上限')} · {rule.quota}</p>}
      {rule.expires!=null&&<p>{a('到期')} · {format(rule.expires)}</p>}
      {replacement&&<div className="mt-3 border-t border-current/15 pt-3">
       <h4>{a('新內容')}</h4>
       <strong>{recipient({ ...rule,steps:undefined,target:replacement.input.target })}</strong>
       <p>{replacement.input.title}</p>
       {replacement.input.target&&replacement.input.target.text!==replacement.input.title&&<p>{replacement.input.target.text}</p>}
       <p>{cadence(replacement.input)}</p>
       {!replacement.enable?<p>{a('尚待啟用')}</p>:replacement.next!=null&&<p>{a('預計下次')} · {format(replacement.next)}</p>}
       {showRecovery&&<p>{a(replacement.input.misfire==='latest'?'補最近一次':'略過')}</p>}
       {replacement.input.limit!=null&&<p>{a('執行上限')} · {replacement.input.limit}</p>}
       {replacement.input.expires!=null&&<p>{a('到期')} · {format(replacement.input.expires)}</p>}
      </div>}
     </div>}
     {grant&&<fieldset className="au-perms"><legend>{a('代理權限')}</legend>
      {allPermissions.map(p=><label key={p}><input type="checkbox" checked={selectedPerms.includes(p)} onChange={()=>toggle(p)}/>{a(permWord(p))}</label>)}
     </fieldset>}
     {password&&<label>{a('密碼')}<input name="password" type="password" autoComplete="current-password" required maxLength={256}/></label>}
     {error&&<p role="alert">{error}</p>}
     <GlassDialogFooter>
      <GlassButton {...chip} type="button" disabled={busy} onClick={close}>{a('取消')}</GlassButton>
      <GlassButton {...primary} type="submit" disabled={busy}>{a(title==='刪除'?'刪除':'確認')}</GlassButton>
     </GlassDialogFooter>
    </form>
   </GlassDialogContent>
 </GlassDialog>;
}

export function Automations({route,open,drawer,message,session,names,rooms,version,reload,meta,onUnauthorized}:Props){
 const {id,edit,destination}=route;
 const {data}=meta;
 const list=useList<Rule>('rules','',version,onUnauthorized);
 const history=useList<Run>('runs',id&&!edit?'/'+id+'/runs':null,version,onUnauthorized);
 const [direct,setDirect]=useState<{id:string;rule?:Rule}>();
 const listed=list.items?.find(r=>r.id===id);
 useEffect(()=>{
   if(!id||listed)return;
   const ctrl=new AbortController();
   void request<Rule>(base+'/'+id,{signal:ctrl.signal}).then(rule=>{if(!ctrl.signal.aborted)setDirect({id,rule})})
     .catch(err=>{
       if(ctrl.signal.aborted)return;
       if(err instanceof ApiError&&err.status===401)onUnauthorized();
       setDirect({id});
     });
   return ()=>ctrl.abort();
 },[id,!!listed,version,onUnauthorized]);
 const fresh=id&&direct?.id===id?direct.rule:undefined;
 const selected=listed&&(!fresh||listed.version>=fresh.version)?listed
   :fresh?{...fresh,last:fresh.last??listed?.last,unseen:fresh.unseen??listed?.unseen}:undefined;
 const [onceState,setOnceState]=useState<{key:string;past:boolean}>();
 const onceKey=selected&&selected.state==='paused'&&selected.trigger.type==='once'?selected.id+':'+selected.version:null;
 useEffect(()=>{
   if(!onceKey||!selected)return;
   const ctrl=new AbortController();
   void post('/preview',{trigger:selected.trigger,count:1},ctrl.signal)
     .then(()=>{if(!ctrl.signal.aborted)setOnceState({key:onceKey,past:false})})
     .catch(err=>{
       if(ctrl.signal.aborted)return;
       if(err instanceof ApiError&&err.status===401)onUnauthorized();
       if(err instanceof ApiError&&err.code==='NO_FUTURE_OCCURRENCE')setOnceState({key:onceKey,past:true});
     });
   return ()=>ctrl.abort();
 },[onceKey,version,onUnauthorized]);
 const oncePast=onceKey!==null&&onceState?.key===onceKey&&onceState.past;
 const [prompt,ask]=useState<Prompt>();
 const [busy,working]=useState(false);
 const [error,fail]=useState('');
 const lock=useRef(false);
 const focused=useRef<HTMLButtonElement|null>(null);
 const current=useRef(route);
 current.current=route;
 useEffect(()=>{
   fail('');ask(undefined);
   if(!id&&!edit)focused.current?.focus({preventScroll:true});
 },[route]);
 const choices=data?.destinations.map(d=>({...d,label:names.get(d.actor)??a('不可用')}))??[];
 const retry=()=>{fail('');reload()};
 const display=(r?:Rule)=>r?.private_target?a('私訊提醒'):r?.title;
 const stepTarget=(s:{actor?:string|null;room:string})=>s.actor?names.get(s.actor)??a('不可用'):rooms?.get(s.room)?.name??a('不可用');
 const to=(r:Rule)=>r.private_target?a('本機限定'):r.steps?.length?r.steps.map(stepTarget).join(' → '):r.target?names.get(r.target.actor)??a('不可用'):a('提醒我');
 async function perform(fn:()=>Promise<void>){
   if(lock.current)return;
   lock.current=true;working(true);fail('');
   try{await fn()}catch(err){
     if(err instanceof ApiError&&err.status===401)onUnauthorized();
     if(current.current===route)fail(errorText(err));
   }finally{working(false);lock.current=false;reload()}
 }
 function operation(path:string,body:Record<string,unknown>,password?:string){
   const key='au-op:'+path+':'+String(body.action??'save');
   const prior=session.get(key) as {signature:string;id:string}|undefined;
   const signature=JSON.stringify(body);
   const id=prior?.signature===signature?prior.id:crypto.randomUUID();
   session.set(key,{signature,id});
   return post<Rule>(path,{...body,operation_id:id,password}).then(r=>{session.delete(key);return r});
 }
 function act(rule:Rule,action:string,run?:Run){
   const submit=(password?:string,permissions?:AgentPermission[])=>perform(async()=>{
     await operation('/'+rule.id+'/actions',{expected_version:rule.version,action,run_id:run?.id,...(permissions!==undefined&&{permissions})},password);
     if(current.current!==route)return;
     ask(undefined);
     if(action==='delete')open({},'back');
   });
   if(action==='enable'&&(rule.target||rule.steps?.length)&&!rule.approved)ask({title:'確認私訊',detail:'私訊提示',rule,password:true,grant:!isNonCalendar(rule.trigger)&&!rule.steps?.length,submit});
   else if(action==='delete')ask({title:'刪除',detail:'刪除說明',rule,submit});
   else if(action==='cancel')ask({title:'停止這一次',detail:'停止說明',rule,run,submit});
   else if(action==='run')ask({title:'現在執行一次',detail:'手動說明',rule,submit});
   else if(action==='pause')ask({title:'暫停提醒',detail:'暫停說明',rule,submit});
   else void submit();
 }
 function control(){
   if(!data)return;
   const submit=()=>perform(async()=>{
     await operation('/control',{expected_version:data.version,action:data.paused?'resume':'pause'});
     if(current.current===route)ask(undefined);
   });
   if(data.paused)void submit();else ask({title:'暫停提醒',detail:'暫停說明',submit});
 }
 function save(input:Revision,enable:boolean,clear:()=>void,next?:number){
   const submit=()=>perform(async()=>{
     ask(undefined);
     const saved=await operation(id?'/'+id:'',{...input,expected_version:selected?.version});
     clear();
     if(current.current!==route)return;
     setDirect({id:saved.id,rule:saved});
     if(enable&&!saved.target){
       try{
         const enabled=await operation('/'+saved.id+'/actions',{expected_version:saved.version,action:'enable'});
         if(current.current===route)setDirect({id:enabled.id,rule:enabled});
       }catch(err){
         if(current.current===route){open({id:saved.id},'replace');session.set('au-note:'+saved.id,errorText(err))}
         return;
       }
     }
     if(current.current!==route)return;
     if(enable&&saved.target)session.set('au-approve:'+saved.id,saved.version);
     open({id:saved.id},'replace');
   });
   if(selected&&(selected.state==='active'||selected.state==='paused')){
     const revokes=isExternal(selected)||!!selected.agent_grant?.approved;
     ask({title:enable?'取代提醒':'停用並儲存',detail:enable?(revokes?'取代說明':'本機取代'):(revokes?'停用說明':'本機停用'),
       replacement:{input,enable,next},rule:selected,submit});
   }else void submit();
 }
 useEffect(()=>{
   const approveKey='au-approve:'+selected?.id;
   if(!edit&&selected?.target&&selected.state==='draft'&&session.get(approveKey)===selected.version){
     session.delete(approveKey);
     act(selected,'enable');
   }
   const key='au-note:'+id;
   if(session.has(key)){fail(a('內容已儲存')+' '+session.get(key));session.delete(key)}
 },[id,edit,selected?.id,selected?.version]);
 const warning=<p role="alert">{error||a('操作失敗')} <button className="wk-link" onClick={retry}>{a('重新整理')}</button></p>;
 const sorted=[...list.items??[]].sort((a,b)=>group(a)-group(b));
 const title=edit?a(id?'編輯':'新增提醒'):selected&&a(stateLabel[selected.state]);
 const consumed=selected?.state==='ended'&&selected.trigger.type==='once';
 const runnable=!!selected&&(!selected.expires||selected.expires>Date.now())&&(selected.quota==null||selected.used<selected.quota);
 const runs=history.items??(selected?.last?[selected.last]:[]);
 const missedOnce=!!selected&&selected.state==='ended'&&selected.trigger.type==='once'
   &&runs.some(r=>r.version===selected.version&&r.occurrence_key==='once'&&r.state==='missed'&&r.reason==='missed')
   &&!runs.some(r=>r.occurrence_key==='recover:once');
 const disabled=busy||!data||meta.failed||list.failed;
 return <section className="wk-chat au" aria-label={a('自動化')} data-detail={!!id||!!edit}>
   <header className="wk-header">
    <DrawerButton open={drawer}/>
    <h2>{a('自動化')}{!!data?.attention&&<small> · {data.attention}</small>}</h2>
    {data?.local&&<GlassButton {...chip} disabled={disabled} onClick={control}>{a(data.paused?'恢復全部':'暫停全部')}</GlassButton>}
   </header>
   {data?.paused&&<p className="au-banner" role="status">{a('暫停中')} · {a('暫停說明')}</p>}
   {(meta.failed||list.failed||!prompt&&error&&!edit)&&warning}
   <div className="au-columns">
    <div className="au-list">
      <div className="au-bar"><GlassButton {...primary} disabled={disabled||!!edit&&!id} onClick={()=>open({edit:true})}>
        + {a('新增提醒')}</GlassButton></div>
      <div className="au-scroll">
      {!list.items&&!list.failed&&<p role="status">{a('載入中')}</p>}
      {list.items&&!sorted.length&&<div className="au-empty"><strong>{a('沒有提醒')}</strong><p>{a('這裡開始')}</p></div>}
      {sorted.map((r,i)=><div key={r.id}>
        {(!i||group(sorted[i-1])!==group(r))&&<h3>{a(r.unseen?'待處理':stateLabel[r.state])}</h3>}
        <button className="au-row" aria-current={r.id===id?'true':undefined}
          onClick={e=>{focused.current=e.currentTarget;open({id:r.id})}}>
          <strong>{display(r)}</strong>{!!r.unseen&&<b>{r.unseen}</b>}
          <span>{to(r)} · {r.next_at?a('下一次')+' '+format(r.next_at):a(stateLabel[r.state])}</span>
          {r.last?.run_title&&r.last.run_title!==r.title&&<span>{a('當時內容')} · {r.last.run_title}</span>}
          {r.last&&<span>{a('上次執行')} · {a(result(r.last))}</span>}
        </button>
      </div>)}
      {list.more&&<button className="wk-link" onClick={list.more}>{a('顯示更多')}</button>}
      </div>
    </div>
    <div className="au-detail">
      {(id||edit)&&<div className="au-bar">
        <button className="wk-link" onClick={()=>open(edit&&id?{id}:{},'back')}>‹ {a('返回')}</button>
        <h3>{title}</h3>
      </div>}
      {(!data||id&&!selected)?<p>{a(id&&direct?.id===id?'暫無資料':'載入中')}</p>:
       edit&&(consumed||selected?.private_target||isNonCalendar(selected?.trigger)||!!selected?.steps?.length)?<p>{a(consumed?'已結束':selected?.steps?.length?'多步規則不可編輯':selected?.trigger.type==='condition'?'條件規則不可編輯':selected?.trigger.type==='event'?'事件規則不可編輯':'本機限定')}</p>:edit?<Editor key={(id??destination??'new')+':'+selected?.version} rule={selected} meta={data} room={destination}
        session={session} choices={choices} save={save} cancel={()=>open({id},'back')} busy={disabled} error={error} onUnauthorized={onUnauthorized}/>:
       selected?<div className="au-scroll" key={selected.id}>
        <div className="au-copy">
         <p>{to(selected)}</p>
         <h3>{display(selected)}</h3>
         {selected.target&&selected.target.text!==selected.title&&<p>{selected.target.text}</p>}
         {selected.steps?.map(s=><p key={s.step_key}>{stepTarget(s)} · {s.text}</p>)}
         <p>{cadence(selected)}</p>
         {selected.condition_state?.status==='unavailable'&&<p role="alert">{a('條件不可用')}</p>}
         {selected.condition_state?.status==='insufficient_samples'&&<p role="status">{a('條件樣本不足')}</p>}
         {!isNonCalendar(selected.trigger)&&<p>{a(selected.misfire==='latest'?'補最近一次':'略過')}</p>}
         {selected.next_at!=null&&<p>{a('下一次')} · {format(selected.next_at)}</p>}
         <p>{a('已使用')} · {selected.used}{selected.quota!=null&&' / '+selected.quota}</p>
         {selected.expires!=null&&<p>{a('到期')} · {format(selected.expires)}</p>}
         {data.local&&selected.agent_grant&&<p>{a('代理權限')} · {selected.agent_grant.permissions.length
           ?selected.agent_grant.permissions.map(p=>a(permWord(p))).join(languageState().resolved==='en'?', ':'、'):a('無管理權限')}</p>}
         {data.local&&selected.agent_grant?.proposed&&selected.state==='draft'&&<p role="status">{a('代理提案')}</p>}
         {isExternal(selected)&&!data.external&&<p>{a(data.isolated?'不可外送':'不可用')}</p>}
         {!data.local&&(!selected.approved||isNonCalendar(selected.trigger))&&<p>{a('本機限定')}</p>}
         <div className="au-actions">
          {!consumed&&!selected.private_target&&!isNonCalendar(selected.trigger)&&!selected.steps?.length&&(!selected.target||data.external)&&<GlassButton {...chip} disabled={disabled} onClick={()=>open({id,edit:true})}>{a('編輯')}</GlassButton>}
          {selected.state==='active'?<GlassButton {...chip} disabled={disabled} onClick={()=>act(selected,'pause')}>{a('暫停')}</GlassButton>:
           selected.state!=='ended'&&!oncePast&&!selected.private_target&&(data.local||(!!selected.approved&&!isNonCalendar(selected.trigger)))&&<GlassButton {...primary} disabled={disabled||isExternal(selected)&&!data.external}
            onClick={()=>act(selected,'enable')}>{a(selected.state==='draft'?'啟用':'恢復')}</GlassButton>}
          {data.local&&!!selected.approved&&!data.paused&&runnable&&(selected.state==='active'||missedOnce||oncePast)&&
            <GlassButton {...chip} disabled={disabled||isExternal(selected)&&!data.external} onClick={()=>act(selected,'run')}>{a('現在執行一次')}</GlassButton>}
          {data.local&&<GlassButton {...chip} disabled={disabled} onClick={()=>act(selected,'delete')}>{a('刪除')}</GlassButton>}
         </div>
        </div>
        <h3>{a('執行紀錄')}</h3>
        {history.failed?warning:!history.items?<p>{a('載入中')}</p>:!history.items.length?<p>{a('沒有紀錄')}</p>:null}
        {history.items?.map(run=><div className="au-run" key={run.id}>
          <strong>{a(result(run))}</strong><time>{format(run.scheduled_at)}</time>
          {run.run_title?<p className="wrap-anywhere">{a('當時內容')} · {run.run_title}</p>:
           run.run_destination?<p>{a(run.run_destination==='steps'?'多步任務':'私訊提醒')}</p>:
           run.version!==selected.version&&<p>{a('舊版未保留')}</p>}
          {run.steps?.map(st=><p key={st.step_key}>{stepTarget(st)} · {a(stepResult(st))}{st.message_id&&<> <button className="wk-link" onClick={()=>message(st.room,st.reply_id??st.message_id!)}>{a(st.reply_id?'查看回覆':'查看訊息')}</button></>}</p>)}
          {!!run.skipped&&<p>{a('略過次數')} · {run.skipped}</p>}
          {!!run.retrieved_at&&<p>{a('取件時間')} · {format(run.retrieved_at)}</p>}
          {!!run.acknowledged_at&&<p>{a('已確認讀取')} · {format(run.acknowledged_at)}</p>}
          {run.state==='timed_out'&&run.transport==='accepted'&&!run.retrieved_at&&!run.acknowledged_at&&<p>{a('未取證')}</p>}
          {(run.state==='timed_out'||result(run)==='未查收')&&<p>{a('等候提示')}</p>}
          {!run.steps?.length&&run.room_id&&run.message_id&&<button className="wk-link" onClick={()=>message(run.room_id!,run.reply_id??run.message_id!)}>
           {a(run.reply_id?'查看回覆':'查看訊息')}</button>}
          {(run.state==='dispatched'||run.state==='queued')&&<button className="wk-link" disabled={disabled} onClick={()=>act(selected,'cancel',run)}>{a('停止這一次')}</button>}
          {!!run.unseen&&(data.local||(!selected.private_target&&!isNonCalendar(selected.trigger)))&&<button className="wk-link" disabled={disabled} onClick={()=>act(selected,'ack',run)}>{a('已處理')}</button>}
        </div>)}
        {history.more&&<button className="wk-link" onClick={history.more}>{a('顯示更多')}</button>}
       </div>:
        <div className="au-empty"><strong>{a('自動化簡介')}</strong><p>{a(sorted.length?'未選擇':'服務正常')}</p></div>}
    </div>
   </div>
   {prompt&&<Consent key={prompt.title+':'+(prompt.rule?.id??'')+':'+(prompt.rule?.version??'')} recipient={to} stepTarget={stepTarget} prompt={prompt} busy={busy} error={error} close={()=>{ask(undefined);fail('')}}/>}
 </section>;
}
