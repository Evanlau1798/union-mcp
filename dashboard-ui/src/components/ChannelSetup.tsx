import { useRef } from 'react';
import { languageState, t } from '@/i18n';
import type { ChannelKind, ChannelView } from '@/types';
import { GlassButton, GlassInput } from './liquid-glass';
import { toast } from './liquid-glass/glass-toast';
import { channelText as c } from './channelCopy';

export function usesExternalTunnel(channel: ChannelView) {
  return channel.kind === 'http_cloudflare' &&
    !channel.service_names.some(name => name === 'cloudflare' || name.startsWith('cloudflare-tunnel'));
}

export function clientPath(value: string) {
  return value.trim().replace(/^"([^"]+)"$/, '$1').trim();
}

export function SetupHelp({ kind, external, muse }: { kind: ChannelKind; external: boolean; muse: boolean }) {
  const preview = useRef<HTMLTextAreaElement>(null);
  const lang = languageState().resolved;
  const docs = 'https://github.com/Evanlau1798/union-mcp/blob/main/docs/';
  const guide = docs + 'connect' + (lang === 'en' ? '' : '.' + lang) + '.md';
  const http = kind === 'http_cloudflare';
  const prompt = [
    c('prompt'), guide,
    http ? 'Cloudflare Tunnel + Access' : kind === 'stdio_local' ? t('本機 Stdio') : 'OpenAI Tunnel',
    http && docs + 'web-mcp-setup.md',
    http && c('routePrompt'),
    http && external && c('reuse'),
    http && muse && docs + 'muse.md',
    http && muse && c('musePrompt'),
    c('secrets'),
  ].filter(Boolean).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      toast.success(c('copied'));
    } catch {
      preview.current?.focus();
      preview.current?.select();
      toast.error(t('無法存取剪貼簿，請手動選取複製'));
    }
  };
  return (
    <details className="text-xs">
      <summary className="text-[var(--accent)]">{c('agent')}</summary>
      <textarea readOnly ref={preview} rows={5} value={prompt} aria-label={c('agent')}
        className="my-2 w-full resize-y rounded-lg border border-current/25 p-2 leading-relaxed select-text" />
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <a href={guide} target="_blank" rel="noreferrer" className="underline">{c('guide')}</a>
        <GlassButton type="button" size="sm" material="tinted" onClick={copy}>{c('copy')}</GlassButton>
      </div>
    </details>
  );
}

export function HttpHint({ field, port }: { field: string; port?: string }) {
  if (field !== 'allowed_email' && field !== 'issuer' && field !== 'audience' && field !== 'port' && field !== 'public_url') return null;
  return (
    <div id={'hint-' + field} className="muted text-xs leading-relaxed [overflow-wrap:anywhere]">
      {c(field)}
      {field === 'port' && port && <code className="block select-text">http://127.0.0.1:{port}</code>}
      {field === 'allowed_email' && <p>{c('otp')}</p>}
    </div>
  );
}

export type Wake = { origin: string; port: string };
export const emptyWake: Wake = { origin: '', port: '59273' };

export function wakeFields(wake: Wake, publicUrl: string, port: string) {
  if (!wake.origin.trim()) return {};
  const origin = wake.origin.trim().toLowerCase();
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || origin !== url.origin || url.port ||
      url.hostname === new URL(publicUrl).hostname.replace(/\.$/, '') || Number(wake.port) === Number(port)) return null;
  } catch {
    return null;
  }
  return { wake_origin: origin.replace(/^https:/, 'wss:'), wake_port: Number(wake.port) };
}

export function WakeFields({ value, onChange, editing }: { value: Wake; onChange: (next: Wake) => void; editing?: boolean }) {
  return (
    <details className="space-y-2 rounded-xl border border-current/15 p-3">
      <summary className="cursor-pointer font-medium">{c('wake')}</summary>
      <p id="ch-wake-help" className="muted text-xs leading-relaxed [overflow-wrap:anywhere]">
        {c('wakeHelp')}
        <code className="block select-text">/event → http://127.0.0.1:{value.port}</code>
      </p>
      {editing && <p className="muted text-xs">{c('changeWake')}</p>}
      <label htmlFor="ch-wake-origin" className="block space-y-1 text-xs">
        <span>{c('wakeHost')}</span>
        <GlassInput material="tinted" type="url" id="ch-wake-origin" aria-describedby="ch-wake-help"
          className="w-full" placeholder="https://notify.example.com" clearLabel={t('清除')}
          value={value.origin} onValueChange={origin => onChange({ ...value, origin })} />
      </label>
      <label htmlFor="ch-wake-port" className="block space-y-1 text-xs">
        <span>{c('wakePort')}</span>
        <GlassInput material="tinted" type="number" id="ch-wake-port" aria-describedby="ch-wake-help"
          className="w-full" min={1024} max={65535} required={!!value.origin.trim()} disabled={!value.origin.trim()}
          clearable={false} value={value.port} onValueChange={port => onChange({ ...value, port })} />
      </label>
    </details>
  );
}
