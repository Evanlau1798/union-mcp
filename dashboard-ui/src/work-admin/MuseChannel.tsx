import { CLOUDFLARE_TOKEN_TEMPLATE_URL } from '@/onboarding/cfAutoWords';
import { CopyButton } from '@/components/CopyButton';
import { useEffect, useContext, useRef, useState } from 'react';
import { ApiError, request } from '@/api';
import { t } from '@/i18n';
import { AvailableChannels, ChannelRecovery } from '@/components/ChannelRecovery';
import { emptyWake, WakeFields, wakeFields } from '@/components/ChannelSetup';
import { channelText } from '@/components/channelCopy';
import { GlassButton } from '@/components/liquid-glass';
import { chip } from './AgentForms';
import { pairText as say } from './pairCopy';

const scopes = new Map([
  ['zone_read','Zone · Read'], ['dns_read','DNS · Read'], ['dns_write','DNS · Edit'],
  ['tunnel_read','Cloudflare Tunnel · Read'], ['tunnel_write','Cloudflare Tunnel · Edit'],
  ['team_read','Access: Organizations · Read'], ['access_read','Access: Apps and Policies · Read'],
]);

// Only the server can verify the managed zone. Never offer the inferred
// sibling for manual use or copying before a successful Cloudflare check.
function previewOrigin(origin?:string) {
  if (!origin) return '';
  try {
    const url = new URL(origin);
    const [label, ...zone] = url.hostname.split('.');
    if (url.protocol !== 'https:' || url.origin !== origin || url.port || label === 'union-notify' ||
        zone.length < 2 || zone.some(part => !part) || /^\d+$/.test(zone.at(-1)!)) return '';
    return 'https://union-notify.' + zone.join('.');
  } catch { return ''; }
}

