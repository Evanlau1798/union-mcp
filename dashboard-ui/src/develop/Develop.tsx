import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useState } from 'react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { chip } from '../work/Composer';
import { botNames, useFeed, type Change, type Msg, type Session } from '../work/data';
import { Messages } from '../work/Messages';
import { DrawerButton } from '../work/Navigation';
import { TaskPanel } from '../work/TaskPanel';
import { w } from '../work/words';
import { useLocalModels } from './LocalModels';
import { active, type Project, type ErrorHandler, type Snapshot, type Turn } from './data';
import { Approvals, Input } from './Input';
import { Inspector, type Panel } from './Inspector';
import { d } from './labels';
import '../work/work.css';
import './develop.css';

export type Inspection = {task:string;tab:Panel;target?:number};
type Props={
  version:string; session:Session; change:Change; error:ErrorHandler; reload:()=>void;
  data:Snapshot; failed:boolean; projects:Project[]; listed:boolean; back:()=>void; local:boolean; manage?:()=>void;
  panel?:Inspection; inspect:(panel?:Inspection)=>void;
  defaultAccess:'project'|'full';
  taskId?:string; projectId?:string; open:(taskId?:string,project?:string)=>void; chat:(roomId:string)=>void;
};
function WorkFolder({path}:{path:string}) {
  const [expanded,setExpanded]=useState(false);
  return <button type="button" className="dev-cwd" title={d(expanded ? '收合路徑' : '顯示完整路徑')} aria-expanded={expanded}
    aria-label={d(expanded ? '收合路徑' : '顯示完整路徑')+' · '+path}
    onClick={()=>setExpanded(!expanded)}>
    <code dir={expanded?'ltr':'rtl'}><bdi dir="ltr">{path}</bdi></code>
    <HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden className="shrink-0"/>
  </button>;
}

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

export function Develop({version,session,change,error,reload,data,failed,projects,listed,back,local,manage,panel,inspect,taskId,projectId,open,chat,defaultAccess}:Props) {
  const task=data?.tasks.find(t=>t.id===taskId);
  const room=data?.rooms.find(r=>r.id===task?.room_id);
  const conversation=data?.sessions?.find(s=>s.id===task?.session_id);
  const feed=useFeed(task?JSON.stringify({room_id:task.room_id,task_id:task.id}):null,version,error,true);
  const {models,status,notice}=useLocalModels(!taskId || !!conversation,error);
  const project=projects.find(p=>task?p.root===task.cwd:p.id===projectId);
  const cwd=task?.cwd||project?.root;
  const details=task && panel?.task===task.id?panel:undefined;
  function close() {
    inspect(undefined);
  }
  function show(m?:Msg) {
    if(task)inspect({task:task.id,tab:m?'tools':'agents',target:m?.id});
  }
  const names=botNames(data.agents);
  names.set('user',w('我'));
  names.set('codex',w('本機 AI'));
  const history=conversation?data.tasks.filter(t=>t.session_id===conversation.id):[];
  const linked=conversation?conversation.public_room_id:room?.kind==='group'?room.id:undefined;
  const latest=conversation?.task_id===taskId;
  const approvals=data.nativeApprovals?.filter(a=>a.task_id===taskId)??[];
  return <>
    <section className="wk-chat">
      <div className="wk-header">
        <DrawerButton open={back}/>
        <h2 title={conversation?.name??task?.title}>{conversation?.name??task?.title??w('本機 AI')}</h2>
        {cwd && <WorkFolder key={cwd} path={cwd}/>}
        {linked && <button className="wk-link" onClick={()=>chat(linked)}>{d('工作群組')}</button>}
        {task && <GlassButton {...chip} aria-expanded={!!details} onClick={()=>details?close():show()}>{w(details?'收合':'詳情')}</GlassButton>}
      </div>
      {(failed||feed.failed||(!task&&taskId)) && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
      {!taskId?<div className="wk-scroll dev-start">
        <Input local={local} key={project?.id??'new'} status={status} onProject={manage} session={session} change={change} open={open}
          defaultAccess={defaultAccess} project={project} models={models}>
          {notice}
          {listed && !manage && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
        </Input>
      </div>:task&&room?<>
        <div className="dev-meta">
          {task.agent_id!=='codex' && <strong>{names.get(task.agent_id)??task.agent_id}</strong>}
          {task.access && <span>{d(task.access==='full'?'完整存取':'專案內可寫')}</span>}
          {(task.model || task.effort) && <span>{task.model} {task.effort}</span>}
          <span data-state={task.status}>{w(task.stop_requested&&['queued','running','waiting'].includes(task.status)?'stop':task.status)}</span>
          <Clock task={task}/>
          {history.length>1&&<GlassSelect tempo="quick" label={d('這一輪')} className="dev-turn" hideLabel value={task.id}
            options={history.map((t,i)=>({value:t.id,label:'#'+(history.length-i)+' · '+t.title.slice(0,72)}))}
            onValueChange={id=>{if(id)open(id);}}/>}
        </div>
        <Approvals items={approvals} change={change}/>
        {conversation?<>
          <Messages key={task.id} session={session} feed={feed} names={names} agents={data.agents} change={change} onTools={show} canClear={active(task)}/>
          {!latest?<button className="wk-link" onClick={()=>open(conversation.task_id)}>↓ {d('回到最新一輪')}</button>
            :conversation.archived?<p className="wk-empty">{w('已封存')}</p>
            :<>{notice}<Input local={local} status={status} key={conversation.id} session={session} change={change} open={open} turn={task} project={project}
              defaultAccess={defaultAccess} models={models} inspect={tab=>inspect({task:task.id,tab})} conversation={conversation} queue={data.queue?.filter(q=>q.session_id===conversation.id)}/></>}
        </>:<TaskPanel embedded error={error} session={session} key={task.id} selected={task.id} tasks={data.tasks.filter(t=>t.room_id===room.id)} room={room}
          names={names} agents={data.agents} feed={feed} toolFeed={feed} change={change} choose={id=>open(id||undefined)}
          close={()=>open()} expand={()=>show()} wide={false} switchTab={()=>show()} onTools={show}/>}
      </>:<p className="wk-empty">{w('沒有結果')}</p>}
    </section>
    {task&&details&&<Inspector key={task.id} value={details.tab} select={tab=>inspect({...details,tab})}
      close={close} feed={feed} data={data} names={names} change={change} open={open} task={task}
      project={project?.id==='home'?undefined:project} error={error} target={details.target} session={session}/>}
  </>;
}
