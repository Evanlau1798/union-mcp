import { useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { LaptopIcon, UserGroupIcon } from '@hugeicons/core-free-icons';
import { d } from '../develop/labels';
import { Avatar } from '../work-admin/Avatar';
import { WorkAdmin } from '../work-admin/WorkAdmin';
import type { Agent, Change, Room } from './data';
import { w } from './words';

export function Welcome({agents,rooms,change,enter,back,local,group,reload}:{
  agents:Agent[]; rooms:Room[]; change:Change; enter:(room:string)=>void;
  back:()=>void; local:()=>void; group:()=>void; reload:()=>void;
}) {
  const [busy,setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{mounted.current=false;}; },[]);
  const bots = agents.filter(a=>!a.archived && !a.scope && a.id!=='codex' && a.id!=='user');
  async function message(peer:string, dm?:Room) {
    if (busy) return;
    if (dm && !dm.archived) return enter(dm.id);
    setBusy(true);
    const result=await change(dm ? {action:'edit_room',room_id:dm.id,archived:false} : {action:'room',peer_id:peer});
    setBusy(false);
    const room=dm?.id ?? result?.room_id;
    if (mounted.current && result && room) enter(room);
  }
  return <section className="wk-chat">
    <div className="wk-header wk-welcome-mobile">
      <button className="wk-link" onClick={back}>‹ {w('返回')}</button>
      <h2>{d('新對話')}</h2>
    </div>
    <div className="wk-scroll wk-welcome">
      <div>
        <img src="/union.svg?v=2" width="44" height="44" alt="" />
        <h2>{w('歡迎使用工作區')}</h2>
        <div className="wk-choices">
          <button onClick={local}>
            <HugeiconsIcon icon={LaptopIcon} size={23} aria-hidden/>
            <span>{w('本機 AI')}<small>{w('在專案中工作')}</small></span>
          </button>
          <button onClick={group}>
            <HugeiconsIcon icon={UserGroupIcon} size={23} aria-hidden/>
            <span>{w('新增群組')}</span>
          </button>
        </div>
        <div className="wk-tools"><h3 className="grow">Bots</h3><WorkAdmin pair onChange={reload}/></div>
        {bots.length ? <div className="wk-choices">
          {bots.map(a=>{
            const dm=rooms.find(r=>r.kind==='dm' && r.members.includes(a.id));
            return <button key={a.id} disabled={busy} onClick={()=>message(a.id,dm)}>
              <Avatar agent={a}/>
              <span>{a.name}<small>{a.platform} · {a.id.slice(0,8)}</small></span>
              {dm?.archived && <small className="ml-auto shrink-0">{w('取消封存')}</small>}
            </button>;
          })}
        </div> : <p className="wk-empty">{w('尚未配對機器人')}</p>}
      </div>
    </div>
  </section>;
}
