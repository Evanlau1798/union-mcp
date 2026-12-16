import { useEffect, useState } from 'react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { chip } from '../work/Composer';
import { useFeed, type Change, type Msg, type Session } from '../work/data';
import { Messages } from '../work/Messages';
import { TaskPanel } from '../work/TaskPanel';
import { w } from '../work/words';
import { active, type Model, type Project, type ErrorHandler, type Snapshot, type Turn, useResource } from './data';
import { Approvals, Input } from './Input';
import { Inspector, type Panel } from './Inspector';
import { d } from './labels';
import '../work/work.css';
import './develop.css';

export type Inspection = {task:string;tab:Panel;target?:number;opener?:HTMLElement};
type Props={
  version:string; session:Session; change:Change; error:ErrorHandler; reload:()=>void;
  data:Snapshot; failed:boolean; projects:Project[]; listed:boolean; back:()=>void;
  panel?:Inspection; inspect:(panel?:Inspection)=>void;
  taskId?:string; projectId?:string; open:(taskId?:string,project?:string)=>void; chat:(roomId:string)=>void;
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

export function Develop({version,session,change,error,reload,data,failed,projects,listed,back,panel,inspect,taskId,projectId,open,chat}:Props) {
  const task=data?.tasks.find(t=>t.id===taskId);
  const room=data?.rooms.find(r=>r.id===task?.room_id);
  const conversation=data?.sessions?.find(s=>s.id===task?.session_id);
  const feed=useFeed(task?JSON.stringify({room_id:task.room_id,task_id:task.id}):null,version,error,true);
  const [generation,bump]=useState(0);
  const models=useResource<{models:Model[];status:'ready'|'signed_out'|'unavailable'}>(
    !taskId || conversation ? '/api/work/models' : undefined,error,generation);
  const status=models ? models.data?.status??'unavailable' : 'loading';
  const notice=status==='ready'?null:<div role="status" className="dev-notice">
    {status==='loading'?w('載入中'):<>
      {d(status==='signed_out'?'登入提示':'連線提示')}
      <button className="wk-link" onClick={()=>bump(v=>v+1)}>{d('重試')}</button>
    </>}
  </div>;
  const project=projects.find(p=>task?p.root===task.cwd:p.id===projectId);
  const details=task && panel?.task===task.id?panel:undefined;
  function close() {
    inspect(undefined);
    const button=panel?.opener;
    if(button?.isConnected)requestAnimationFrame(()=>button.focus({preventScroll:true}));
  }
  function show(m?:Msg) {
    if(task)inspect({opener:document.activeElement as HTMLElement,task:task.id,tab:m?'tools':'agents',target:m?.id});
  }
  const names=new Map(data.agents.map(a=>[a.id,a.name]));
  names.set('user',w('我'));
  names.set('codex',d('這部電腦'));
  const history=conversation?data.tasks.filter(t=>t.session_id===conversation.id):[];
  const linked=conversation?conversation.public_room_id:task?.room_id;
  const latest=conversation?.task_id===taskId;
  const approvals=data.nativeApprovals?.filter(a=>a.task_id===taskId)??[];
  return <>
    <section className="wk-chat">
      <div className="wk-header">
        <button className="wk-link wk-back" onClick={back}>‹ {w('返回')}</button>
        <h2 title={conversation?.name??task?.title}>{conversation?.name??task?.title??d('新對話')}</h2>
        {linked && <button className="wk-link" onClick={()=>chat(linked)}>{d('工作群組')}</button>}
        {task && <GlassButton {...chip} aria-expanded={!!details} onClick={()=>details?close():show()}>{w(details?'收合':'詳情')}</GlassButton>}
      </div>
      {(failed||feed.failed||(!task&&taskId)) && <button className="wk-link" onClick={reload}>{w('重新載入')}</button>}
      {!taskId?<div className="wk-scroll dev-start">
        <h2>{d('開始新對話')}</h2>
        {notice}
        {projectId&&!project ? <p className="wk-empty">{w(listed?'沒有結果':'載入中')}</p> :
        <Input key={project?.id??'new'} status={status} onProject={id=>open(undefined,id)} session={session} change={change} open={open} projects={projects}
          rooms={data.rooms} project={project} models={models?.data?.models}/>}
      </div>:task&&room?<>
        <div className="dev-meta">
          <strong>{names.get(task.agent_id)??task.agent_id}</strong>
          {conversation?.model && <span>{conversation.model} {conversation.effort}</span>}
          <span data-state={task.status}>{w(task.stop_requested&&['queued','running','waiting'].includes(task.status)?'stop':task.status)}</span>
          <Clock task={task}/>
          {history.length>1&&<GlassSelect tempo="quick" label={d('這一輪')} className="dev-turn" hideLabel value={task.id}
            options={history.map((t,i)=>({value:t.id,label:'#'+(history.length-i)+' · '+t.title.slice(0,72)}))}
            onValueChange={id=>{if(id)open(id);}}/>}
        </div>
        <Approvals items={approvals} change={change}/>
        {conversation?<>
          <Messages key={task.id} feed={feed} names={names} agents={data.agents} change={change} onTools={show} canClear={active(task)}/>
          {!latest?<button className="wk-link" onClick={()=>open(conversation.task_id)}>↓ {d('回到最新一輪')}</button>
            :conversation.archived?<p className="wk-empty">{w('已封存')}</p>
            :<>{notice}<Input status={status} key={conversation.id} session={session} change={change} open={open} turn={task} project={project}
              conversation={conversation} queue={data.queue?.filter(q=>q.session_id===conversation.id)}/></>}
        </>:<TaskPanel key={task.id} selected={task.id} tasks={data.tasks.filter(t=>t.room_id===room.id)} room={room}
          names={names} agents={data.agents} feed={feed} toolFeed={feed} change={change} choose={id=>open(id||undefined)}
          close={()=>open()} expand={()=>show()} wide={false} switchTab={()=>show()} onTools={show}/>}
      </>:<p className="wk-empty">{w('沒有結果')}</p>}
    </section>
    {task&&details&&<Inspector key={task.id} value={details.tab} select={tab=>inspect({...details,tab})}
      close={close} feed={feed} data={data} names={names} change={change} open={open} task={task}
      project={project} error={error} target={details.target} session={session}/>}
  </>;
}
