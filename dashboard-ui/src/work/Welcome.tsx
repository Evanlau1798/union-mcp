import {a as automationLabel} from '../automation/words';
import { useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { LaptopIcon, UserGroupIcon, AlarmClockIcon } from '@hugeicons/core-free-icons';
import { d } from '../develop/labels';
import { Avatar } from '../work-admin/Avatar';
import { useCatalog } from '../work-admin/BotConnection';
import { w as info } from '../work-admin/labels';
import { inboxLabel } from '../work-admin/inboxWords';
import { WorkAdmin } from '../work-admin/WorkAdmin';
import { botNames, type Agent, type Change, type Room } from './data';
import { w } from './words';
import { DrawerButton } from './Navigation';

type PrivateStatus = 'paused' | 'waiting' | 'unpaired' | 'unavailable' | 'subscribed' | 'offline' | 'inactive';
type Availability = {receivers: Record<string,PrivateStatus>};
function statusLabel(status:PrivateStatus) {
  switch(status) {
    case 'paused': return info('通知已暫停');
    case 'waiting': return info('等待收件中');
    case 'unpaired': return info('尚未配對');
    case 'offline': return info('離線');
    case 'unavailable': return inboxLabel('unavailable');
    case 'subscribed': return inboxLabel('dmReady');
    case 'inactive': return inboxLabel('dmInactive');
  }
}

export function Welcome({first,refreshFailed,agents,rooms,change,enter,back,local,group,automate,attention,reload}:{
  first:boolean; refreshFailed:boolean; agents:Agent[]; rooms:Room[]; change:Change; enter:(room:string)=>void;
  attention?:number; automate:()=>void; back:()=>void; local:()=>void; group:()=>void; reload:()=>void;
}) {
  const [busy,setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(()=>{ mounted.current=true; return ()=>{mounted.current=false;}; },[]);
  const bots = agents.filter(a=>!a.archived && !a.scope && a.id!=='codex' && a.id!=='user');
  const names = botNames(agents);
  const [revision, refresh] = useState(0);
  const {data}=useCatalog<Availability>('/api/work/events?summary=dm',setBusy,bots.length ? 20000 : 0,revision);
  const changed = () => { refresh(n=>n+1); reload(); };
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
      <WorkAdmin onChange={changed}/>
    </div> : <div className="wk-header wk-welcome-mobile">
      <DrawerButton open={back}/>
      <h2>{d('新對話')}</h2>
    </div>}
    <div className="wk-scroll wk-welcome">
      <div>
        <img src="/union.svg?v=2" width="44" height="44" alt="" />
        <h2>{w('歡迎使用工作區')}</h2>
        {refreshFailed && <p className="wk-empty" role="status">{w('操作失敗')} <button className="wk-link" onClick={reload}>{w('重新載入')}</button></p>}
        <div className="wk-choices">
          <button onClick={local}>
            <HugeiconsIcon icon={LaptopIcon} size={23} aria-hidden/>
            <span>{w('本機 AI')}<small>{w('工作模式說明')}</small></span>
          </button>
          <button onClick={group}>
            <HugeiconsIcon icon={UserGroupIcon} size={23} aria-hidden/>
            <span>{w('新增群組')}<small>{w('群組說明')}</small></span>
          </button>
          <button onClick={automate}>
            <HugeiconsIcon icon={AlarmClockIcon} size={23} aria-hidden/>
            <span>{automationLabel('自動化')}<small>{attention?automationLabel('待處理')+' · '+attention:automationLabel('自動化簡介')}</small></span>
          </button>
        </div>
        <div className="wk-tools"><h3 className="grow">{w('私訊')}</h3><WorkAdmin pair onChange={changed}/></div>
        {bots.length ? <div className="wk-choices">
          {bots.map(a=>{
            const dm=rooms.find(r=>r.kind==='dm' && r.members.includes(a.id));
            const status=!dm?.archived && data?.receivers?.[a.id];
            return <button key={a.id} disabled={busy} onClick={()=>message(a.id,dm)}>
              <Avatar agent={a}/>
              <span>{names.get(a.id)}<small>
                {[a.name!==a.platform && a.platform,status && statusLabel(status)].filter(Boolean).join(' · ')}
              </small></span>
              {dm?.archived && <small className="ml-auto shrink-0">{w('已封存')}</small>}
            </button>;
          })}
        </div> : <p className="wk-first-hint">{w('新增代理提示')}</p>}
      </div>
    </div>
  </section>;
}
