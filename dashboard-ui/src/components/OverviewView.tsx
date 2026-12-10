import { HugeiconsIcon } from '@hugeicons/react';
import {
  Activity01Icon,
  ComputerTerminal01Icon,
  CpuIcon,
  Globe02Icon,
  Layers01Icon,
  PlayIcon,
  ReloadIcon,
  ServerStack01Icon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassCard,
} from '@/components/liquid-glass';
import { Switch } from '@/components/liquid-glass/controls/Switch';
import type { ChannelKind, ChannelView, OverviewSnapshot, RequestView } from '@/types';

type Props = {
  snapshot: OverviewSnapshot;
  onToggleChannelPause: (channelId: string, paused: boolean) => Promise<void>;
  onServiceAction: (channelId: string, action: 'start' | 'stop' | 'restart') => Promise<void>;
  onSelectRequest: (req: RequestView) => void;
};

function kindBadge(kind: ChannelKind, managed: boolean): string {
  if (!managed) return 'ADHOC';
  if (kind === 'http_cloudflare') return 'HTTP';
  if (kind === 'stdio_openai_tunnel') return 'OPENAI';
  return 'STDIO';
}

function statusDotClass(status: RequestView['status']): string {
  if (status === 'running') return 'bg-sky-400';
  if (status === 'completed') return 'bg-emerald-400';
  if (status === 'blocked_frozen' || status === 'blocked_paused') return 'bg-amber-400';
  return 'bg-rose-500';
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-TW', { hour12: false });
}

