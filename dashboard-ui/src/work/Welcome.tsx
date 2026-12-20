import { useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { LaptopIcon, UserGroupIcon } from '@hugeicons/core-free-icons';
import { d } from '../develop/labels';
import { Avatar } from '../work-admin/Avatar';
import { WorkAdmin } from '../work-admin/WorkAdmin';
import { botNames, type Agent, type Change, type Room } from './data';
import { w } from './words';
import { DrawerButton } from './Navigation';

export function Welcome({first,agents,rooms,change,enter,back,local,group,reload}:{
  first:boolean; agents:Agent[]; rooms:Room[]; change:Change; enter:(room:string)=>void;
  back:()=>void; local:()=>void; group:()=>void; reload:()=>void;
}) {
  const [busy,setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{mounted.current=false;}; },[]);
  const bots = agents.filter(a=>!a.archived && !a.scope && a.id!=='codex' && a.id!=='user');
  const names = botNames(agents);
  async function message(peer:string, dm?:Room) {
    if (busy) return;
    if (dm) return enter(dm.id);
    setBusy(true);
    const result=await change({action:'room',peer_id:peer});
    setBusy(false);
    const room=result?.room_id;
    if (mounted.current && result && room) enter(room);
  }
  return <section className="wk-chat">
    {first ? <div className="wk-header">
      <h1>{w('工作區')}</h1>
      <WorkAdmin onChange={reload}/>
    </div> : <div className="wk-header wk-welcome-mobile">
      <DrawerButton open={back}/>
      <h2>{d('新對話')}</h2>
    </div>}
    <div className="wk-scroll wk-welcome">
      <div>
        <img src="/union.svg?v=2" width="44" height="44" alt="" />
        <h2>{w('歡迎使用工作區')}</h2>
        <div className="wk-choices">
          <button onClick={local}>
            <HugeiconsIcon icon={LaptopIcon} size={23} aria-hidden/>
            <span>{w('本機 AI')}<small>{w('工作模式說明')}</small></span>
          </button>
          <button onClick={group}>
            <HugeiconsIcon icon={UserGroupIcon} size={23} aria-hidden/>
            <span>{w('新增群組')}<small>{w('群組說明')}</small></span>
          </button>
        </div>
        <div className="wk-tools"><h3 className="grow">{w('私訊')}</h3><WorkAdmin pair onChange={reload}/></div>
        {bots.length ? <div className="wk-choices">
          {bots.map(a=>{
            const dm=rooms.find(r=>r.kind==='dm' && r.members.includes(a.id));
            return <button key={a.id} disabled={busy} onClick={()=>message(a.id,dm)}>
              <Avatar agent={a}/>
              <span>{names.get(a.id)}{a.name!==a.platform && <small>{a.platform}</small>}</span>
              {dm?.archived && <small className="ml-auto shrink-0">{w('已封存')}</small>}
            </button>;
          })}
        </div> : <p className="wk-first-hint">{w('新增代理提示')}</p>}
      </div>
    </div>
  </section>;
}
