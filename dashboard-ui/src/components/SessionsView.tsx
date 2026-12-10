import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowRight01Icon, CpuIcon, Layers01Icon, Plug01Icon } from '@hugeicons/core-free-icons';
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
    <div className="h-full overflow-y-auto px-4 pt-[var(--nav-offset)] pb-10 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-7">
        <div className="flex flex-wrap items-end justify-between gap-2 px-1">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">連線</h1>
            <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
              即時檢視客戶端工作階段、背景程序與下游 MCP 伺服器連線。
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex cursor-pointer items-center gap-0.5 text-xs font-medium text-[#007AFF] transition hover:opacity-75 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#0A84FF]"
          >
            需要強制中止？前往設定頁
            <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Active Sessions */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">
                <HugeiconsIcon icon={Layers01Icon} className="size-3.5" />
                運作中工作階段
              </h2>
              <span className="font-mono text-xs text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                {activeContexts.length}
              </span>
            </div>

            <div className="divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
              {activeContexts.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前無運作中工作階段
                </div>
              ) : (
                activeContexts.map(ctx => {
                  const ratio = ctx.docs_required > 0 ? Math.min(1, ctx.docs_complete / ctx.docs_required) : 1;
                  return (
                    <div key={ctx.context_id} className="flex flex-col gap-2.5 px-4 py-3.5">
                      <div className="flex items-start gap-2.5">
                        <span className={`mt-1.5 size-2 shrink-0 rounded-full ${ratio >= 1 ? 'bg-[#34C759]' : 'bg-[#FF9500]'}`} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]" title={ctx.task}>
                            {ctx.task}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]" title={ctx.cwd}>
                            {ctx.cwd}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1 pl-4.5 text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                        <span className="font-mono">{ctx.channel_id}</span>
                        <span>
                          必讀文件 {ctx.docs_complete}/{ctx.docs_required} · 剩餘存活 {formatDuration(ctx.expires_at - clockNow)}
                        </span>
                      </div>
                      <div className="ml-4.5 h-1 overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.1]">
                        <div
                          className={`h-full rounded-full transition-all ${ratio >= 1 ? 'bg-[#34C759]' : 'bg-[#007AFF] dark:bg-[#0A84FF]'}`}
                          style={{ width: `${ratio * 100}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Active Jobs */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">
                <HugeiconsIcon icon={CpuIcon} className="size-3.5" />
                進行中背景工作
              </h2>
              <span className="font-mono text-xs text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                {active_jobs.length}
              </span>
            </div>

            <div className="divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
              {active_jobs.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前無進行中背景工作
                </div>
              ) : (
                active_jobs.map(job => (
                  <div key={job.job_id} className="flex flex-col gap-2 px-4 py-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                        <div className="min-w-0">
                          <div className="truncate font-mono text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]" title={job.executable}>
                            {job.executable}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]" title={job.cwd}>
                            {job.cwd}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                        {jobStatusText(job.status)}
                      </span>
                    </div>
                    <div className="pl-4.5 font-mono text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                      工具 {job.tool} · PID {job.pid ?? '—'} · 已執行 {formatDuration(clockNow - job.started_at)}
                    </div>
                    <div className="pl-4.5 font-mono text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                      標準輸出 {formatBytes(job.stdout_bytes)} · 錯誤輸出 {formatBytes(job.stderr_bytes)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Downstream MCP */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">
                <HugeiconsIcon icon={Plug01Icon} className="size-3.5" />
                下游 MCP 連線
              </h2>
              <span className="font-mono text-xs text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                {downstream_connections.length}
              </span>
            </div>

            <div className="divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
              {downstream_connections.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前無下游 MCP 連線
                </div>
              ) : (
                downstream_connections.map(conn => (
                  <div key={conn.connection_id} className="flex flex-col gap-1.5 px-4 py-3.5">
                    <div className="flex items-start gap-2.5">
                      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-[#34C759]" />
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {conn.server_id} / {conn.instance_id}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]" title={conn.project_root}>
                          {conn.project_root}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1 pl-4.5 text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                      <span className="font-mono">{conn.channel_id}</span>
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
    </div>
  );
}
