import { useEffect, useMemo, useRef, useState } from 'react';
import { verifiedClientForProvision, type ProvisionReceipt } from './cfReceipt';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassButton, GlassInput, GlassSelect, Switch } from '@/components/liquid-glass';
import {GrantPeriod} from '@/components/CloudflareGrant';
import type { Clients } from '@/components/ChannelClients';
import { defaultSubdomain, suggestion, type CfDraft, type Platform } from './flow';
import { label } from './words';
import { cfLabel, CLOUDFLARE_TOKEN_TEMPLATE_URL } from './cfAutoWords';
import { isCfKeyAuthError, mapCfError } from './CloudflareRedirect';

export { CloudflareRedirectHelper } from './CloudflareRedirect';

export type CfAutoFooter = {
  label: string;
  disabled: boolean;
  onAction: () => void;
};

type InspectData = Awaited<ReturnType<typeof api.cfInspect>>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function CloudflareKeyStep({
  reason,
  onManual,
  onSkipManual,
  onVerified,
  onLockChange,
  onFooterChange,
}: {
  reason?: 'expired' | 'missing' | 'forbidden';
  onManual?: () => void;
  onSkipManual?: () => void;
  onVerified: (result: { persisted: boolean; ephemeralToken?: string }) => void;
  onLockChange: (locked: boolean) => void;
  onFooterChange: (footer?: CfAutoFooter) => void;
}) {
  const [token, setToken] = useState('');
  const [persist, setPersist] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const verifyRef = useRef<() => Promise<void>>(async () => {});

  verifyRef.current = async () => {
    const trimmed = token.trim();
    if (trimmed.length < 10 || /\s/.test(trimmed)) {
      setError(cfLabel('errUnauthorized'));
      return;
    }
    setError('');
    setVerifying(true);
    onLockChange(true);
    try {
      if (persist) {
        await api.cfTokenSave(trimmed);
        onVerified({ persisted: true });
      } else {
        await api.cfInspect(trimmed);
        onVerified({ persisted: false, ephemeralToken: trimmed });
      }
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setVerifying(false);
      onLockChange(false);
    }
  };

  useEffect(() => {
    onFooterChange({
      label: verifying ? cfLabel('connecting') : cfLabel('connectBtn'),
      disabled: verifying || token.trim().length < 10,
      onAction: () => { void verifyRef.current(); },
    });
    return () => onFooterChange(undefined);
  }, [verifying, token, onFooterChange]);

  return (
    <>
      {reason && (
        <p role="alert" className="setup-error text-[13px]">
          {cfLabel(reason === 'forbidden' ? 'errForbidden' : reason === 'expired' ? 'expiredBanner' : 'missingBanner')}
        </p>
      )}
      <p className="muted text-[13.5px] leading-relaxed">{cfLabel(onSkipManual ? 'callbackKeyUsage' : 'tokenUsage')}</p>
      <details className="text-sm">
        <summary className="cursor-pointer">{cfLabel('tokenDetails')}</summary>
        <p className="muted mt-2 leading-relaxed">{cfLabel('tokenNote')}</p>
      </details>
      <div className="flex flex-wrap items-center gap-3">
        <GlassButton
          asChild
          size="md"
          material="tinted"
          pull={false}
          className="h-auto! min-h-11 max-w-full min-w-0 bg-[#007aff] py-2 text-center whitespace-normal! text-white"
        >
          <a href={CLOUDFLARE_TOKEN_TEMPLATE_URL} target="_blank" rel="noopener noreferrer">
            {cfLabel('openCfLogin')} ↗
          </a>
        </GlassButton>
        {onManual && (
          <button type="button" className="setup-link text-[13px]" disabled={verifying} onClick={onManual}>
            {cfLabel('switchManual')}
          </button>
        )}
        {onSkipManual && (
          <button type="button" className="setup-link text-[13px]" disabled={verifying} onClick={onSkipManual}>
            {cfLabel('skipManualAttach')}
          </button>
        )}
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
          disabled={verifying}
          placeholder={cfLabel('tokenPlaceholder')}
          value={token}
          onValueChange={v => { setToken(v); setError(''); }}
        />
      </div>
      <div className="grid gap-1">
        <Switch
          size="sm"
          label={cfLabel('saveKeyOpt')}
          checked={persist}
          disabled={verifying}
          onChange={setPersist}
        />
        {!persist && <p className="muted text-xs leading-relaxed">{cfLabel('saveKeySessionHint')}</p>}
      </div>
      {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
    </>
  );
}

export function CloudflareConfigStep({
  platform,
  channels,
  clients,
  portCheck,
  ephemeralToken,
  draft,
  onDraftChange,
  onNeedKey,
  onChangeKey,
  onManual,
  onProvisioned,
  onLockChange,
  onFooterChange,
}: {
  platform: Platform;
  channels: ChannelView[];
  clients: Clients;
  portCheck: { port?: number; error?: string; reset: () => void };
  ephemeralToken?: string;
  draft: CfDraft;
  onDraftChange: (patch: Partial<CfDraft>) => void;
  onNeedKey: (reason: 'expired' | 'missing' | 'forbidden') => void;
  onChangeKey: () => void;
  onManual: () => void;
  onProvisioned: (channel: ChannelView, receipt: ProvisionReceipt) => void;
  onLockChange: (locked: boolean) => void;
  onFooterChange: (footer?: CfAutoFooter) => void;
}) {
  const [chosenClient,setChosenClient]=useState('');
  const [grantDays,setGrantDays]=useState(14);
  const [loading, setLoading] = useState(true);
  const [provisioning, setProvisioning] = useState(false);
  const [data, setData] = useState<InspectData | null>(null);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftRef = useRef(onDraftChange);
  onDraftRef.current = onDraftChange;
  const onNeedKeyRef = useRef(onNeedKey);
  onNeedKeyRef.current = onNeedKey;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void api.cfInspect(ephemeralToken)
      .then(res => {
        if (!active) return;
        setData(res);
        const cur = draftRef.current;
        const patch: Partial<CfDraft> = {};
        const nextAcc = res.accounts.find(a => a.id === cur.accountId) ?? res.accounts.find(a=>a.team_domain) ?? res.accounts[0];
        if (nextAcc && nextAcc.id !== cur.accountId) patch.accountId = nextAcc.id;
        const matchingZones = res.zones.filter(z => !nextAcc || z.account_id === nextAcc.id);
        const nextZone = matchingZones.find(z => z.id === cur.zoneId) ?? matchingZones[0];
        if (nextZone && nextZone.id !== cur.zoneId) patch.zoneId = nextZone.id;
        if (cur.emailSource !== 'manual') { patch.email = nextAcc?.suggested_email ?? ''; patch.emailSource = 'suggested'; }
        if (Object.keys(patch).length > 0) onDraftRef.current(patch);
      })
      .catch(err => {
        if (!active) return;
        const authFailure = isCfKeyAuthError(err);
        if (authFailure) {
          onNeedKeyRef.current(authFailure);
          return;
        }
        setData(null);
        setError(mapCfError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [ephemeralToken, reloadTick]);

  const account = useMemo(
    () => data?.accounts.find(a => a.id === draft.accountId) ?? data?.accounts[0],
    [data, draft.accountId],
  );
  const zones = useMemo(
    () => (data?.zones ?? []).filter(z => !account || z.account_id === account.id),
    [data, account],
  );
  const zone = useMemo(
    () => zones.find(z => z.id === draft.zoneId) ?? zones[0],
    [zones, draft.zoneId],
  );
  const cleanSub = draft.subdomain.trim().toLowerCase();
  const hostname = zone && SUBDOMAIN_RE.test(cleanSub) ? `${cleanSub}.${zone.name}` : '';
  const guardKey='union-cf-review:'+account?.id+':'+hostname;
  const [reviewKeys,setReviewKeys]=useState(new Set<string>());
  let needsReview=reviewKeys.has(guardKey);
  try{needsReview ||= localStorage.getItem(guardKey)==='1';}catch{/* Page-only fallback. */}
  function review(required:boolean){
    setReviewKeys(prev=>{const next=new Set(prev);if(required)next.add(guardKey);else next.delete(guardKey);return next});
    try{if(required)localStorage.setItem(guardKey,'1');else localStorage.removeItem(guardKey);}catch{/* Storage disabled. */}
    if(!required)setError('');
  }
  const localDuplicate = hostname
    ? channels.some(c => c.kind === 'http_cloudflare' && c.config.public_url === `https://${hostname}`)
    : false;
  const needClient = !clients.found?.cloudflared && !chosenClient.trim();
  const busy = loading || provisioning || clients.installing;
  const defaultName = useMemo(() => suggestion('http_cloudflare', channels, platform), [channels, platform]);
  const channelName = draft.channelName || defaultName;

  const provisionRef = useRef<() => Promise<void>>(async () => {});
  provisionRef.current = async () => {
    if (needsReview || busy || !account || !account.team_domain || !zone) return;
    if (!SUBDOMAIN_RE.test(cleanSub)) {
      setError(cfLabel('errInvalidSubdomain'));
      return;
    }
    if (localDuplicate) {
      setError(cfLabel('errHostnameUsed'));
      return;
    }
    const cleanEmail = draft.email.trim();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError(cfLabel('errInvalidEmail'));
      return;
    }
    if (!portCheck.port) return;

    setError('');
    setProvisioning(true);
    onLockChange(true);
    try {
      const exe=await verifiedClientForProvision(chosenClient,clients.found?.cloudflared,()=>clients.install('cloudflared',()=>{}));
      if(!exe){setError(t('安裝失敗，請檢查網路後重試，或展開進階設定選用現有程式。'));return;}
      const res = await api.cfProvision({
        ...(ephemeralToken ? { api_token: ephemeralToken } : {}),
        account_id: account.id,
        zone_id: zone.id,
        subdomain: cleanSub,
        grant_days:grantDays,
        allowed_email: cleanEmail,
        port: portCheck.port,
        name: channelName.trim() || defaultName,
        ...(platform !== 'desktop' ? { onboarding_platform: platform } : {}),
        autostart: true,
        start_immediately: true,
        ...(exe ? { cloudflared_executable: exe } : {}),
      });
      onProvisioned(res.channel,{started:res.started,uris:res.cloudflare.preconfigured_redirect_uris});
    } catch (err) {
      if(err instanceof ApiError && err.code==='CF_CLEANUP_INCOMPLETE')review(true);
      const authFailure = isCfKeyAuthError(err);
      if (authFailure) {
        onNeedKey(authFailure);
        return;
      }
      setError(mapCfError(err));
    } finally {
      setProvisioning(false);
      onLockChange(false);
    }
  };

  const canProvision = Boolean(
    !needsReview && !busy && data && account?.team_domain && hostname && !localDuplicate && portCheck.port && EMAIL_RE.test(draft.email.trim()) && (clients.found || chosenClient.trim()),
  );

  useEffect(() => {
    onFooterChange({
      label: provisioning || clients.installing
        ? cfLabel('provisioning')
        : cfLabel(needClient ? 'installAndProvision' : 'provisionBtn'),
      disabled: !canProvision,
      onAction: () => { void provisionRef.current(); },
    });
    return () => onFooterChange(undefined);
  }, [provisioning, clients.installing, needClient, canProvision, onFooterChange]);

  if (loading && !data) {
    return <p role="status" className="muted text-[13.5px]">{cfLabel('loadingZones')}</p>;
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="muted">
          {account?.team_domain
            ? <>{cfLabel('teamDomain')}：<code className="font-mono text-current">{account.team_domain}</code></>
            : cfLabel('account')}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="setup-link min-h-8! text-xs" disabled={busy} onClick={onChangeKey}>
            {cfLabel('changeToken')}
          </button>
          <button type="button" className="setup-link min-h-8! text-xs" disabled={busy} onClick={onManual}>
            {cfLabel('switchManual')}
          </button>
        </div>
      </div>

      {!data ? (
        <div className="grid gap-2">
          {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
          <button type="button" className="setup-link justify-self-start text-[13px]" onClick={() => setReloadTick(n => n + 1)}>
            {label('reload')}
          </button>
        </div>
      ) : (
        <>
          {data.accounts.length > 1 && (
            <GlassSelect
              label={cfLabel('account')}
              disabled={busy}
              value={account?.id ?? null}
              options={data.accounts.map(a => ({ value: a.id, label: a.name }))}
              onValueChange={id => {
                if (!id) return;
                const firstZone = data.zones.find(z => z.account_id === id);
                onDraftChange({ accountId: id, zoneId: firstZone?.id ?? '', ...(draft.emailSource === 'manual' ? {} : {email: data.accounts.find(a => a.id === id)?.suggested_email ?? '', emailSource:'suggested'}) });
                setError('');
              }}
            />
          )}

          {account && !account.team_domain && (
            <div className="grid gap-2 rounded-2xl bg-(--wash) p-3 text-xs">
              <p role="alert">{account.organization_status === 'forbidden' ? cfLabel('errForbidden') : account.organization_status === 'unavailable' ? cfLabel('errUpstream') : cfLabel('noZeroTrust')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <a className="setup-link" href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">
                  {cfLabel('openZeroTrust')} ↗
                </a>
                <button type="button" className="setup-link" disabled={busy} onClick={() => setReloadTick(n => n + 1)}>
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
                onValueChange={id => { if (id) { onDraftChange({ zoneId: id }); setError(''); } }}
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
                  placeholder={defaultSubdomain(platform, channels)}
                  value={draft.subdomain}
                  onValueChange={v => { onDraftChange({ subdomain: v }); setError(''); }}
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
                  clearLabel={t('清除')}
                  autoComplete="email"
                  disabled={busy}
                  placeholder="you@example.com"
                  value={draft.email}
                  onValueChange={v => { onDraftChange({ email: v, emailSource: 'manual' }); setError(''); }}
                />
                {draft.email && <span className="muted text-xs">{cfLabel(draft.emailSource==='manual'?'manualSource':account?.email_source==='user'?'ownerSource':'accountSource')}</span>}
              </div>

              {(cleanSub&&!SUBDOMAIN_RE.test(cleanSub)||localDuplicate||portCheck.error||draft.email&&!EMAIL_RE.test(draft.email.trim()))&&
                <p role="alert">{localDuplicate?cfLabel('errHostnameUsed'):cleanSub&&!SUBDOMAIN_RE.test(cleanSub)?cfLabel('errInvalidSubdomain'):portCheck.error||cfLabel('errInvalidEmail')}
                {portCheck.error&&<button type="button" className="setup-link ml-2" onClick={portCheck.reset}>{label('reload')}</button>}</p>}
              {clients.found===null&&<p role="alert">{cfLabel('clientUnknown')} <button type="button" className="setup-link" onClick={clients.refresh}>{label('reload')}</button></p>}
              <details>
                <summary>{label('advanced')}</summary>
                <GrantPeriod days={grantDays} set={setGrantDays} disabled={busy}/>
                <label className="grid gap-1">{t('cloudflared 執行檔路徑')}<GlassInput value={chosenClient} disabled={busy} onValueChange={setChosenClient} clearLabel={t('清除')} /></label>
                <div className="grid min-w-0 gap-2.5 pt-1">
                  <div className="grid min-w-0 gap-1">
                    <label htmlFor="cf-auto-name" className="text-[13px] font-medium">{cfLabel('channelName')}</label>
                    <GlassInput
                      id="cf-auto-name"
                      clearLabel={t('清除')}
                      size="lg"
                      material="tinted"
                      optics={{ shadow: 0 }}
                      className="w-full"
                      autoComplete="off"
                      disabled={busy}
                      value={channelName}
                      onValueChange={v => onDraftChange({ channelName: v })}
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

          {needsReview&&<div className="grid gap-2 text-[13px]">
            <p role="alert">{cfLabel('inspectCleanup')} <strong>{hostname}</strong></p>
            <a href="https://dash.cloudflare.com/" className="setup-link" target="_blank" rel="noopener noreferrer">Cloudflare ↗</a>
            <button type="button" className="setup-link" onClick={()=>review(false)}>{cfLabel('checkedCleanup')}</button>
          </div>}
          {error && <p className="setup-error text-[13px]" role="alert">{error}</p>}
        </>
      )}
    </>
  );
}
