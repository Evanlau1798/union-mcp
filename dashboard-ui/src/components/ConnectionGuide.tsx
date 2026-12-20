import { ArrowRight01Icon, ComputerTerminal01Icon, Globe02Icon, Link01Icon, Message01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';
import { workEnabled } from '@/features';
import { t } from '@/i18n';
import type { ChannelKind, ChannelView } from '@/types';
import { ChannelRecovery, missingKey } from './ChannelRecovery';
import { ChatGPTSetup } from './ChatGPTSetup';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle } from './liquid-glass/glass-dialog';
import { CopyButton } from './CopyButton';
import { connectText as say } from './connectionCopy';
import { GlassButton, GlassCard } from './liquid-glass';
import './connection-guide.css';

export type StartChannel = (kind: ChannelKind) => void;

const routes = [
  ['http_cloudflare', 'web', 'remote', Globe02Icon],
  ['stdio_local', 'desktop', 'local', ComputerTerminal01Icon],
  ['stdio_openai_tunnel', 'tunnel', 'private', Link01Icon],
] as const;

export function ChannelChoices({ start, bots }: { start: StartChannel; bots?: () => void }) {
  const row = (action: () => void, title: string, hint: string, icon: typeof Globe02Icon) => (
    <button type="button" aria-haspopup="dialog" className="connection-choice" key={title} onClick={action}>
      <span className="connection-symbol"><HugeiconsIcon icon={icon} size={22} /></span>
      <span className="grid min-w-0 gap-1">
        <strong className="text-[15px] leading-snug font-semibold">{title}</strong>
        <span className="muted text-[13px] leading-relaxed">{hint}</span>
      </span>
      <HugeiconsIcon icon={ArrowRight01Icon} size={16} className="muted" />
    </button>
  );
  return <div className="connection-choices">
    {routes.map(([kind, title, hint, icon]) => row(() => start(kind), say(title), say(hint), icon))}
    {workEnabled && bots && row(bots, say('bot'), say('bots'), Message01Icon)}
  </div>;
}

export function FirstConnection({ start, manage, bots }: { start: StartChannel; manage: () => void; bots: () => void }) {
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 sm:px-6">
      <div className="mx-auto flex min-h-full max-w-5xl flex-col justify-center py-5 md:pb-16">
        <GlassCard nativeBackdrop material="tinted" className="panel intro-connect">
          <div className="grid min-w-0 gap-3">
            <img src="/union.svg?v=2" width="46" height="46" alt="Union MCP" className="mb-2 size-9 sm:size-12" />
            <h1 className="text-balance text-[clamp(1.6rem,3vw,2.2rem)] leading-tight font-semibold tracking-tight">{say('start')}</h1>
            <p className="muted max-w-sm text-sm leading-relaxed">{say('intro')}</p>
          </div>
          <ChannelChoices start={start} bots={bots} />
        </GlassCard>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[13px]">
          <span className="muted">{say('import')}</span>
          <GlassButton className="chip link min-h-10!" size="sm" pull={false} material="tinted" onClick={manage}>{t('管理通道')}</GlassButton>
        </div>
      </div>
    </div>
  );
}

export function channelHealth(ch: ChannelView, online: boolean) {
  const idle = 'bg-[#AEAEB2] dark:bg-[#636366]';
  const attention = 'bg-[#FF9500]';
  if (ch.paused) return { label: t('已暫停'), dot: attention };
  if (!online && ch.kind === 'stdio_local' && ch.managed) return { label: say('pending'), dot: idle };
  const partial = online && ch.service_statuses.some(service => !service.running);
  if (missingKey(ch)) return { label: say('noSecret'), dot: attention };
  if (partial) return { label: say('partial'), dot: attention };
  return online ? { label: t('在線'), dot: 'bg-[#34C759]' } : { label: t('離線'), dot: idle };
}

function clientSettings(ch: ChannelView) {
  if (ch.client_snippet) return JSON.stringify(ch.client_snippet, null, 2);
  if (ch.managed && ch.kind === 'http_cloudflare' && typeof ch.config.public_url === 'string') {
    try {
      const url = new URL(ch.config.public_url);
      if (url.protocol === 'https:' && url.origin === ch.config.public_url) return url.origin + '/mcp';
    } catch { /* Older imported channels may have no usable URL. */ }
  }
}

export function ChannelCopy({ channel }: { channel: ChannelView }) {
  const value = clientSettings(channel);
  if (!value) return null;
  return <CopyButton compact value={value} label={channel.client_snippet ? t('複製設定 JSON') : say('link')} />;
}

export function ResumeConnection({ channel }: { channel: ChannelView }) {
  const [open, setOpen] = useState(false);
  const tunnel = channel.kind === 'stdio_openai_tunnel';
  if (!channel.managed || (tunnel ? !channel.config.tunnel_id : !clientSettings(channel))) return null;
  return <>
    <GlassButton size="sm" pull={false} material="tinted" className="chip link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {say(tunnel ? 'setupLater' : 'resume')}
    </GlassButton>
    <GlassDialog open={open} onOpenChange={setOpen}>
      <GlassDialogContent className="w-[min(31rem,calc(100vw-2rem))]!">
        <GlassDialogTitle className="truncate">{channel.name}</GlassDialogTitle>
        <ConnectionNext channel={channel} />
        <GlassDialogFooter className="shrink-0"><GlassDialogClose variant="solid">{t('完成')}</GlassDialogClose></GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  </>;
}

export function ConnectionNext({ channel, forBot }: { channel: ChannelView; forBot?: 'ready' | 'waiting' }) {
  const local = channel.kind === 'stdio_local';
  const value = clientSettings(channel);
  return <div className="grid min-h-0 gap-4 overflow-y-auto overscroll-contain px-1 py-2 text-sm leading-relaxed wrap-anywhere">
    <ChannelRecovery key={channel.channel_id} channel={channel} />
    {workEnabled && forBot ? <p>{say(forBot === 'ready' ? 'nextBot' : 'startFirst')}</p> : <>
    {channel.kind === 'stdio_openai_tunnel' ? <ChatGPTSetup id={channel.config.tunnel_id} /> :
    <div className="grid min-w-0 justify-items-start gap-2">
      <p>{say(local ? 'paste' : 'pasteWeb')}</p>
      <ChannelCopy channel={channel} />
      {local && <details className="w-full min-w-0">
        <summary className="cursor-pointer py-2 font-medium">{say('appSettings')}</summary>
        <dl className="grid gap-1 rounded-xl bg-(--wash) p-3 text-[13px]">
          <dt className="font-semibold">Claude Desktop</dt>
          <dd>{say('claudeMenu')}<code className="block select-text">%APPDATA%\Claude\claude_desktop_config.json</code></dd>
          <dt className="mt-2 font-semibold">Cursor</dt>
          <dd>{say('cursorPath')}<code className="block select-text">.cursor/mcp.json</code></dd>
        </dl>
      </details>}
      {value && <details className="w-full min-w-0">
        <summary className="cursor-pointer py-1 text-xs">{say('full')}</summary>
        <pre className="mt-1 rounded-xl bg-(--wash) p-3 text-xs whitespace-pre-wrap select-text">{value}</pre>
      </details>}
    </div>}
    <div className="grid min-w-0 justify-items-start gap-2">
      <p>{say('try')}</p>
      <CopyButton label={say('check')} value={say('sample')} />
    </div>
    </>}
  </div>;
}
