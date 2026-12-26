import {OverviewAttention} from './OverviewAttention';
import {Avatar} from '@/work-admin/Avatar';
import { namesFor } from './ChannelImpact';
import { useNavigation } from '@/navigation';
import { settingsLabels } from './settingsLabels';
import { languageState } from '@/i18n';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { nav } from '@/work/navLabels';
import { canManageChannels, workEnabled } from '@/features';
import { t, translateLabel } from '@/i18n';
import { useState } from 'react';
import { FirstConnection, progressTitle, useSetupSession } from '@/onboarding/SetupSession';
import { canResumeSetup, channelHealth } from './ConnectionGuide';
import { label } from '@/onboarding/words';
import { ChannelCheck } from '@/onboarding/ChannelCheck';
import { GlassButton } from './liquid-glass';
import { channelColor,failed,isSlow,toolLabel,formatTime, requestStatus } from '@/request-display';
import { describeRequest } from '../../../src/dashboard-request-summary';
import {GlassCard} from './liquid-glass';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Activity01Icon,
  ArrowRight01Icon,
  ComputerTerminal01Icon,
  CpuIcon,
  Globe02Icon,
  Layers01Icon,
  ServerStack01Icon,
} from '@hugeicons/core-free-icons';
import type { ChannelKind, ChannelView, OverviewSnapshot, RequestView } from '@/types';

type Props = {
  revision:number|null;
  snapshot: OverviewSnapshot;
  onSelectRequest: (req: RequestView) => void;
  onTool:(name:string)=>void;
  onOpenTraffic: (channel?:string) => void;
  onService: (id:string,action:'start'|'stop'|'restart')=>Promise<void>;
  onPause: (id:string,paused:boolean)=>Promise<void>;
  onOpenChannels: () => void;
  onResume: (channel: ChannelView) => void;
  onConnect: (resume: boolean) => void;
  onOpenSessions: () => void;
};

function kindLabel(kind: ChannelKind, managed: boolean): string {
  if (!managed) return t('外部實例');
  if (kind === 'http_cloudflare') return t('HTTP 遠端');
  if (kind === 'stdio_openai_tunnel') return t('OpenAI 通道');
  return t('本機 Stdio');
}

