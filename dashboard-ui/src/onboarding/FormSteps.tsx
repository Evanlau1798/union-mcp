import { onboardingPreview } from '@/features';
import { useEffect, useState, type ComponentProps } from 'react';
import { t } from '@/i18n';
import type { ChannelKind, ChannelView } from '@/types';
import { GlassInput, Switch } from '@/components/liquid-glass';
import { CopyButton } from '@/components/CopyButton';
import { ArchiveDownload, HistoryAccess } from '@/components/ChatGPTSetup';
import { canExport } from '@/components/chatgptArchive';
import { clientPath, TunnelClient } from '@/components/ChannelClients';
import { normalizeIssuer, FieldLink, HttpHint, SetupHelp } from '@/components/ChannelSetup';
import { connectText as say } from '@/components/connectionCopy';
import { channelText as c } from '@/components/channelCopy';
import { check, names, publicOrigin, suggestion, type Fields, type Page, type Platform } from './flow';
import { StepExample } from './StepExample';
import { label } from './words';
import { extractCloudflareTunnelToken, normalizeCloudflareTunnelToken, validTunnelCredential } from '../../../src/tunnel-credential';

export function Transfer({ name, value }: { name: string; value: string }) {
  return <div className="grid min-w-0 gap-1">
    <strong className="text-[13px] font-medium">{name}</strong>
    <CopyButton inlineFeedback value={value} label={label('copyValue', name)} />
  </div>;
}

function Field({ name, hint, link, help, invalid, ...props }: ComponentProps<typeof GlassInput> & {
  name: string; hint?: string; link?: string; help?: string; invalid?: boolean;
}) {
  return <div className="grid min-w-0 gap-1">
    <div className="flex flex-wrap items-center justify-between gap-x-2">
      <label htmlFor={props.id} className="text-[13px] font-medium">{name}</label>
      <FieldLink field={link} />
    </div>
    <GlassInput size="lg" material="tinted" optics={{ shadow: 0 }} clearLabel={t('清除')} className="w-full"
      {...props} aria-invalid={invalid || undefined}
      aria-describedby={[props['aria-describedby'], help ? 'hint-' + help : hint && props.id + '-hint',
        invalid && 'setup-error'].filter(Boolean).join(' ') || undefined} />
    {hint && <span id={props.id + '-hint'} className="muted text-xs leading-relaxed">{hint}</span>}
    {help && <HttpHint field={help} />}
  </div>;
}

function ComputerHint() {
  const [open, show] = useState(false);
  const [info, set] = useState<{name:string; addresses:string[]} | null>();
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void check<{name:string;addresses:string[]}>({action:'computer'}, ctrl.signal)
      .then(r => { if (!ctrl.signal.aborted) set(r); })
      .catch(() => { if (!ctrl.signal.aborted) set(null); });
    return () => ctrl.abort();
  }, [open]);
  return <details onToggle={e => {
    show(e.currentTarget.open);
    if (!e.currentTarget.open) set(undefined);
  }}>
    <summary>{label('identify')}</summary>
    <p>{label('identifyHint')}</p>
    {open && (info ? <dl className="setup-summary">
      <dt>{label('hostName')}</dt><dd>{info.name}</dd>
      {info.addresses.length > 0 && <><dt>{label('privateIP')}</dt><dd>{info.addresses.join(', ')}</dd></>}
    </dl> : <p role="status">{info === null ? label('lookUpFail') : t('檢查中...')}</p>)}
  </details>;
}

function Desktop() {
  const [apps, set] = useState<string[] | null>();
  useEffect(() => {
    const ctrl = new AbortController();
    void check<{apps:string[]}>({action:'desktop'}, ctrl.signal).then(r => set(r.apps))
      .catch(() => { if (!ctrl.signal.aborted) set(null); });
    return () => ctrl.abort();
  }, []);
  return <>
    <p role="status">{apps === undefined ? t('檢查中...') : !apps ? label('clientIssue') : apps.length ?
      label('desktopFound', apps.join(', ')) : label('noDesktop')}</p>
    <details><summary>{label('desktopList')}</summary>{label('desktopInfo')}</details>
    <p className="muted">{label('desktopHelp')}</p>
  </>;
}

export function duplicate(page: Page, {form: f, channels}: Pick<Fields, 'form' | 'channels'>) {
  return channels.find(ch => ch.managed && (page === 'id'
    ? f.tunnel.trim() && ch.kind === 'stdio_openai_tunnel' && ch.config.tunnel_id === f.tunnel.trim()
    : page === 'host' && publicOrigin(f.origin) && ch.config.public_url === publicOrigin(f.origin)));
}

export function requiredClient(page: Page, {form, clients}: Fields) {
  if ((page !== 'key' && page !== 'token') || clientPath(form.client)) return;
  const type = page === 'key' ? 'openai' : 'cloudflared';
  return clients.found?.[type] ? undefined : type;
}

