import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Copy01Icon,
  Delete02Icon,
  Download01Icon,
  Key01Icon,
  PlayIcon,
  ReloadIcon,
  Settings02Icon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';
import {
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
} from '@/components/liquid-glass';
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
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-sm font-semibold text-neutral-900 dark:text-white">通道管理</h1>
          <p className="mt-0.5 text-xs text-neutral-600 dark:text-white/65">
            共 {channels.length} 個通道 · 管理自動啟動、加密憑證、背景服務與客戶端設定；如需熔斷通道請前往「設定」。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <GlassButton
            size="sm"
            material="clear"
            icon={<HugeiconsIcon icon={Download01Icon} />}
            title="從既有的 .artifacts/union-autostart.json 匯入尚未納管的服務"
            onClick={() => void onImportAutostart()}
          >
            匯入自啟動設定
          </GlassButton>
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-[#0A84FF] text-white"
            icon={<HugeiconsIcon icon={Add01Icon} />}
            onClick={onOpenAdd}
          >
            新增通道
          </GlassButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-x-hidden overflow-y-auto pr-1">
        {channels.length === 0 ? (
          <div className="grid flex-1 place-items-center rounded-2xl border border-neutral-200 bg-white text-xs text-neutral-500 dark:border-white/10 dark:bg-[#131924] dark:text-white/60">
            尚無通道，請點擊上方「新增通道」或「匯入自啟動設定」。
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

            return (
              <div
                key={ch.channel_id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-200 bg-white px-4 py-3.5 dark:border-white/10 dark:bg-[#131924]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`size-2.5 shrink-0 rounded-full ${
                        ch.paused ? 'bg-amber-500 dark:bg-amber-400' : isOnline ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-neutral-400 dark:bg-neutral-500'
                      }`}
                      title={ch.paused ? '已熔斷阻擋' : isOnline ? '在線運作中' : '離線'}
                    />
                    <span className="truncate text-sm font-semibold text-neutral-900 dark:text-white">{ch.name}</span>
                    <span className="inline-flex shrink-0 items-center rounded-full border border-neutral-200 bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:border-white/12 dark:bg-white/8 dark:text-white/80">
                      {badgeFor(ch)}
                    </span>
                    {ch.paused ? (
                      <button
                        type="button"
                        onClick={onOpenSettings}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-amber-500/35 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
                        title="前往設定頁解除熔斷"
                      >
                        已熔斷 · 前往設定
                        <HugeiconsIcon icon={Settings02Icon} className="size-3" />
                      </button>
                    ) : null}
                    {ch.secret_status ? (
                      <span
                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] ${
                          ch.secret_status.configured
                            ? 'border-emerald-600/25 bg-emerald-50 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-emerald-200'
                            : 'border-neutral-200 bg-neutral-100 text-neutral-600 dark:border-white/10 dark:bg-white/5 dark:text-white/60'
                        }`}
                        title="使用 Windows DPAPI 本機使用者金鑰單向加密儲存"
                      >
                        {ch.secret_status.configured ? '憑證已加密儲存' : '尚未設定憑證'}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-neutral-500 dark:text-white/60">
                    <span>{ch.channel_id}</span>
                    {port ? <span>127.0.0.1:{port}</span> : null}
                    {typeof ch.config.public_url === 'string' ? <span className="break-all">{ch.config.public_url}</span> : null}
                    {typeof ch.config.tunnel_id === 'string' ? <span>Tunnel: {ch.config.tunnel_id}</span> : null}
                    {ch.state_directory ? <span className="max-w-full truncate">{ch.state_directory}</span> : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3.5">
                  {hasServices ? (
                    <Switch
                      key={`${ch.channel_id}:${revertCounters[ch.channel_id] ?? 0}`}
                      size="sm"
                      label="開機自啟"
                      color="#0A84FF"
                      checked={ch.autostart}
                      onChange={checked => void handleAutostartChange(ch, checked)}
                    />
                  ) : null}

                  <GlassButtonGroup aria-label={`${ch.name} 操作`} size="sm" material="clear">
                    {hasServices ? (
                      <>
                        <GlassButtonGroupItem
                          aria-label="啟動服務"
                          title="啟動背景服務"
                          disabled={isBusy || allServicesRunning}
                          className="w-8 px-0!"
                          onClick={() => void handleServiceClick(ch, 'start')}
                        >
                          <HugeiconsIcon icon={PlayIcon} />
                        </GlassButtonGroupItem>
                        <GlassButtonGroupItem
                          aria-label="重啟服務"
                          title="重啟背景服務"
                          disabled={isBusy}
                          className="w-8 px-0!"
                          onClick={() => void handleServiceClick(ch, 'restart')}
                        >
                          <HugeiconsIcon icon={ReloadIcon} />
                        </GlassButtonGroupItem>
                        <GlassButtonGroupItem
                          aria-label="停止服務"
                          title="停止背景服務"
                          disabled={isBusy || runningServices === 0}
                          className="w-8 px-0!"
                          onClick={() => void handleServiceClick(ch, 'stop')}
                        >
                          <HugeiconsIcon icon={StopIcon} />
                        </GlassButtonGroupItem>
                      </>
                    ) : null}
                    {ch.client_snippet ? (
                      <>
                        {hasServices ? <GlassButtonGroupSeparator /> : null}
                        <GlassButtonGroupItem
                          aria-label="複製客戶端設定"
                          title="複製 mcpServers 設定 JSON"
                          className="w-8 px-0!"
                          onClick={() => void copySnippet(ch)}
                        >
                          <HugeiconsIcon icon={Copy01Icon} />
                        </GlassButtonGroupItem>
                      </>
                    ) : null}
                    {canRotateSecret ? (
                      <>
                        {(hasServices || ch.client_snippet) ? <GlassButtonGroupSeparator /> : null}
                        <GlassButtonGroupItem
                          aria-label="更新加密憑證"
                          title="更新 Windows DPAPI 加密憑證"
                          className="w-8 px-0!"
                          onClick={() => {
                            setSecretValue('');
                            setSecretTarget(ch);
                          }}
                        >
                          <HugeiconsIcon icon={Key01Icon} />
                        </GlassButtonGroupItem>
                      </>
                    ) : null}
                    {(hasServices || ch.client_snippet || canRotateSecret) ? <GlassButtonGroupSeparator /> : null}
                    <GlassButtonGroupItem
                      aria-label="移除通道"
                      title="移除此通道"
                      disabled={isBusy}
                      className="w-8 px-0! text-rose-600 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
                      onClick={() => void handleDeleteClick(ch)}
                    >
                      <HugeiconsIcon icon={Delete02Icon} />
                    </GlassButtonGroupItem>
                  </GlassButtonGroup>
                </div>
              </div>
            );
          })
        )}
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
              <label htmlFor="rotate-secret-input" className="text-xs font-medium text-neutral-700 dark:text-white/80">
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
