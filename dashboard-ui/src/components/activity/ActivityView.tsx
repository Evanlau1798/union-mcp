import {Activity as Boundary,useEffect,useRef,useState} from 'react';
import {t} from '@/i18n';
import {useVisitState,useNavigation} from '@/navigation';
import type {OverviewSnapshot} from '@/types';
import {botNames,buildConnectionView} from '../../../../src/dashboard-connections';
import {ActivityTable} from '../ActivityTable';
import {CopyButton} from '../CopyButton';
import {connectText as say} from '../connectionCopy';
import {Chart} from './Chart';
import {workEnabled} from '@/features';
import {BotDiagnostics} from '@/work-admin/BotDiagnostics';
import {Controls} from './Controls';
import {clear,useQuery} from './query';
import {a,stamp} from './labels';
import './view.css';

export function ActivityView({snapshot,connected,onUnauthorized}:{
  snapshot:OverviewSnapshot;connected:boolean;onUnauthorized:()=>void;
}){
  const q=useQuery(snapshot,connected,onUnauthorized);
  const {data,cluster,depth,error,loading,drift,stale}=q;
  const {entry:{selected}}=useNavigation();
  const [collapsed,collapse]=useVisitState('collapse',false);
  const timeline=useRef<HTMLElement>(null);
  const names=new Map(snapshot.channels.map(c=>[c.channel_id,c]));
  const sources=botNames(data?.bots??[]);
  const hasChart=!!data?.range&&(!!data.total||!!q.viewport||!!q.custom);
  const rows=cluster??data?.requests??[];
  const current=!error&&!stale&&!drift;
  const sliding=!!q.viewport&&loading&&stale&&!error&&!drift;
  const [slow,setSlow]=useState(false);
  useEffect(()=>{
    if(!sliding){setSlow(false);return;}
    const timer=window.setTimeout(()=>setSlow(true),800);
    return ()=>window.clearTimeout(timer);
  },[sliding]);
  const failed=error||(drift?a('紀錄已有變動，請重新整理。'):'');
  const fixed=q.stopped||!current;
  const filtered=Object.entries(q.filter).some(([key,v])=>key!=='showPolls'&&!!v);
  const empty=failed?null:<div className="grid justify-items-center gap-2 p-3 text-center">
    <p>{!data?null:data.earliest===null?a('目前沒有保留的紀錄'):
      data.range&&data.earliest>=data.range.to?a('這段時間早於最早保留的紀錄。'):t('沒有符合條件的請求')}</p>
    {filtered&&data?.earliest!=null&&<div>
      {a('搜尋或篩選條件仍生效。')} <button className="act-link" onClick={()=>q.update(clear(q.defaults.polls))}>{a('清除條件')}</button>
    </div>}
    {data?.polls?<button className="act-link" onClick={()=>q.update({showPolls:true})}>{a('已隱藏輪詢')} {data.polls}</button>:null}
    {data?.earliest===null?<><p>{say('trafficStart')}</p><CopyButton compact value={say('sample')} label={say('check')}/></>:
      !!data?.range&&<button className="act-link" onClick={()=>q.range(0)}>{a('查全部紀錄')}</button>}
  </div>;
  return <div className="act-page">
    <Controls q={q} snapshot={snapshot}/>
    <section className="panel act-overview" ref={timeline}>
      <div className="act-meta muted">
        {data&&<><b>{t('符合 {0} 筆',data.total.toLocaleString())}</b>
          {!!data.running&&<span>{t('執行中')} {data.running}</span>}
          {!!data.queued&&<span>{t('排隊中')} {data.queued}</span>}
          {hasChart&&<button className="act-link" aria-expanded={!collapsed} onClick={()=>collapse(!collapsed)}>
            {data.bins.length?a('分段統計'):a('時間軸')} {collapsed?'＋':'−'}
          </button>}
          {q.viewport&&!q.following&&!q.period&&<button className="act-link" onClick={()=>q.drill()}>‹ {a('上層區間')}</button>}
          {q.custom&&<button className="act-link" onClick={()=>q.range(q.liveLength)}>{a('回到即時')}</button>}
        </>}
        {workEnabled&&!q.hidden&&q.filter.bots&&<BotDiagnostics rows={data?.requests??[]} names={sources}/>}
        {!connected&&<span role="status">{a('正在重新連線')}</span>}
        {!q.cluster&&(q.fresh>0||q.paused)&&<button className="act-link" onClick={q.latest}>
          {q.fresh>0?a('新增')+' '+q.fresh+'+':t('回到最新')}
        </button>}
        <span className="ml-auto" role="status">{sliding&&!slow&&data?stamp(data.timestamp,false):loading?t('更新中…'):data?
          (!current?a('目前顯示上次結果')+' · ':q.stopped?t('已暫停 · '):'')+stamp(data.timestamp,false):''}</span>
      </div>
      {failed&&<p role="alert" className="text-sm">{failed} <button className="act-link" onClick={q.latest}>{t('重試')}</button></p>}
      {data&&!data.range&&data.earliest!==null&&<div className="muted text-xs">
        {a('已保留的紀錄')} · {stamp(data.earliest)} – {stamp(data.latest!)}</div>}
      {hasChart&&!collapsed&&<Chart q={q} names={names} sources={sources}/>}
      {cluster&&<button className="act-link" onClick={()=>q.select(null)}>
        {a('選取')} {cluster.length} · {a('清除選取')} ×</button>}
    </section>
    <section className="panel act-list">
      <Boundary mode={q.hidden?'hidden':'visible'}>
        <ActivityTable key={q.turn} dated={!data?.range||new Date(data.range.from).toDateString()!==new Date().toDateString()}
          timeline={current&&!selected&&!collapsed&&!q.hidden?timeline:undefined} events={!cluster?data?.events:undefined}
          from={data?.range?.from} carryLabel={a('跨段')} rows={rows} tasks={selected?buildConnectionView(snapshot,snapshot.timestamp).tasks:[]} recent={snapshot.recent_requests??[]}
          channels={names} sources={sources} threshold={snapshot.monitoring?.slow_ms}
          timestamp={fixed&&data?data.timestamp:snapshot.timestamp} ticking={connected&&!fixed}
          loading={loading} empty={empty}
          onReadHistory={q.onReadHistory}/>
      </Boundary>
      {!cluster&&(depth>0||!!data?.next)&&<div className="act-pages">
        <button disabled={!q.canReturnLive&&(!depth||!q.inspectable||loading)} onClick={()=>q.page(true)}>‹ {t('上一頁')}</button>
        <span>{t('第 {0} 頁',depth+1)}</span>
        <button disabled={!data?.next||!q.inspectable||loading} onClick={()=>q.page()}>{t('下一頁')} ›</button>
      </div>}
    </section>
  </div>;
}
