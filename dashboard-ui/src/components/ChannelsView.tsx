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
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ChannelView } from '@/types';

type Props = {
  channels: ChannelView[];
  onOpenAdd: () => void;
  onImportAutostart: () => Promise<void>;
  onTogglePause: (channelId: string, paused: boolean) => Promise<void>;
  onToggleAutostart: (channelId: string, autostart: boolean) => Promise<void>;
  onRotateSecret: (channel: ChannelView, secret: string) => Promise<void>;
  onServiceAction: (channelId: string, action: 'start' | 'stop' | 'restart') => Promise<void>;
  onDeleteChannel: (channelId: string) => Promise<void>;
};

function badgeFor(ch: ChannelView): string {
  if (!ch.managed) return 'ADHOC';
  if (ch.kind === 'http_cloudflare') return 'HTTP';
  if (ch.kind === 'stdio_openai_tunnel') return 'OPENAI';
  return 'STDIO';
}

export function ChannelsView({
  channels,
  onOpenAdd,
  onImportAutostart,
  onTogglePause,
  onToggleAutostart,
  onRotateSecret,
  onServiceAction,
  onDeleteChannel,
}: Props) {
  const [confirmDelete] = useState(() => createConfirm());
  const [pendingDelete, setPendingDelete] = useState<ChannelView | null>(null);
  const [secretTarget, setSecretTarget] = useState<ChannelView | null>(null);
  const [newSecret, setNewSecret] = useState('');

  const handleDeleteClick = async (ch: ChannelView) => {
    setPendingDelete(ch);
    if (await confirmDelete()) {
      await onDeleteChannel(ch.channel_id);
    }
    setPendingDelete(null);
  };

  const copySnippet = async (ch: ChannelView) => {
    if (!ch.client_snippet) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(ch.client_snippet, null, 2));
      toast.success('已複製 mcpServers JSON');
    } catch {
      toast.error('複製失敗');
    }
  };

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs text-white/50 tabular-nums">{channels.length} channels</span>
        <div className="flex items-center gap-2">
          <GlassButton
            size="md"
            icon={<HugeiconsIcon icon={Download01Icon} />}
            iconPosition="start"
            onClick={() => void onImportAutostart()}
          >
            匯入自啟動
          </GlassButton>
          <GlassButton
            size="md"
            material="tinted"
            className="bg-[#0A84FF] text-white"
            icon={<HugeiconsIcon icon={Add01Icon} />}
            iconPosition="start"
            onClick={onOpenAdd}
          >
            新增通道
          </GlassButton>
        </div>
      </div>

      <section className="flex min-h-0 flex-col gap-2.5 overflow-auto rounded-2xl border border-white/10 bg-white/[0.03] p-4">
        {channels.length === 0 ? (
          <div className="grid flex-1 place-items-center text-xs text-white/40">尚無通道</div>
        ) : (
          channels.map(ch => {
            const hasServices = ch.service_names.length > 0;
            const runningCount = ch.service_statuses.filter(s => s.running).length;
            const port = typeof ch.config.port === 'number' ? ch.config.port : null;
            const canRotateSecret = ch.kind === 'http_cloudflare' || ch.kind === 'stdio_openai_tunnel';
            return (
              <div
                key={ch.channel_id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.035] px-4 py-3.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`size-2.5 rounded-full ${
                        ch.paused ? 'bg-amber-400' : runningCount > 0 ? 'bg-emerald-400' : 'bg-neutral-600'
                      }`}
                    />
                    <span className="truncate text-sm font-semibold text-white">{ch.name}</span>
                    <span className="inline-flex shrink-0 items-center rounded-full border border-white/12 bg-white/8 px-2 py-0.5 font-mono text-[10px] font-medium text-white/75">
                      {badgeFor(ch)}
                    </span>
                    {ch.secret_status ? (
                      <span className={`font-mono text-[11px] ${ch.secret_status.configured ? 'text-emerald-300/80' : 'text-white/35'}`}>
                        DPAPI {ch.secret_status.configured ? 'SET' : 'NONE'}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-white/45">
                    <span>{ch.channel_id}</span>
                    {port ? <span>127.0.0.1:{port}</span> : null}
                    {typeof ch.config.public_url === 'string' ? <span>{ch.config.public_url}</span> : null}
                    {typeof ch.config.tunnel_id === 'string' ? <span>{ch.config.tunnel_id}</span> : null}
                    {ch.state_directory ? <span className="truncate">{ch.state_directory}</span> : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  {hasServices ? (
                    <Switch
                      size="sm"
                      label="自啟"
                      color="#0A84FF"
                      checked={ch.autostart}
                      onChange={checked => void onToggleAutostart(ch.channel_id, checked)}
                    />
                  ) : null}

                  <Switch
                    size="sm"
                    label="放行"
                    color="#34c759"
                    checked={!ch.paused}
                    onChange={checked => void onTogglePause(ch.channel_id, !checked)}
                  />

                  <GlassButtonGroup aria-label={`${ch.name} 操作`} size="sm" material="clear">
                    {hasServices ? (
                      <>
                        <GlassButtonGroupItem aria-label="啟動" className="px-0" onClick={() => void onServiceAction(ch.channel_id, 'start')}>
                          <HugeiconsIcon icon={PlayIcon} />
                        </GlassButtonGroupItem>
                        <GlassButtonGroupItem aria-label="重啟" className="px-0" onClick={() => void onServiceAction(ch.channel_id, 'restart')}>
                          <HugeiconsIcon icon={ReloadIcon} />
                        </GlassButtonGroupItem>
                        <GlassButtonGroupItem aria-label="停止" className="px-0" onClick={() => void onServiceAction(ch.channel_id, 'stop')}>
                          <HugeiconsIcon icon={StopIcon} />
                        </GlassButtonGroupItem>
                        <GlassButtonGroupSeparator />
                      </>
                    ) : null}

                    {ch.client_snippet ? (
                      <GlassButtonGroupItem aria-label="複製 Client JSON" className="px-0" onClick={() => void copySnippet(ch)}>
                        <HugeiconsIcon icon={Copy01Icon} />
                      </GlassButtonGroupItem>
                    ) : null}

                    {canRotateSecret ? (
                      <GlassButtonGroupItem
                        aria-label="更新 DPAPI 憑證"
                        className="px-0"
                        onClick={() => {
                          setSecretTarget(ch);
                          setNewSecret('');
                        }}
                      >
                        <HugeiconsIcon icon={Key01Icon} />
                      </GlassButtonGroupItem>
                    ) : null}

                    <GlassButtonGroupItem
                      aria-label="移除通道"
                      className="px-0 text-rose-300"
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
      </section>

      <GlassDialog alert controller={confirmDelete.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Delete02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>移除「{pendingDelete?.name ?? ''}」？</GlassDialogTitle>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">移除</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      <GlassDialog open={Boolean(secretTarget)} onOpenChange={open => { if (!open) setSecretTarget(null); }}>
        <GlassDialogContent>
          <GlassDialogTitle>更新 DPAPI 憑證 · {secretTarget?.name}</GlassDialogTitle>
          <form
            method="dialog"
            className="flex flex-col gap-4"
            onSubmit={event => {
              event.preventDefault();
              if (!secretTarget || !newSecret.trim()) return;
              const target = secretTarget;
              const value = newSecret.trim();
              setNewSecret('');
              setSecretTarget(null);
              void onRotateSecret(target, value);
            }}
          >
            <GlassInput
              size="md"
              type="password"
              required
              autoComplete="off"
              placeholder={secretTarget?.kind === 'http_cloudflare' ? 'Cloudflare Tunnel Token' : 'CONTROL_PLANE_API_KEY'}
              aria-label="Write-Only 憑證"
              value={newSecret}
              onValueChange={setNewSecret}
              className="w-full"
            />
            <GlassDialogFooter>
              <GlassDialogClose>取消</GlassDialogClose>
              <GlassDialogClose type="submit" variant="solid">加密寫入</GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
