import { useState } from 'react';
import { GlassButton, GlassSelect } from '../components/liquid-glass';
import { chip, primary } from '../work/Composer';
import { botNames, type Change } from '../work/data';
import { w } from '../work/words';
import { active, type Snapshot, type Turn } from './data';
import { d } from './labels';

export function Agents({task,data,change,open}:{task:Turn;data:Snapshot;change:Change;open:(id:string)=>void}) {
  const [title,describe]=useState('');
  const [summary,setSummary]=useState('');
  const [agent,select]=useState('');
  const [members,allow]=useState<string[]>();
  const [limit,setLimit]=useState<number>();
  const [busy,setBusy]=useState(false);
  const room=data.rooms.find(r=>r.id===(task.public_room_id||task.room_id));
  const candidates=data.agents.filter(a=>room?.members.includes(a.id)&&!a.archived&&
    ![task.agent_id,'user','codex'].includes(a.id)&&!('scope' in a&&a.scope));
  const children=data.tasks.filter(t=>t.parent_id===task.id);
  const names=botNames(data.agents);
  const name=(id:string)=>id==='codex'?w('本機 AI'):names.get(id)??id;
  const selected=members??task.delegation?.members??[];
  const count=limit??task.delegation?.limit??3;
  const agentId=agent||candidates[0]?.id;
  async function send(action:'publish'|'delegate'|'delegation') {
    if (busy) return;
    setBusy(true);
    const payload=action==='publish'?{text:summary.trim()}:action==='delegate'
      ?{agent_id:agentId,title:title.trim()}:{members:selected,limit:count};
    const result=await change({action,task_id:task.id,...payload});
    if(result) {
      if(action==='delegate')describe('');
      if(action==='publish')setSummary('');
      if(action==='delegation'){allow(undefined);setLimit(undefined);}
    }
    setBusy(false);
  }
  return <div className="wk-scroll">
    {task.parent_id && <button className="wk-link" onClick={()=>open(task.parent_id!)}>‹ {d('上層任務')}</button>}
    <div className="wk-info">
      <strong>{name(task.agent_id)} · {w(task.status)}</strong>
      {task.cwd && <code>{task.cwd}</code>}
      {task.thread_id && <code>{w('執行緒')} · {task.thread_id}</code>}
    </div>
    {!!children.length && <h3>{d('子任務')}</h3>}
    {children.map(child=><button key={child.id} className="wk-row" onClick={()=>open(child.id)}>
      <strong>{child.title}</strong><small>{name(child.agent_id)} · {w(child.status)}</small>
    </button>)}
    {room && !room.archived && <div className="wk-form">
      {task.public_room_id && task.session_id && <>
        <label>{d('公開摘要')} · {room.name}
          <textarea rows={3} maxLength={4096} value={summary} disabled={busy} onChange={e=>setSummary(e.target.value)}/>
        </label>
        <GlassButton {...chip} disabled={busy||!summary.trim()} onClick={()=>send('publish')}>{d('發佈到群組')}</GlassButton>
      </>}
      {room.kind==='group'&&active(task)&&!task.parent_id&&!!candidates.length&&<>
        <GlassSelect tempo="quick" label={w('指派給')} disabled={busy} value={agentId} onValueChange={v=>select(v??'')}
          options={candidates.map(a=>({value:a.id,label:name(a.id)+' · '+a.platform}))}/>
        <label>{w('工作內容')} · {room.name}
          <textarea rows={3} disabled={busy} maxLength={4096} value={title} onChange={e=>describe(e.target.value)}/>
        </label>
        <GlassButton {...primary} disabled={busy||!title.trim()||!candidates.some(a=>a.id===agentId)}
          onClick={()=>send('delegate')}>{d('新增子任務')}</GlassButton>
        {task.agent_id!=='codex'&&<><fieldset disabled={busy}><legend>{d('允許委派給')}</legend>
          {candidates.map(a=><label key={a.id}>
            <input type="checkbox" checked={selected.includes(a.id)}
              onChange={e=>allow(e.target.checked?[...selected,a.id]:selected.filter(id=>id!==a.id))}/>
            {name(a.id)} · {a.platform}
          </label>)}
        </fieldset>
        <GlassSelect tempo="quick" label={d('同時執行上限')} disabled={busy} value={String(count)}
          onValueChange={v=>{if(v)setLimit(Number(v));}} options={['1','2','3'].map(value=>({value,label:value}))}/>
        <GlassButton {...chip} disabled={busy||(!members&&!limit)} onClick={()=>send('delegation')}>{w('儲存')}</GlassButton></>}
      </>}
    </div>}
  </div>;
}