export function OverviewView({
  snapshot,revision,
  onSelectRequest,
  onOpenTraffic,onTool,onService,onPause,
  onOpenChannels, onConnect, onResume,
  onOpenSessions,
}: Props) {
  const {openGroup}=useNavigation();
  const { summary, channels, instances, active_contexts, active_jobs } = snapshot;
  const {progress} = useSetupSession();
  const [later, setLater] = useState(() => {
    try { return localStorage.getItem('union-skip-welcome') === '1'; } catch { return false; }
  });
  if (canManageChannels && !later && !channels.length && !summary.total_requests && !active_contexts.length && !active_jobs.length) {
    return <FirstConnection start={onConnect} later={() => {
      setLater(true);
      try { localStorage.setItem('union-skip-welcome', '1'); } catch { /* Private mode. */ }
    }} />;
  }
  const recent = (snapshot.recent_requests ?? []).slice(0, 40).map(r=>({...r,channel_name:channels.find(c=>c.channel_id===r.channel_id)?.name??r.channel_name}));

  const instancesByChannel = new Map<string, typeof instances>();
  for (const inst of instances) {
    if (inst.status === 'offline') continue;
    const list = instancesByChannel.get(inst.channel_id) ?? [];
    list.push(inst);
    instancesByChannel.set(inst.channel_id, list);
  }

  const contextsByChannel = new Map<string, number>();
  for (const ctx of active_contexts) {
    if (ctx.state !== 'active') continue;
    contextsByChannel.set(ctx.channel_id, (contextsByChannel.get(ctx.channel_id) ?? 0) + 1);
  }

  const jobsByChannel = new Map<string, number>();
  for (const job of active_jobs) {
    jobsByChannel.set(job.channel_id, (jobsByChannel.get(job.channel_id) ?? 0) + 1);
  }

  const online = instances.filter(i => i.status !== 'offline');
  const used = online.reduce((n, i) => n + i.metrics.active_run_slots, 0);
  const capacity = online.reduce((n, i) => n + i.metrics.max_concurrent_runs, 0);
  const queued = online.reduce((n, i) => n + i.metrics.queued_jobs, 0);
  const durations = recent.flatMap(r => r.duration_ms === null ? [] : [r.duration_ms]);
  const average = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;
  const peak = Math.max(1, ...durations);
  const success = recent.filter(r => r.status === 'completed').length;
  const running = recent.filter(r => r.status === 'running').length;
  const tools = new Map<string, number>();
  for (const r of recent) {
    const name = r.action ? `${r.tool}.${r.action}` : r.tool;
    tools.set(name, (tools.get(name) ?? 0) + 1);
  }

  const rows = channels.map(channel => {
    const live = instancesByChannel.get(channel.channel_id) ?? [];
    return { channel, live, health: channelHealth(channel, live.length > 0) };
  });
  const standby = rows.filter(row => row.health.standby);
  const onlineHint = standby.length && !summary.online_channels
    ? label(standby.every(row => row.health.waiting) ? 'verificationCount' : 'standbyCount', String(standby.length))
    : t('{0} 個在線實例', summary.online_instances);
  const metrics = [
    {
      label: t('在線通道'),
      value: summary.online_channels,
      total: summary.total_channels,
      hint: onlineHint,
      icon: ServerStack01Icon,
      onClick: onOpenChannels,
    },
    {
      label: t('工作階段'),
      value: summary.active_sessions,
      total: null,
      hint: t('下游連線 {0}', summary.downstream_connections),
      icon: Layers01Icon,
      onClick: onOpenSessions,
    },
    {
      label: t('執行中工具'),
      value: summary.in_flight_tools,
      total: null,
      hint: t('累計 {0} 筆請求', summary.total_requests),
      icon: Activity01Icon,
      onClick: ()=>onOpenTraffic(),
    },
    {
      label: t('背景工作'),
      value: summary.running_jobs,
      total: null,
      hint: t('排隊 {0}', queued),
      icon: CpuIcon,
      onClick: onOpenSessions,
    },
  ];

  const renderChannelRow = ({channel:ch, live, health}: typeof rows[number]) => {
    const inFlight = live.reduce((acc, item) => acc + item.metrics.in_flight_tools, 0);
    const sessions = contextsByChannel.get(ch.channel_id) ?? 0;
    const jobs = jobsByChannel.get(ch.channel_id) ?? 0;
    const resume = canManageChannels && !ch.paused && !live.length && ch.setup_checks?.length === 0 && canResumeSetup(ch);

    const platforms=namesFor(ch);
    const running=ch.service_statuses.some(s=>s.running);
    const canControl=canManageChannels&&ch.managed&&ch.service_names.length>0;
    return (
      <div key={ch.channel_id} className="flex items-center gap-1 pr-1">
      <button
        aria-label={t('查看流量')+' · '+ch.name}
        type="button"
        onClick={()=>onOpenTraffic(ch.channel_id)}
        className="overview-row flex flex-1 min-w-0 cursor-pointer flex-col gap-2 px-4 py-3.5 xl:flex-row xl:items-center xl:justify-between text-left transition hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={`size-2 shrink-0 rounded-full ${health.dot}`}
            title={health.label}
          />
          {platforms.length ? <div className="flex -space-x-2 [&_.wk-avatar]:size-6 [&_.wk-avatar]:text-xs">
            {platforms.slice(0,2).map(name=><Avatar key={name} agent={{name}}/>)}
          </div> : (
          <HugeiconsIcon
            icon={ch.kind === 'http_cloudflare' ? Globe02Icon : ComputerTerminal01Icon}
            className="size-4 shrink-0 text-[#6E6E73] dark:text-[#98989D]"
          />
          )}
          <div className="min-w-0 flex-1">
            <div className="[overflow-wrap:anywhere] text-sm font-medium border-l-[3px] pl-2" style={{borderColor:channelColor(ch)}}>{platforms.join(' · ')||ch.name}</div>
            <div className="muted mt-1 text-pretty text-xs">
              {platforms.length>0&&ch.name+' · '}{!health.standby && kindLabel(ch.kind, ch.managed) + ' · '}{health.label}
            </div>
            {ch.setup_checks?.[0] && <div className="muted mt-1 text-xs"><ChannelCheck {...ch.setup_checks[0]} /></div>}
          </div>
        </div>
        <div className="muted flex shrink-0 flex-wrap gap-x-3 pl-12 text-xs tabular-nums xl:pl-0">
          <span>{t('工作階段')} {sessions}</span><span>{t('執行')} {inFlight}</span><span>{t('背景')} {jobs}</span>
        </div>
      </button>
      {resume&&<GlassButton size="sm" className="chip link" onClick={()=>onResume(ch)}>{label('resume')}</GlassButton>}
      <Menu>
        <MenuTrigger className="size-11 shrink-0 rounded-full hover:bg-black/5 dark:hover:bg-white/10" aria-label={nav('更多操作')+' · '+ch.name}>•••</MenuTrigger>
        <MenuContent className="wk-actions" align="end" collisionPadding={8}>
          {canManageChannels&&canResumeSetup(ch)&&<MenuItem onSelect={()=>onResume(ch)}>{label(ch.setup_checks?.length?'checkAgain':'resume')}</MenuItem>}
          <MenuItem onSelect={()=>onOpenTraffic(ch.channel_id)}>{t('查看流量')}</MenuItem>
          {canManageChannels&&ch.managed&&<MenuItem onSelect={()=>void onPause(ch.channel_id,!ch.paused).catch(()=>{})}>{ch.paused?t('恢復通道'):t('暫停通道')}</MenuItem>}
          {canControl&&<MenuItem onSelect={()=>void onService(ch.channel_id,running?'restart':'start')}>{running?t('重啟服務'):t('啟動服務')}</MenuItem>}
          {canControl&&running&&<MenuItem onSelect={()=>void onService(ch.channel_id,'stop')}>{t('停止服務')}</MenuItem>}
          <MenuItem onSelect={()=>openGroup('connections',ch.channel_id)}>{t('設定')}</MenuItem>
        </MenuContent>
      </Menu>
      </div>
    );
  };

  return (
    <div className="page-scroll h-full overflow-y-auto px-4 pb-10 sm:px-6">
      <div className="mx-auto flex max-w-[1760px] flex-col gap-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">{t('總覽')}</h1>
          <div className="flex flex-wrap items-center gap-3">
            <span className="muted text-xs tabular-nums">{t('更新於')} {formatTime(snapshot.timestamp)}</span>
            {canManageChannels&&<GlassButton className="chip link" size="sm" onClick={()=>openGroup('advanced')}>{t('全域急停')}</GlassButton>}
          </div>
        </div>

        <section aria-label={t('關鍵運作指標')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {metrics.map(item => (
            <GlassCard key={item.label} material="tinted" className="panel relative rounded-2xl">
              <button type="button" onClick={item.onClick} className="metric flex w-full cursor-pointer flex-col gap-1 rounded-2xl p-4 text-left sm:p-5">
                <span className="flex w-full items-center gap-2 text-[13px] font-medium">
                  <HugeiconsIcon icon={item.icon} className="size-[18px] text-blue-600 dark:text-blue-400"/>{item.label}
                  <HugeiconsIcon icon={ArrowRight01Icon} className="muted ml-auto size-3.5"/>
                </span>
                <strong className="mt-1 text-3xl font-semibold tabular-nums">{item.value}
                  {item.total !== null && <span className="muted ml-1 text-base font-normal">/ {item.total}</span>}
                </strong>
                <span className="muted text-xs">{item.hint}</span>
              </button>
            </GlassCard>
          ))}
        </section>

        {workEnabled&&<OverviewAttention revision={revision}/>}
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <div className="grid min-w-0 gap-5">
            <section aria-label={t('資源狀態')} className="panel grid grid-cols-2 gap-4 p-4 sm:p-5">
              <div>
                <h2>{t('執行容量')}</h2>
                <p className="mt-2 text-xl font-semibold tabular-nums">{used} <span className="muted text-sm font-normal">/ {capacity} {t('個名額')}</span></p>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/8 dark:bg-white/10">
                  <div className="h-full rounded-full bg-blue-500" style={{width: capacity ? `${Math.min(100,used/capacity*100)}%` : 0}}/>
                </div>
              </div>
              <div>
                <h2>{t('平均耗時')}</h2>
                <p className="mt-2 text-xl font-semibold tabular-nums">{average ?? '—'} <span className="muted text-sm font-normal">ms</span></p>
                <p className="muted mt-2 text-xs">{t('已結束')} {durations.length} {t('筆')}</p>
              </div>
              {recent.length > 0 && <div className="col-span-2 border-t border-black/8 pt-4 dark:border-white/10">
                <div className="flex flex-wrap items-baseline justify-between gap-1">
                  <h2>{t('請求耗時')}</h2>
                  <span className="muted text-xs">{t('成功')} {success} {t('· 執行中')} {running} {t('· 異常')} {recent.length-running-success}</span>
                </div>
                <div role="toolbar" aria-label={t('請求耗時')} className="mt-3 flex h-20 items-end gap-[3px]"
                  onKeyDown={event => {
                    const button = event.target as HTMLButtonElement;
                    const next = event.key === 'ArrowRight' ? button.nextElementSibling : event.key === 'ArrowLeft' ? button.previousElementSibling : null;
                    if (next instanceof HTMLButtonElement) next.focus();
                  }}>
                  {recent.slice().reverse().map(req => {
                    const st = requestStatus[req.status] ?? requestStatus.error;
                    const label = `${formatTime(req.started_at)} · ${req.tool} · ${st.label} ${req.duration_ms === null ? '' : req.duration_ms+' ms'}`;
                    return <button type="button" key={req.request_id} tabIndex={req === recent[0] ? 0 : -1}
                      title={label} aria-label={label} onClick={() => onSelectRequest(req)}
                      className="flex h-full min-w-0 flex-1 cursor-pointer items-end rounded-sm hover:bg-blue-500/10">
                      <span className={`w-full rounded-t-sm ${req.status === 'completed' ? isSlow(req,channels.find(c=>c.channel_id===req.channel_id),snapshot.monitoring?.slow_ms)?'bg-amber-500':'bg-blue-500/80' : st.dot}`}
                        style={{height: `${Math.max(5,(req.duration_ms ?? 0)/peak*100)}%`}}/>
                    </button>;
                  })}
                </div>
                <div className="muted mt-1 flex justify-between text-xs"><span>{formatTime(recent[recent.length-1].started_at)}</span><span>{t('最新')}</span></div>
              </div>}
            </section>
            <section className="flex min-w-0 flex-col gap-2">
              <div className="flex items-baseline justify-between px-1">
                <h2 className="text-xs font-semibold tracking-wide text-[#6E6E73] dark:text-[#98989D]">{settingsLabels(languageState().resolved).groups.find(g=>g.id==='connections')?.label}</h2>
                <GlassButton size="sm" pull={false} material="tinted"
                  type="button"
                  onClick={onOpenChannels}
                  className="chip link"
                >
                  {t('管理通道')}
                  <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
                </GlassButton>
              </div>

              <div className="panel divide-y divide-black/5 overflow-hidden dark:divide-white/10">
                {!channels.length && !canManageChannels ? <p className="muted p-4 text-sm">{label('channelUnavailable')}</p> : channels.length === 0 ? (
                  <button type="button" aria-haspopup="dialog" onClick={() => onConnect(!!progress)}
                    className="overview-row flex w-full cursor-pointer items-center gap-3 p-4 text-start text-sm">
                    <span className="grid min-w-0 flex-1 gap-1">
                      <span className="font-medium">{label(progress ? 'resume' : 'begin')}</span>
                      {progress && <span className="muted truncate text-xs">{progressTitle(progress)}</span>}
                    </span>
                    <HugeiconsIcon icon={ArrowRight01Icon} className="size-4 shrink-0" />
                  </button>
                ) : rows.map(renderChannelRow)}
              </div>
            </section>

            {tools.size > 0 && <section className="panel space-y-3 p-4 sm:p-5">
              <div className="flex justify-between"><h2>{t('常用工具')}</h2><span className="muted text-xs">{t('最近')} {recent.length} {t('筆')}</span></div>
              {[...tools].sort((a,b) => b[1]-a[1]).slice(0,4).map(([tool,count])=>{
                const rows=recent.filter(r=>toolLabel(r)===tool),done=rows.filter(r=>r.duration_ms!==null);
                return <button key={tool} onClick={()=>onTool(tool)} className="flex w-full items-center gap-3 rounded-lg p-1 text-xs hover:bg-[var(--wash)]">
                  <strong className="min-w-0 flex-1 truncate text-left font-mono">{tool}</strong><span>{count} {t('次')}</span>
                  <span className="muted w-16 text-right tabular-nums">{done.length?Math.round(done.reduce((n,r)=>n+r.duration_ms!,0)/done.length)+' ms':'—'}</span>
                  <span className={rows.some(failed)?'text-red-500':'muted'}>{t('異常')} {rows.filter(failed).length}</span>
                </button>;
              })}
            </section>}
          </div>
          <section className="flex min-w-0 flex-col gap-2">
            <div className="flex items-baseline justify-between px-1">
              <div className="flex items-baseline gap-2">
                <h2 className="text-xs font-semibold tracking-wide text-[#6E6E73] dark:text-[#98989D]">{t('即時請求')}</h2>
                <span className="text-xs text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                  {t('最近')} {recent.length} {t('筆')}
                </span>
              </div>
              <GlassButton size="sm" pull={false} material="tinted"
                type="button"
                onClick={()=>onOpenTraffic()}
                className="chip link"
              >
                {t('查看流量')}
                <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
              </GlassButton>
            </div>

            <div className="max-h-[min(70dvh,720px)] panel divide-y divide-black/5 overflow-y-auto dark:divide-white/10">
              {recent.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  {t('目前尚無 MCP 工具呼叫流量。')}
                </div>
              ) : (
                recent.map(req => {
                  const st = requestStatus[req.status] ?? requestStatus.error;
                  return (
                    <button
                      key={req.request_id}
                      type="button"
                      onClick={() => onSelectRequest(req)}
                      className="overview-row flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={`size-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2">
                            <span className="truncate font-mono text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                              {req.tool}
                              {req.action ? `.${req.action}` : ''}
                            </span>
                            <span className="truncate text-xs text-[#6E6E73] dark:text-[#98989D]">{req.channel_name}</span>
                          </div>
                          <div className="mt-1 truncate text-[13px] text-[#86868B] dark:text-[#8E8E93]">
                            {req.error_code || describeRequest(req, translateLabel).command}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-xs text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                        <div>{req.duration_ms !== null ? `${req.duration_ms} ms` : st.label}</div>
                        <div className="text-xs text-[#86868B] dark:text-[#8E8E93]">{formatTime(req.started_at)}</div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
