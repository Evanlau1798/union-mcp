import { label as setup } from '@/onboarding/words';
import { t, useLanguage } from '@/i18n';
import { settingsLabels } from './settingsLabels';
import './SettingsView.css';
import { pendingRestart } from '@/useRestart';
import { useNavigation } from '@/navigation';
import { RestartControl } from './RestartControl';
import { UninstallControl } from './UninstallControl';
import { LanAccess } from './LanAccess';
import { CloudflareKeySetting } from './CloudflareKeySetting';
import { Preferences } from './Preferences';
import { WorkSettings } from '@/work-admin/WorkSettings';
import { isolatedPreview, onboardingPreview, workEnabled } from '@/features';
import { formatTime } from '@/request-display';
import { HugeiconsIcon } from '@hugeicons/react';
import { Alert02Icon, Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons';
import { useRef, useState, useSyncExternalStore } from 'react';
import { GlassButton, GlassSelect, GlassTabs } from '@/components/liquid-glass';
import { VersionPanel } from './VersionPanel';
import {
  createConfirm, GlassDialog, GlassDialogClose, GlassDialogContent,
  GlassDialogDescription, GlassDialogFooter, GlassDialogIcon, GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { CopyButton } from './CopyButton';
import type { Preference } from '@/theme';
import type { AuthState, ChannelView, OverviewSnapshot } from '@/types';

type Props = {
  auth: AuthState;
  onLogout: () => Promise<void>;
  theme: Preference;
  onThemeChange: (next: Preference) => void;
  snapshot: OverviewSnapshot;
  onToggleFreeze: (freeze: boolean) => Promise<void>;
  onToggleChannelPause: (channelId: string, paused: boolean) => Promise<void>;
  onCloseContext: (contextId: string, backendInstance: string) => Promise<void>;
  onCancelJob: (jobId: string, backendInstance: string) => Promise<void>;
  onDisconnectMcp: (backendInstance: string, serverId: string, instanceId: string) => Promise<void>;
  onSystemShutdown: () => Promise<void>;
  onSystemUninstallAccepted: (removedData: boolean) => void;
};

type ConfirmSpec = {
  title: string;
  description: string;
  confirmLabel: string;
  destructive: boolean;
};

function commandActionText(action: string): string {
  switch (action) {
    case 'close_context': return t('關閉工作階段');
    case 'cancel_job': return t('取消背景工作');
    case 'disconnect_mcp': return t('斷開下游 MCP');
    case 'cancel_all_jobs': return t('中止背景工作');
    case 'shutdown_instance': return t('關閉實例');
    default: return action;
  }
}

function commandStatusInfo(status: string): { label: string; dot: string } {
  if (status === 'acked') return { label: t('已確認'), dot: 'bg-[#34C759]' };
  if (status === 'failed') return { label: t('失敗'), dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' };
  return { label: t('待執行'), dot: 'bg-[#FF9500]' };
}

const DANGER_BTN = 'chip danger';
const SAFE_BTN = 'chip link';

const GROUP_CARD = 'panel divide-y divide-black/[0.07] overflow-hidden dark:divide-white/[0.08]';

const narrow = () => window.matchMedia('(width < 768px)');
function subscribeWidth(change: () => void) {
  const query = narrow();
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

export function SettingsView({
  auth, onLogout, theme, onThemeChange, snapshot, onToggleFreeze, onToggleChannelPause,
  onCloseContext, onCancelJob, onDisconnectMcp, onSystemShutdown, onSystemUninstallAccepted,
}: Props) {
  const { groups, saveNote } = settingsLabels(useLanguage().resolved);
  const { guard } = useNavigation();
  const [group, select] = useState<(typeof groups)[number]['id']>('features');
  const mobile = useSyncExternalStore(subscribeWidth, () => narrow().matches, () => false);
  const pane = useRef<HTMLDivElement>(null);
  const changeGroup = (id: string | null) => {
    const next = groups.find(item => item.id === id);
    if (!next || guard.current) return;
    select(next.id);
    pane.current?.scrollTo(0, 0);
  };
  const categories = groups.map(({ id, label }) => ({ value: id, label }));
  const [confirmDialog] = useState(() => createConfirm());
  const [confirmSpec, setConfirmSpec] = useState<ConfirmSpec>({
    title: '', description: '', confirmLabel: t('確認'), destructive: true,
  });
  const [advanced, setAdvanced] = useState(() => !!pendingRestart());
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const canManageChannels = !isolatedPreview || onboardingPreview;
  const frozen = snapshot.control_state.global_freeze;
  const activeContexts = snapshot.active_contexts.filter(ctx => ctx.state === 'active');
  const activeJobs = snapshot.active_jobs;
  const downstream = snapshot.downstream_connections;
  const recentCommands = snapshot.recent_commands.slice(0, 8);

  const onlineInstanceChannels = new Set(
    snapshot.instances.filter(item => item.status !== 'offline').map(item => item.channel_id),
  );

  const runWithConfirm = async (key: string, spec: ConfirmSpec, work: () => Promise<void>) => {
    if (busyKey !== null) return;
    setConfirmSpec(spec);
    if (await confirmDialog()) await runDirect(key, work);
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


  const isChannelOnline = (ch: ChannelView): boolean =>
    onlineInstanceChannels.has(ch.channel_id) || ch.service_statuses.some(s => s.running);

  return (
    <div className="settings-view" data-group={group}>
      <div className="settings-rail">
        <h1 className="px-2 text-2xl font-semibold tracking-tight">{t('設定')}</h1>
        {mobile ? (
          <GlassSelect className="settings-category" label={t('設定')} hideLabel tempo="quick"
            value={group} options={categories} onValueChange={changeGroup} />
        ) : <nav className="glass-tools" aria-label={t('設定')}>
          {categories.map(({ value: id, label }) => (
            <GlassButton key={id} material="tinted" pull={false} tempo="quick"
              className={group === id ? 'rounded-xl settings-current' : 'rounded-xl'}
              aria-current={group === id ? 'page' : undefined}
              onClick={() => changeGroup(id)}>
              {label}
            </GlassButton>
          ))}
        </nav>}
      </div>
      <div className="page-scroll settings-pane" ref={pane}>
        {isolatedPreview && <p className="mb-4 px-1 text-sm text-neutral-600 dark:text-neutral-300">{setup('previewNotice')}</p>}
        <section hidden={group !== 'features'}>
          <h2 className="px-1">{t('外觀')}</h2>
          <div className={GROUP_CARD}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{t('主題')}</span>
              <GlassTabs
                aria-label={t('介面主題')}
                size="sm"
                value={theme}
                onValueChange={val => onThemeChange(val as Preference)}
                options={[
                  { value: 'system', label: t('系統') },
                  { value: 'light', label: t('淺色'), icon: <HugeiconsIcon icon={Sun03Icon} /> },
                  { value: 'dark', label: t('深色'), icon: <HugeiconsIcon icon={Moon02Icon} /> },
                ]}
              />
            </div>
          </div>
        </section>
        <section className="settings-prefs" hidden={group !== 'features' && group !== 'images'}>
          <Preferences initial={snapshot.monitoring} images={group==='images'} saveNote={saveNote} />
        </section>
        {workEnabled && <section hidden={group !== 'work'}>
          <WorkSettings active={group === 'work' && !onboardingPreview} />
        </section>}
        <section hidden={group !== 'features'}>
          {!isolatedPreview && <LanAccess />}
          <h2 className="mt-3 px-1">{t('帳號與安全')}</h2>
          <div className={GROUP_CARD}>
            <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{t('帳號')}</span>
              <span className="min-w-0 truncate font-mono text-xs text-[#6E6E73] dark:text-[#98989D]">{auth.username ?? '—'}</span>
              <GlassButton size="sm" pull={false} material="tinted" type="button" className="chip link" onClick={()=>void onLogout()}>{t('登出')}</GlassButton>
            </div>
            {canManageChannels && <CloudflareKeySetting />}
          </div>
        </section>
        {recentCommands.length > 0 ? (
          <section hidden={group !== 'features'}>
            <h2 className="px-1 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">{t('指令紀錄')}</h2>
            <div className={GROUP_CARD}>
              {recentCommands.map(cmd => {
                const st = commandStatusInfo(cmd.status);
                const errMsg = cmd.result && typeof cmd.result.error === 'string' ? cmd.result.error : null;
                return (
                  <div key={cmd.command_id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`size-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                      <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{commandActionText(cmd.action)}</span>
                      <span className="truncate text-[#6E6E73] dark:text-[#98989D]">{errMsg ?? st.label}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[#86868B] tabular-nums dark:text-[#8E8E93]">
                      {formatTime(cmd.created_at)}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <details hidden={group !== 'features'} open={advanced} className="panel p-4" onToggle={event => setAdvanced(event.currentTarget.open)}>
         <summary className="cursor-pointer text-sm font-semibold">{t('進階設定')}</summary>
          {advanced && <>
          <div className={GROUP_CARD}>
            <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{t('控制台位址')}</span>
              <span className="font-mono text-xs text-[#6E6E73] dark:text-[#98989D]">{window.location.origin}</span>
            </div>

            <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
              <span className="shrink-0 text-[#1D1D1F] dark:text-[#F5F5F7]">{t('專案目錄')}</span>
              <span className="break-all font-mono text-xs text-[#6E6E73] dark:text-[#98989D]" title={auth.project_root}>
                {auth.project_root ?? '—'}
              </span>
            </div>

            <div className="flex flex-col gap-2 px-5 py-3 text-sm">
              <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{t('重設指令')}</span>
              <CopyButton value={initCommand} label={t('複製重設指令')} success={t('已複製重設指令')} />
            </div>
          </div>

         <div className="flex flex-col gap-6 pt-4">
          <section className="flex flex-col gap-2">
            <h2 className="px-1 text-xs font-semibold text-[#FF3B30] dark:text-[#FF453A]">{t('危險操作')}</h2>
            <div className={GROUP_CARD}>
              {canManageChannels && <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <span className={`size-2 shrink-0 rounded-full ${frozen ? 'bg-[#FF3B30] dark:bg-[#FF453A]' : 'bg-[#34C759]'}`} />
                  <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{t('全域急停')}</span>
                </div>
                <GlassButton size="sm" pull={false} material="tinted"
                  type="button"
                  disabled={busyKey !== null}
                  className={frozen ? SAFE_BTN : DANGER_BTN}
                  onClick={() =>
                    void runWithConfirm(
                      'global-freeze',
                      frozen
                        ? {
                            title: t('解除全域急停？'),
                            description: t('解除後，未個別熔斷的 MCP 通道將立即恢復接受新的工具呼叫。'),
                            confirmLabel: t('確認解除'),
                            destructive: false,
                          }
                        : {
                            title: t('啟動全域急停？'),
                            description: t('此操作會立即阻擋所有 MCP 通道的新工具請求，並強制中止全部進行中的背景工作與工作階段。'),
                            confirmLabel: t('確認啟動全域急停'),
                            destructive: true,
                          },
                      () => onToggleFreeze(!frozen),
                    )
                  }
                >
                  {busyKey === 'global-freeze' ? t('處理中...') : frozen ? t('解除急停') : t('啟動急停')}
                </GlassButton>
              </div>}

              {!isolatedPreview && <RestartControl disabled={busyKey !== null} />}
              <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{t('維護停機')}</span>
                <GlassButton size="sm" pull={false} material="tinted"
                  type="button"
                  disabled={busyKey !== null}
                  className={DANGER_BTN}
                  onClick={() =>
                    void runWithConfirm(
                      'system-shutdown',
                      {
                        title: isolatedPreview ? t('關閉控制台') : t('關閉工作列圖示與 Dashboard？'),
                        description: isolatedPreview ? setup('previewClose') : t('運作中的 MCP 通道不受影響；之後可點擊 Windows 開始功能表「Union MCP」一鍵重開。'),
                        confirmLabel: t('確認停機'),
                        destructive: true,
                      },
                      onSystemShutdown,
                    )
                  }
                >
                  {busyKey === 'system-shutdown' ? t('停機中...') : t('關閉控制台')}
                </GlassButton>
              </div>
              {!isolatedPreview && <UninstallControl disabled={busyKey !== null} onUninstallAccepted={onSystemUninstallAccepted} />}
            </div>
          </section>

          {canManageChannels && <>
          <section className="flex flex-col gap-2">
            <h3 className="px-1 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">{t('通道熔斷')}</h3>
            <div className={GROUP_CARD}>
              {snapshot.channels.length === 0 ? (
                <div className="px-5 py-5 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">{t('無通道')}</div>
              ) : (
                snapshot.channels.map(ch => {
                  const online = isChannelOnline(ch);
                  const key = `pause:${ch.channel_id}`;
                  return (
                    <div key={ch.channel_id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            ch.paused ? 'bg-[#FF9500]' : online ? 'bg-[#34C759]' : 'bg-[#AEAEB2] dark:bg-[#636366]'
                          }`}
                        />
                        <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ch.name}</span>
                      </div>

                      {ch.paused ? (
                        <GlassButton size="sm" pull={false} material="tinted"
                          type="button"
                          disabled={busyKey !== null}
                          className={SAFE_BTN}
                          onClick={() => void runDirect(key, () => onToggleChannelPause(ch.channel_id, false))}
                        >
                          {busyKey === key ? t('恢復中...') : t('恢復')}
                        </GlassButton>
                      ) : (
                        <GlassButton size="sm" pull={false} material="tinted"
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: t('熔斷通道「{0}」？', ch.name),
                                description: t('熔斷後將持久阻擋該通道所有新工具呼叫，並立即取消進行中的背景工作，直到您手動恢復。'),
                                confirmLabel: t('確認熔斷'),
                                destructive: true,
                              },
                              () => onToggleChannelPause(ch.channel_id, true),
                            )
                          }
                        >
                          {busyKey === key ? t('熔斷中...') : t('熔斷')}
                        </GlassButton>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <h3 className="px-1 text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">{t('強制中止')}</h3>
            <div className={GROUP_CARD}>
              {activeContexts.length === 0 && activeJobs.length === 0 && downstream.length === 0 ? (
                <div className="px-5 py-5 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">{t('無運作中項目')}</div>
              ) : (
                <>
                  {activeContexts.map(ctx => {
                    const key = `ctx:${ctx.context_id}`;
                    return (
                      <div key={ctx.context_id} className="flex items-center justify-between gap-3 px-5 py-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="size-2 shrink-0 rounded-full bg-[#34C759]" />
                          <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ctx.task}</span>
                        </div>
                        <GlassButton size="sm" pull={false} material="tinted"
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: t('關閉工作階段？'),
                                description: t('將關閉「{0}」並連帶中止其背景工作。', ctx.task),
                                confirmLabel: t('確認關閉'),
                                destructive: true,
                              },
                              () => onCloseContext(ctx.context_id, ctx.backend_instance),
                            )
                          }
                        >
                          {busyKey === key ? t('處理中...') : t('關閉 Session')}
                        </GlassButton>
                      </div>
                    );
                  })}

                  {activeJobs.map(job => {
                    const key = `job:${job.job_id}`;
                    return (
                      <div key={job.job_id} className="flex items-center justify-between gap-3 px-5 py-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="size-2 shrink-0 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
                          <span className="truncate font-mono text-xs font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                            {job.executable}
                          </span>
                        </div>
                        <GlassButton size="sm" pull={false} material="tinted"
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: t('取消背景工作？'),
                                description: t('將終止執行檔「{0}」（PID {1}）。', job.executable, job.pid ?? t('未知')),
                                confirmLabel: t('確認取消'),
                                destructive: true,
                              },
                              () => onCancelJob(job.job_id, job.backend_instance),
                            )
                          }
                        >
                          {busyKey === key ? t('處理中...') : t('取消工作')}
                        </GlassButton>
                      </div>
                    );
                  })}

                  {downstream.map(conn => {
                    const key = `mcp:${conn.connection_id}`;
                    return (
                      <div key={conn.connection_id} className="flex items-center justify-between gap-3 px-5 py-3">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="size-2 shrink-0 rounded-full bg-[#34C759]" />
                          <span className="truncate font-mono text-xs font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                            {conn.server_id} / {conn.instance_id}
                          </span>
                        </div>
                        <GlassButton size="sm" pull={false} material="tinted"
                          type="button"
                          disabled={busyKey !== null}
                          className={DANGER_BTN}
                          onClick={() =>
                            void runWithConfirm(
                              key,
                              {
                                title: t('斷開「{0}」？', conn.server_id),
                                description: t('將中斷與 {0} / {1} 的連線。', conn.server_id, conn.instance_id),
                                confirmLabel: t('確認斷開'),
                                destructive: true,
                              },
                              () => onDisconnectMcp(conn.backend_instance, conn.server_id, conn.instance_id),
                            )
                          }
                        >
                          {busyKey === key ? t('處理中...') : t('斷開連線')}
                        </GlassButton>
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </section>
          </>}
         </div>
          </>}
        </details>
        <div className="settings-version">
          <VersionPanel instances={snapshot.instances} />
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
            <GlassDialogClose>{t('取消')}</GlassDialogClose>
            <GlassDialogClose variant={confirmSpec.destructive ? 'destructive' : 'solid'} value="confirm">
              {confirmSpec.confirmLabel}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
