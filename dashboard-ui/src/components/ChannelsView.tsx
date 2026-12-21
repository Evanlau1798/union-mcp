import { platformNames, title, type Platform } from '@/onboarding/flow';
import { label } from '@/onboarding/words';
import { ChannelCopy, clientSettings, channelHealth } from './ConnectionGuide';
import { t } from '@/i18n';
import { channelText as c } from './channelCopy';
import { WorkAdmin } from '@/work-admin/WorkAdmin';
import { onboardingPreview, workEnabled } from '@/features';
import { usesExternalTunnel } from './ChannelSetup';
import { ChannelEditor } from './ChannelEditor';
import { channelColor } from '@/request-display';
import { HugeiconsIcon } from '@hugeicons/react';
import { Add01Icon, Delete02Icon, Download01Icon, Settings02Icon, StopIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { GlassButton } from '@/components/liquid-glass';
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
import type { ChannelView, InstanceView } from '@/types';

type Props = {
  channels: ChannelView[];
  instances: InstanceView[];
  onOpenAdd: (channel?: ChannelView) => void;
  onImportAutostart: () => Promise<void>;
  onEditChannel: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onServiceAction: (channelId: string, action: 'start' | 'stop' | 'restart') => Promise<void>;
  onDeleteChannel: (channelId: string) => Promise<void>;
  onOpenSettings: () => void;
  onNavigate: (channel: string, tab: 'traffic' | 'sessions') => void;
  onPause: (channel: string, pause: boolean) => Promise<void>;
};

function badgeFor(ch: ChannelView): string {
  if (!ch.managed) return t('外部實例');
  if (ch.kind === 'http_cloudflare') return t('HTTP 遠端');
  if (ch.kind === 'stdio_openai_tunnel') return t('OpenAI 通道');
  return t('本機 Stdio');
}

export function ChannelsView(props: Props) {
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 pb-10 sm:px-6">
      <div className={workEnabled
        ? 'mx-auto grid max-w-[1760px] grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(23rem,2fr)]'
        : 'mx-auto max-w-6xl'}>
        <ChannelList {...props} />
        {workEnabled && <WorkAdmin inline />}
      </div>
    </div>
  );
}