// Edit only the missing notification endpoint, never the Access identity or the tunnel token.
export function MuseChannel({ origin, agent, disabled, saved }: { origin?: string; agent:string; disabled:boolean; saved:()=>void }) {
  const [route, setRoute] = useState<{host:string;port:number}>();
  const review = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<{ticket:string;needs_route:boolean;needs_dns:boolean;url:string;agents:string[];name:string;port:number}>();
  const [done, finish] = useState<false | 'auto' | 'manual'>(false);
  const { channels, edit } = useContext(AvailableChannels);
  const candidate = previewOrigin(origin);
  const [expanded, expand] = useState(!candidate);
  const [wake, setWake] = useState(emptyWake);
  const [error, report] = useState('');
  const [keyHelp, showKeyHelp] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const restore = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saving || !restore.current) return;
    restore.current = false;
    if (document.activeElement === document.body) {
      const target = plan ? review.current?.querySelector('button') : route ? review.current?.querySelector('a')
        : container.current?.querySelector<HTMLElement>('button.primary');
      target?.focus({preventScroll:true});
    }
    if (plan || route || error) review.current?.scrollIntoView({block:'nearest'});
    else container.current?.querySelector('button.primary')?.scrollIntoView({block:'nearest'});
  }, [saving, plan, route, error]);
  const eligible = channels.filter(c => c.kind === 'http_cloudflare' && c.managed
    && c.config.public_url === origin && !c.config.imported_from_autostart);
  if (!origin || !edit || eligible.length !== 1) return <p>{say('noReceiver')}</p>;
  const channel = eligible[0];
  if (channel.config.wake_origin) return <>
    <ChannelRecovery key={channel.channel_id} channel={channel}/>
    <p>{say('receiverWaiting')}</p>
  </>;
  function validate(address:string) {
    const port = Number(wake.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === Number(channel.config.port)) {
      report(say('invalidPort'));
      container.current?.querySelector<HTMLInputElement>('#ch-wake-port')?.focus();
      return;
    }
    const settings = wakeFields({...wake,origin:address},origin!,String(channel.config.port));
    if (settings?.wake_origin) return settings;
    report(channelText('invalidWake'));
    container.current?.querySelector<HTMLInputElement>('#ch-wake-origin')?.focus();
  }
  async function check(apply:boolean) {
    if (pending.current || disabled || !origin || !channel || (apply && !plan)) return;
    const address = expanded ? wake.origin : wake.origin || candidate;
    const fields = validate(address);
    if (!fields) return;
    const action = apply ? {action:'apply',ticket:plan?.ticket,confirm:true} : {action:'preview'};
    restore.current=true;
    pending.current=true;
    setSaving(true);
    report('');
    showKeyHelp(false);
    setRoute(undefined);
    try {
      const result = await request<NonNullable<typeof plan> | {needs_route:true;host:string;port:number}>('/api/cloudflare/wake',{
        method:'POST',signal:AbortSignal.timeout(120000),body:JSON.stringify({
          ...fields,...action,merge:true,origin,agent_id:agent,created_at:channel.created_at,channel_id:channel.channel_id,
        }),
      });
      if (apply) {finish('auto');saved();}
      else {
        setWake({...wake,origin:address});
        expand(false);
        if ('host' in result) setRoute(result);
        else setPlan(result);
      }
    } catch (e) {
      const code=e instanceof ApiError?e.code:'';
      setPlan(undefined);
      const permission = e instanceof ApiError && scopes.get(e.cloudflarePermission??'');
      if (['CF_UNAUTHORIZED','CF_FORBIDDEN','CF_TOKEN_EXPIRED','CF_TOKEN_MISSING'].includes(code)) {
        showKeyHelp(true);
        report(code!=='CF_FORBIDDEN'?say('cfKey'):permission?say('cfScope')+' '+permission:say('cfDenied'));
      } else report(say(code==='PREVIEW_ONLY'?'noChanges':apply && (!code || code==='CF_CLEANUP_INCOMPLETE')?'cfUnknown':'cfCheck'));
    } finally {
      pending.current=false;
      setSaving(false);
    }
  }
  if (done) return <p role="status">{say(done==='auto'?'routeReady':'receiverWaiting')}</p>;
  return <div ref={container} className="grid min-w-0 gap-2">
    <p><bdi>{channel.name}</bdi> · {origin}</p>
    {!expanded && !plan && <>
      <p className="muted text-xs">{say('cfDetail')}</p>
      {wake.origin && <code className="wrap-anywhere">{wake.origin}/event · {wake.port}</code>}
      <GlassButton {...chip} type="button" className="chip primary justify-self-start"
        disabled={saving || disabled} onClick={() => void check(false)}>{saving?t('載入中…'):say('cfPreview')}</GlassButton>
    </>}
    <div ref={review} aria-live="polite" className="grid min-w-0 gap-2">
    {route && <div className="grid min-w-0 gap-2">
      <p>{say('missingRoute')}</p>
      <a href="https://dash.cloudflare.com/?to=/:account/tunnels" target="_blank" rel="noreferrer" className="underline">Cloudflare Tunnels ↗</a>
      <span className="muted text-xs">Hostname</span>
      <CopyButton label="Hostname" value={route.host}/>
      <span className="muted text-xs">Path</span>
      <CopyButton label="Path" value="^/event$"/>
      <span className="muted text-xs">Service</span>
      <CopyButton label="Service" value={'http://127.0.0.1:'+route.port}/>
    </div>}
    {plan && <div className="grid gap-2" role="group" aria-label={say('cfApprove')}>
      <p>{say('cfImpact')}</p>
      <p>{plan.name} · {plan.agents.join(' / ')}</p>
      {plan.needs_route && <p>{say('cfMerge')}</p>}
      <code>{plan.url}</code>
      <details><summary>{say('routeDetails')}</summary>
        <p>{say(plan.needs_dns?'addDns':'existingDns')}</p>
        <code>/event → 127.0.0.1:{plan.port}</code>
      </details>
      <div className="flex flex-wrap justify-end gap-2">
        <GlassButton {...chip} type="button" className="chip min-h-11! min-w-16!" disabled={saving} onClick={() => {restore.current=true;setPlan(undefined);}}>{t('取消')}</GlassButton>
        <GlassButton {...chip} type="button" className="chip primary min-h-11! h-auto! whitespace-normal!" disabled={saving || disabled}
          onClick={() => void check(true)}>{saving?t('載入中…'):say('cfApprove')}</GlassButton>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {error && keyHelp && <a className="underline" href={CLOUDFLARE_TOKEN_TEMPLATE_URL} target="_blank" rel="noreferrer">{say('cfCreate')} ↗</a>}
    </div>
    {!candidate && <p className="muted text-xs">{say('manualOnly')}</p>}
    {candidate && !plan && <GlassButton {...chip} type="button" disabled={saving || disabled} aria-expanded={expanded}
      className="chip link justify-self-start" onClick={() => {setRoute(undefined);showKeyHelp(false);report('');expand(!expanded);}}>{say('manualWake')}</GlassButton>}
    {expanded && <form className="grid min-w-0 gap-2" onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (candidate) void check(false);
    }}>
      <fieldset className="min-w-0" disabled={saving || disabled}>
        <WakeFields expanded value={wake} onChange={value => { report(''); setWake(value); }}/>
      </fieldset>
      {candidate && <GlassButton {...chip} type="submit" disabled={saving || disabled || !wake.origin.trim()}
        className="chip primary justify-self-start">{say('cfPreview')}</GlassButton>}
      <GlassButton {...chip} type="button" className="chip link h-auto! whitespace-normal! text-left"
        disabled={saving || disabled || !wake.origin.trim()} onClick={async () => {
      if (pending.current) return;
      const settings = validate(wake.origin);
      if (!settings) return;
      pending.current = true;
      setSaving(true);
      try { await edit(channel.channel_id, settings); finish('manual'); saved(); }
      catch { report(t('修改通道失敗')); }
      finally { pending.current = false; setSaving(false); }
    }}>{say('ownRoute')}</GlassButton>
    </form>}
  </div>;
}
