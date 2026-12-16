import { ChatActions } from '../work/Navigation';
import { w } from '../work/words';
import { active, type Conversation, type Project, type Snapshot } from './data';
import { d } from './labels';

export function Sidebar({data,projects,current,choose,start,query,archived}:{
  data:Snapshot;projects:Project[];current?:string;choose:(id:string)=>void;
  start:(project?:Project)=>void;query:string;archived:boolean;
}) {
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
  const legacy=new Map(data.rooms.filter(r=>r.kind==='development'&&!!r.archived===archived).map(r=>[r.id,r]));
  const older=data.tasks.filter(t=>!t.session_id&&legacy.has(t.room_id)&&match(t.title+' '+t.cwd+' '+legacy.get(t.room_id)?.name))
    .sort((a,b)=>Number(!!legacy.get(b.room_id)?.pinned)-Number(!!legacy.get(a.room_id)?.pinned));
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
            return <div className="wk-nav-row" key={s.id}>
              <button className="wk-row" aria-current={selected} onClick={()=>choose(s.task_id)} title={s.name}>
                <strong>{!!s.pinned && <span className="wk-pin" title={w('已置頂')}>◆ </span>}{s.name}</strong>
                {task && <small data-state={task.status}>{w(task.status)}{data.nativeApprovals?.some(a=>a.task_id===task.id)?' · '+w('等待核准'):''}</small>}
              </button>
              <ChatActions session id={s.id} name={s.name} pinned={!!s.pinned} archived={!!s.archived}
                locked={!s.archived&&((task&&active(task))||data.queue?.some(q=>q.session_id===s.id))}/>
            </div>;
          })}
        </section>;
      })}
      {!!older.length && <h3 className="dev-group">{d('未分類')}</h3>}
      {older.map(t=>{
        const room=legacy.get(t.room_id)!;
        return <div key={t.id} className="wk-nav-row">
          <button className="wk-row" aria-current={current===t.id} onClick={()=>choose(t.id)}>
            <strong>{room.pinned?'◆ ':''}{room.name||t.title}</strong>
            <small>{w(t.status)} · {t.title}</small>
          </button>
          <ChatActions id={room.id} name={room.name||t.title} pinned={room.pinned} archived={room.archived} locked={active(t)}/>
        </div>;
      })}
  </>;
}
