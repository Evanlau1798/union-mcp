import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  Key01Icon,
  PlayIcon,
  ReloadIcon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { GlassButton } from '@/components/liquid-glass';
import { Switch } from '@/components/liquid-glass/controls/Switch';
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
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ChannelView, InstanceView } from '@/types';

type Props = {
  channels: ChannelView[];
  instances: InstanceView[];
  onOpenAdd: () => void;
  onImportAutostart: () => Promise<void>;
  onToggleAutostart: (channelId: string, autostart: boolean) => Promise<void>;
  onRotateSecret: (channel: ChannelView, secret: string) => Promise<void>;
  onServiceAction: (channelId: string, action: 'start' | 'stop' | 'restart') => Promise<void>;
  onDeleteChannel: (channelId: string) => Promise<void>;
  onOpenSettings: () => void;
};

function badgeFor(ch: ChannelView): string {
  if (!ch.managed) return '外部實例';
  if (ch.kind === 'http_cloudflare') return 'HTTP 遠端';
  if (ch.kind === 'stdio_openai_tunnel') return 'OpenAI 通道';
  return '本機 Stdio';
}

const ROW_ICON_BTN =
  'flex size-8 cursor-pointer items-center justify-center rounded-lg text-[#6E6E73] transition hover:bg-black/[0.06] hover:text-[#1D1D1F] disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#98989D] dark:hover:bg-white/[0.08] dark:hover:text-[#F5F5F7]';