export function issue(page: Page, fields: Fields) {
  const { form: f, clients } = fields;
  if (page === 'id' && !canExport(f.tunnel.trim()))
    return label(f.tunnel.trim().startsWith('tunnel_') ? 'tunnelLength' : 'tunnelFormat');
  if (page === 'host' && !publicOrigin(f.origin)) return say('blocked');
  if (page === 'identity' && !f.restrict) return label('confirmAccess');
  if (page === 'access' && !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(normalizeIssuer(f.issuer)))
    return label('invalidTeam');

  if (page === 'key' || page === 'token') {
    if (!clients.found && requiredClient(page, fields)) return c('choose');
    const candidate = page === 'token' ? normalizeCloudflareTunnelToken(f.secret) : f.secret;
    if (!f.later && !validTunnelCredential(candidate))
      return label(page === 'key' ? 'invalidKey' : 'noRawToken');
  }
}

function Credentials({ type, fields }: { type: 'cloudflared' | 'openai'; fields: Fields }) {
  const { clients, update, form: f } = fields;
  const cf = type === 'cloudflared';
  const [extracted, setExtracted] = useState(false);
  return <>
    <TunnelClient client={type} installHint={f.later ? label('laterNeedsClient') : label('needClient',cf ? 'cloudflared' : 'OpenAI Tunnel Client')} clients={clients} disabled={false} value={f.client} onChange={client => update({client})} />
    {!f.later && <Field id="setup-key" invalid={fields.invalid} name={cf ? 'Tunnel Token' : say('runtimeKey')}
      link={cf ? 'cloudflare_tunnel_token' : 'openai_api_key'} type="password" autoComplete="new-password"
      required clearable={false} hint={cf ? label('tokenHint') : label('secret')} maxLength={16600} spellCheck={false}
      value={f.secret} onValueChange={raw => {
        const parsed = cf ? extractCloudflareTunnelToken(raw) : null;
        setExtracted(Boolean(parsed));
        update({secret: parsed ?? raw});
      }} />}
    {cf && !f.later && extracted && <p role="status" className="muted text-[13px]">{label('tokenExtracted')}</p>}
    <label className="setup-opt">
      <input type="checkbox" checked={f.later} onChange={e => { setExtracted(false); update({later: e.target.checked, secret: ''}); }} />
      {label('saveLater')}
    </label>
    {f.later && <p className="muted">{label('laterHint')}</p>}
  </>;
}

