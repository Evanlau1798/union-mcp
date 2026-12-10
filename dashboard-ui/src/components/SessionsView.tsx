import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel01Icon, CpuIcon, Layers01Icon, Plug01Icon, StopIcon, Unlink02Icon } from '@hugeicons/core-free-icons';
import { GlassButton } from '@/components/liquid-glass';
import type { OverviewSnapshot } from '@/types';

type Props = {
  snapshot: OverviewSnapshot;
  onCloseContext: (contextId: string, backendInstance: string) => Promise<void>;
  onCancelJob: (jobId: string, backendInstance: string) => Promise<void>;
  onDisconnectMcp: (backendInstance: string, serverId: string, instanceId: string) => Promise<void>;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ttlRemaining(expiresAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}:${String(rem).padStart(2, '0')}`;
}

export function SessionsView({ snapshot, onCloseContext, onCancelJob, onDisconnectMcp }: Props) {
  const { active_contexts, active_jobs, downstream_connections, timestamp } = snapshot;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-3">
      <section className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="flex items-center gap-2 text-sm font-semibold text-white">
            <HugeiconsIcon icon={Layers01Icon} className="size-4 text-emerald-400" />
            Sessions
          </span>
          <span className="font-mono text-xs text-white/45 tabular-nums">{active_contexts.length}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto pr-1">
          {active_contexts.length === 0 ? (
            <div className="grid flex-1 place-items-center text-xs text-white/40">無運作中 Session</div>
          ) : (
            active_contexts.map(ctx => {
              const ratio = ctx.docs_required > 0 ? Math.min(1, ctx.docs_complete / ctx.docs_required) : 1;
              return (
                <div key={ctx.context_id} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-white">{ctx.task}</div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-white/45">{ctx.cwd}</div>
                    </div>
                    <GlassButton
                      size="sm"
                      aria-label="關閉 Session"
                      className="w-8 shrink-0 !px-0"
                      icon={<HugeiconsIcon icon={Cancel01Icon} />}
                      onClick={() => void onCloseContext(ctx.context_id, ctx.backend_instance)}
                    />
                  </div>
                  <div className="flex items-center justify-between font-mono text-[11px] text-white/55 tabular-nums">
                    <span>{ctx.channel_id}</span>
                    <span>
                      DOC {ctx.docs_complete}/{ctx.docs_required} · TTL {ttlRemaining(ctx.expires_at, timestamp)}
                    </span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full rounded-full ${ratio >= 1 ? 'bg-emerald-400' : 'bg-amber-400'}`}
                      style={{ width: `${ratio * 100}%` }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="flex items-center gap-2 text-sm font-semibold text-white">
            <HugeiconsIcon icon={CpuIcon} className="size-4 text-violet-400" />
            Jobs
          </span>
          <span className="font-mono text-xs text-white/45 tabular-nums">{active_jobs.length}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto pr-1">
          {active_jobs.length === 0 ? (
            <div className="grid flex-1 place-items-center text-xs text-white/40">無背景工作</div>
          ) : (
            active_jobs.map(job => (
              <div key={job.job_id} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-semibold text-white">{job.executable}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-white/45">{job.cwd}</div>
                  </div>
                  <GlassButton
                    size="sm"
                    material="tinted"
                    aria-label="取消工作"
                    className="w-8 shrink-0 bg-rose-600 !px-0 text-white"
                    icon={<HugeiconsIcon icon={StopIcon} />}
                    onClick={() => void onCancelJob(job.job_id, job.backend_instance)}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11px] text-white/55 tabular-nums">
                  <span>
                    {job.status} · PID {job.pid ?? '—'}
                  </span>
                  <span>
                    OUT {formatBytes(job.stdout_bytes)} / ERR {formatBytes(job.stderr_bytes)}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="flex items-center gap-2 text-sm font-semibold text-white">
            <HugeiconsIcon icon={Plug01Icon} className="size-4 text-sky-400" />
            Downstream MCP
          </span>
          <span className="font-mono text-xs text-white/45 tabular-nums">{downstream_connections.length}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto pr-1">
          {downstream_connections.length === 0 ? (
            <div className="grid flex-1 place-items-center text-xs text-white/40">無下游 MCP 連線</div>
          ) : (
            downstream_connections.map(conn => (
              <div key={conn.connection_id} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-semibold text-white">
                      {conn.server_id} / {conn.instance_id}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-white/45">{conn.project_root}</div>
                  </div>
                  <GlassButton
                    size="sm"
                    aria-label="斷開下游連線"
                    className="w-8 shrink-0 !px-0"
                    icon={<HugeiconsIcon icon={Unlink02Icon} />}
                    onClick={() => void onDisconnectMcp(conn.backend_instance, conn.server_id, conn.instance_id)}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11px] text-white/55 tabular-nums">
                  <span>{conn.channel_id}</span>
                  <span>
                    {conn.tool_count} tools · {conn.protocol_version}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
