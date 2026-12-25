import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassButton, GlassInput, GlassSelect } from '@/components/liquid-glass';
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

export type CfAutoFooter = {
  label: string;
  disabled: boolean;
  onAction: () => void;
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
  onFooterChange,
}: {
  platform: Platform;
  channels: ChannelView[];
  clients: Clients;
  portCheck: { port?: number; error?: string; reset: () => void };
  onProvisioned: (channel: ChannelView, session: CfAutoSession) => void;
  onManual: () => void;
  onLockChange: (locked: boolean) => void;
  onFooterChange: (footer?: CfAutoFooter) => void;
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
  const busy = inspecting || provisioning || clients.installing;

  const inspectRef = useRef<() => Promise<void>>(async () => {});
  const provisionRef = useRef<() => Promise<void>>(async () => {});

  inspectRef.current = async () => {
    const trimmed = token.trim();
    if (trimmed.length < 10 || /\s/.test(trimmed)) {
      setError(cfLabel('errUnauthorized'));
      return;
    }
    setError('');
    setInspecting(true);
    onLockChange(true);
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
      onLockChange(false);
    }
  };

  provisionRef.current = async () => {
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
  };

  const canProvision = Boolean(
    !busy && account?.team_domain && hostname && !localDuplicate && portCheck.port && email.trim(),
  );

  useEffect(() => {
    if (!data) {
      onFooterChange({
        label: inspecting ? cfLabel('connecting') : cfLabel('connectBtn'),
        disabled: busy || token.trim().length < 10,
        onAction: () => { void inspectRef.current(); },
      });
    } else {
      onFooterChange({
        label: provisioning || clients.installing
          ? cfLabel('provisioning')
          : cfLabel(needClient ? 'installAndProvision' : 'provisionBtn'),
        disabled: !canProvision,
        onAction: () => { void provisionRef.current(); },
      });
    }
    return () => onFooterChange(undefined);
  }, [data, busy, inspecting, provisioning, clients.installing, needClient, token, canProvision, onFooterChange]);

  if (!data) {
    return (
      <>
        <p className="muted text-[13.5px] leading-relaxed">{cfLabel('tokenNote')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <GlassButton
            asChild
            size="md"
            material="tinted"
            pull={false}
            className="bg-[#007aff] text-white"
          >
            <a href={CLOUDFLARE_TOKEN_TEMPLATE_URL} target="_blank" rel="noopener noreferrer">
              {cfLabel('openCfLogin')} ↗
            </a>
          </GlassButton>
          <button type="button" className="setup-link text-[13px]" disabled={busy} onClick={onManual}>
            {cfLabel('switchManual')}
          </button>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <label htmlFor="cf-auto-token" className="text-[13px] font-medium">{cfLabel('tokenLabel')}</label>
          <GlassInput
            id="cf-auto-token"
            type="password"
            size="lg"
            material="tinted"
            optics={{ shadow: 0 }}
            className="w-full"
            autoComplete="new-password"
            clearable={false}
            spellCheck={false}
            disabled={busy}
            placeholder={cfLabel('tokenPlaceholder')}
            value={token}
            onValueChange={v => { setToken(v); setError(''); }}
          />
        </div>
        {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="muted">
          {account?.team_domain
            ? <>{cfLabel('teamDomain')}：<code className="font-mono text-current">{account.team_domain}</code></>
            : cfLabel('account')}
        </span>
        <button
          type="button"
          className="setup-link min-h-8! text-xs"
          disabled={busy}
          onClick={() => { setData(null); setError(''); }}
        >
          {cfLabel('changeToken')}
        </button>
      </div>

      {data.accounts.length > 1 && (
        <GlassSelect
          label={cfLabel('account')}
          disabled={busy}
          value={account?.id ?? null}
          options={data.accounts.map(a => ({ value: a.id, label: a.name }))}
          onValueChange={id => {
            if (!id) return;
            setAccountId(id);
            const firstZone = data.zones.find(z => z.account_id === id);
            setZoneId(firstZone?.id ?? '');
            setError('');
          }}
        />
      )}

      {account && !account.team_domain && (
        <div className="grid gap-2 rounded-2xl bg-(--wash) p-3 text-xs">
          <p role="alert">{cfLabel('noZeroTrust')}</p>
          <div className="flex flex-wrap items-center gap-3">
            <a className="setup-link" href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">
              {cfLabel('openZeroTrust')} ↗
            </a>
            <button type="button" className="setup-link" disabled={busy} onClick={() => void inspectRef.current()}>
              {label('reload')}
            </button>
          </div>
        </div>
      )}

      {zones.length === 0 ? (
        <p role="alert" className="setup-error text-[13px]">{cfLabel('noZones')}</p>
      ) : (
        <>
          <GlassSelect
            label={cfLabel('domain')}
            disabled={busy}
            value={zone?.id ?? null}
            options={zones.map(z => ({ value: z.id, label: z.name }))}
            onValueChange={id => { if (id) { setZoneId(id); setError(''); } }}
          />

          <div className="grid min-w-0 gap-1">
            <label htmlFor="cf-auto-sub" className="text-[13px] font-medium">{cfLabel('subdomain')}</label>
            <GlassInput
              id="cf-auto-sub"
              size="lg"
              material="tinted"
              optics={{ shadow: 0 }}
              className="w-full"
              clearLabel={t('清除')}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder={cfLabel('subdomainPlaceholder')}
              value={subdomain}
              onValueChange={v => { setSubdomain(v); setError(''); }}
            />
            {hostname && (
              <span className="muted text-xs">
                {cfLabel('previewUrl')}：<strong className="font-mono">https://{hostname}</strong>
              </span>
            )}
          </div>

          <div className="grid min-w-0 gap-1">
            <label htmlFor="cf-auto-email" className="text-[13px] font-medium">{cfLabel('ownerEmail')}</label>
            <GlassInput
              id="cf-auto-email"
              type="email"
              size="lg"
              material="tinted"
              optics={{ shadow: 0 }}
              className="w-full"
              autoComplete="email"
              disabled={busy}
              placeholder="you@example.com"
              value={email}
              onValueChange={v => { setEmail(v); setError(''); }}
            />
          </div>

          <details>
            <summary>{label('advanced')}</summary>
            <div className="grid min-w-0 gap-2.5 pt-1">
              <div className="grid min-w-0 gap-1">
                <label htmlFor="cf-auto-name" className="text-[13px] font-medium">{cfLabel('channelName')}</label>
                <GlassInput
                  id="cf-auto-name"
                  size="lg"
                  material="tinted"
                  optics={{ shadow: 0 }}
                  className="w-full"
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
            </div>
          </details>
        </>
      )}

      {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
    </>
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
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor="cf-auto-redirect" className="text-[13px] font-medium">{cfLabel('redirectTitle')}</label>
      <div className="flex flex-wrap items-center gap-2">
        <GlassInput
          id="cf-auto-redirect"
          size="lg"
          material="tinted"
          optics={{ shadow: 0 }}
          className="min-w-0 flex-1"
          clearLabel={t('清除')}
          spellCheck={false}
          disabled={saving}
          placeholder={cfLabel('redirectPlaceholder')}
          value={uri}
          onValueChange={v => { setUri(v); setError(''); }}
        />
        <GlassButton
          type="button"
          size="md"
          material="clear"
          pull={false}
          disabled={saving || !uri.trim().startsWith('https://')}
          onClick={() => void saveUri()}
        >
          {saving ? cfLabel('redirectSaving') : cfLabel('redirectBtn')}
        </GlassButton>
      </div>
      <p className="muted text-xs leading-relaxed">{cfLabel('redirectHint')}</p>
      {savedUris.length > 0 && (
        <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {cfLabel('redirectSaved')}
        </p>
      )}
      {error && <p role="alert" className="setup-error text-xs">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <a className="muted text-xs underline underline-offset-2" href={CLOUDFLARE_TOKENS_MANAGE_URL} target="_blank" rel="noopener noreferrer">
          {cfLabel('openTokens')} ↗
        </a>
        <button type="button" className="muted cursor-pointer text-xs underline underline-offset-2" onClick={onClear}>
          {cfLabel('clearToken')}
        </button>
      </div>
    </div>
  );
}
