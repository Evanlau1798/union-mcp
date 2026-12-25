import { useMemo, useState } from 'react';
import { api, ApiError } from '@/api';
import type { ChannelView } from '@/types';
import { GlassButton, GlassInput } from '@/components/liquid-glass';
import type { Clients } from '@/components/ChannelClients';
import { suggestion, type Platform } from './flow';
import { label } from './words';
import {
  cfLabel,
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  CLOUDFLARE_TOKENS_MANAGE_URL,
} from './cfAutoWords';

export type CfAutoSession = {
  apiToken: string;
  accountId: string;
  appId: string;
  hostname: string;
};

type InspectData = Awaited<ReturnType<typeof api.cfInspect>>;

const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function mapCfError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'CF_UNAUTHORIZED') return cfLabel('errUnauthorized');
    if (err.code === 'CF_FORBIDDEN') return cfLabel('errForbidden');
    if (err.code === 'HOSTNAME_IN_USE' || err.code === 'ACCESS_APP_EXISTS' || err.code === 'HOST_IN_USE') {
      return cfLabel('errHostnameUsed');
    }
    if (err.code === 'ZERO_TRUST_REQUIRED') return cfLabel('noZeroTrust');
    if (err.code === 'PORT_CONFLICT') return label('portBusy');
    return err.message;
  }
  return err instanceof Error ? err.message : cfLabel('errUnauthorized');
}

