import { useEffect, useRef, useState } from 'react';
import { GlassTabs } from '../components/liquid-glass';
import type { Change, Feed, Session } from '../work/data';
import { Messages } from '../work/Messages';
import { toolKind } from '../work/ToolStack';
import { w } from '../work/words';
import { Agents } from './Agents';
import type { ErrorHandler, Project, Snapshot, Turn } from './data';
import { d } from './labels';
import { Diff } from './Projects';

export type Panel='agents'|'tools'|'plan'|'diff';
export function Inspector({value,select,close,feed,data,names,change,open,task,project,error,target,session}:{
  value:Panel;select:(value:Panel)=>void;close:()=>void;feed:Feed;data:Snapshot;
  names:Map<string,string>;change:Change;open:(id:string)=>void;task:Turn;project?:Project;
  error:ErrorHandler;target?:number;session:Session;
}) {
  const [width,resize]=useState(Number(session.get('dev-width'))||384);
  const panel=useRef<HTMLElement>(null);
  const drag=useRef(0);
  const messages=feed.data?.messages??[];
  const tools=messages.filter(m=>toolKind(m.kind));
  const plans=messages.filter(m=>m.kind==='plan' && m.sender_id!==data.me);
  const options:{value:Panel;label:string}[]=[{value:'agents',label:w('成員')}];
  if(project)options.unshift({value:'diff',label:d('變更')});
  if(tools.length)options.push({value:'tools',label:w('工具紀錄')});
  if(plans.length)options.push({value:'plan',label:w('plan')});
  const tab=options.some(o=>o.value===value)?value:'agents';
  function setWidth(n:number) {
    const next=Math.min(760,Math.max(320,n));
    session.set('dev-width',next);
    resize(next);
  }
  useEffect(()=>{ panel.current?.focus({preventScroll:true}); },[target]);
  return <aside className="wk-task dev-inspector" style={{width}} aria-label={w('詳情')} ref={panel} tabIndex={-1}>
    <div className="dev-handle" role="separator" aria-label={d('調整寬度')} tabIndex={0}
      aria-valuenow={width} aria-valuemin={320} aria-valuemax={760} aria-orientation="vertical"
      onPointerDown={e=>{drag.current=e.clientX+e.currentTarget.parentElement!.clientWidth;e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))setWidth(drag.current-e.clientX);}}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(width+(e.key==='ArrowLeft'?24:-24));}}}/>
    <div className="wk-header">
      <h2>{w('詳情')}</h2>
      <button className="wk-icon" onClick={close} aria-label={w('收合')}>×</button>
    </div>
    <div className="dev-tabs"><GlassTabs size="sm" aria-label={w('詳情')} value={tab}
      options={options} onValueChange={select}/></div>
    {tab==='agents'&&<Agents key={task.id} task={task} data={data} change={change} open={open}/>}
    {tab==='diff'&&project&&<Diff key={project.id} taskId={task.id} project={project} error={error}/>}
    {tab==='tools'&&<Messages key={target} records={tools} target={target} feed={feed} names={names}
      agents={data.agents} change={change}/>}
    {tab==='plan'&&<div className="wk-scroll dev-plan">{plans.map(m=><pre key={m.id}>{m.text}</pre>)}</div>}
  </aside>;
}