export function OverviewView({
  snapshot,
  onToggleChannelPause,
  onServiceAction,
  onSelectRequest,
}: Props) {
  const { summary, channels, instances, active_contexts, active_jobs } = snapshot;
  const requests = snapshot.recent_requests ?? [];

  const instancesByChannel = new Map<string, typeof instances>();
  for (const inst of instances) {
    if (inst.status === 'offline') continue;
    const list = instancesByChannel.get(inst.channel_id) ?? [];
    list.push(inst);
    instancesByChannel.set(inst.channel_id, list);
  }

  const contextsByChannel = new Map<string, number>();
  for (const ctx of active_contexts) {
    if (ctx.state === 'active') contextsByChannel.set(ctx.channel_id, (contextsByChannel.get(ctx.channel_id) ?? 0) + 1);
  }

  const jobsByChannel = new Map<string, number>();
  for (const job of active_jobs) {
    if (job.status === 'running' || job.status === 'queued') {
      jobsByChannel.set(job.channel_id, (jobsByChannel.get(job.channel_id) ?? 0) + 1);
    }
  }

  const kpis = [
    { label: '在線通道', value: summary.online_channels, total: summary.total_channels, icon: ServerStack01Icon, accent: 'text-sky-400' },
    { label: '運作 Session', value: summary.active_sessions, total: null, icon: Layers01Icon, accent: 'text-emerald-400' },
    { label: '執行中工具', value: summary.in_flight_tools, total: null, icon: Activity01Icon, accent: 'text-amber-400' },
    { label: '背景 Job', value: summary.running_jobs, total: null, icon: CpuIcon, accent: 'text-violet-400' },
  ];

  const renderChannelRow = (ch: ChannelView) => {
    const live = instancesByChannel.get(ch.channel_id) ?? [];
    const inFlight = live.reduce((acc, item) => acc + item.metrics.in_flight_tools, 0);
    const sessions = contextsByChannel.get(ch.channel_id) ?? 0;
    const jobs = jobsByChannel.get(ch.channel_id) ?? 0;
    const isOnline = live.length > 0 || ch.service_statuses.some(s => s.running);
    const hasServices = ch.service_names.length > 0;
    const port = typeof ch.config.port === 'number' ? ch.config.port : null;

    return (
      <div
        key={ch.channel_id}
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={`size-2.5 shrink-0 rounded-full ${
              ch.paused ? 'bg-amber-400' : isOnline ? 'bg-emerald-400' : 'bg-neutral-600'
            }`}
          />
          <HugeiconsIcon
            icon={ch.kind === 'http_cloudflare' ? Globe02Icon : ComputerTerminal01Icon}
            className="size-4 shrink-0 text-white/60"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-white">{ch.name}</span>
              <span className="inline-flex shrink-0 items-center rounded-full border border-white/12 bg-white/8 px-2 py-0.5 font-mono text-[10px] font-medium text-white/75">
                {kindBadge(ch.kind, ch.managed)}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-3 font-mono text-[11px] text-white/45 tabular-nums">
              <span>{ch.channel_id}</span>
              {port ? <span>:{port}</span> : null}
              {live.length > 0 ? <span>PID {live.map(i => i.pid).join(',')}</span> : null}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-5">
          <div className="flex items-center gap-4 text-xs tabular-nums">
            <div className="text-right">
              <div className="font-semibold text-white">{sessions}</div>
              <div className="text-[10px] text-white/40">SES</div>
            </div>
            <div className="text-right">
              <div className="font-semibold text-white">{inFlight}</div>
              <div className="text-[10px] text-white/40">RUN</div>
            </div>
            <div className="text-right">
              <div className="font-semibold text-white">{jobs}</div>
              <div className="text-[10px] text-white/40">JOB</div>
            </div>
          </div>

          <Switch
            size="sm"
            label=""
            color="#34c759"
            checked={!ch.paused}
            onChange={checked => void onToggleChannelPause(ch.channel_id, !checked)}
          />

          {hasServices ? (
            <GlassButtonGroup aria-label={`${ch.name} 服務控制`} size="sm" material="clear">
              <GlassButtonGroupItem
                aria-label="啟動服務"
                className="px-0"
                onClick={() => void onServiceAction(ch.channel_id, 'start')}
              >
                <HugeiconsIcon icon={PlayIcon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                aria-label="重啟服務"
                className="px-0"
                onClick={() => void onServiceAction(ch.channel_id, 'restart')}
              >
                <HugeiconsIcon icon={ReloadIcon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                aria-label="停止服務"
                className="px-0"
                onClick={() => void onServiceAction(ch.channel_id, 'stop')}
              >
                <HugeiconsIcon icon={StopIcon} />
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 p-3">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map(item => (
          <GlassCard key={item.label} className="flex items-center justify-between px-5 py-4">
            <div>
              <div className="text-xs font-medium text-white/55">{item.label}</div>
              <div className="mt-1 text-3xl font-semibold tracking-tight text-white tabular-nums">
                {item.value}
                {item.total !== null ? (
                  <span className="ml-1 text-base font-normal text-white/35">/{item.total}</span>
                ) : null}
              </div>
            </div>
            <HugeiconsIcon icon={item.icon} className={`size-6 ${item.accent}`} />
          </GlassCard>
        ))}
      </section>

      <section className="grid min-h-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-semibold text-white">通道狀態</span>
            <span className="font-mono text-xs text-white/45 tabular-nums">
              {summary.online_instances} / {instances.length}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto pr-1">
            {channels.length === 0 ? (
              <div className="grid flex-1 place-items-center text-xs text-white/40">尚無運作或登記通道</div>
            ) : (
              channels.map(renderChannelRow)
            )}
          </div>
        </div>

        <aside className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-semibold text-white">即時請求</span>
            <span className="font-mono text-xs text-white/45 tabular-nums">{summary.total_requests}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-auto pr-1">
            {requests.length === 0 ? (
              <div className="grid flex-1 place-items-center text-xs text-white/40">等待流量</div>
            ) : (
              requests.slice(0, 40).map(req => (
                <button
                  key={req.request_id}
                  type="button"
                  onClick={() => onSelectRequest(req)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-transparent bg-white/[0.025] px-3 py-2 text-left transition-colors hover:border-white/10 hover:bg-white/[0.06]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={`size-2 shrink-0 rounded-full ${statusDotClass(req.status)}`} />
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs text-white">
                        {req.tool}
                        {req.action ? <span className="text-white/50">.{req.action}</span> : null}
                      </div>
                      <div className="truncate text-[11px] text-white/45">
                        {req.channel_name}
                        {req.target_summary ? ` · ${req.target_summary}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-[11px] text-white/50 tabular-nums">
                    <div>{req.duration_ms !== null ? `${req.duration_ms}ms` : '...'}</div>
                    <div className="text-[10px] text-white/35">{formatTime(req.started_at)}</div>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>
      </section>
    </div>
  );
}
