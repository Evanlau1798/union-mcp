import { HugeiconsIcon } from '@hugeicons/react';
import {
  Alert02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  ComputerTerminal01Icon,
  Copy01Icon,
  CpuIcon,
  Layers01Icon,
  Moon02Icon,
  Plug01Icon,
  ServerStack01Icon,
  Shield01Icon,
  ShutDownIcon,
  StopIcon,
  Sun03Icon,
  Unlink02Icon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { GlassButton, GlassTabs } from '@/components/liquid-glass';
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ThemeMode } from '@/theme';
import type { AuthState, ChannelKind, ChannelView, OverviewSnapshot } from '@/types';

type Props = {
  auth: AuthState;
  theme: ThemeMode;
  onThemeChange: (next: ThemeMode) => void;
  snapshot: OverviewSnapshot;
  onToggleFreeze: (freeze: boolean) => Promise<void>;
  onToggleChannelPause: (channelId: string, paused: boolean) => Promise<void>;
  onCloseContext: (contextId: string, backendInstance: string) => Promise<void>;
  onCancelJob: (jobId: string, backendInstance: string) => Promise<void>;
  onDisconnectMcp: (backendInstance: string, serverId: string, instanceId: string) => Promise<void>;
  onSystemShutdown: () => Promise<void>;
};

type ConfirmSpec = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive: boolean;
};

function channelKindText(kind: ChannelKind, managed: boolean): string {
  if (!managed) return '外部實例';
  if (kind === 'http_cloudflare') return 'HTTP 遠端通道';
  if (kind === 'stdio_openai_tunnel') return 'OpenAI 通道';
  return '本機 Stdio';
}

function commandActionText(action: string): string {
  switch (action) {
    case 'close_context': return '強制關閉工作階段';
    case 'cancel_job': return '強制取消背景工作';
    case 'disconnect_mcp': return '斷開下游 MCP';
    case 'cancel_all_jobs': return '全域中止背景工作';
    case 'shutdown_instance': return '關閉 MCP 實例';
    default: return action;
  }
}

function commandStatusBadge(status: string): { label: string; cls: string } {
  if (status === 'acked') {
    return {
      label: '已確認',
      cls: 'border-emerald-600/25 bg-emerald-50 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200',
    };
  }
  if (status === 'failed') {
    return {
      label: '失敗',
      cls: 'border-rose-600/25 bg-rose-50 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200',
    };
  }
  return {
    label: '待執行',
    cls: 'border-amber-600/25 bg-amber-50 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200',
  };
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-TW', { hour12: false });
}

