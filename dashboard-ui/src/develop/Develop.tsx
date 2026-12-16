import { useEffect, useRef, useState } from 'react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { useLanguage } from '../i18n';
import { chip } from '../work/Composer';
import { useFeed, useWork, type Msg, type Session } from '../work/data';
import { Messages } from '../work/Messages';
import { TaskPanel } from '../work/TaskPanel';
import { w } from '../work/words';
import { active, type Model, type Project, type Projects, type Snapshot, type Turn, useResource } from './data';
import { Approvals, Input } from './Input';
import { Inspector, type Panel } from './Inspector';
import { d } from './labels';
import { ProjectManager } from './Projects';
import { Sidebar } from './Sidebar';
import '../work/work.css';
import './develop.css';

type Props={
  revision:number|null; session:Session; onUnauthorized:()=>void;
  taskId?:string; projectId?:string; open:(taskId?:string)=>void; chat:(roomId:string)=>void;
};
function Clock({task}:{task:Turn}) {
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    if(task.ended||!task.started||!active(task))return;
    const timer=setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[task.ended,task.started,task.status,task.stop_requested]);
  if(!task.started||(!task.ended&&!active(task)))return null;
  const seconds=Math.max(0,Math.floor(((task.ended||now)-task.started)/1000));
  return <time>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</time>;
}

export function Develop({revision,session,onUnauthorized,taskId,projectId,open,chat}:Props) {
  useLanguage();
  const {change,refresh,reload,error}=useWork(session,onUnauthorized);
  const version=revision+'/'+refresh;
  const inbox=useFeed('{}',version,error,true);
  const data=inbox.data as Snapshot|undefined;
  const task=data?.tasks.find(t=>t.id===taskId);
  const room=data?.rooms.find(r=>r.id===task?.room_id);
  const conversation=data?.sessions?.find(s=>s.id===task?.session_id);
  const feed=useFeed(task?JSON.stringify({room_id:task.room_id,task_id:task.id}):null,version,error,true);
  const [panel,inspect]=useState<{task:string;tab:Panel;target?:number}>();
  const [mobile,setMobile]=useState(!!taskId||!!projectId);
  const [creating,setCreating]=useState<string>();
  const [manage,showProjects]=useState(false);
  const [generation,bump]=useState(0);
  const opener=useRef<HTMLElement|null>(null);
  const listing=useResource<Projects>('/api/work/projects',error,generation);
  const models=useResource<{models:Model[]}>(!taskId?'/api/work/models':undefined,error);
  const projects=listing?.data?.projects.filter(p=>!p.archived)??[];
  const project=projects.find(p=>task?p.root===task.cwd:p.id===(creating??projectId));
  const details=task && panel?.task===task.id?panel:undefined;
  useEffect(()=>{inspect(undefined);setMobile(!!taskId||!!projectId||creating!==undefined);},[taskId,projectId]);
  useEffect(()=>{if(projectId)setCreating(undefined);},[projectId]);
  function start(p?:Project) {
    setCreating(p?.id??'');
    setMobile(true);
    if(taskId||projectId)open();
  }
  function close() {
    inspect(undefined);
    const button=opener.current;
    if(button?.isConnected)requestAnimationFrame(()=>button.focus({preventScroll:true}));
  }
  function show(m?:Msg) {
    opener.current=document.activeElement as HTMLElement;
    if(task)inspect({task:task.id,tab:m?'tools':'agents',target:m?.id});
  }
  if(!data)return <div role="status" className="wk-empty">
    {inbox.failed?<button className="wk-link" onClick={reload}>{w('重新載入')}</button>:w('載入中')}
  </div>;
  const names=new Map(data.agents.map(a=>[a.id,a.name]));
  names.set('user',w('我'));
  const history=conversation?data.tasks.filter(t=>t.session_id===conversation.id):[];
  const linked=conversation?conversation.public_room_id:task?.room_id;
  const latest=conversation?.task_id===taskId;
  const approvals=data.nativeApprovals?.filter(a=>a.task_id===taskId)??[];
  return <div data-current="" data-page="work" className="wk dev"
    data-panel={details?'task':mobile?'chat':'inbox'} onKeyDown={e=>{
      if(details && e.key==='Escape'&&!e.defaultPrevented&&!e.nativeEvent.isComposing&&
        !document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"]')) {
        e.preventDefault();
        close();
      }
    }}>
    <Sidebar data={data} projects={projects} choose={id=>{setMobile(true);if(id!==taskId)open(id);}}
      current={conversation?.id??taskId} start={start} change={change}
      manage={listing?.data?.local?()=>showProjects(true):undefined}/>
    {manage && listing?.data?.local && <ProjectManager projects={listing.data.projects} close={()=>showProjects(false)}
      error={error} saved={()=>bump(v=>v+1)}/>}
    <section className="wk-chat">
      <div className="wk-header">
        <button className="wk-link wk-back" onClick={()=>setMobile(false)}>‹ {w('返回')}</button>
        <h2 title={conversation?.name??task?.title}>{conversation?.name??task?.title??d('新對話')}</h2>
        {linked && <button className="wk-link" onClick={()=>chat(linked)}>{d('工作群組')}</button>}
        {task && <GlassButton {...chip} aria-expanded={!!details} onClick={()=>details?close():show()}>{w(details?'收合':'詳情')}</GlassButton>}
      </div>
      {(inbox.failed||feed.failed||(!task&&taskId)) && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
      {!taskId?<div className="wk-scroll dev-start">
        <h2>Codex</h2>
        <Input key={project?.id??'new'} session={session} change={change} open={open} projects={projects}
          rooms={data.rooms} project={project} models={models?.data?.models}/>
      </div>:task&&room?<>
        <div className="dev-meta">
          <strong>{names.get(task.agent_id)??task.agent_id}</strong>
          {conversation?.model && <span>{conversation.model} {conversation.effort}</span>}
          <span data-state={task.status}>{w(task.stop_requested&&['queued','running','waiting'].includes(task.status)?'stop':task.status)}</span>
          <Clock task={task}/>
          {history.length>1&&<GlassSelect label={d('這一輪')} className="dev-turn" hideLabel value={task.id}
            options={history.map((t,i)=>({value:t.id,label:'#'+(history.length-i)+' · '+t.title.slice(0,72)}))}
            onValueChange={id=>{if(id)open(id);}}/>}
        </div>
        <Approvals items={approvals} change={change}/>
        {conversation?<>
          <Messages key={task.id} feed={feed} names={names} agents={data.agents} change={change} onTools={show} canClear={active(task)}/>
          {!latest?<button className="wk-link" onClick={()=>open(conversation.task_id)}>↓ {d('回到最新一輪')}</button>
            :conversation.archived?<p className="wk-empty">{w('已封存')}</p>
            :<Input key={conversation.id} session={session} change={change} open={open} turn={task} project={project}
              conversation={conversation} queue={data.queue?.filter(q=>q.session_id===conversation.id)}/>}
        </>:<TaskPanel key={task.id} selected={task.id} tasks={data.tasks.filter(t=>t.room_id===room.id)} room={room}
          names={names} agents={data.agents} feed={feed} toolFeed={feed} change={change} choose={id=>open(id||undefined)}
          close={()=>open()} expand={()=>show()} wide={false} switchTab={()=>show()} onTools={show}/>}
      </>:<p className="wk-empty">{w('沒有結果')}</p>}
    </section>
    {task&&details&&<Inspector key={task.id} value={details.tab} select={tab=>inspect({...details,tab})}
      close={close} feed={feed} data={data} names={names} change={change} open={open} task={task}
      project={project} error={error} target={details.target} session={session}/>}
  </div>;
}
