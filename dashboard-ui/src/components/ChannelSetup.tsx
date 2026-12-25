import { useState, type ReactNode } from 'react';
import { label } from '@/onboarding/words';
import { CopyButton } from './CopyButton';
import { languageState, t } from '@/i18n';
import type { ChannelKind, ChannelView } from '@/types';
import { GlassInput } from './liquid-glass';
import { EgoStatus, type Clients } from './ChannelClients';
import { connectText as say } from './connectionCopy';
import { channelText as c } from './channelCopy';

export function normalizeIssuer(value: string) {
  const domain = value.trim().match(/^(?:https:\/\/)?([a-z0-9-]+\.cloudflareaccess\.com)\/?$/i);
  return domain ? 'https://' + domain[1].toLowerCase() : value.trim();
}

export function usesExternalTunnel(channel: ChannelView) {
  return channel.kind === 'http_cloudflare' &&
    !channel.service_names.some(name => name === 'cloudflare' || name.startsWith('cloudflare-tunnel'));
}

type RouteStep = string | { label: string; url: string };
const cf = 'https://dash.cloudflare.com/?to=/:account/one/';
const cfZeroTrust: RouteStep = { label: 'Zero Trust', url: 'https://one.dash.cloudflare.com/' };
const cfApps: RouteStep = { label: 'Applications', url: cf + 'access-controls/apps' };
const cfTunnels: RouteStep = { label: 'Tunnels', url: 'https://dash.cloudflare.com/?to=/:account/tunnels' };
const openAISettings: RouteStep = { label: 'Settings', url: 'https://platform.openai.com/settings' };

const links: Record<string, [() => string, string, (string | RouteStep[])?]> = {
  domains: [() => c('domainsOverview'), 'https://dash.cloudflare.com/?to=/:account/domains', 'Domains → Overview'],
  public_url: [() => 'Cloudflare Tunnels', 'https://dash.cloudflare.com/?to=/:account/tunnels', [cfZeroTrust, 'Networking → Tunnels']],
  new_tunnel: [() => c('newTunnel'), 'https://dash.cloudflare.com/?to=/:account/tunnels/create', [cfZeroTrust, cfTunnels, 'Create a tunnel']],
  issuer: [() => c('teamSettings'), cf + 'settings', [cfZeroTrust, 'Settings → Team name and domain']],
  audience: [() => c('applications'), cf + 'access-controls/apps', [cfZeroTrust, cfApps, 'Edit → Advanced settings → AUD tag']],
  new_application: [() => c('newApplication'), cf + 'access-controls/apps/self-hosted/add', [cfZeroTrust, cfApps, 'Add an application → Self-hosted']],
  otp: [() => c('identityProviders'), cf + 'integrations/identity-providers', [cfZeroTrust, 'Integrations → Identity providers']],
  tunnel_id: [() => 'OpenAI Tunnels', 'https://platform.openai.com/settings/organization/tunnels', [openAISettings, 'Organization → Tunnels']],
  openai_api_key: [() => c('keys'), 'https://platform.openai.com/settings/organization/api-keys', [openAISettings, 'Organization → API keys']],
};
links.allowed_email = links.audience;
links.cloudflare_tunnel_token = links.public_url;