export function ChannelsView({
  channels,
  instances,
  onOpenAdd,
  onImportAutostart,
  onToggleAutostart,
  onRotateSecret,
  onServiceAction,
  onDeleteChannel,
  onOpenSettings,
}: Props) {
  const [confirmDelete] = useState(() => createConfirm());
  const [deleteTarget, setDeleteTarget] = useState<ChannelView | null>(null);
  const [confirmStop] = useState(() => createConfirm());
  const [stopTarget, setStopTarget] = useState<ChannelView | null>(null);
  const [secretTarget, setSecretTarget] = useState<ChannelView | null>(null);
  const [secretValue, setSecretValue] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const [busyChannel, setBusyChannel] = useState<string | null>(null);
  const [revertCounters, setRevertCounters] = useState<Record<string, number>>({});

  const onlineInstanceChannels = new Set(
    instances.filter(item => item.status !== 'offline').map(item => item.channel_id),
  );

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
      setStopTarget(ch);
      if (!(await confirmStop())) return;
    }
    setBusyChannel(ch.channel_id);
    try {
      await onServiceAction(ch.channel_id, action);
    } finally {
      setBusyChannel(null);
    }
  };

  const handleAutostartChange = async (ch: ChannelView, checked: boolean) => {
    try {
      await onToggleAutostart(ch.channel_id, checked);
    } catch {
      setRevertCounters(prev => ({ ...prev, [ch.channel_id]: (prev[ch.channel_id] ?? 0) + 1 }));
    }
  };

  const handleSaveSecret = async () => {
    if (!secretTarget || !secretValue.trim()) return;
    setSavingSecret(true);
    try {
      await onRotateSecret(secretTarget, secretValue.trim());
      setSecretValue('');
      setSecretTarget(null);
    } finally {
      setSavingSecret(false);
    }
  };

  const copySnippet = async (ch: ChannelView) => {
    if (!ch.client_snippet) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(ch.client_snippet, null, 2));
      toast.success('已複製客戶端 MCP 設定 JSON');
    } catch {
      toast.error('無法存取剪貼簿');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 pt-[var(--nav-offset)] pb-10 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-3 px-1">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">通道</h1>
            <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
              共 {channels.length} 個通道 · 管理自動啟動、加密憑證、背景服務與客戶端設定；通道熔斷已集中於「設定」。
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              title="從既有的 .artifacts/union-autostart.json 匯入尚未納管的服務"
              onClick={() => void onImportAutostart()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium text-[#1D1D1F] transition hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
            >
              <HugeiconsIcon icon={Download01Icon} className="size-3.5 text-[#6E6E73] dark:text-[#98989D]" />
              匯入自啟動設定
            </button>
            <GlassButton
              size="sm"
              material="tinted"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
              icon={<HugeiconsIcon icon={Add01Icon} />}
              onClick={onOpenAdd}
            >
              新增通道
            </GlassButton>
          </div>
        </div>

        {/* Single-layer Apple Grouped Inset List */}
        <section className="divide-y divide-black/[0.07] overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] dark:divide-white/[0.08] dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
          {channels.length === 0 ? (
            <div className="px-5 py-12 text-center text-xs text-[#6E6E73] dark:text-[#98989D]">
              尚無通道，請點擊右上角「新增通道」或「匯入自啟動設定」。
            </div>
          ) : (
            channels.map(ch => {
              const hasServices = ch.service_names.length > 0;
              const runningServices = ch.service_statuses.filter(s => s.running).length;
              const hasOnlineInstance = onlineInstanceChannels.has(ch.channel_id);
              const isOnline = hasOnlineInstance || runningServices > 0;
              const port = typeof ch.config.port === 'number' ? ch.config.port : null;
              const canRotateSecret = ch.kind === 'http_cloudflare' || ch.kind === 'stdio_openai_tunnel';
              const isBusy = busyChannel === ch.channel_id;
              const allServicesRunning = hasServices && runningServices >= ch.service_names.length;

              const metaParts: string[] = [badgeFor(ch)];
              if (ch.secret_status) {
                metaParts.push(ch.secret_status.configured ? '憑證已加密儲存' : '尚未設定憑證');
              }

              return (
                <div
                  key={ch.channel_id}
                  className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          ch.paused ? 'bg-[#FF9500]' : isOnline ? 'bg-[#34C759]' : 'bg-[#AEAEB2] dark:bg-[#636366]'
                        }`}
                        title={ch.paused ? '已熔斷阻擋' : isOnline ? '在線運作中' : '離線'}
                      />
                      <span className="truncate text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ch.name}</span>
                      <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">{metaParts.join(' · ')}</span>
                      {ch.paused ? (
                        <button
                          type="button"
                          onClick={onOpenSettings}
                          className="cursor-pointer text-xs font-medium text-[#007AFF] hover:opacity-75 dark:text-[#0A84FF]"
                          title="前往設定頁解除熔斷"
                        >
                          已熔斷（前往解除）
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4.5 font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                      <span>{ch.channel_id}</span>
                      {port ? <span>127.0.0.1:{port}</span> : null}
                      {typeof ch.config.public_url === 'string' ? <span className="break-all">{ch.config.public_url}</span> : null}
                      {typeof ch.config.tunnel_id === 'string' ? <span>Tunnel {ch.config.tunnel_id}</span> : null}
                      {ch.state_directory ? <span className="max-w-full truncate">{ch.state_directory}</span> : null}
                    </div>
                  </div>

                  {/* Quiet borderless native controls (HIG: no Liquid Glass spam per row) */}
                  <div className="flex flex-wrap items-center gap-4">
                    {hasServices ? (
                      <Switch
                        key={`${ch.channel_id}:${revertCounters[ch.channel_id] ?? 0}`}
                        size="sm"
                        label="開機自啟"
                        color="#007AFF"
                        checked={ch.autostart}
                        onChange={checked => void handleAutostartChange(ch, checked)}
                      />
                    ) : null}

                    <div role="group" aria-label={`${ch.name} 操作`} className="flex items-center gap-0.5">
                      {hasServices ? (
                        <>
                          <button
                            type="button"
                            aria-label="啟動服務"
                            title="啟動背景服務"
                            disabled={isBusy || allServicesRunning}
                            className={ROW_ICON_BTN}
                            onClick={() => void handleServiceClick(ch, 'start')}
                          >
                            <HugeiconsIcon icon={PlayIcon} className="size-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="重啟服務"
                            title="重啟背景服務"
                            disabled={isBusy}
                            className={ROW_ICON_BTN}
                            onClick={() => void handleServiceClick(ch, 'restart')}
                          >
                            <HugeiconsIcon icon={ReloadIcon} className="size-4" />
                          </button>
                          <button
                            type="button"
                            aria-label="停止服務"
                            title="停止背景服務"
                            disabled={isBusy || runningServices === 0}
                            className={ROW_ICON_BTN}
                            onClick={() => void handleServiceClick(ch, 'stop')}
                          >
                            <HugeiconsIcon icon={StopIcon} className="size-4" />
                          </button>
                        </>
                      ) : null}
                      {ch.client_snippet ? (
                        <button
                          type="button"
                          aria-label="複製客戶端設定"
                          title="複製 mcpServers 設定 JSON"
                          className={ROW_ICON_BTN}
                          onClick={() => void copySnippet(ch)}
                        >
                          <HugeiconsIcon icon={Copy01Icon} className="size-4" />
                        </button>
                      ) : null}
                      {canRotateSecret ? (
                        <button
                          type="button"
                          aria-label="更新加密憑證"
                          title="更新 Windows DPAPI 加密憑證"
                          className={ROW_ICON_BTN}
                          onClick={() => {
                            setSecretValue('');
                            setSecretTarget(ch);
                          }}
                        >
                          <HugeiconsIcon icon={Key01Icon} className="size-4" />
                        </button>
                      ) : null}
                      {(hasServices || ch.client_snippet || canRotateSecret) ? (
                        <span aria-hidden className="mx-1 h-4 w-px bg-black/[0.08] dark:bg-white/[0.1]" />
                      ) : null}
                      <button
                        type="button"
                        aria-label="移除通道"
                        title="移除此通道"
                        disabled={isBusy}
                        className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-[#FF3B30] transition hover:bg-[#FF3B30]/10 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#FF453A] dark:hover:bg-[#FF453A]/14"
                        onClick={() => void handleDeleteClick(ch)}
                      >
                        <HugeiconsIcon icon={Delete02Icon} className="size-4" />
                      </button>
                    </div>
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
          <GlassDialogTitle>移除通道「{deleteTarget?.name ?? ''}」？</GlassDialogTitle>
          <GlassDialogDescription>
            此操作會停止該通道對應的背景服務（如有）、將其移出開機自啟動設定，並從控制台清單刪除。
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">確認移除</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassDialog alert controller={confirmStop.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={StopIcon} />
          </GlassDialogIcon>
          <GlassDialogTitle>停止「{stopTarget?.name ?? ''}」背景服務？</GlassDialogTitle>
          <GlassDialogDescription>
            停止後，連接此通道的 AI 客戶端將中斷連線，直到您重新啟動服務。
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">確認停止</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassDialog open={Boolean(secretTarget)} onOpenChange={open => { if (!open) setSecretTarget(null); }}>
        <GlassDialogContent className="w-[min(28rem,calc(100vw-2rem))]!">
          <GlassDialogTitle>
            {secretTarget?.kind === 'http_cloudflare'
              ? '更新 Cloudflare Tunnel Token'
              : '更新 OpenAI Control Plane API Key'}
          </GlassDialogTitle>
          <GlassDialogDescription>
            憑證將以 Windows DPAPI 加密寫入本機檔案（僅寫入、永不回顯明文）。更新完成後請重啟該通道背景服務才會套用新憑證。
          </GlassDialogDescription>
          <form
            className="mt-4 flex flex-col gap-3"
            onSubmit={event => {
              event.preventDefault();
              void handleSaveSecret();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor="rotate-secret-input" className="text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                {secretTarget?.kind === 'http_cloudflare' ? '新的 Tunnel Token' : '新的 API Key'}
              </label>
              <GlassInput
                id="rotate-secret-input"
                size="md"
                type="password"
                autoComplete="off"
                clearLabel="清除"
                placeholder="貼上新的機密金鑰"
                value={secretValue}
                onValueChange={setSecretValue}
                className="w-full"
              />
            </div>
            <GlassDialogFooter>
              <GlassDialogClose>取消</GlassDialogClose>
              <GlassDialogClose
                type="submit"
                variant="solid"
                disabled={savingSecret || !secretValue.trim()}
              >
                {savingSecret ? '加密寫入中...' : '加密儲存憑證'}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