export function FormSteps({ page, kind, platform, fields, reuse }: {
  page: Page; kind: ChannelKind; platform: Platform; fields: Fields; reuse: (c: ChannelView) => void;
}) {
  const { form: f, update, clients, channels, portCheck } = fields;
  const name = suggestion(kind, channels, platform);
  const existing = duplicate(page, fields);
  const host = publicOrigin(f.origin)?.slice(8);
  let body;
  switch (page) {
    case 'id':
      body = <>
        <p>{label('inTunnel')}</p>
        <StepExample name="openai-workspace" />
        <details>
          <summary>{label('workspaceHelp')}</summary>
          <p>{label('workspaceLookup')}</p>
          <p>{label('workspaceVerify')}</p>
        </details>
        <Field id="setup-tunnel" invalid={fields.invalid} name="Tunnel ID" required placeholder="tunnel_…" link="tunnel_id" autoComplete="off"
          value={f.tunnel} spellCheck={false} onValueChange={tunnel => update({tunnel: tunnel.trim()})} />
        <p className="muted text-[13px]">{label('tunnelMissing')}</p>
        {canExport(f.tunnel) && <details><summary>{label('advanced')}</summary><ArchiveDownload id={f.tunnel} prepare /></details>}
      </>;
      break;
    case 'key':
      body = <>{!f.later && <p>{label('keyTask')}</p>}<Credentials type="openai" fields={fields} /></>;
      break;
    case 'host':
      body = <>
        <details>
          <summary>{label('newTeam')}</summary>
          <p>{label('teamSetup')}</p>
          <a className="setup-link" href="https://developers.cloudflare.com/cloudflare-one/setup/" target="_blank" rel="noopener noreferrer">
            {label('teamHelp')} ↗
          </a>
        </details>
        <p>{label('hostHint')}</p>
        <StepExample name="cf-application" />
        {platform === 'muse' && <p className="muted text-[13px]">{label('hostCheck')}</p>}
        <Field id="setup-host" invalid={fields.invalid} name={label('origin')} required link="new_application" hint={say('site')} inputMode="url"
          placeholder="https://mcp.example.com" value={f.origin} onValueChange={origin => update(publicOrigin(origin) === publicOrigin(f.origin) ? {origin} :
            {origin, audience:'', restrict:false, secret:'', later:false})} />
        {host && <Transfer name="Public hostname" value={host} />}
      </>;
      break;
    case 'identity':
      body = <>
        <p>{label('allow')}</p>
        <Field id="setup-email" invalid={fields.invalidField === 'setup-email'} name={t('允許登入信箱')} required type="email" autoComplete="off" link="allowed_email" aria-describedby="hint-allowed_email"
          placeholder="you@example.com" value={f.email} onValueChange={email => update({email, restrict: false})} />
        <label className="setup-opt"><input type="checkbox" aria-required="true" aria-invalid={fields.invalid && !fields.invalidField || undefined}
          aria-describedby={fields.invalid && !fields.invalidField ? 'setup-error' : undefined} checked={f.restrict}
          onChange={e => update({restrict: e.target.checked})} />{label('protected')}</label>
        <HttpHint field="allowed_email" />
      </>;
      break;
    case 'access':
      body = <>
        <p>{label(platform === 'muse' ? 'museOAuth' : 'oauth')}</p>
        <details><summary>{label('callbackOptions')}</summary><p>{label('callbackLimits')}</p></details>
        <Field id="setup-issuer" invalid={fields.invalid && fields.invalidField !== 'setup-aud'} name={label('team')} link="issuer" help="issuer" required inputMode="url"
          placeholder="https://your-team.cloudflareaccess.com" value={f.issuer} onValueChange={issuer => update({issuer: issuer.trim()})} />
        <Field id="setup-aud" invalid={fields.invalidField === 'setup-aud'} name={label('aud')} link="audience" help="audience" required maxLength={256} pattern=".*\S.*"
          placeholder={t('貼上 64 字元 AUD 雜湊標籤')}
          value={f.audience} onValueChange={audience => update({audience: audience.trim()})} />
      </>;
      break;
    case 'tunnel':
      body = <>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <bdi>{host}</bdi><FieldLink field={f.external ? 'public_url' : 'new_tunnel'} />
        </div>
        <Switch size="sm" label={label('external')} checked={f.external} disabled={clients.installing}
          onChange={external => update({external, secret: '', later: false, client: ''})} />
        <p>{label(f.external ? 'reuseMap' : 'map')}</p>
        <ComputerHint />
        {!f.external && <StepExample name="cf-name" />}
        {portCheck.port ? <Transfer name={label('target')} value={'http://127.0.0.1:' + portCheck.port} />
          : portCheck.error ? <div role="alert">{portCheck.error}{' '}
            <button className="min-h-11 underline" type="button" onClick={() => {update({port:''}); portCheck.reset();}}>
              {label('portAuto')}
            </button></div>
          : <p role="status">{label('portCheck')}</p>}
        <details><summary>{label('advanced')}</summary>
          <Field id="setup-port" name={t('本機連接埠')} required type="number" min={1024} max={65535}
            hint={label('command')} value={f.port || String(portCheck.port ?? '')} onValueChange={port => update({port})} />
        </details>
        {f.external && <p className="muted">{label('useExistingTunnel')}</p>}
      </>;
      break;
    case 'token':
      body = <>{!f.later && <p>{label('cfToken')}</p>}<Credentials type="cloudflared" fields={fields} /></>;
      break;
    case 'desktop':
      body = <Desktop />;
      break;
    case 'summary':
      return <>
        <div className="setup-review">
          <p>{label('access')}</p>
          <dl className="setup-summary">
            <dt>{label('connectionType')}</dt><dd>{names[kind]}</dd>
            <dt><label htmlFor="setup-name">{t('通道名稱')}</label></dt>
            <dd>
              <GlassInput id="setup-name" autoComplete="off" maxLength={80} placeholder={name}
                material="tinted" optics={{shadow:0}} className="w-full" clearLabel={t('清除')}
                value={f.name} onValueChange={name => update({name})}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }} aria-describedby="setup-name-hint" />
              <span className="sr-only" id="setup-name-hint">{say('name')}</span>
            </dd>
            {host && <><dt>{label('origin')}</dt><dd>{host}</dd><dt>{t('允許登入信箱')}</dt><dd>{f.email}</dd></>}
            {f.tunnel && <><dt>Tunnel ID</dt><dd>{f.tunnel}</dd></>}
          </dl>
          {kind !== 'stdio_local' && <div className="setup-startup">
            <Switch size="sm" label={onboardingPreview ? label('previewStart') : t('開機自動啟動')} checked={f.autostart} onChange={autostart => update({autostart})} />
            <Switch size="sm" label={t('建立後立即啟動')} disabled={f.later} checked={f.start && !f.later} onChange={start => update({start})} />
          </div>}
        </div>
        {f.later && <p>{label('laterHint')}</p>}
        <details><summary>{label('advanced')}</summary>
          <div className="grid gap-3 py-1">
            <Field id="setup-slug" name={t('通道識別碼')} hint={t('小寫英數與 -，可留空')}
              pattern="^[a-z0-9][a-z0-9\-]{0,47}$" value={f.slug} onValueChange={slug => update({slug})} />
            {kind === 'stdio_openai_tunnel' && <HistoryAccess checked={f.history} onChange={history => update({history})} disabled={false} />}
          </div>
        </details>
      </>;
    default:
      return null;
  }
  return <>
    {body}
    {existing && <div role="status">
      <p>{label(page === 'id' ? 'duplicate' : 'duplicateHost', existing.name)}</p>
      <button className="setup-link" type="button" onClick={() => reuse(existing)}>{label('useExisting', existing.name)}</button>
    </div>}
    {(page === 'id' || page === 'tunnel' || page === 'desktop') && <details>
      <summary>{label('advancedHelp')}</summary>
      <SetupHelp guided kind={kind} external={f.external} clients={clients} muse={false} />
    </details>}
  </>;
}