// Reveal a stable route on return. The dashboard neither inspects the new tab
// nor sends it the values in the form.
export function OfficialLink({ url, route, children, className }: {
  url: string; route?: string | RouteStep[]; children: ReactNode; className: string;
}) {
  const [opened, setOpened] = useState('');
  const home = new URL('/', url);
  const steps = typeof route === 'string' ? [route] : route;
  return <>
    <a href={url} className={className} target="_blank" rel="noopener noreferrer"
      onClick={() => setOpened(url)} onAuxClick={e => { if (e.button === 1) setOpened(url); }}>
      {children} <span aria-hidden="true">↗</span><span className="sr-only">{c('newTab')}</span>
    </a>
    {steps && steps.length > 0 && opened === url && <span role="status" className="muted basis-full text-[13px] leading-relaxed wrap-anywhere">
      {label('linkHelp')}{' '}
      <a href={home.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        {home.hostname}<span className="sr-only">{c('newTab')}</span>
      </a>
      {steps.map((step, index) => (
        <span key={index}>
          {' → '}
          {typeof step === 'string' ? step : (
            <a href={step.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
              {step.label}<span className="sr-only">{c('newTab')}</span>
            </a>
          )}
        </span>
      ))}
    </span>}
  </>;
}

export function FieldLink({ field }: { field?: string }) {
  const link = field && links[field];
  return link ? <OfficialLink url={link[1]} route={link[2]}
    className="inline-flex min-h-6 items-center text-xs underline underline-offset-2">
    {link[0]()}
  </OfficialLink> : null;
}

export function SetupHelp({ kind, external, muse, clients, editing, guided }: {
  kind: ChannelKind; external: boolean; muse: boolean; clients: Clients; editing?: boolean; guided?: boolean;
}) {
  const lang = languageState().resolved;
  const docs = 'https://github.com/Evanlau1798/union-mcp/blob/main/docs/';
  const guide = docs + 'connect' + (lang === 'en' ? '' : '.' + lang) + '.md';
  const http = kind === 'http_cloudflare';
  const prompt = [
    guided ? label('helper') : c(editing ? 'edit' : 'prompt'), !guided && c('auto'), guide,
    http ? 'Cloudflare Tunnel + Access' : kind === 'stdio_local' ? t('本機 Stdio') : 'OpenAI Tunnel',
    kind !== 'stdio_local' && docs + 'web-mcp-setup.md',
    http && c('routePrompt'),
    http && links.public_url[1], http && links.audience[1], http && links.issuer[1],
    kind === 'stdio_openai_tunnel' && c('openai'),
    kind === 'stdio_openai_tunnel' && links.tunnel_id[1],
    http && external && c('reuse'),
    http && muse && docs + 'muse.md',
    http && muse && c('musePrompt'),
    c('secrets'),
  ].filter(Boolean).join('\n');
  return (
    <section className="min-w-0 space-y-2 rounded-xl border border-current/15 p-3 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CopyButton compact label={say('prompt')} success={c('copied')} value={prompt} />
      </div>
      <p className="muted leading-relaxed">{say('copyHelp')}</p>
      <details>
        <summary className="cursor-pointer py-1">{c('agent')}</summary>
        {!guided && kind !== 'stdio_local' && <EgoStatus clients={clients} />}
        <textarea readOnly rows={5} value={prompt} aria-label={c('agent')}
          className="my-2 w-full resize-y rounded-lg border border-current/25 p-2 leading-relaxed select-text" />
        <a href={guide} target="_blank" rel="noopener noreferrer" className="underline">
          {c('guide')}<span className="sr-only">{c('newTab')}</span>
        </a>
      </details>
    </section>
  );
}

export function HttpHint({ field, port }: { field: string; port?: string }) {
  if (field !== 'allowed_email' && field !== 'issuer' && field !== 'audience' && field !== 'port' && field !== 'public_url') return null;
  return (
    <div id={'hint-' + field} className="muted text-xs leading-relaxed [overflow-wrap:anywhere]">
      {field === 'public_url' ? say('site') : c(field)}
      {field === 'port' && port && <code className="block select-text">http://127.0.0.1:{port}</code>}
      {field === 'allowed_email' && <details><summary className="cursor-pointer py-1">Cloudflare One-time PIN</summary>{c('otp')} <FieldLink field="otp" /></details>}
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

export function WakeFields({ value, onChange, editing, expanded }: { expanded?: boolean; value: Wake; onChange: (next: Wake) => void; editing?: boolean }) {
  const fields = <>
      <p id="ch-wake-help" className="muted text-xs leading-relaxed [overflow-wrap:anywhere]">
        {c('wakeHelp')}
        <code className="block select-text">/event → http://127.0.0.1:{value.port}</code>
      </p>
      {editing && <p className="muted text-xs">{c('changeWake')}</p>}
      <div className="space-y-1 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <label htmlFor="ch-wake-origin">{c('wakeHost')}</label><FieldLink field="public_url" />
        </div>
        <GlassInput material="tinted" type="url" id="ch-wake-origin" aria-describedby="ch-wake-help"
          className="w-full" placeholder="https://notify.example.com" clearLabel={t('清除')}
          value={value.origin} onValueChange={origin => onChange({ ...value, origin })} />
      </div>
      <label htmlFor="ch-wake-port" className="block space-y-1 text-xs">
        <span>{c('wakePort')}</span>
        <GlassInput material="tinted" type="number" id="ch-wake-port" aria-describedby="ch-wake-help"
          className="w-full" min={1024} max={65535} required={!!value.origin.trim()} disabled={!value.origin.trim()}
          clearable={false} value={value.port} onValueChange={port => onChange({ ...value, port })} />
      </label>
  </>;
  if (expanded) return <div className="grid gap-2">{fields}</div>;
  return (
    <details className="space-y-2 rounded-xl border border-current/15 p-3">
      <summary className="cursor-pointer font-medium">{c('wake')}</summary>
      {fields}
    </details>
  );
}
