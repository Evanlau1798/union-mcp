import { HugeiconsIcon } from '@hugeicons/react';
import { Alert02Icon, Copy01Icon, Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { GlassTabs } from '@/components/liquid-glass';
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
  if (kind === 'http_cloudflare') return 'HTTP 遠端';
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

function commandStatusInfo(status: string): { label: string; dot: string } {
  if (status === 'acked') return { label: '已確認', dot: 'bg-[#34C759]' };
  if (status === 'failed') return { label: '失敗', dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' };
  return { label: '待執行', dot: 'bg-[#FF9500]' };
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-TW', { hour12: false });
}

const DANGER_BTN =
  'shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium text-[#FF3B30] transition hover:bg-[#FF3B30]/10 disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#FF453A] dark:hover:bg-[#FF453A]/14';

const SAFE_BTN =
  'shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium text-[#007AFF] transition hover:bg-[#007AFF]/10 disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/14';

const GROUP_CARD =
  'divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]';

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
    <div className="h-full overflow-y-auto px-4 pt-[var(--nav-offset)] pb-12 sm:px-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
        <header className="px-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">設定</h1>
          <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
            外觀主題、本機執行環境資訊與近期指令回報；高風險緊急干預獨立集中於頁面最下方。
          </p>
        </header>

        {/* Group 1: Appearance & Runtime Info */}
        <section className="flex flex-col gap-2">
          <h2 className="px-1 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">一般與本機環境</h2>
          <div className={GROUP_CARD}>
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
              <div>
                <div className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">外觀主題</div>
                <div className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">純色背景搭配深色或淺色模式</div>
              </div>
              <GlassTabs
                aria-label="介面主題"
                size="sm"
                value={theme}
                onValueChange={val => onThemeChange(val as ThemeMode)}
                options={[
                  { value: 'light', label: '淺色', icon: <HugeiconsIcon icon={Sun03Icon} /> },
                  { value: 'dark', label: '深色', icon: <HugeiconsIcon icon={Moon02Icon} /> },
                ]}
              />
            </div>

            <div className="flex items-center justify-between gap-4 px-5 py-3 text-xs">
              <span className="text-[#6E6E73] dark:text-[#98989D]">目前登入帳號</span>
              <span className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{auth.username ?? '—'}</span>
            </div>

            <div className="flex items-center justify-between gap-4 px-5 py-3 text-xs">
              <span className="text-[#6E6E73] dark:text-[#98989D]">監聽位址（僅限本機）</span>
              <span className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{window.location.origin}</span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3 text-xs">
              <span className="text-[#6E6E73] dark:text-[#98989D]">專案目錄</span>
              <span className="break-all font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{auth.project_root ?? '—'}</span>
            </div>

            <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
              <div className="min-w-0">
                <div className="text-[#6E6E73] dark:text-[#98989D]">重設管理員帳密指令</div>
                <code className="mt-1 block select-all break-all font-mono text-[11px] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {initCommand}
                </code>
              </div>
              <button
                type="button"
                aria-label="複製重設指令"
                title="複製重設指令"
                onClick={() => void copyInitCommand()}
                className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#6E6E73] transition hover:bg-black/[0.06] hover:text-[#1D1D1F] dark:text-[#98989D] dark:hover:bg-white/[0.08] dark:hover:text-[#F5F5F7]"
              >
                <HugeiconsIcon icon={Copy01Icon} className="size-4" />
              </button>
            </div>
          </div>
        </section>

        {/* Group 2: Recent Command Feedback */}
        <section className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">近期控制指令回報</h2>
            <span className="text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">最近 {recentCommands.length} 筆</span>
          </div>
          <div className={GROUP_CARD}>
            {recentCommands.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                目前尚無派發過非同步控制指令。
              </div>
            ) : (
              recentCommands.map(cmd => {
                const st = commandStatusInfo(cmd.status);
                const errMsg = cmd.result && typeof cmd.result.error === 'string' ? cmd.result.error : null;
                return (
                  <div key={cmd.command_id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`size-2 shrink-0 rounded-full ${st.dot}`} />
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2">
                          <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{commandActionText(cmd.action)}</span>
                          <span className="text-[11px] text-[#6E6E73] dark:text-[#98989D]">{st.label}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                          實例 {cmd.target_instance.slice(0, 22)}
                          {errMsg ? ` · ${errMsg}` : ''}
                        </div>
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                      {formatTime(cmd.created_at)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Group 3: Apple System Settings style Danger Zone (strictly at the very bottom) */}
        <div className="flex flex-col gap-6 border-t border-black/[0.08] pt-6 dark:border-white/[0.09]">
          <div className="px-1">
            <h2 className="text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]">危險操作與緊急干預</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
              以下高影響控制已獨立集中於設定頁底部，不會出現在日常監控介面中；執行前均會要求再次確認。
            </p>
          </div>

          {/* 3.1 Global Freeze & Maintenance Shutdown */}
          <section className={GROUP_CARD}>
            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`size-2 shrink-0 rounded-full ${frozen ? 'bg-[#FF3B30] dark:bg-[#FF453A]' : 'bg-[#34C759]'}`} />
                  <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">全域急停</span>
                  <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                    {frozen ? '目前凍結中' : '目前正常放行'}
                  </span>
                </div>
                <p className="mt-1 pl-4 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                  立即阻擋全部 MCP 通道的新工具呼叫，並強制中止所有進行中的背景工作與工作階段。
                </p>
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                className={frozen ? SAFE_BTN : DANGER_BTN}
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
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">維護停機</div>
                <p className="mt-1 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                  安全關閉 Windows 工作列常駐圖示與本機 Dashboard（運作中的 MCP 通道不受影響）；可從開始功能表「Union MCP」重新開啟。
                </p>
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                className={DANGER_BTN}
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
              </button>
            </div>
          </section>

          {/* 3.2 Per-channel Circuit Breaker */}
          <section className="flex flex-col gap-2">
            <div className="px-1">
              <h3 className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">個別通道熔斷控制</h3>
              <p className="mt-0.5 text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                熔斷狀態會持久化保存（重啟程序後仍維持阻擋），並立即中止該通道的背景工作。
              </p>
            </div>
            <div className={GROUP_CARD}>
              {snapshot.channels.length === 0 ? (
                <div className="px-5 py-6 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前無已偵測或納管的通道。
                </div>
              ) : (
                snapshot.channels.map(ch => {
                  const online = isChannelOnline(ch);
                  const key = `pause:${ch.channel_id}`;
                  return (
                    <div key={ch.channel_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              ch.paused ? 'bg-[#FF9500]' : online ? 'bg-[#34C759]' : 'bg-[#AEAEB2] dark:bg-[#636366]'
                            }`}
                          />
                          <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ch.name}</span>
                          <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                            {channelKindText(ch.kind, ch.managed)} · {ch.paused ? '已熔斷阻擋' : '正常放行'}
                          </span>
                        </div>
                        <div className="mt-0.5 pl-4 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">{ch.channel_id}</div>
                      </div>

                      {ch.paused ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          className={SAFE_BTN}
                          onClick={() => void runDirect(key, () => onToggleChannelPause(ch.channel_id, false))}
                        >
                          {busyKey === key ? '恢復中...' : '恢復放行'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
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
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* 3.3 Force-close Active Sessions / Jobs / Downstream MCP */}
          <section className="flex flex-col gap-2">
            <div className="px-1">
              <h3 className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">強制中止運作中工作階段與連線</h3>
              <p className="mt-0.5 text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                關閉工作階段會一併中止該工作階段擁有的背景工作。
              </p>
            </div>
            <div className={GROUP_CARD}>
              {activeContexts.length === 0 && activeJobs.length === 0 && downstream.length === 0 ? (
                <div className="px-5 py-6 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                  目前無運作中的工作階段、背景工作或下游 MCP 連線。
                </div>
              ) : (
                <>
                  {activeContexts.map(ctx => {
                    const key = `ctx:${ctx.context_id}`;
                    return (
                      <div key={ctx.context_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="size-2 shrink-0 rounded-full bg-[#34C759]" />
                            <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ctx.task}</span>
                            <span className="shrink-0 text-xs text-[#6E6E73] dark:text-[#98989D]">工作階段</span>
                          </div>
                          <div className="mt-0.5 truncate pl-4 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                            {ctx.channel_id} · {ctx.context_id}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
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
                        </button>
                      </div>
                    );
                  })}

                  {activeJobs.map(job => {
                    const key = `job:${job.job_id}`;
                    return (
                      <div key={job.job_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="size-2 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                            <span className="truncate font-mono text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                              {job.executable}
                            </span>
                            <span className="shrink-0 text-xs text-[#6E6E73] dark:text-[#98989D]">背景工作</span>
                          </div>
                          <div className="mt-0.5 truncate pl-4 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                            工具 {job.tool} · PID {job.pid ?? '—'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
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
                        </button>
                      </div>
                    );
                  })}

                  {downstream.map(conn => {
                    const key = `mcp:${conn.connection_id}`;
                    return (
                      <div key={conn.connection_id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="size-2 shrink-0 rounded-full bg-[#34C759]" />
                            <span className="truncate font-mono text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                              {conn.server_id} / {conn.instance_id}
                            </span>
                            <span className="shrink-0 text-xs text-[#6E6E73] dark:text-[#98989D]">下游 MCP</span>
                          </div>
                          <div className="mt-0.5 truncate pl-4 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                            {conn.tool_count} 個工具 · {conn.channel_id}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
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
                        </button>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </section>
        </div>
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
