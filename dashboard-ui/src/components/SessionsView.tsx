import { HugeiconsIcon } from '@hugeicons/react';
import { CpuIcon, Layers01Icon, Plug01Icon, Settings02Icon } from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';
import type { OverviewSnapshot } from '@/types';

type Props = {
  snapshot: OverviewSnapshot;
  onOpenSettings: () => void;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}:${String(rem).padStart(2, '0')}`;
}

function jobStatusText(status: string): string {
  switch (status) {
    case 'running': return '執行中';
    case 'queued': return '排隊中';
    case 'completed': return '已完成';
    case 'failed': return '失敗';
    case 'cancelled': return '已取消';
    default: return status;
  }
}

export function SessionsView({ snapshot, onOpenSettings }: Props) {
  const activeContexts = snapshot.active_contexts.filter(ctx => ctx.state === 'active');
  const { active_jobs, downstream_connections } = snapshot;

  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 lg:overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-sm font-semibold text-neutral-900 dark:text-white">即時連線與運作中資源</h1>
          <p className="mt-0.5 text-xs text-neutral-600 dark:text-white/65">
            即時檢視客戶端工作階段、背景執行程序與下游 MCP 伺服器連線狀態。
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-700 transition hover:border-neutral-300 hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-[#3291FF] dark:border-white/10 dark:bg-[#131924] dark:text-white/75 dark:hover:border-white/20 dark:hover:bg-[#192130] dark:hover:text-white"
        >
          <HugeiconsIcon icon={Settings02Icon} className="size-3.5 text-[#0A84FF] dark:text-sky-300" />
          <span>如需強制中止，請前往「設定 → 危險操作」</span>
        </button>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-3">
        <section className="flex min-h-48 flex-col rounded-2xl border border-neutral-200 bg-white p-4 lg:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
                <HugeiconsIcon icon={Layers01Icon} className="size-4 text-emerald-600 dark:text-emerald-400" />
                運作中工作階段
              </h2>
              <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-white/60">已開啟的 MCP Context 與必讀文件進度</p>
            </div>
            <span className="rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-0.5 font-mono text-xs text-neutral-700 tabular-nums dark:border-white/10 dark:bg-white/6 dark:text-white/75">
              {activeContexts.length}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
            {activeContexts.length === 0 ? (
              <div className="grid min-h-32 flex-1 place-items-center text-xs text-neutral-500 dark:text-white/60">
                目前無運作中工作階段
              </div>
            ) : (
              activeContexts.map(ctx => {
                const ratio = ctx.docs_required > 0 ? Math.min(1, ctx.docs_complete / ctx.docs_required) : 1;
                return (
                  <div key={ctx.context_id} className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#192130]">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-neutral-900 dark:text-white" title={ctx.task}>{ctx.task}</div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-neutral-500 dark:text-white/60" title={ctx.cwd}>{ctx.cwd}</div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-neutral-600 tabular-nums dark:text-white/70">
                      <span className="font-mono text-neutral-500 dark:text-white/65">{ctx.channel_id}</span>
                      <span>
                        必讀文件 {ctx.docs_complete}/{ctx.docs_required} · 剩餘存活 {formatDuration(ctx.expires_at - clockNow)}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-white/10">
                      <div
                        className={`h-full rounded-full transition-all ${ratio >= 1 ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-amber-500 dark:bg-amber-400'}`}
                        style={{ width: `${ratio * 100}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section className="flex min-h-48 flex-col rounded-2xl border border-neutral-200 bg-white p-4 lg:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
                <HugeiconsIcon icon={CpuIcon} className="size-4 text-violet-600 dark:text-violet-400" />
                進行中背景工作
              </h2>
              <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-white/60">透過工具啟動的非同步原生程序</p>
            </div>
            <span className="rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-0.5 font-mono text-xs text-neutral-700 tabular-nums dark:border-white/10 dark:bg-white/6 dark:text-white/75">
              {active_jobs.length}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
            {active_jobs.length === 0 ? (
              <div className="grid min-h-32 flex-1 place-items-center text-xs text-neutral-500 dark:text-white/60">
                目前無進行中背景工作
              </div>
            ) : (
              active_jobs.map(job => (
                <div key={job.job_id} className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#192130]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs font-semibold text-neutral-900 dark:text-white" title={job.executable}>
                        {job.executable}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-neutral-500 dark:text-white/60" title={job.cwd}>{job.cwd}</div>
                    </div>
                    <span className="shrink-0 rounded-full border border-violet-500/30 bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:border-violet-400/30 dark:bg-violet-500/15 dark:text-violet-200">
                      {jobStatusText(job.status)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-neutral-600 tabular-nums dark:text-white/70">
                    <span className="font-mono">
                      工具：{job.tool} · PID {job.pid ?? '—'} · 已執行 {formatDuration(clockNow - job.started_at)}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-white/60">
                    標準輸出 {formatBytes(job.stdout_bytes)} · 錯誤輸出 {formatBytes(job.stderr_bytes)}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="flex min-h-48 flex-col rounded-2xl border border-neutral-200 bg-white p-4 lg:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
                <HugeiconsIcon icon={Plug01Icon} className="size-4 text-[#0A84FF]" />
                下游 MCP 連線
              </h2>
              <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-white/60">由 Union MCP 代理轉接的外部伺服器</p>
            </div>
            <span className="rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-0.5 font-mono text-xs text-neutral-700 tabular-nums dark:border-white/10 dark:bg-white/6 dark:text-white/75">
              {downstream_connections.length}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-1">
            {downstream_connections.length === 0 ? (
              <div className="grid min-h-32 flex-1 place-items-center text-xs text-neutral-500 dark:text-white/60">
                目前無下游 MCP 連線
              </div>
            ) : (
              downstream_connections.map(conn => (
                <div key={conn.connection_id} className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#192130]">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-semibold text-neutral-900 dark:text-white">
                      {conn.server_id} / {conn.instance_id}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-neutral-500 dark:text-white/60" title={conn.project_root}>
                      {conn.project_root}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-neutral-600 tabular-nums dark:text-white/70">
                    <span className="font-mono text-neutral-500 dark:text-white/65">{conn.channel_id}</span>
                    <span>
                      {conn.tool_count} 個工具 · 協議 {conn.protocol_version}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
