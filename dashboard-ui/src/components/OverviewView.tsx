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
import { GlassCard } from '@/components/liquid-glass';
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
  if (status === 'running') return { dot: 'bg-sky-500 dark:bg-sky-400', label: '執行中' };
  if (status === 'completed') return { dot: 'bg-emerald-500 dark:bg-emerald-400', label: '成功' };
  if (status === 'blocked_frozen') return { dot: 'bg-amber-500 dark:bg-amber-400', label: '急停阻擋' };
  if (status === 'blocked_paused') return { dot: 'bg-amber-500 dark:bg-amber-400', label: '已熔斷' };
  if (status === 'aborted') return { dot: 'bg-rose-500 dark:bg-rose-400', label: '已中止' };
  return { dot: 'bg-rose-600 dark:bg-rose-500', label: '失敗' };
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

  const kpis = [
    {
      label: '在線通道',
      value: summary.online_channels,
      total: summary.total_channels,
      hint: `共 ${summary.online_instances} 個在線實例`,
      icon: ServerStack01Icon,
      accent: 'text-[#0A84FF]',
      onClick: onOpenChannels,
    },
    {
      label: '運作中工作階段',
      value: summary.active_sessions,
      total: null,
      hint: '進行中的客戶端連線',
      icon: Layers01Icon,
      accent: 'text-emerald-600 dark:text-emerald-400',
      onClick: onOpenSessions,
    },
    {
      label: '執行中工具',
      value: summary.in_flight_tools,
      total: null,
      hint: `累計處理 ${summary.total_requests} 筆請求`,
      icon: Activity01Icon,
      accent: 'text-amber-600 dark:text-amber-400',
      onClick: onOpenTraffic,
    },
    {
      label: '背景工作',
      value: summary.running_jobs,
      total: null,
      hint: `${summary.downstream_connections} 個下游 MCP`,
      icon: CpuIcon,
      accent: 'text-violet-600 dark:text-violet-400',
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
        className="flex w-full cursor-pointer items-center justify-between gap-4 rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-3 text-left transition hover:border-neutral-300 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-[#3291FF] dark:border-white/10 dark:bg-[#192130] dark:hover:border-white/20 dark:hover:bg-[#1f293b]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            className={`size-2.5 shrink-0 rounded-full ${
              ch.paused ? 'bg-amber-500 dark:bg-amber-400' : isOnline ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-neutral-400 dark:bg-neutral-500'
            }`}
            title={ch.paused ? '已熔斷阻擋' : isOnline ? '在線運作中' : '目前離線'}
          />
          <HugeiconsIcon
            icon={ch.kind === 'http_cloudflare' ? Globe02Icon : ComputerTerminal01Icon}
            className="size-4 shrink-0 text-neutral-500 dark:text-white/65"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-semibold text-neutral-900 dark:text-white">{ch.name}</span>
              <span className="inline-flex shrink-0 items-center rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:border-white/12 dark:bg-white/8 dark:text-white/80">
                {kindLabel(ch.kind, ch.managed)}
              </span>
              {ch.paused ? (
                <span className="inline-flex shrink-0 items-center rounded-full border border-amber-500/35 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200">
                  已熔斷
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-neutral-500 tabular-nums dark:text-white/60">
              <span className="truncate">{ch.channel_id}</span>
              {port ? <span>:{port}</span> : null}
              {live.length > 0 ? <span>PID {live.map(i => i.pid).join(', ')}</span> : <span>{isOnline ? '服務運作中' : '離線'}</span>}
            </div>
          </div>
        </div>

        <div className="grid shrink-0 grid-cols-3 gap-4 text-right text-xs tabular-nums">
          <div>
            <div className="font-semibold text-neutral-900 dark:text-white">{sessions}</div>
            <div className="text-[11px] text-neutral-500 dark:text-white/60">工作階段</div>
          </div>
          <div>
            <div className="font-semibold text-neutral-900 dark:text-white">{inFlight}</div>
            <div className="text-[11px] text-neutral-500 dark:text-white/60">執行中</div>
          </div>
          <div>
            <div className="font-semibold text-neutral-900 dark:text-white">{jobs}</div>
            <div className="text-[11px] text-neutral-500 dark:text-white/60">背景工作</div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 lg:overflow-hidden">
      <h1 className="sr-only">監控總覽</h1>

      <div className="grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map(item => (
          <button
            key={item.label}
            type="button"
            onClick={item.onClick}
            className="cursor-pointer rounded-3xl text-left focus-visible:outline-2 focus-visible:outline-[#3291FF]"
          >
            <GlassCard className="flex h-full items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <div className="text-xs font-medium text-neutral-600 dark:text-white/70">{item.label}</div>
                <div className="mt-1 flex items-baseline gap-1.5 text-2xl font-semibold text-neutral-900 tabular-nums dark:text-white">
                  <span>{item.value}</span>
                  {item.total !== null ? <span className="text-sm font-normal text-neutral-400 dark:text-white/55">/ {item.total}</span> : null}
                </div>
                <div className="mt-1 truncate text-[11px] text-neutral-500 dark:text-white/60">{item.hint}</div>
              </div>
              <HugeiconsIcon icon={item.icon} className={`size-6 shrink-0 ${item.accent}`} />
            </GlassCard>
          </button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <section className="flex min-h-64 flex-col rounded-2xl border border-neutral-200 bg-white p-4 lg:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-white">通道狀態</h2>
              <span className="text-xs text-neutral-500 tabular-nums dark:text-white/60">
                在線通道 {summary.online_channels} / {channels.length} · 在線實例 {summary.online_instances} / {instances.length}
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenChannels}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#0A84FF] transition hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-[#3291FF] dark:text-sky-300 dark:hover:bg-white/8 dark:hover:text-sky-200"
            >
              管理通道
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-x-hidden overflow-y-auto pr-1">
            {channels.length === 0 ? (
              <div className="grid flex-1 place-items-center py-8 text-xs text-neutral-500 dark:text-white/60">
                尚無通道紀錄，可點擊右上角「新增通道」或前往「通道」頁匯入本機自啟動設定。
              </div>
            ) : (
              <>
                {managedChannels.map(renderChannelRow)}
                {externalChannels.length > 0 ? (
                  <>
                    <div className="mt-1 px-1 text-[11px] font-medium text-neutral-500 dark:text-white/60">
                      外部偵測到的本機實例（未納管）
                    </div>
                    {externalChannels.map(renderChannelRow)}
                  </>
                ) : null}
              </>
            )}
          </div>
        </section>

        <section className="flex min-h-64 flex-col rounded-2xl border border-neutral-200 bg-white p-4 lg:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-white">最新即時請求</h2>
              <span className="text-xs text-neutral-500 tabular-nums dark:text-white/60">
                顯示最新 {recent.length} 筆 · 累計 {summary.total_requests} 筆
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenTraffic}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#0A84FF] transition hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-[#3291FF] dark:text-sky-300 dark:hover:bg-white/8 dark:hover:text-sky-200"
            >
              查看全部
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-hidden overflow-y-auto pr-1">
            {recent.length === 0 ? (
              <div className="grid flex-1 place-items-center py-8 text-xs text-neutral-500 dark:text-white/60">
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
                    className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-neutral-200/80 bg-neutral-50 px-3 py-2 text-left transition hover:border-neutral-300 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-[#3291FF] dark:border-white/5 dark:bg-[#192130] dark:hover:border-white/15 dark:hover:bg-[#1f293b]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`size-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-medium text-neutral-900 dark:text-white">
                            {req.tool}
                            {req.action ? `.${req.action}` : ''}
                          </span>
                          <span className="truncate text-[11px] text-neutral-500 dark:text-white/60">{req.channel_name}</span>
                        </div>
                        <div className="truncate font-mono text-[11px] text-neutral-500 dark:text-white/60">
                          {req.target_summary || req.error_code || '—'}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] text-neutral-600 tabular-nums dark:text-white/65">
                      <div>{req.duration_ms !== null ? `${req.duration_ms} ms` : '執行中'}</div>
                      <div className="text-[10px] text-neutral-400 dark:text-white/55">{formatTime(req.started_at)}</div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
