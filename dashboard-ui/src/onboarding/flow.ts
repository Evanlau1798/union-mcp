import type { ChannelKind, ChannelView } from '@/types';
import { request } from '@/api';
import { clientSettings } from '@/components/ConnectionGuide';
import { clientPath, type Clients } from '@/components/ChannelClients';
import { normalizeIssuer } from '@/components/ChannelSetup';
import { normalizeCloudflareTunnelToken } from '../../../src/tunnel-credential';
import { label } from './words';

export const platforms = ['chatgpt', 'muse', 'grok', 'gemini', 'other'] as const;
export type Platform = typeof platforms[number] | 'desktop';
export type Page = 'platform' | 'other' | 'route' | 'reuse' | 'domain' | 'missing' | 'zone' | 'activate' | 'cf_auto'
  | 'host' | 'identity' | 'access' | 'tunnel' | 'token' | 'id' | 'key' | 'desktop' | 'summary' | 'attach' | 'check';

export const platformNames = {
  chatgpt: 'ChatGPT', muse: 'Muse', grok: 'Grok', gemini: 'Gemini', other: 'MCP', desktop: 'MCP',
};
export const names = {
  http_cloudflare: 'Cloudflare', stdio_openai_tunnel: 'OpenAI Tunnel', stdio_local: 'Local',
};
export function title(p: Platform) {
  return p === 'other' ? label('other') : p === 'desktop' ? label('desktop') : platformNames[p];
}

export function check<T>(params: Record<string, string | number>, signal?: AbortSignal) {
  return request<T>('/api/connection-check', { method: 'POST', body: JSON.stringify(params), signal });
}

export function matches(channel: ChannelView, p: Platform) {
  if (!channel.managed) return false;
  if (channel.kind === 'stdio_openai_tunnel') return p === 'chatgpt' && !!channel.config.tunnel_id;
  return (channel.kind === 'stdio_local' ? p === 'desktop' : p !== 'desktop') && !!clientSettings(channel);
}

export function suggestion(kind: ChannelKind, channels: ChannelView[], p: Platform) {
  const base = kind === 'http_cloudflare' && p !== 'other' ? platformNames[p] : names[kind];
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : base + ' ' + i;
    const slug = name.toLowerCase().replaceAll(' ', '-');
    if (!channels.some(ch => ch.name === name || ch.channel_id === slug)) return name;
  }
}

export function initial() {
  return {
    name: '', slug: '', autostart: true, start: true, later: false,
    external: false, port: '', origin: '', issuer: '', audience: '', email: '',
    history: false, restrict: false, tunnel: '', client: '', secret: '',
  };
}

export type Values = ReturnType<typeof initial>;
export type Fields = {
  portCheck: {port?: number; error?: string; reset: () => void};
  invalid: boolean; invalidField?: string; form: Values; update: (fields: Partial<Values>) => void; clients: Clients; channels: ChannelView[];
};

export function publicOrigin(value: string) {
  const raw = value.trim().replace(/^https:\/\//i, '');
  if (!/^[a-z0-9.-]+(?:\/mcp)?\/?$/i.test(raw)) return;
  try {
    const url = new URL('https://' + raw);
    if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)) return url.origin;
  } catch { /* Invalid origin. */ }
}

export function payload(kind: ChannelKind, {form: f, channels, clients}: Fields, platform: Platform) {
  const common = {
    kind, name: f.name.trim() || suggestion(kind, channels, platform), ...(f.slug.trim() ? {slug: f.slug.trim()} : {}),
  };
  if (kind === 'stdio_local') return common;
  const base = { ...common, autostart: f.autostart, start_immediately: f.start && !f.later };
  const path = clientPath(f.client);
  if (kind === 'stdio_openai_tunnel') return {
    ...base, tunnel_id: f.tunnel.trim(), openai_tunnel_executable: path || clients.found?.openai,
    ...(!f.later && {openai_api_key: f.secret.trim()}),
    providers: {antigravity_enabled: f.history ? '1' : '0'},
  };
  return {
    ...base, port: Number(f.port), public_url: publicOrigin(f.origin), issuer: normalizeIssuer(f.issuer),
    audience: f.audience.trim(), allowed_email: f.email.trim(),
    ...(platform !== 'desktop' && {onboarding_platform: platform}),
    ...(!f.external && {cloudflared_executable: path || clients.found?.cloudflared}),
    ...(!f.external && !f.later && {cloudflare_tunnel_token: normalizeCloudflareTunnelToken(f.secret)}),
  };
}

// Owned by the mounted authenticated dashboard, never serialized. Whitelist
// fields so that a future credential cannot silently become part of a draft.
export type SetupDraft = ReturnType<typeof makeDraft>;
export function makeDraft(p: Platform, kind: ChannelKind, trail: Page[], f: Values) {
  const {name, slug, autostart, start, later, external, port, origin, issuer, audience, email,
    restrict, tunnel, client, history} = f;
  // A fresh client check and a new secret are required before creation.
  const again = trail.at(-1) === 'summary' && (kind === 'stdio_openai_tunnel' ||
    (kind === 'http_cloudflare' && !external));
  const steps = again ? trail.slice(0, -1) : trail;
  return {
    p, kind, trail: steps, page: steps.at(-1),
    values: {name, slug, autostart, start, later, external, port, origin, issuer, audience, email,
      restrict, tunnel, client, history},
  };
}

// After a reload, only the route and safe restart point are available.
const storageKey = 'union-setup-step-v1';
// Never skip an access check. Restore the closest step before sensitive input.
function safePage(kind: ChannelKind, page?: Page): Page {
  if (kind === 'stdio_local') return 'desktop';
  if (kind === 'stdio_openai_tunnel') return 'id';
  if (page === 'zone' || page === 'activate' || page === 'cf_auto') return page === 'cf_auto' ? 'zone' : page;
  return page && ['host','identity','access','tunnel','token','summary'].includes(page) ? 'host' : 'domain';
}
export function saveStep(p?: Platform, kind?: ChannelKind, channel?: ChannelView, page?: Page) {
  try {
    if (!p || !kind) { sessionStorage.removeItem(storageKey); return; }
    sessionStorage.setItem(storageKey, JSON.stringify({
      p, kind, channel: channel?.channel_id, created: channel?.created_at, page: safePage(kind,page),
    }));
  } catch { /* Storage disabled. */ }
}
export function resumeStep(channels: ChannelView[]) {
  try {
    const data = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    const p: Platform = data?.p;
    if (!platforms.includes(data?.p) && p !== 'desktop') return;
    const kind: ChannelKind = data.kind;
    if (kind !== 'http_cloudflare' && kind !== 'stdio_openai_tunnel' && kind !== 'stdio_local') return;
    if (kind === 'stdio_openai_tunnel' && p !== 'chatgpt' || (kind === 'stdio_local') !== (p === 'desktop')) return;
    const channel = channels.find(c => c.channel_id === data.channel && c.created_at === data.created && matches(c, p));
    if (!data.channel || channel) return {p, kind, channel, page: safePage(kind,data.page)};
  } catch { /* Discard unrecognized or unavailable state. */ }
}