export function SettingsView({
  auth,
  theme,
  onThemeChange,
  snapshot,
  onToggleFreeze,
  onToggleChannelPause,
  onCloseContext,
  onCancelJob,
  onDisconnectMcp,
  onSystemShutdown,
}: Props) {
  const [confirmDialog] = useState(() => createConfirm());
  const [confirmSpec, setConfirmSpec] = useState<ConfirmSpec>({
    title: '',
    description: '',
    confirmLabel: '確認',
    destructive: true,
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const frozen = snapshot.control_state.global_freeze;
  const activeContexts = snapshot.active_contexts.filter(ctx => ctx.state === 'active');
  const activeJobs = snapshot.active_jobs;
  const downstream = snapshot.downstream_connections;
  const recentCommands = snapshot.recent_commands.slice(0, 10);

  const onlineInstanceChannels = new Set(
    snapshot.instances.filter(item => item.status !== 'offline').map(item => item.channel_id),
  );

  const runWithConfirm = async (key: string, spec: ConfirmSpec, work: () => Promise<void>) => {
    if (busyKey !== null) return;
    setConfirmSpec(spec);
    if (!(await confirmDialog())) return;
    setBusyKey(key);
    try {
      await work();
    } finally {
      setBusyKey(null);
    }
  };

  const runDirect = async (key: string, work: () => Promise<void>) => {
    if (busyKey !== null) return;
    setBusyKey(key);
    try {
      await work();
    } finally {
      setBusyKey(null);
    }
  };

  const initCommand = auth.init_command || 'node dist/dashboard.js init-auth';

  const copyInitCommand = async () => {
    try {
      await navigator.clipboard.writeText(initCommand);
      toast.success('已複製帳密重設指令');
    } catch {
      toast.error('無法存取剪貼簿，請手動複製');
    }
  };

  const isChannelOnline = (ch: ChannelView): boolean =>
    onlineInstanceChannels.has(ch.channel_id) || ch.service_statuses.some(s => s.running);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-5">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 pb-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-base font-semibold text-neutral-900 dark:text-white">系統設定與安全控制</h1>
          <p className="text-xs text-neutral-600 dark:text-white/65">
            切換介面主題、檢視本機控制台資訊與指令回報紀錄；全域急停、通道熔斷、強制關閉工作階段與維護停機均獨立集中於頁面最下方。
          </p>
        </header>

        {/* Section 0: Appearance */}
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-white/10 dark:bg-[#131924]">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
              <HugeiconsIcon icon={theme === 'dark' ? Moon02Icon : Sun03Icon} className="size-4 text-[#0A84FF]" />
              <span>外觀主題</span>
            </div>
            <p className="mt-1 text-xs text-neutral-600 dark:text-white/65">
              採用純色背景搭配深色或淺色模式，設定將自動儲存於本機瀏覽器。
            </p>
          </div>
          <GlassTabs
            aria-label="介面主題"
            size="sm"
            value={theme}
            onValueChange={val => onThemeChange(val as ThemeMode)}
            options={[
              { value: 'light', label: '淺色模式', icon: <HugeiconsIcon icon={Sun03Icon} /> },
              { value: 'dark', label: '深色模式', icon: <HugeiconsIcon icon={Moon02Icon} /> },
            ]}
          />
        </section>

        {/* Section 1: Dashboard runtime info */}
        <section className="flex flex-col gap-3 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-white/10 dark:bg-[#131924]">
          <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
            <HugeiconsIcon icon={Shield01Icon} className="size-4 text-[#0A84FF]" />
            <span>本機控制台資訊</span>
          </div>
          <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 dark:border-white/10 dark:bg-[#192130]">
              <div className="text-[11px] text-neutral-500 dark:text-white/60">目前登入帳號</div>
              <div className="mt-1 font-mono text-neutral-900 dark:text-white">{auth.username ?? '—'}</div>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 dark:border-white/10 dark:bg-[#192130]">
              <div className="text-[11px] text-neutral-500 dark:text-white/60">監聽位址（僅限本機）</div>
              <div className="mt-1 font-mono text-neutral-900 dark:text-white">{window.location.origin}</div>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 sm:col-span-2 dark:border-white/10 dark:bg-[#192130]">
              <div className="text-[11px] text-neutral-500 dark:text-white/60">專案目錄</div>
              <div className="mt-1 break-all font-mono text-neutral-900 dark:text-white/90">{auth.project_root ?? '—'}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-100 px-3.5 py-2.5 sm:col-span-2 dark:border-white/10 dark:bg-[#0d121b]">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] text-neutral-500 dark:text-white/60">重設管理員帳密指令（於本機終端機執行）</div>
                  <div className="mt-1 flex items-center gap-2 font-mono text-slate-800 dark:text-sky-200">
                    <HugeiconsIcon icon={ComputerTerminal01Icon} className="size-3.5 shrink-0 text-slate-500 dark:text-white/55" />
                    <code className="select-all break-all">{initCommand}</code>
                  </div>
                </div>
                <GlassButton
                  size="sm"
                  material="clear"
                  aria-label="複製重設指令"
                  title="複製重設指令"
                  className="w-8 shrink-0 px-0!"
                  icon={<HugeiconsIcon icon={Copy01Icon} />}
                  onClick={() => void copyInitCommand()}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Recent control command audit */}
        <section className="flex flex-col gap-3 rounded-2xl border border-neutral-200 bg-white p-5 dark:border-white/10 dark:bg-[#131924]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
              <HugeiconsIcon icon={CheckmarkCircle02Icon} className="size-4 text-emerald-600 dark:text-emerald-400" />
              <span>近期控制指令回報</span>
            </div>
            <span className="text-xs text-neutral-500 dark:text-white/60">最近 {recentCommands.length} 筆</span>
          </div>
          {recentCommands.length === 0 ? (
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-5 text-center text-xs text-neutral-500 dark:border-white/10 dark:bg-[#192130] dark:text-white/60">
              目前尚無派發過非同步控制指令。
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {recentCommands.map(cmd => {
                const badge = commandStatusBadge(cmd.status);
                const errMsg = cmd.result && typeof cmd.result.error === 'string' ? cmd.result.error : null;
                return (
                  <div
                    key={cmd.command_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs dark:border-white/10 dark:bg-[#192130]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-neutral-900 dark:text-white">{commandActionText(cmd.action)}</span>
                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-neutral-500 dark:text-white/60">
                        實例：{cmd.target_instance.slice(0, 22)}
                        {errMsg ? <span className="ml-2 text-rose-600 dark:text-rose-300">錯誤：{errMsg}</span> : null}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-white/60">
                      {formatTime(cmd.created_at)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 3: Danger Zone (intentionally placed at the very bottom) */}
        <section className="flex flex-col gap-5 rounded-2xl border border-rose-300 bg-rose-50 p-5 dark:border-rose-500/35 dark:bg-[#1c1015]">
          <div className="flex flex-col gap-1 border-b border-rose-200 pb-4 dark:border-rose-500/25">
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-800 dark:text-rose-200">
              <HugeiconsIcon icon={Alert02Icon} className="size-4 text-rose-600 dark:text-rose-400" />
              <span>危險操作與緊急干預</span>
            </div>
            <p className="text-xs leading-relaxed text-neutral-700 dark:text-white/70">
              以下高影響控制已獨立集中於此區，不會出現在日常監控分頁中。啟動急停、熔斷或強制中止前皆會再次確認。
            </p>
          </div>

          {/* 3.1 Global Emergency Freeze */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-rose-200 bg-white p-4 dark:border-rose-500/25 dark:bg-[#140d12]">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-neutral-900 dark:text-white">全域急停開關</span>
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    frozen
                      ? 'border-rose-500/35 bg-rose-50 text-rose-700 dark:border-rose-400/40 dark:bg-rose-500/20 dark:text-rose-200'
                      : 'border-emerald-600/25 bg-emerald-50 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                  }`}
                >
                  {frozen ? '目前凍結中' : '目前正常放行'}
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-white/65">
                啟動後將立即阻擋全部 MCP 通道的新工具呼叫，並中止所有進行中的背景工作與工作階段。
              </p>
            </div>
            <GlassButton
              size="md"
              material="tinted"
              disabled={busyKey !== null}
              className={frozen ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}
              icon={<HugeiconsIcon icon={Shield01Icon} />}
              onClick={() =>
                void runWithConfirm(
                  'global-freeze',
                  frozen
                    ? {
                        title: '解除全域急停？',
                        description: '解除後，未個別熔斷的 MCP 通道將立即恢復接受新的工具呼叫。',
                        confirmLabel: '確認解除',
                        destructive: false,
                      }
                    : {
                        title: '啟動全域急停？',
                        description: '此操作會立即阻擋所有 MCP 通道的新工具請求，並強制中止全部進行中的背景工作與工作階段。',
                        confirmLabel: '確認啟動全域急停',
                        destructive: true,
                      },
                  () => onToggleFreeze(!frozen),
                )
              }
            >
              {busyKey === 'global-freeze' ? '處理中...' : frozen ? '解除全域急停' : '啟動全域急停'}
            </GlassButton>
          </div>

          {/* 3.2 Per-channel Circuit Breaker */}
          <div className="flex flex-col gap-3 rounded-xl border border-rose-200/80 bg-white p-4 dark:border-white/10 dark:bg-[#140d12]">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
                <HugeiconsIcon icon={ServerStack01Icon} className="size-4 text-amber-600 dark:text-amber-300" />
                <span>個別通道熔斷控制</span>
              </div>
              <p className="mt-1 text-xs text-neutral-600 dark:text-white/65">
                熔斷單一通道會立即阻擋該通道所有新請求並中止進行中的背景工作；熔斷狀態會持久化保存，重啟程序後依然有效。
              </p>
            </div>
            {snapshot.channels.length === 0 ? (
              <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-4 text-center text-xs text-neutral-500 dark:border-white/10 dark:bg-[#192130] dark:text-white/60">
                目前無已偵測或納管的通道。
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {snapshot.channels.map(ch => {
                  const online = isChannelOnline(ch);
                  const key = `pause:${ch.channel_id}`;
                  return (
                    <div
                      key={ch.channel_id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 dark:border-white/10 dark:bg-[#1b151c]"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              ch.paused ? 'bg-amber-500 dark:bg-amber-400' : online ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-neutral-400 dark:bg-neutral-500'
                            }`}
                          />
                          <span className="truncate text-xs font-semibold text-neutral-900 dark:text-white">{ch.name}</span>
                          <span className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] text-neutral-600 dark:border-white/12 dark:bg-white/8 dark:text-white/75">
                            {channelKindText(ch.kind, ch.managed)}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                              ch.paused
                                ? 'border-amber-500/35 bg-amber-50 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200'
                                : 'border-emerald-600/25 bg-emerald-50 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                            }`}
                          >
                            {ch.paused ? '已熔斷阻擋' : '正常放行'}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-neutral-500 dark:text-white/60">{ch.channel_id}</div>
                      </div>

                      {ch.paused ? (
                        <GlassButton
                          size="sm"
                          material="tinted"
                          disabled={busyKey !== null}
                          className="bg-emerald-600 text-white"
                          onClick={() => void runDirect(key, () => onToggleChannelPause(ch.channel_id, false))}
                        >
                          {busyKey === key ? '恢復中...' : '恢復放行'}
                        </GlassButton>
                      ) : (
                        <GlassButton
                          size="sm"
                          material="tinted"
                          disabled={busyKey !== null}
                          className="bg-amber-600 text-white"
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: `熔斷通道「${ch.name}」？`,
                                description: '熔斷後將持久阻擋該通道所有新工具呼叫，並立即取消進行中的背景工作，直到您手動恢復放行。',
                                confirmLabel: '確認熔斷通道',
                                destructive: true,
                              },
                              () => onToggleChannelPause(ch.channel_id, true),
                            )
                          }
                        >
                          {busyKey === key ? '熔斷中...' : '熔斷通道'}
                        </GlassButton>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3.3 Force-close active sessions, jobs, and downstream MCP */}
          <div className="flex flex-col gap-3 rounded-xl border border-rose-200/80 bg-white p-4 dark:border-white/10 dark:bg-[#140d12]">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900 dark:text-white">
                <HugeiconsIcon icon={Layers01Icon} className="size-4 text-rose-600 dark:text-rose-300" />
                <span>強制中止運作中工作階段與背景工作</span>
              </div>
              <p className="mt-1 text-xs text-neutral-600 dark:text-white/65">
                僅在客戶端卡死或需要緊急切斷單一連線時使用；關閉工作階段會一併中止該工作階段擁有的背景工作。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#1b151c]">
                <div className="flex items-center justify-between text-xs font-semibold text-neutral-900 dark:text-white">
                  <span className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={Layers01Icon} className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    運作中工作階段
                  </span>
                  <span className="font-mono text-neutral-500 tabular-nums dark:text-white/60">{activeContexts.length}</span>
                </div>
                {activeContexts.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-neutral-500 dark:text-white/55">無運作中工作階段</div>
                ) : (
                  activeContexts.map(ctx => {
                    const key = `ctx:${ctx.context_id}`;
                    return (
                      <div key={ctx.context_id} className="flex flex-col gap-2 rounded-lg border border-neutral-200 bg-white p-2.5 dark:border-white/10 dark:bg-[#131924]">
                        <div className="truncate text-xs font-medium text-neutral-900 dark:text-white" title={ctx.task}>{ctx.task}</div>
                        <div className="truncate font-mono text-[11px] text-neutral-500 dark:text-white/60">{ctx.channel_id}</div>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          disabled={busyKey !== null}
                          className="w-full bg-rose-600 text-white"
                          icon={<HugeiconsIcon icon={Cancel01Icon} />}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: '強制關閉此工作階段？',
                                description: `將關閉「${ctx.task}」（${ctx.context_id}）並連帶中止其擁有的背景工作。`,
                                confirmLabel: '確認關閉工作階段',
                                destructive: true,
                              },
                              () => onCloseContext(ctx.context_id, ctx.backend_instance),
                            )
                          }
                        >
                          {busyKey === key ? '派發中...' : '強制關閉工作階段'}
                        </GlassButton>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#1b151c]">
                <div className="flex items-center justify-between text-xs font-semibold text-neutral-900 dark:text-white">
                  <span className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={CpuIcon} className="size-3.5 text-violet-600 dark:text-violet-400" />
                    進行中背景工作
                  </span>
                  <span className="font-mono text-neutral-500 tabular-nums dark:text-white/60">{activeJobs.length}</span>
                </div>
                {activeJobs.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-neutral-500 dark:text-white/55">無進行中背景工作</div>
                ) : (
                  activeJobs.map(job => {
                    const key = `job:${job.job_id}`;
                    return (
                      <div key={job.job_id} className="flex flex-col gap-2 rounded-lg border border-neutral-200 bg-white p-2.5 dark:border-white/10 dark:bg-[#131924]">
                        <div className="truncate font-mono text-xs font-medium text-neutral-900 dark:text-white" title={job.executable}>
                          {job.executable}
                        </div>
                        <div className="truncate font-mono text-[11px] text-neutral-500 dark:text-white/60">
                          工具：{job.tool} · PID {job.pid ?? '—'}
                        </div>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          disabled={busyKey !== null}
                          className="w-full bg-rose-600 text-white"
                          icon={<HugeiconsIcon icon={StopIcon} />}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: '強制取消背景工作？',
                                description: `將終止執行檔「${job.executable}」（PID ${job.pid ?? '未知'}）。`,
                                confirmLabel: '確認取消工作',
                                destructive: true,
                              },
                              () => onCancelJob(job.job_id, job.backend_instance),
                            )
                          }
                        >
                          {busyKey === key ? '派發中...' : '強制取消工作'}
                        </GlassButton>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 dark:border-white/10 dark:bg-[#1b151c]">
                <div className="flex items-center justify-between text-xs font-semibold text-neutral-900 dark:text-white">
                  <span className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={Plug01Icon} className="size-3.5 text-sky-600 dark:text-sky-400" />
                    下游 MCP 連線
                  </span>
                  <span className="font-mono text-neutral-500 tabular-nums dark:text-white/60">{downstream.length}</span>
                </div>
                {downstream.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-neutral-500 dark:text-white/55">無下游 MCP 連線</div>
                ) : (
                  downstream.map(conn => {
                    const key = `mcp:${conn.connection_id}`;
                    return (
                      <div key={conn.connection_id} className="flex flex-col gap-2 rounded-lg border border-neutral-200 bg-white p-2.5 dark:border-white/10 dark:bg-[#131924]">
                        <div className="truncate font-mono text-xs font-medium text-neutral-900 dark:text-white">
                          {conn.server_id} / {conn.instance_id}
                        </div>
                        <div className="truncate font-mono text-[11px] text-neutral-500 dark:text-white/60">
                          {conn.tool_count} 個工具 · {conn.channel_id}
                        </div>
                        <GlassButton
                          size="sm"
                          material="tinted"
                          disabled={busyKey !== null}
                          className="w-full bg-rose-600 text-white"
                          icon={<HugeiconsIcon icon={Unlink02Icon} />}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: `斷開下游 MCP「${conn.server_id}」？`,
                                description: `將立即中斷與 ${conn.server_id} / ${conn.instance_id} 的連線，正在使用該伺服器的呼叫可能會失敗。`,
                                confirmLabel: '確認斷開連線',
                                destructive: true,
                              },
                              () => onDisconnectMcp(conn.backend_instance, conn.server_id, conn.instance_id),
                            )
                          }
                        >
                          {busyKey === key ? '斷開中...' : '強制斷開連線'}
                        </GlassButton>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* 3.4 Maintenance shutdown */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-rose-200/80 bg-white p-4 dark:border-white/10 dark:bg-[#140d12]">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-neutral-900 dark:text-white">維護停機（關閉工作列圖示與 Dashboard）</div>
              <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-white/65">
                僅安全關閉 Windows 工作列常駐圖示與本機 Web Dashboard，運作中的 MCP 通道不受影響；日後可隨時由開始功能表「Union MCP」一鍵重新開啟。
              </p>
            </div>
            <GlassButton
              size="md"
              material="tinted"
              disabled={busyKey !== null}
              className="bg-rose-700 text-white"
              icon={<HugeiconsIcon icon={ShutDownIcon} />}
              onClick={() =>
                void runWithConfirm(
                  'system-shutdown',
                  {
                    title: '關閉工作列圖示與 Dashboard？',
                    description: '運作中的 MCP 通道不受影響；之後可點擊 Windows 開始功能表「Union MCP」一鍵重開。',
                    confirmLabel: '確認停機',
                    destructive: true,
                  },
                  onSystemShutdown,
                )
              }
            >
              {busyKey === 'system-shutdown' ? '停機中...' : '執行維護停機'}
            </GlassButton>
          </div>
        </section>
      </div>

      <GlassDialog alert controller={confirmDialog.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Alert02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>{confirmSpec.title}</GlassDialogTitle>
          <GlassDialogDescription>{confirmSpec.description}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant={confirmSpec.destructive ? 'destructive' : 'solid'} value="confirm">
              {confirmSpec.confirmLabel}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
