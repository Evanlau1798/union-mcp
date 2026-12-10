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
  snapshot: OverviewSnapshot;
  onSelectRequest: (req: RequestView) => void;
  onOpenTraffic: () => void;
  onOpenChannels: () => void;
  onOpenSessions: () => void;
};

function kindLabel(kind: ChannelKind, managed: boolean): string {
  if (!managed) return '外部實例';
  if (kind === 'http_cloudflare') return 'HTTP 遠端';
  if (kind === 'stdio_openai_tunnel') return 'OpenAI 通道';
  return '本機 Stdio';
}

function requestStatusStyle(status: RequestView['status']): { dot: string; label: string } {
  if (status === 'running') return { dot: 'bg-[#007AFF] dark:bg-[#0A84FF]', label: '執行中' };
  if (status === 'completed') return { dot: 'bg-[#34C759]', label: '成功' };
  if (status === 'blocked_frozen') return { dot: 'bg-[#FF9500]', label: '急停阻擋' };
  if (status === 'blocked_paused') return { dot: 'bg-[#FF9500]', label: '已熔斷' };
  if (status === 'aborted') return { dot: 'bg-[#FF3B30] dark:bg-[#FF453A]', label: '已中止' };
  return { dot: 'bg-[#FF3B30] dark:bg-[#FF453A]', label: '失敗' };
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-TW', { hour12: false });
}