export function CloudflareAuto({
  platform,
  channels,
  clients,
  portCheck,
  onProvisioned,
  onManual,
  onLockChange,
}: {
  platform: Platform;
  channels: ChannelView[];
  clients: Clients;
  portCheck: { port?: number; error?: string; reset: () => void };
  onProvisioned: (channel: ChannelView, session: CfAutoSession) => void;
  onManual: () => void;
  onLockChange: (locked: boolean) => void;
}) {
  const [token, setToken] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [data, setData] = useState<InspectData | null>(null);
  const [accountId, setAccountId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [subdomain, setSubdomain] = useState(platform === 'muse' ? 'muse-mcp' : 'union-mcp');
  const [email, setEmail] = useState('');
  const [channelName, setChannelName] = useState(() => suggestion('http_cloudflare', channels, platform));
  const [error, setError] = useState('');

  const account = useMemo(
    () => data?.accounts.find(a => a.id === accountId) ?? data?.accounts[0],
    [data, accountId],
  );
  const zones = useMemo(
    () => (data?.zones ?? []).filter(z => !account || z.account_id === account.id),
    [data, account],
  );
  const zone = useMemo(
    () => zones.find(z => z.id === zoneId) ?? zones[0],
    [zones, zoneId],
  );
  const cleanSub = subdomain.trim().toLowerCase();
  const hostname = zone && SUBDOMAIN_RE.test(cleanSub) ? `${cleanSub}.${zone.name}` : '';
  const localDuplicate = hostname
    ? channels.some(c => c.kind === 'http_cloudflare' && c.config.public_url === `https://${hostname}`)
    : false;
  const needClient = !clients.found?.cloudflared;

  async function handleInspect() {
    const trimmed = token.trim();
    if (trimmed.length < 10 || /\s/.test(trimmed)) {
      setError(cfLabel('errUnauthorized'));
      return;
    }
    setError('');
    setInspecting(true);
    try {
      const res = await api.cfInspect(trimmed);
      setData(res);
      const nextAcc = res.accounts.find(a => a.id === accountId) ?? res.accounts[0];
      setAccountId(nextAcc?.id ?? '');
      const matchingZones = res.zones.filter(z => !nextAcc || z.account_id === nextAcc.id);
      setZoneId(matchingZones[0]?.id ?? '');
      if (!email && res.suggested_email) setEmail(res.suggested_email);
    } catch (err) {
      setData(null);
      setError(mapCfError(err));
    } finally {
      setInspecting(false);
    }
  }

  async function handleProvision() {
    if (!account || !account.team_domain || !zone) return;
    if (!SUBDOMAIN_RE.test(cleanSub)) {
      setError(cfLabel('errInvalidSubdomain'));
      return;
    }
    if (localDuplicate) {
      setError(cfLabel('errHostnameUsed'));
      return;
    }
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError(cfLabel('errInvalidEmail'));
      return;
    }
    if (!portCheck.port) return;

    setError('');
    setProvisioning(true);
    onLockChange(true);
    try {
      let exe = clients.found?.cloudflared || undefined;
      if (!exe) {
        await clients.install('cloudflared', installedPath => { exe = installedPath; });
      }
      const res = await api.cfProvision({
        api_token: token.trim(),
        account_id: account.id,
        zone_id: zone.id,
        subdomain: cleanSub,
        allowed_email: cleanEmail,
        port: portCheck.port,
        name: channelName.trim() || suggestion('http_cloudflare', channels, platform),
        autostart: true,
        start_immediately: true,
        ...(exe ? { cloudflared_executable: exe } : {}),
      });
      onProvisioned(res.channel, {
        apiToken: token.trim(),
        accountId: res.cloudflare.account_id,
        appId: res.cloudflare.app_id,
        hostname: res.cloudflare.hostname,
      });
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setProvisioning(false);
      onLockChange(false);
    }
  }

  const busy = inspecting || provisioning || clients.installing;

  return (
    <div className="grid min-w-0 gap-3.5">
      <section className="grid min-w-0 gap-2.5 rounded-2xl bg-(--wash) p-3.5">
        <strong className="text-[13.5px] font-semibold">{cfLabel('step1Title')}</strong>
        <p className="muted text-xs leading-relaxed">{cfLabel('tokenNote')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={CLOUDFLARE_TOKEN_TEMPLATE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#007aff] px-4 py-2 text-[13px] font-medium text-white no-underline hover:opacity-90"
          >
            {cfLabel('openCfLogin')} <span aria-hidden="true">↗</span>
          </a>
          <button type="button" className="setup-link text-xs" disabled={busy} onClick={onManual}>
            {cfLabel('switchManual')}
          </button>
        </div>
        <div className="grid min-w-0 gap-1.5 pt-1">
          <label htmlFor="cf-auto-token" className="text-xs font-medium">{cfLabel('tokenLabel')}</label>
          <GlassInput
            id="cf-auto-token"
            type="password"
            size="lg"
            material="tinted"
            optics={{ shadow: 0 }}
            autoComplete="new-password"
            clearable={false}
            spellCheck={false}
            disabled={busy}
            placeholder={cfLabel('tokenPlaceholder')}
            value={token}
            onValueChange={v => { setToken(v); setError(''); }}
          />
        </div>
        <div>
          <GlassButton
            type="button"
            size="sm"
            material="tinted"
            pull={false}
            className="chip primary min-h-10!"
            disabled={busy || token.trim().length < 10}
            onClick={() => void handleInspect()}
          >
            {inspecting ? cfLabel('connecting') : cfLabel('connectBtn')}
          </GlassButton>
        </div>
      </section>

      {data && (
        <section className="grid min-w-0 gap-2.5 rounded-2xl bg-(--wash) p-3.5">
          <strong className="text-[13.5px] font-semibold">{cfLabel('step2Title')}</strong>

          {data.accounts.length > 1 && (
            <label className="grid gap-1 text-xs font-medium">
              <span>{cfLabel('account')}</span>
              <select
                className="min-h-10 rounded-xl border border-current/15 bg-transparent px-3 py-2 text-[13px]"
                disabled={busy}
                value={account?.id ?? ''}
                onChange={e => {
                  const id = e.target.value;
                  setAccountId(id);
                  const firstZone = data.zones.find(z => z.account_id === id);
                  setZoneId(firstZone?.id ?? '');
                }}
              >
                {data.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          )}

          {account && !account.team_domain ? (
            <div className="grid gap-2 rounded-xl border border-current/15 p-3 text-xs">
              <p role="alert">{cfLabel('noZeroTrust')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <a className="setup-link" href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">
                  {cfLabel('openZeroTrust')} ↗
                </a>
                <button type="button" className="setup-link" disabled={busy} onClick={() => void handleInspect()}>
                  {label('reload')}
                </button>
              </div>
            </div>
          ) : account?.team_domain ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="muted">{cfLabel('teamDomain')}</span>
              <code className="font-mono text-[12px]">{account.team_domain}</code>
            </div>
          ) : null}

          {zones.length === 0 ? (
            <p role="alert" className="text-xs">{cfLabel('noZones')}</p>
          ) : (
            <>
              <label className="grid gap-1 text-xs font-medium">
                <span>{cfLabel('domain')}</span>
                <select
                  className="min-h-10 rounded-xl border border-current/15 bg-transparent px-3 py-2 text-[13px]"
                  disabled={busy}
                  value={zone?.id ?? ''}
                  onChange={e => { setZoneId(e.target.value); setError(''); }}
                >
                  {zones.map(z => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
              </label>

              <div className="grid min-w-0 gap-1">
                <label htmlFor="cf-auto-sub" className="text-xs font-medium">{cfLabel('subdomain')}</label>
                <GlassInput
                  id="cf-auto-sub"
                  size="lg"
                  material="tinted"
                  optics={{ shadow: 0 }}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  placeholder={cfLabel('subdomainPlaceholder')}
                  value={subdomain}
                  onValueChange={v => { setSubdomain(v); setError(''); }}
                />
                {hostname && (
                  <span className="muted text-xs">
                    {cfLabel('previewUrl')}: <strong className="font-mono">https://{hostname}</strong>
                  </span>
                )}
              </div>

              <div className="grid min-w-0 gap-1">
                <label htmlFor="cf-auto-email" className="text-xs font-medium">{cfLabel('ownerEmail')}</label>
                <GlassInput
                  id="cf-auto-email"
                  type="email"
                  size="lg"
                  material="tinted"
                  optics={{ shadow: 0 }}
                  autoComplete="email"
                  disabled={busy}
                  placeholder="you@example.com"
                  value={email}
                  onValueChange={v => { setEmail(v); setError(''); }}
                />
              </div>

              <div className="grid min-w-0 gap-1">
                <label htmlFor="cf-auto-name" className="text-xs font-medium">{cfLabel('channelName')}</label>
                <GlassInput
                  id="cf-auto-name"
                  size="lg"
                  material="tinted"
                  optics={{ shadow: 0 }}
                  autoComplete="off"
                  disabled={busy}
                  value={channelName}
                  onValueChange={setChannelName}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="muted">{cfLabel('localPort')}</span>
                <span className="font-mono">{portCheck.port ? `http://127.0.0.1:${portCheck.port}` : label('portCheck')}</span>
              </div>

              <div>
                <GlassButton
                  type="button"
                  material="tinted"
                  pull={false}
                  className="chip primary min-h-11!"
                  disabled={busy || !account?.team_domain || !hostname || localDuplicate || !portCheck.port || !email.trim()}
                  onClick={() => void handleProvision()}
                >
                  {provisioning || clients.installing
                    ? cfLabel('provisioning')
                    : cfLabel(needClient ? 'installAndProvision' : 'provisionBtn')}
                </GlassButton>
              </div>
            </>
          )}
        </section>
      )}

      {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
    </div>
  );
}

export function CloudflareRedirectHelper({
  session,
  onClear,
}: {
  session: CfAutoSession;
  onClear: () => void;
}) {
  const [uri, setUri] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedUris, setSavedUris] = useState<string[]>([]);
  const [error, setError] = useState('');

  async function saveUri() {
    const trimmed = uri.trim();
    if (!trimmed) return;
    setError('');
    setSaving(true);
    try {
      const res = await api.cfRedirectUri({
        api_token: session.apiToken,
        account_id: session.accountId,
        app_id: session.appId,
        redirect_uri: trimmed,
      });
      setSavedUris(res.allowed_uris);
      setUri('');
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="grid min-w-0 gap-2 rounded-2xl bg-(--wash) p-3 text-xs">
      <strong className="text-[13px] font-semibold">{cfLabel('redirectTitle')}</strong>
      <p className="muted leading-relaxed">{cfLabel('redirectHint')}</p>
      <div className="flex flex-wrap gap-2">
        <GlassInput
          aria-label={cfLabel('redirectTitle')}
          size="md"
          material="tinted"
          optics={{ shadow: 0 }}
          className="min-w-0 flex-1"
          spellCheck={false}
          disabled={saving}
          placeholder={cfLabel('redirectPlaceholder')}
          value={uri}
          onValueChange={v => { setUri(v); setError(''); }}
        />
        <GlassButton
          type="button"
          size="sm"
          material="tinted"
          pull={false}
          className="chip primary min-h-10!"
          disabled={saving || !uri.trim().startsWith('https://')}
          onClick={() => void saveUri()}
        >
          {saving ? cfLabel('redirectSaving') : cfLabel('redirectBtn')}
        </GlassButton>
      </div>
      {savedUris.length > 0 && (
        <p role="status" className="font-medium text-emerald-700 dark:text-emerald-300">
          {cfLabel('redirectSaved')}
        </p>
      )}
      {error && <p role="alert" className="setup-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <a className="setup-link text-xs" href={CLOUDFLARE_TOKENS_MANAGE_URL} target="_blank" rel="noopener noreferrer">
          {cfLabel('openTokens')} ↗
        </a>
        <button type="button" className="setup-link text-xs" onClick={onClear}>
          {cfLabel('clearToken')}
        </button>
      </div>
    </section>
  );
}
