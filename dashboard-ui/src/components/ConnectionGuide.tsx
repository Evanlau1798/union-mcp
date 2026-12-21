import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { label } from '@/onboarding/words';
import { missingKey } from './ChannelRecovery';
import { CopyButton } from './CopyButton';
import { connectText as say } from './connectionCopy';
import './connection-guide.css';

export function canResumeSetup(ch: ChannelView) {
  return ch.managed && !!(ch.config.tunnel_id || clientSettings(ch));
}

export function channelHealth(ch: ChannelView, hasInstance: boolean) {
  const online = hasInstance || ch.service_statuses.some(s => s.running);
  const idle = 'bg-[#AEAEB2] dark:bg-[#636366]';
  const attention = 'bg-[#FF9500]';
  if (ch.paused) return { label: t('已暫停'), dot: attention };
  if (!online && ch.kind === 'stdio_local' && ch.managed) return { label: say('pending'), dot: idle };
  const partial = online && ch.service_statuses.some(service => !service.running);
  if (missingKey(ch)) return { label: say('noSecret'), dot: attention };
  if (partial) return { label: say('partial'), dot: attention };
  if (online && !hasInstance && ch.managed && ch.kind !== 'stdio_local') {
    const tunnel = ch.kind === 'stdio_openai_tunnel';
    const waiting = tunnel && !ch.setup_checks?.some(proof => proof.platform === 'chatgpt');
    const message = !tunnel ? 'idleService' : waiting ? 'waitingChat' : 'resumeChat';
    return { label: label(message), dot: 'bg-[#0A84FF]', standby: true, waiting };
  }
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
