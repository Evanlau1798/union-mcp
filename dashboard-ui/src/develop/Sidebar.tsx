import { useState } from 'react';
import type { Change } from '../work/data';
import { w } from '../work/words';
import { active, type Conversation, type Project, type Snapshot } from './data';
import { d } from './labels';

export function Sidebar({data,projects,current,choose,start,query,archived,change}:{
  data:Snapshot;projects:Project[];current?:string;choose:(id:string)=>void;
  start:(project?:Project)=>void;query:string;archived:boolean;change:Change;
}) {
  const [edit,rename]=useState<Conversation>();
  const [busy,setBusy]=useState(false);
  const tasks=new Map(data.tasks.map(t=>[t.id,t]));
  const roots=new Map(projects.map(p=>[p.root,p]));
  const groups=new Map<string,Conversation[]>();
  const match=(text:string)=>text.toLowerCase().includes(query.trim().toLowerCase());
  for(const s of data.sessions??[]) {
    if(!!s.archived!==archived||!match([s.name,s.cwd,roots.get(s.cwd)?.name].join(' ')))continue;
    const group=groups.get(s.cwd)??[];
    group.push(s);
    groups.set(s.cwd,group);
  }
  if(!archived)for(const p of projects)if(!groups.has(p.root)&&match(p.name+' '+p.root))groups.set(p.root,[]);
  const older=archived?[]:data.tasks.filter(t=>!t.session_id&&data.rooms.some(r=>r.id===t.room_id&&r.kind==='development')&&match(t.title+' '+t.cwd));
  async function save(s:Conversation,changes:Partial<Record<'archived'|'pinned'|'name',boolean|string>>) {
    setBusy(true);
    const result=await change({action:'session_edit',session_id:s.id,...changes});
    setBusy(false);
    if(result)rename(undefined);
  }
  return <>
      {[...groups].map(([cwd,items])=>{
        const project=roots.get(cwd);
        return <section key={cwd}>
          <div className="dev-group">
            <strong title={cwd}>{project?.name||cwd.split(/[\\/]/).filter(Boolean).at(-1)||cwd}</strong>
            {project && <button className="wk-icon" aria-label={d('新對話')+' · '+project.name} onClick={()=>start(project)}>＋</button>}
          </div>
          {items.map(s=>{
            const task=tasks.get(s.task_id);
            const selected=current===s.id;
            return <div key={s.id}>
              <button className="wk-row" aria-current={selected} onClick={()=>choose(s.task_id)} title={s.name}>
                <strong>{s.pinned?'★ ':''}{s.name}</strong>
                {task && <small data-state={task.status}>{w(task.status)}{data.nativeApprovals?.some(a=>a.task_id===task.id)?' · '+w('等待核准'):''}</small>}
              </button>
              {selected && (edit?.id===s.id?<form className="wk-form" onSubmit={e=>{e.preventDefault();void save(s,{name:edit.name.trim()});}}>
                <input required maxLength={100} aria-label={w('名稱')} value={edit.name} onChange={e=>rename({...edit,name:e.target.value})}/>
                <div className="wk-tools">
                  <button type="button" className="wk-link" onClick={()=>rename(undefined)}>{w('取消')}</button>
                  <button className="wk-link" disabled={busy||!edit.name.trim()}>{w('儲存')}</button>
                </div>
              </form>:<div className="wk-tools dev-edit">
                <button disabled={busy} onClick={()=>rename(s)}>{w('編輯')}</button>
                <button disabled={busy} onClick={()=>save(s,{pinned:!s.pinned})}>{d(s.pinned?'取消置頂':'置頂')}</button>
                <button disabled={busy||(!s.archived&&((task&&active(task))||data.queue?.some(q=>q.session_id===s.id)))}
                  onClick={()=>save(s,{archived:!s.archived})}>{w(s.archived?'取消封存':'封存')}</button>
              </div>)}
            </div>;
          })}
        </section>;
      })}
      {!!older.length && <h3 className="dev-group">{d('未分類')}</h3>}
      {older.map(t=><button className="wk-row" key={t.id} aria-current={current===t.id} onClick={()=>choose(t.id)}>
        <strong>{t.title}</strong><small>{w(t.status)} · {data.agents.find(a=>a.id===t.agent_id)?.name??t.agent_id}</small>
      </button>)}
  </>;
}
