import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { label } from '@/onboarding/words';
import { missingKey } from './ChannelRecovery';
import { CopyButton } from './CopyButton';
import { connectText as say } from './connectionCopy';
import { GlassButton, GlassCard } from './liquid-glass';
import './connection-guide.css';

export function FirstConnection({ start, later }: { start: () => void; later: () => void }) {
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 sm:px-6">
      <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center py-5 md:pb-16">
        <GlassCard nativeBackdrop material="tinted" className="panel intro-connect">
          <span className="intro-mark"><img src="/union.svg?v=2" width="58" height="58" alt="" /></span>
          <h1 className="text-balance text-[clamp(1.6rem,3vw,2.2rem)] leading-tight font-semibold tracking-tight">{label('welcome')}</h1>
          <p className="muted max-w-md text-[15px] leading-relaxed">{label('intro')}</p>
          <div className="mt-3 flex flex-wrap justify-center gap-2.5">
            <GlassButton pull={false} material="tinted" className="min-h-11! bg-[#007aff] px-6! text-white" aria-haspopup="dialog" onClick={start}>{label('begin')}</GlassButton>
            <GlassButton pull={false} material="tinted" className="chip min-h-11! px-6!" onClick={later}>{label('later')}</GlassButton>
          </div>
        </GlassCard>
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
  const running = ch.managed && ch.kind !== 'stdio_local' ? label('localRunning') : t('在線');
  return online ? { label: running, dot: 'bg-[#34C759]' } : { label: t('離線'), dot: idle };
}

export function clientSettings(ch: ChannelView) {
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
