import { useEffect,useState } from 'react';
import { request } from '@/api';
import { useNavigation } from '@/navigation';
import { t } from '@/i18n';
import { w } from '@/work-admin/labels';
import { WorkAdmin } from '@/work-admin/WorkAdmin';
import { inboxLabel } from '@/work-admin/inboxWords';
import { GlassButton } from './liquid-glass';

type Attention = {approvals:number;issues:{id:string;name:string;state:'inactive'|'unpaired'|'offline'|'unavailable'}[]};
export function OverviewAttention({revision}:{revision:number|null}){
  const [data,set]=useState<Attention>();
  const [changed,refresh]=useState(0);
  const [busy,hold]=useState(false);
  const [failed,fail]=useState(false);
  const {openGroup}=useNavigation();
  useEffect(()=>{
    if(busy)return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      request<Attention>('/api/work/events?summary=attention',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])})
        .then(next=>{if(!controller.signal.aborted){set(next);fail(false);}})
        .catch(()=>{if(!controller.signal.aborted)fail(true);});
    },160);
    return ()=>{controller.abort();clearTimeout(timer)};
  },[revision,changed,busy]);
  if(failed)return <div role="status" className="text-sm">Bots · {w('無法讀取 Work 資料')} <GlassButton onClick={()=>refresh(n=>n+1)}>{t('重試')}</GlassButton></div>;
  if(!data||!data.approvals&&!data.issues.length)return null;
  const state={inactive:inboxLabel('dmInactive'),unavailable:inboxLabel('unavailable'),offline:w('離線'),unpaired:w('尚未配對')};
  return <section className="panel flex min-w-0 flex-wrap items-center gap-2 p-3">
    <h2>Bots</h2>
    {!!data.approvals&&<GlassButton size="sm" onClick={()=>openGroup('bots')}>{w('需要核准的操作')} · {data.approvals}</GlassButton>}
    {data.issues.slice(0,3).map(item=><div key={item.id} className="min-w-0 max-w-full [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:break-all">
      <WorkAdmin onChange={()=>refresh(n=>n+1)} target={{id:item.id,label:item.name+' · '+state[item.state],
        section:item.state==='inactive'?'messages':'connect',toggle:hold}}/>
    </div>)}
    {data.issues.length>3&&<GlassButton onClick={()=>openGroup('bots')}>Bots · +{data.issues.length-3}</GlassButton>}
  </section>;
}