export function OverviewView({
  snapshot,
  onSelectRequest,
  onOpenTraffic,
  onOpenChannels,
  onOpenSessions,
}: Props) {
  const { summary, channels, instances, active_contexts, active_jobs } = snapshot;
  const recent = (snapshot.recent_requests ?? []).slice(0, 40);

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

  const managedChannels = channels.filter(c => c.managed);
  const externalChannels = channels.filter(c => !c.managed);

  const metrics = [
    {
      label: '在線通道',
      value: summary.online_channels,
      total: summary.total_channels,
      hint: `${summary.online_instances} 個在線實例`,
      icon: ServerStack01Icon,
      onClick: onOpenChannels,
    },
    {
      label: '運作中工作階段',
      value: summary.active_sessions,
      total: null,
      hint: '進行中的客戶端連線',
      icon: Layers01Icon,
      onClick: onOpenSessions,
    },
    {
      label: '執行中工具',
      value: summary.in_flight_tools,
      total: null,
      hint: `累計 ${summary.total_requests} 筆請求`,
      icon: Activity01Icon,
      onClick: onOpenTraffic,
    },
    {
      label: '背景工作',
      value: summary.running_jobs,
      total: null,
      hint: `${summary.downstream_connections} 個下游 MCP`,
      icon: CpuIcon,
      onClick: onOpenSessions,
    },
  ];

  const renderChannelRow = (ch: ChannelView) => {
    const live = instancesByChannel.get(ch.channel_id) ?? [];
    const inFlight = live.reduce((acc, item) => acc + item.metrics.in_flight_tools, 0);
    const sessions = contextsByChannel.get(ch.channel_id) ?? 0;
    const jobs = jobsByChannel.get(ch.channel_id) ?? 0;
    const isOnline = live.length > 0 || ch.service_statuses.some(s => s.running);
    const port = typeof ch.config.port === 'number' ? ch.config.port : null;

    return (
      <button
        key={ch.channel_id}
        type="button"
        onClick={onOpenChannels}
        className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-3.5 text-left transition hover:bg-black/[0.025] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#007AFF] dark:hover:bg-white/[0.03]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={`size-2 shrink-0 rounded-full ${
              ch.paused ? 'bg-[#FF9500]' : isOnline ? 'bg-[#34C759]' : 'bg-[#AEAEB2] dark:bg-[#636366]'
            }`}
            title={ch.paused ? '已熔斷阻擋' : isOnline ? '在線運作中' : '離線'}
          />
          <HugeiconsIcon
            icon={ch.kind === 'http_cloudflare' ? Globe02Icon : ComputerTerminal01Icon}
            className="size-4 shrink-0 text-[#6E6E73] dark:text-[#98989D]"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ch.name}</span>
              <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                {kindLabel(ch.kind, ch.managed)}
                {ch.paused ? ' · 已熔斷' : ''}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">
              <span className="truncate">{ch.channel_id}</span>
              {port ? <span>:{port}</span> : null}
              <span>{live.length > 0 ? `PID ${live.map(i => i.pid).join(', ')}` : isOnline ? '服務運作中' : '離線'}</span>
            </div>
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-3 gap-5 text-right text-xs tabular-nums">
          <div>
            <div className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{sessions}</div>
            <div className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">工作階段</div>
          </div>
          <div>
            <div className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{inFlight}</div>
            <div className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">執行中</div>
          </div>
          <div>
            <div className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{jobs}</div>
            <div className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">背景工作</div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="h-full overflow-y-auto px-4 pt-[var(--nav-offset)] pb-10 sm:px-6">
      <div className="mx-auto flex max-w-[1760px] flex-col gap-7">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">總覽</h1>
          <span className="text-xs text-[#6E6E73] tabular-nums dark:text-[#98989D]">
            在線通道 {summary.online_channels} / {channels.length} · 在線實例 {summary.online_instances} / {instances.length}
          </span>
        </div>

        <section aria-label="關鍵運作指標" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {metrics.map(item=><GlassCard key={item.label} material="tinted" className="rounded-2xl bg-white p-0 dark:bg-[#1C1C1E]">
            <button type="button" onClick={item.onClick} className="flex w-full flex-col gap-2 p-5 text-left">
              <div className="flex w-full justify-between gap-2 text-xs text-[#86868B]"><span>{item.label}</span><HugeiconsIcon icon={item.icon} className="size-4"/></div>
              <strong className="text-3xl tabular-nums">{item.value}{item.total!==null&&<span className="ml-1 text-sm font-normal text-[#86868B]">/ {item.total}</span>}</strong>
              <span className="text-[11px] text-[#86868B]">{item.hint}</span>
            </button>
          </GlassCard>)}
        </section>
        <section aria-label="資源狀態" className="grid gap-3 sm:grid-cols-2">
          <GlassCard material="tinted" className="rounded-2xl bg-white p-4 dark:bg-[#1C1C1E]"><h2 className="text-xs text-[#86868B]">執行容量</h2><p className="mt-2 text-sm">使用 {instances.filter(i=>i.status!=='offline').reduce((n,i)=>n+i.metrics.active_run_slots,0)} / {instances.filter(i=>i.status!=='offline').reduce((n,i)=>n+i.metrics.max_concurrent_runs,0)} 個名額 · 排隊 {instances.filter(i=>i.status!=='offline').reduce((n,i)=>n+i.metrics.queued_jobs,0)}</p></GlassCard>
          <GlassCard material="tinted" className="rounded-2xl bg-white p-4 dark:bg-[#1C1C1E]"><h2 className="text-xs text-[#86868B]">近期請求狀態（最新 {recent.length} 筆）</h2><p className="mt-2 text-sm">執行中 {recent.filter(r=>r.status==='running').length} · 成功 {recent.filter(r=>r.status==='completed').length} · 異常 {recent.filter(r=>!['running','completed'].includes(r.status)).length}</p></GlassCard>
        </section>

        {/* Two Single-Layer Grouped Inset Lists */}
        <div className="grid grid-cols-1 gap-7 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <section className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between px-1">
              <h2 className="text-xs font-semibold tracking-wide text-[#6E6E73] dark:text-[#98989D]">通道狀態</h2>
              <button
                type="button"
                onClick={onOpenChannels}
                className="inline-flex cursor-pointer items-center gap-0.5 text-xs font-medium text-[#007AFF] transition hover:opacity-75 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#0A84FF]"
              >
                管理通道
                <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
              </button>
            </div>

            <div className="divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
              {channels.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  尚無通道紀錄，可點擊右上角「+」新增通道或至「通道」頁匯入本機自啟動設定。
                </div>
              ) : (
                <>
                  {managedChannels.map(renderChannelRow)}
                  {externalChannels.length > 0 ? (
                    <>
                      <div className="bg-[#F5F5F7]/70 px-5 py-2 text-[11px] font-medium text-[#6E6E73] dark:bg-white/[0.025] dark:text-[#98989D]">
                        外部偵測到的本機實例（未納管）
                      </div>
                      {externalChannels.map(renderChannelRow)}
                    </>
                  ) : null}
                </>
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between px-1">
              <div className="flex items-baseline gap-2">
                <h2 className="text-xs font-semibold tracking-wide text-[#6E6E73] dark:text-[#98989D]">最新即時請求</h2>
                <span className="text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                  最新 {recent.length} 筆 · 累計 {summary.total_requests} 筆
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenTraffic}
                className="inline-flex cursor-pointer items-center gap-0.5 text-xs font-medium text-[#007AFF] transition hover:opacity-75 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#0A84FF]"
              >
                查看全部
                <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
              </button>
            </div>

            <div className="max-h-[540px] divide-y divide-black/[0.07] overflow-y-auto rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
              {recent.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前尚無 MCP 工具呼叫流量。
                </div>
              ) : (
                recent.map(req => {
                  const st = requestStatusStyle(req.status);
                  return (
                    <button
                      key={req.request_id}
                      type="button"
                      onClick={() => onSelectRequest(req)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-black/[0.025] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#007AFF] dark:hover:bg-white/[0.03]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={`size-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2">
                            <span className="font-mono text-xs font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                              {req.tool}
                              {req.action ? `.${req.action}` : ''}
                            </span>
                            <span className="truncate text-[11px] text-[#6E6E73] dark:text-[#98989D]">{req.channel_name}</span>
                          </div>
                          <div className="truncate font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                            {req.target_summary || req.error_code || '—'}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                        <div>{req.duration_ms !== null ? `${req.duration_ms} ms` : '執行中'}</div>
                        <div className="text-[10px] text-[#86868B] dark:text-[#8E8E93]">{formatTime(req.started_at)}</div>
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
