import type { ChannelKind, ChannelView } from '@/types';
import { request } from '@/api';
import { clientSettings } from '@/components/ConnectionGuide';
import { clientPath, type Clients } from '@/components/ChannelClients';
import { normalizeIssuer } from '@/components/ChannelSetup';
import { normalizeCloudflareTunnelToken } from '../../../src/tunnel-credential';
import { label } from './words';

export const platforms = ['chatgpt', 'muse', 'grok', 'gemini', 'other'] as const;
export type Platform = typeof platforms[number] | 'desktop';
export const pages = [
  'platform', 'other', 'route', 'reuse', 'domain', 'missing', 'zone', 'activate', 'cf_key', 'cf_config',
  'host', 'identity', 'access', 'tunnel', 'token', 'id', 'key', 'desktop', 'summary', 'attach', 'check',
] as const;
export type Page = typeof pages[number];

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

export function isAutoCloudflareChannel(channel: ChannelView): boolean {
  return channel.kind === 'http_cloudflare' && channel.config.cf_mode !== 'manual';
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
export type SafeValues = Omit<Values, 'secret'>;
export type CfDraft = {
  accountId: string;
  zoneId: string;
  subdomain: string;
  email: string;
  emailSource?: 'suggested' | 'manual';
  channelName: string;
};
export function defaultSubdomain(platform: Platform, channels: readonly ChannelView[] = []): string {
  const base = platform === 'other' || platform === 'desktop' ? 'union-mcp' : `union-mcp-${platform}`;
  const used = new Set<string>();
  for (const ch of channels) {
    if (ch.kind !== 'http_cloudflare' || typeof ch.config.public_url !== 'string') continue;
    try {
      const host = new URL(ch.config.public_url).hostname.toLowerCase();
      const first = host.split('.')[0];
      if (first) used.add(first);
    } catch { /* Ignore malformed URL. */ }
  }
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function emptyCfDraft(platform: Platform, channels: readonly ChannelView[] = []): CfDraft {
  return {
    accountId: '',
    zoneId: '',
    subdomain: defaultSubdomain(platform, channels),
    email: '',
    channelName: '',
  };
}

export type Fields = {
  portCheck: { port?: number; error?: string; reset: () => void };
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

export function payload(kind: ChannelKind, { form: f, channels, clients }: Fields, platform: Platform) {
  const common = {
    kind, name: f.name.trim() || suggestion(kind, channels, platform), ...(f.slug.trim() ? { slug: f.slug.trim() } : {}),
  };
  if (kind === 'stdio_local') return common;
  const base = { ...common, autostart: f.autostart, start_immediately: f.start && !f.later };
  const path = clientPath(f.client);
  if (kind === 'stdio_openai_tunnel') return {
    ...base, tunnel_id: f.tunnel.trim(), openai_tunnel_executable: path || clients.found?.openai,
    ...(!f.later && { openai_api_key: f.secret.trim() }),
    providers: { antigravity_enabled: f.history ? '1' : '0' },
  };
  return {
    ...base, port: Number(f.port), public_url: publicOrigin(f.origin), issuer: normalizeIssuer(f.issuer),
    audience: f.audience.trim(), allowed_email: f.email.trim(),
    ...(platform !== 'desktop' && { onboarding_platform: platform }),
    cf_mode: 'manual' as const,
    ...(!f.external && { cloudflared_executable: path || clients.found?.cloudflared }),
    ...(!f.external && !f.later && { cloudflare_tunnel_token: normalizeCloudflareTunnelToken(f.secret) }),
  };
}

// Whitelist non-secret fields so credentials can never be persisted in browser storage.
export type SetupDraft = {
  p: Platform;
  kind: ChannelKind;
  cfMode?: 'auto' | 'manual';
  trail: Page[];
  page: Page;
  channelId?: string;
  channelCreatedAt?: number;
  values: SafeValues;
  cfDraft?: CfDraft;
  redirectUriDraft?: string;
  updatedAt: number;
};

function sanitizeValues(f: Partial<Values> | undefined): SafeValues {
  const base = initial();
  return {
    name: typeof f?.name === 'string' ? f.name : base.name,
    slug: typeof f?.slug === 'string' ? f.slug : base.slug,
    autostart: typeof f?.autostart === 'boolean' ? f.autostart : base.autostart,
    start: typeof f?.start === 'boolean' ? f.start : base.start,
    later: typeof f?.later === 'boolean' ? f.later : base.later,
    external: typeof f?.external === 'boolean' ? f.external : base.external,
    port: typeof f?.port === 'string' ? f.port : base.port,
    origin: typeof f?.origin === 'string' ? f.origin : base.origin,
    issuer: typeof f?.issuer === 'string' ? f.issuer : base.issuer,
    audience: typeof f?.audience === 'string' ? f.audience : base.audience,
    email: typeof f?.email === 'string' ? f.email : base.email,
    restrict: typeof f?.restrict === 'boolean' ? f.restrict : base.restrict,
    tunnel: typeof f?.tunnel === 'string' ? f.tunnel : base.tunnel,
    client: typeof f?.client === 'string' ? f.client : base.client,
    history: typeof f?.history === 'boolean' ? f.history : base.history,
  };
}

function sanitizeCfDraft(raw: Partial<CfDraft> | undefined, p: Platform): CfDraft | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const fallback = emptyCfDraft(p);
  return {
    accountId: typeof raw.accountId === 'string' ? raw.accountId : fallback.accountId,
    zoneId: typeof raw.zoneId === 'string' ? raw.zoneId : fallback.zoneId,
    subdomain: typeof raw.subdomain === 'string' ? raw.subdomain : fallback.subdomain,
    email: typeof raw.email === 'string' ? raw.email : fallback.email,
    ...(raw.emailSource === 'manual' || raw.emailSource === 'suggested' ? { emailSource: raw.emailSource } : {}),
    channelName: typeof raw.channelName === 'string' ? raw.channelName : fallback.channelName,
  };
}

export function makeDraft(
  p: Platform,
  kind: ChannelKind,
  trail: Page[],
  f: Values,
  opts?: { cfMode?: 'auto' | 'manual'; cfDraft?: CfDraft; channel?: ChannelView; redirectUriDraft?: string },
): SetupDraft {
  const values = sanitizeValues(f);
  // Summary requires a live runtime secret if one has not been deferred or bypassed.
  const needsSecretAgain = trail.at(-1) === 'summary' && !values.later && (
    kind === 'stdio_openai_tunnel' || (kind === 'http_cloudflare' && !values.external)
  );
  const steps = needsSecretAgain ? trail.slice(0, -1) : trail;
  const page = steps.at(-1) ?? 'platform';
  return {
    p,
    kind,
    ...(opts?.cfMode ? { cfMode: opts.cfMode } : {}),
    trail: steps,
    page,
    ...(opts?.channel ? { channelId: opts.channel.channel_id, channelCreatedAt: opts.channel.created_at } : {}),
    values,
    ...(opts?.cfDraft ? { cfDraft: sanitizeCfDraft(opts.cfDraft, p) } : {}),
    ...(opts?.redirectUriDraft ? { redirectUriDraft: opts.redirectUriDraft } : {}),
    updatedAt: Date.now(),
  };
}

const CHECKPOINT_KEY = 'union-setup-checkpoint-v2';
const LEGACY_SESSION_KEY = 'union-setup-step-v1';
const CHANNEL_PROGRESS_KEY = 'union-channel-progress-v1';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function isValidPlatform(v: unknown): v is Platform {
  return v === 'desktop' || (typeof v === 'string' && (platforms as readonly string[]).includes(v));
}
function isValidKind(v: unknown): v is ChannelKind {
  return v === 'http_cloudflare' || v === 'stdio_openai_tunnel' || v === 'stdio_local';
}
function isValidPage(v: unknown): v is Page {
  return typeof v === 'string' && (pages as readonly string[]).includes(v);
}

type Slot = Pick<SetupDraft,'p'|'channelId'|'channelCreatedAt'>;
const SLOTS_KEY='union-setup-checkpoints-v3';
function slotKey(d:Slot){return JSON.stringify([d.p,d.channelId??null,d.channelCreatedAt??null]);}
function readSlots():Record<string,SetupDraft> {
  const parsed=JSON.parse(localStorage.getItem(SLOTS_KEY)??'{}');
  const slots:Record<string,SetupDraft>=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};
  const legacy=JSON.parse(localStorage.getItem(CHECKPOINT_KEY)??'null');
  if(legacy&&isValidPlatform(legacy.p)&&!slots[slotKey(legacy)]) slots[slotKey(legacy)]=legacy;
  return slots;
}
function persistSlots(slots:Record<string,SetupDraft>) {
  const current=Object.fromEntries(Object.entries(slots).filter(([,d])=>typeof d?.updatedAt==='number' && Date.now()-d.updatedAt<=MAX_AGE_MS));
  localStorage.setItem(SLOTS_KEY,JSON.stringify(current));
  // Remove the old slot only after its replacement was written successfully.
  localStorage.removeItem(CHECKPOINT_KEY);
  sessionStorage.removeItem(LEGACY_SESSION_KEY);
}
export function saveCheckpoint(draft?:SetupDraft) {
  if(!draft)return;
  try {const slots=readSlots();slots[slotKey(draft)]=draft;persistSlots(slots);}catch {/* Storage unavailable. */}
}
export function clearCheckpoint(target:Slot) {
  try{const slots=readSlots();delete slots[slotKey(target)];persistSlots(slots);}catch {/* Storage unavailable. */}
}
export function loadCheckpoints(channels:ChannelView[]) {
  try {return Object.values(readSlots()).map(raw=>decodeCheckpoint(raw,channels)).filter(x=>x!==undefined)
    .sort((a,b)=>b.draft.updatedAt-a.draft.updatedAt);}catch{return [];}
}
export function loadCheckpoint(channels:ChannelView[]){return loadCheckpoints(channels)[0];}
function decodeCheckpoint(raw:SetupDraft, channels: ChannelView[]): { draft: SetupDraft; channel?: ChannelView } | undefined {
  try {
    if (!raw || typeof raw !== 'object') return undefined;
    if (!isValidPlatform(raw.p) || !isValidKind(raw.kind)) return undefined;
    if (raw.kind === 'stdio_openai_tunnel' && raw.p !== 'chatgpt') return undefined;
    if ((raw.kind === 'stdio_local') !== (raw.p === 'desktop')) return undefined;
    if (typeof raw.updatedAt === 'number' && Date.now() - raw.updatedAt > MAX_AGE_MS) {
      return undefined;
    }
    const rawTrail = Array.isArray(raw.trail) ? raw.trail.filter(isValidPage) : [];
    const trail: Page[] = rawTrail.length ? rawTrail : (isValidPage(raw.page) ? [raw.page] : ['platform']);
    const values = sanitizeValues(raw.values);
    const needsSecretAgain = trail.at(-1) === 'summary' && !values.later && (
      raw.kind === 'stdio_openai_tunnel' || (raw.kind === 'http_cloudflare' && !values.external)
    );
    const cleanTrail = needsSecretAgain ? trail.slice(0, -1) : trail;
    const page = cleanTrail.at(-1) ?? 'platform';
    const channelId = typeof raw.channelId === 'string' ? raw.channelId : undefined;
    const channelCreatedAt = typeof raw.channelCreatedAt === 'number' ? raw.channelCreatedAt : undefined;
    let channel: ChannelView | undefined;
    if (channelId) {
      channel = channels.find(c =>
        c.channel_id === channelId &&
        (channelCreatedAt === undefined || c.created_at === channelCreatedAt) &&
        matches(c, raw.p),
      );
      if (!channel) return undefined;
    }
    const cfMode = raw.cfMode === 'auto' || raw.cfMode === 'manual' ? raw.cfMode : undefined;
    const draft: SetupDraft = {
      p: raw.p,
      kind: raw.kind,
      ...(cfMode ? { cfMode } : {}),
      trail: cleanTrail,
      page,
      ...(channel ? { channelId: channel.channel_id, channelCreatedAt: channel.created_at } : {}),
      values,
      ...(raw.cfDraft ? { cfDraft: sanitizeCfDraft(raw.cfDraft, raw.p) } : {}),
      ...(typeof raw.redirectUriDraft === 'string' ? { redirectUriDraft: raw.redirectUriDraft } : {}),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
    };
    return { draft, channel };
  } catch {
    return undefined;
  }
}

export type ChannelProgress = {
  platform: Platform;
  page: 'attach' | 'check';
  redirectUriDraft?: string;
  updatedAt: number;
};

function channelKey(channel: Pick<ChannelView, 'channel_id' | 'created_at'>) {
  return `${channel.channel_id}:${channel.created_at}`;
}

function readProgressMap(): Record<string, ChannelProgress> {
  try {
    const raw = JSON.parse(localStorage.getItem(CHANNEL_PROGRESS_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw as Record<string, ChannelProgress> : {};
  } catch {
    return {};
  }
}

export function saveChannelProgress(
  channel: Pick<ChannelView, 'channel_id' | 'created_at'>,
  progress: Omit<ChannelProgress, 'updatedAt'>,
) {
  try {
    const map = readProgressMap();
    map[`${channelKey(channel)}:${progress.platform}`] = { ...progress, updatedAt: Date.now() };
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
      .slice(0, 20);
    localStorage.setItem(CHANNEL_PROGRESS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* Storage disabled. */ }
}

export function loadChannelProgress(channel: Pick<ChannelView, 'channel_id' | 'created_at'>, platform?: Platform): ChannelProgress | undefined {
  try {
    const base=channelKey(channel);
    const entry=Object.entries(readProgressMap()).filter(([key,v])=>v && (key===base||key===base+':'+v.platform) &&
      (!platform||v.platform===platform)).sort((a,b)=>b[1].updatedAt-a[1].updatedAt)[0]?.[1];
    if (!entry || !isValidPlatform(entry.platform)) return undefined;
    if (entry.page !== 'attach' && entry.page !== 'check') return undefined;
    if (typeof entry.updatedAt === 'number' && Date.now() - entry.updatedAt > MAX_AGE_MS) return undefined;
    return {
      platform: entry.platform,
      page: entry.page,
      ...(typeof entry.redirectUriDraft === 'string' ? { redirectUriDraft: entry.redirectUriDraft } : {}),
      updatedAt: entry.updatedAt,
    };
  } catch {
    return undefined;
  }
}

export function clearChannelProgress(channelId: string, createdAt?: number, platform?: Platform) {
  try {
    const map = readProgressMap();
    let changed = false;
    for (const key of Object.keys(map)) {
      const base=createdAt===undefined?channelId:channelId+':'+createdAt;
      if ((key===base||key.startsWith(base+':')) && (!platform||map[key]?.platform===platform)) {
        delete map[key];
        changed = true;
      }
    }
    if (changed) localStorage.setItem(CHANNEL_PROGRESS_KEY, JSON.stringify(map));
    const slots=readSlots();
    for(const [key,cp] of Object.entries(slots)){
      if(cp?.channelId===channelId && (createdAt===undefined||cp.channelCreatedAt===createdAt)&&
          (!platform||cp.p===platform))delete slots[key];
    }
    persistSlots(slots);
  } catch { /* Storage disabled. */ }
}