function ChannelList({
  channels,
  instances,
  onOpenAdd,
  onImportAutostart,
  onEditChannel,
  onServiceAction,
  onDeleteChannel,
  onOpenSettings,
  onPause,
  onNavigate,
}: Props) {
  const [confirmDelete] = useState(() => createConfirm());
  const [deleteTarget, setDeleteTarget] = useState<ChannelView | null>(null);
  const [confirmInterruption] = useState(() => createConfirm());
  const [interruption, setInterruption] = useState<{ name: string; action: 'stop' | 'pause' }>();
  const pausing = interruption?.action === 'pause';
  const [editTarget, setEditTarget] = useState<ChannelView | null>(null);
  const [busyChannel, setBusyChannel] = useState<string | null>(null);

  const onlineInstanceChannels = new Set(instances.filter((item) => item.status !== 'offline').map((item) => item.channel_id));

  const handleDeleteClick = async (ch: ChannelView) => {
    setDeleteTarget(ch);
    if (await confirmDelete()) {
      setBusyChannel(ch.channel_id);
      try {
        await onDeleteChannel(ch.channel_id);
      } finally {
        setBusyChannel(null);
      }
    }
  };

  const handleServiceClick = async (ch: ChannelView, action: 'start' | 'stop' | 'restart') => {
    if (busyChannel) return;
    if (action === 'stop') {
      setInterruption({ name: ch.name, action: 'stop' });
      if (!(await confirmInterruption())) return;
    }
    setBusyChannel(ch.channel_id);
    try {
      await onServiceAction(ch.channel_id, action);
    } finally {
      setBusyChannel(null);
    }
  };


  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <div className="flex items-baseline gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">{t('通道')}</h1>
            <span className="text-xs text-[#6E6E73] tabular-nums dark:text-[#98989D]">{channels.length} {t('個')}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {!onboardingPreview && <GlassButton
              size="sm"
              pull={false}
              material="tinted"
              type="button"
              title={t('從既有的 .artifacts/union-autostart.json 匯入尚未納管的服務')}
              onClick={() => void onImportAutostart()}
              className="chip"
            >
              <HugeiconsIcon icon={Download01Icon} className="size-3.5 text-[#6E6E73] dark:text-[#98989D]" />
              {t('匯入自啟動')}
            </GlassButton>}
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
              icon={<HugeiconsIcon icon={Add01Icon} />}
              onClick={() => onOpenAdd()}
            >
              {t('新增通道')}
            </GlassButton>
          </div>
        </div>

        <section className="panel divide-y divide-black/5 overflow-hidden dark:divide-white/10">
          {channels.length === 0 ? (
            <p className="muted px-4 py-6 text-sm">{label('intro')}</p>
          ) : (
            channels.map((ch) => {
              const hasServices = ch.service_names.length > 0;
              const runningServices = ch.service_statuses.filter((s) => s.running).length;
              const hasOnlineInstance = onlineInstanceChannels.has(ch.channel_id);
              const health = channelHealth(ch, hasOnlineInstance || runningServices > 0);
              const port = typeof ch.config.port === 'number' ? ch.config.port : null;
              const isBusy = busyChannel === ch.channel_id;
              const allServicesRunning = hasServices && runningServices >= ch.service_names.length;

              const metaParts: string[] = [badgeFor(ch)];
              if (ch.managed && usesExternalTunnel(ch)) {
                metaParts.push(c('external'));
              } else if (ch.secret_status?.configured) {
                metaParts.push(t('憑證已加密儲存'));
              }

              return (
                <div
                  key={ch.channel_id}
                  className="relative flex flex-col items-stretch gap-1 px-4 py-4 sm:gap-4 sm:px-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 max-sm:pr-10 sm:min-w-48">
                    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1">
                      <span
                        className={`size-2 shrink-0 rounded-full ${health.dot}`}
                        title={health.label}
                      />
                      <strong className="break-all border-l-[3px] pl-2 text-sm" style={{ borderColor: channelColor(ch) }}>
                        {ch.name}
                        {ch.config.monitoring?.pinned && <span className="muted ml-2 text-xs">{t('置頂')}</span>}
                      </strong>
                      <span className="col-start-2 flex flex-wrap gap-x-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                        <span>{health.label}</span>
                        {metaParts.join(' · ')}
                      </span>
                      {ch.managed && ch.setup_checks && <span className="muted col-start-2 flex flex-wrap gap-x-2 text-xs">
                        {ch.setup_checks.length ? ch.setup_checks.map(({platform:p,verified_at}) =>
                          Object.hasOwn(platformNames,p) && <time key={p} dateTime={new Date(verified_at).toISOString()}
                            title={new Date(verified_at).toLocaleString(document.documentElement.lang || undefined)}>
                            {label('pastCheck',title(p as Platform))}
                          </time>) : label('notVerified')}
                      </span>}
                      {ch.paused ? (
                        <GlassButton
                          size="sm"
                          pull={false}
                          material="tinted"
                          type="button"
                          onClick={onOpenSettings}
                          className="chip link col-start-2 justify-self-start"
                          title={t('前往設定頁解除熔斷')}
                        >
                          {t('已熔斷（前往解除）')}
                        </GlassButton>
                      ) : null}
                    </div>
                  </div>

                  <div className="channel-actions flex min-w-0 flex-wrap items-center justify-end gap-2">
                    {ch.managed && (ch.config.tunnel_id || clientSettings(ch)) ? (
                      <GlassButton size="sm" pull={false} material="tinted" className="chip link" aria-haspopup="dialog"
                        onClick={() => onOpenAdd(ch)}>{label(ch.setup_checks?.length ? 'checkAgain' : 'resume')}</GlassButton>
                    ) : null}
                    <ChannelCopy channel={ch} />
                    <GlassButton
                      size="sm"
                      pull={false}
                      material="tinted"
                      className="chip link"
                      onClick={() => onNavigate(ch.channel_id, 'traffic')}
                    >
                      {t('查看流量')}
                    </GlassButton>
                    <GlassButton
                      size="sm"
                      pull={false}
                      material="tinted"
                      className="chip link"
                      onClick={() => onNavigate(ch.channel_id, 'sessions')}
                    >
                      {t('查看連線')}
                    </GlassButton>
                    {ch.config.requires_restart === true && <span className="text-xs text-amber-600 dark:text-amber-400">{t('待重啟')}</span>}

                    <div role="group" aria-label={t('{0} 操作', ch.name)} className="flex items-center gap-0.5">
                      <GlassButton
                        size="sm"
                        pull={false}
                        material="tinted"
                        className="chip icon-control"
                        title={t('通道設定')}
                        aria-label={t('通道設定 ') + ch.name}
                        onClick={() => setEditTarget(ch)}
                      >
                        <HugeiconsIcon icon={Settings02Icon} className="size-5" />
                      </GlassButton>
                    </div>
                    {editTarget?.channel_id === ch.channel_id && (
                      <ChannelEditor
                        channel={ch}
                        onClose={() => setEditTarget(null)}
                        onSave={onEditChannel}
                        info={
                          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-3 break-all text-xs">
                            <dt>{t('識別碼')}</dt>
                            <dd>{ch.channel_id}</dd>
                            <dt>{t('狀態')}</dt>
                            <dd>
                              {health.label} · {badgeFor(ch)}
                            </dd>
                            {port && (
                              <>
                                <dt>{t('監聽位址')}</dt>
                                <dd>127.0.0.1:{port}</dd>
                              </>
                            )}
                            {typeof ch.config.public_url === 'string' && (
                              <>
                                <dt>{t('公開網址')}</dt>
                                <dd>{ch.config.public_url}</dd>
                              </>
                            )}
                            {typeof ch.config.tunnel_id === 'string' && (
                              <>
                                <dt>Tunnel ID</dt>
                                <dd>{ch.config.tunnel_id}</dd>
                              </>
                            )}
                            {ch.state_directory && (
                              <>
                                <dt>{t('狀態目錄')}</dt>
                                <dd>{ch.state_directory}</dd>
                              </>
                            )}
                            {instances
                              .filter((i) => i.channel_id === ch.channel_id && i.status !== 'offline')
                              .map((i) => (
                                <div key={i.backend_instance} className="col-span-2">
                                  {i.transport.toUpperCase()} · PID {i.pid} ·{' '}
                                  {i.update_status?.installed_commit ? String(i.update_status.installed_commit).slice(0, 12) : t('版本未回報')}
                                </div>
                              ))}
                            <div className="col-span-2"><ChannelCopy channel={ch} /></div>
                          </dl>
                        }
                        actions={(done) => (
                          <div className="mt-3 flex flex-wrap gap-3">
                            <GlassButton
                              size="sm"
                              pull={false}
                              material="tinted"
                              type="button"
                              className="chip"
                              onClick={() =>
                                done(async () => {
                                  if (!ch.paused) {
                                    setInterruption({ name: ch.name, action: 'pause' });
                                    if (!(await confirmInterruption())) return;
                                  }
                                  await onPause(ch.channel_id, !ch.paused).catch(() => {});
                                })
                              }
                            >
                              {ch.paused ? t('恢復通道') : t('暫停通道')}
                            </GlassButton>
                            {hasServices &&
                              (['start', 'restart', 'stop'] as const).map((action) => (
                                <GlassButton
                                  size="sm"
                                  pull={false}
                                  material="tinted"
                                  key={action}
                                  type="button"
                                  className="chip"
                                  disabled={isBusy || (action === 'start' && allServicesRunning) || (action === 'stop' && !runningServices)}
                                  onClick={() => done(() => void handleServiceClick(ch, action))}
                                >
                                  {{ start: t('啟動服務'), restart: t('重啟服務'), stop: t('停止服務') }[action]}
                                </GlassButton>
                              ))}
                            <GlassButton
                              size="sm"
                              pull={false}
                              material="tinted"
                              type="button"
                              disabled={isBusy}
                              className="chip danger"
                              onClick={() => done(() => void handleDeleteClick(ch))}
                            >
                              {t('移除通道')}
                            </GlassButton>
                          </div>
                        )}
                      />
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>

      <GlassDialog alert controller={confirmDelete.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Delete02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>{t('移除通道「{0}」？', deleteTarget?.name ?? '')}</GlassDialogTitle>
          <GlassDialogDescription>
            {onboardingPreview ? label('previewRemove') : t('此操作會停止該通道對應的背景服務（如有）、將其移出開機自啟動設定，並從控制台清單刪除。')}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('取消')}</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">
              {t('確認移除')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassDialog alert controller={confirmInterruption.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={StopIcon} />
          </GlassDialogIcon>
          <GlassDialogTitle>
            {pausing ? t('暫停「{0}」通道？', interruption?.name ?? '') : t('停止「{0}」背景服務？', interruption?.name ?? '')}
          </GlassDialogTitle>
          <GlassDialogDescription>
            {pausing ? t('暫停後，這個通道會阻擋新的請求，直到恢復通道。') : t('停止後，連接此通道的 AI 客戶端將中斷連線，直到您重新啟動服務。')}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('取消')}</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">
              {pausing ? t('確認暫停') : t('確認停止')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
