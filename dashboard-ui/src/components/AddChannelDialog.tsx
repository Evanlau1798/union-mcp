import { useSetupHistory, useWizardBoot } from '@/onboarding/setupHistory';
import { useNavigation } from '@/navigation';
import { canManageChannels } from '@/features';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelKind, ChannelView, RequestView } from '@/types';
import type { ProvisionReceipt } from '@/onboarding/cfReceipt';
import { BrowserOffer, useDiagnostics, type Offer } from '@/onboarding/Diagnostics';
import { captions, progressOf, useSetupSession } from '@/onboarding/SetupSession';
import { StepIndicator, stepLabel } from '@/onboarding/StepIndicator';
import { usePortCheck } from '@/onboarding/usePortCheck';
import { Choices } from '@/onboarding/Choices';
import { FormSteps, duplicate, issue, requiredClient } from '@/onboarding/FormSteps';
import { PlatformSetup } from '@/onboarding/Platform';
import { Verification } from '@/onboarding/Verification';
import {
  CloudflareConfigStep, CloudflareKeyStep, CloudflareRedirectHelper, type CfAutoFooter,
} from '@/onboarding/CloudflareAuto';
import { isCfKeyAuthError, mapCfError, validRedirectUriInput } from '@/onboarding/CloudflareRedirect';
import { cfLabel, CLOUDFLARE_TOKENS_MANAGE_URL } from '@/onboarding/cfAutoWords';
import {
  check, clearCheckpoint, emptyCfDraft, initial, isAutoCloudflareChannel, loadChannelProgress, loadCheckpoint, matches,
  payload, title, type CfDraft, type Page, type Platform, type SetupDraft, type Values,
} from '@/onboarding/flow';
import {
  nextPage, persistWizardState, restoredSteps, revealDetails, type CfKeyReturn,
} from '@/onboarding/wizardState';
import { label } from '@/onboarding/words';
import { EgoStatus, useClients } from './ChannelClients';
import { ChannelRecovery, nextChannelStep } from './ChannelRecovery';
import {
  GlassDialog, GlassDialogAction, GlassDialogClose, GlassDialogContent, GlassDialogFooter, GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import '@/onboarding/setup.css';
type Props = {
  open: boolean;
  first?: boolean;
  continueDraft?: boolean;
  reportToWelcome?: boolean;
  resume?: ChannelView;
  finalFocus?: ComponentProps<typeof GlassDialogContent>['finalFocus'];
  channels: ChannelView[];
  onOpenChange: (open: boolean) => void;
  onCreated: (channel: ChannelView) => void;
  onRequest?: (request: RequestView) => void;
};
export function AddChannelDialog(props: Props) {
  return canManageChannels ? <ChannelSetup {...props} /> : null;
}
function ChannelSetup(props: Props) {
  const revision=useNavigation()?.entry.setup?.revision;
  const [locked, lock] = useState(false);
  const [draft, save] = useState<SetupDraft>();
  const { report } = useSetupSession();
  useEffect(() => {
    if (props.open) return;
    const activeDraft = draft ?? loadCheckpoint(props.channels)?.draft;
    if (props.reportToWelcome) report(activeDraft && !activeDraft.channelId ? progressOf(activeDraft) : undefined);
    if (!draft) return;
    const timer = window.setTimeout(() => save(undefined), 30 * 60_000);
    return () => window.clearTimeout(timer);
  }, [props.open, props.reportToWelcome, props.channels, draft, report]);
  return <GlassDialog open={props.open} onOpenChange={open => { if (!locked) props.onOpenChange(open); }}>
    <GlassDialogContent finalFocus={props.finalFocus} tint={0.94} className="setup-dialog">
      <Wizard key={revision} {...props} lock={lock} draft={draft} save={save} />
    </GlassDialogContent>
  </GlassDialog>;
}
function Wizard({ open, first, resume, continueDraft, channels, onCreated, onRequest, lock, draft, save }: Props & {
  lock: (v: boolean) => void; draft?: SetupDraft; save: (draft?: SetupDraft) => void;
}) {
  const boot = useWizardBoot({ resume, continueDraft, draft, channels });
  const [platform, setPlatform] = useState<Platform>(boot.platform);
  const [kind, setKind] = useState<ChannelKind>(boot.kind);
  const [trail, setTrail] = useState<Page[]>(boot.trail);
  const page = trail[trail.length - 1];
  const [form, setForm] = useState<Values>(boot.form);
  const [cfDraft, setCfDraft] = useState<CfDraft>(boot.cfDraft);
  const [redirectUriDraft, setRedirectUriDraft] = useState(boot.redirectUriDraft);
  const [created, setCreated] = useState<ChannelView | undefined>(boot.created);
  const [submitting, setSubmitting] = useState(false);
  const [checkingKey, setCheckingKey] = useState(false);
  const checkingKeyRef = useRef(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [cfFooter, setCfFooter] = useState<CfAutoFooter>();
  const [cfKeyReturn, setCfKeyReturn] = useState<CfKeyReturn | undefined>(boot.cfKeyReturn);
  const [ephemeralCfToken, setEphemeralCfToken] = useState<string>();
  const [usedEphemeralCf, setUsedEphemeralCf] = useState(false);
  const [skipCfAuto, setSkipCfAuto] = useState(false);
  const [forceCfAuto, setForceCfAuto] = useState(false);
  const [receipt,setReceipt]=useState<(ProvisionReceipt & {id:string})>();
  const [redirectSaving, setRedirectSaving] = useState(false);
  const [redirectAddedNotice, setRedirectAddedNotice] = useState(false);
  const [offer, setOffer] = useState<Offer>();
  const [done, setDone] = useState(false);
  const [error, showError] = useState<{ message: string; field?: string }>();
  const setError = (message: string) => showError(message ? { message } : undefined);
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { if (error) alert.current?.scrollIntoView({ block: 'nearest' }); }, [error]);
  const pending = useRef(false);
  const begin = useRef<Promise<unknown> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const clients = useClients(['key', 'token', 'summary', 'id', 'cf_config', 'attach'].includes(page));
  const locked = clients.installing || submitting || autoBusy || checkingKey || redirectSaving;
  const portCheck = usePortCheck(page === 'tunnel' || page === 'cf_config', form);
  const fields = {
    portCheck, form, update: (input: Partial<Values>) => {
      setError('');
      setForm(old => ({ ...old, ...input }));
    }, channels, clients, invalid: !!error, invalidField: error?.field,
  };
  const channel = created && (channels.find(c => c.channel_id === created.channel_id && c.created_at === created.created_at) ?? created);
  const flow=useSetupHistory(open,locked,done,platform,kind,trail,form,cfDraft,channel,redirectUriDraft);
  const persistedUris=channel?.config.cf_initial_redirect_uris;
  const confirmedUris=channel===created && receipt && channel?.channel_id===receipt.id ? receipt.uris :
    Array.isArray(persistedUris)&&persistedUris.every((u:unknown)=>typeof u==='string') ? persistedUris as string[] : undefined;
  const tunnel = kind === 'stdio_openai_tunnel';
  const next = page === 'tunnel' && form.external ? 'summary' : nextPage[page];
  const missing = requiredClient(page, fields);
  const problem = (page === 'attach' || (page === 'check' && !done)) && channel ? nextChannelStep(channel) : undefined;
  const diagnosis = useDiagnostics(channel, page === 'attach' && !problem);
  const blocked = !!problem || diagnosis.block;
  const recheck = page === 'attach' && channel?.setup_checks?.some(c => c.platform === platform);
  const name = done ? label('complete') : problem ?? (recheck ? label('checkAgain') : captions(platform, tunnel, !!resume)[page]);
  useLayoutEffect(() => { lock(locked); }, [locked, lock]);
  useLayoutEffect(() => {
    if (first && open && !begin.current) begin.current = flow?.begin ?? check({ action: 'begin' }).catch(() => {});
    if(flow && begin.current)flow.begin=begin.current;
  }, [first,open,flow]);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    shell.current?.scrollTo(0, 0);
    scroller.current?.scrollTo(0, 0);
  }, [page, done]);
  useEffect(() => { if (!open) setEphemeralCfToken(undefined); }, [open]);
  useLayoutEffect(() => {
    persistWizardState({ open, done, resume, created, channel, page, platform, kind, trail, form, cfDraft, redirectUriDraft, save });
  }, [open, done, resume, created, channel, page, platform, kind, trail, form, cfDraft, redirectUriDraft, save]);
  const chId = channel?.channel_id;
  const chKind = channel?.kind;
  const chCfMode = channel?.config.cf_mode;
  useEffect(() => {
    if (!open || done || page !== 'attach' || !chId || chKind !== 'http_cloudflare' || blocked || recheck || skipCfAuto || ephemeralCfToken) return;
    if (!forceCfAuto && chCfMode === 'manual') return;
    let active = true;
    void api.cfTokenStatus({ verify: true })
      .then(status => {
        if (!active || status.status === 'valid' || status.status === 'unreachable') return;
        const reason = status.status === 'missing' ? 'missing' : status.status === 'forbidden' ? 'forbidden' : 'expired';
        setCfKeyReturn({ page: 'attach', reason });
        setError('');
        setTrail(old => (old[old.length - 1] === 'cf_key' ? old : [...old, 'cf_key']));
      })
      .catch(() => { /* Action-time check still protects on submit. */ });
    return () => { active = false; };
  }, [open, done, page, chId, chKind, chCfMode, forceCfAuto, blocked, recheck, skipCfAuto, ephemeralCfToken]);
  function openCfKey(ret: CfKeyReturn) {
    setError('');
    setCfKeyReturn(ret);
    setTrail(old => (old[old.length - 1] === 'cf_key' ? old : [...old, 'cf_key']));
  }
  function go(step: Page) {
    setError('');
    if (step !== 'check') setRedirectAddedNotice(false);
    setTrail(old => (old[old.length - 1] === step ? old : [...old, step]));
  }
  async function enterCloudflareRoute(fromZone: boolean) {
    if (checkingKeyRef.current) return;
    checkingKeyRef.current = true;
    setCheckingKey(true);
    setError('');
    try {
      const status = await api.cfTokenStatus({ verify: true });
      if (status.status === 'valid') {
        setCfKeyReturn(undefined);
        setTrail(old => (old[old.length - 1] === 'cf_config' ? old : [...old, 'cf_config']));
        return;
      }
      if (status.status === 'expired' || status.status === 'invalid' || status.status === 'forbidden') {
        openCfKey({ page: 'cf_config', reason: status.status === 'forbidden' ? 'forbidden' : 'expired' });
        return;
      }
      if (fromZone) openCfKey({ page: 'cf_config' });
      else setTrail(old => (old[old.length - 1] === 'domain' ? old : [...old, 'domain']));
    } catch {
      if (fromZone) openCfKey({ page: 'cf_config' });
      else setTrail(old => (old[old.length - 1] === 'domain' ? old : [...old, 'domain']));
    } finally {
      checkingKeyRef.current = false;
      setCheckingKey(false);
    }
  }
  function choose(p: Platform, route: ChannelKind, step?: Page) {
    setKind(route); setPlatform(p); setCreated(undefined); setSkipCfAuto(false); setForceCfAuto(false);
    setRedirectUriDraft(''); setForm(initial()); setCfDraft(emptyCfDraft(p, channels)); setError('');
    if (step) { setTrail(old => (old[old.length - 1] === step ? old : [...old, step])); return; }
    if (route === 'http_cloudflare') { void enterCloudflareRoute(false); return; }
    const target: Page = route === 'stdio_local' ? 'desktop' : 'id';
    setTrail(old => (old[old.length - 1] === target ? old : [...old, target]));
  }
  function resumeFromDraft(saved: { draft: SetupDraft; channel?: ChannelView }) {
    const d = saved.draft;
    setPlatform(d.p); setKind(d.kind); setError(''); setSkipCfAuto(false); setForceCfAuto(false);
    setRedirectUriDraft(d.redirectUriDraft ?? '');
    if (saved.channel) {
      setCreated(saved.channel); setForm(initial());
      const recheckCh = saved.channel.setup_checks?.some(c => c.platform === d.p);
      setTrail(!nextChannelStep(saved.channel) && !recheckCh && d.page === 'check' ? ['attach', 'check'] : ['attach']);
      return;
    }
    setCreated(undefined); setForm({ ...initial(), ...d.values }); setCfDraft(d.cfDraft ?? emptyCfDraft(d.p, channels));
    if (d.page === 'cf_key') setCfKeyReturn({ page: 'cf_config' });
    setTrail(restoredSteps(d, channels));
  }
  function attach(p: Platform, c: ChannelView) {
    const progress = loadChannelProgress(c,p);
    setPlatform(p); setKind(c.kind); setCreated(c); setForm(initial()); setSkipCfAuto(false); setForceCfAuto(false);
    setRedirectUriDraft(progress?.redirectUriDraft ?? '');
    save(undefined);
    const recheckCh = c.setup_checks?.some(row => row.platform === p);
    const nextStep: Page[] = !nextChannelStep(c) && !recheckCh && progress?.page === 'check' ? ['attach', 'check'] : ['attach'];
    setError('');
    setTrail(old => [...old, ...nextStep]);
  }
  function select(p: Platform) {
    if (resume) return attach(p, resume);
    setPlatform(p); setForm(initial()); setCfDraft(emptyCfDraft(p, channels));
    setKind(p === 'desktop' ? 'stdio_local' : p === 'chatgpt' ? 'stdio_openai_tunnel' : 'http_cloudflare');
    if (page === 'missing') setTrail(['platform']);
    if (p === 'other' && page === 'platform') return go('other');
    if (channels.some(c => matches(c, p))) return go('reuse');
    if (p === 'chatgpt') return go('route');
    choose(p, p === 'desktop' ? 'stdio_local' : 'http_cloudflare');
  }
  function back() {
    const previous = trail[trail.length - 2];
    if (page === 'cf_key' && cfKeyReturn?.page === 'attach') {
      setSkipCfAuto(true); setCfKeyReturn(undefined); setError('');
      setTrail(old => old.slice(0, -1));
      return;
    }
    if (page === 'cf_key') {
      const popConfig = previous === 'cf_config' && Boolean(cfKeyReturn?.reason);
      setCfKeyReturn(undefined); setError('');
      setTrail(old => old.slice(0, popConfig && old.length > 2 ? -2 : -1));
      return;
    }
    if (page === 'attach') { setCreated(undefined); setEphemeralCfToken(undefined); setSkipCfAuto(false); setForceCfAuto(false); }
    if (previous === 'platform' || previous === 'route' || previous === 'reuse' || previous === 'other') {
      setForm(initial()); setCfDraft(emptyCfDraft(platform, channels)); save(undefined);
    } else if (page === 'key' || page === 'token') {
      fields.update({ secret: '', later: false });
    }
    setError('');
    setTrail(old => old.slice(0, -1));
  }
  async function submit() {
    if (locked || pending.current || blocked || duplicate(page, fields)) return;
    const problemMsg = issue(page, fields);
    if (problemMsg) { setError(problemMsg); return; }
    if (page === 'tunnel') {
      if (!portCheck.port) return;
      fields.update({ port: String(portCheck.port) });
    }
    if (missing && next) {
      pending.current = true;
      try { await clients.install(missing, client => { fields.update({ client }); go(next); }); }
      finally { pending.current = false; }
      return;
    }
    if ((page === 'cf_key' || page === 'cf_config') && cfFooter && !cfFooter.disabled) {
      cfFooter.onAction();
      return;
    }
    if (page === 'attach' && channel && showAutoRedirect && redirectUriDraft.trim()) {
      const trimmed = redirectUriDraft.trim();
      if (!validRedirectUriInput(trimmed)) {
        showError({ field: 'cf-auto-redirect', message: cfLabel('errInvalidRedirect') });
        return;
      }
      const accountId = typeof channel.config.cf_account_id === 'string' ? channel.config.cf_account_id : undefined;
      const appId = typeof channel.config.cf_access_app_id === 'string' ? channel.config.cf_access_app_id : undefined;
      const hostname = (() => {
        try { return typeof channel.config.public_url === 'string' ? new URL(channel.config.public_url).hostname : undefined; }
        catch { return undefined; }
      })();
      if(!hostname){setError(cfLabel('errHostnameUsed'));return;}
      pending.current = true;
      setRedirectSaving(true);
      setError('');
      try {
        await api.cfRedirectUri({
          ...(ephemeralCfToken ? { api_token: ephemeralCfToken } : {}),
          redirect_uri: trimmed,
          channel_id:channel.channel_id,created_at:channel.created_at,hostname,account_id:accountId,app_id:appId,
        });
        setRedirectUriDraft('');
        setRedirectAddedNotice(true);
        setTrail(old => [...old, 'check']);
      } catch (err) {
        const authFailure = isCfKeyAuthError(err);
        if (authFailure) {
          openCfKey({ page: 'attach', reason: authFailure });
        } else {
          setError(mapCfError(err));
        }
      } finally {
        setRedirectSaving(false);
        pending.current = false;
      }
      return;
    }
    if (next) return go(next);
    if (page !== 'summary') return;
    pending.current = true; setSubmitting(true); setError('');
    try {
      await begin.current;
      const res = await api.createChannel(payload(kind, fields, platform));
      clearCheckpoint({p:platform}); save(undefined); setForm(initial()); setCreated(res.channel); setRedirectUriDraft('');
      setTrail(['attach']);
      onCreated(res.channel);
    } catch (err) {
      setError(err instanceof ApiError ? err.code === 'PORT_CONFLICT' ? label('portBusy') : err.message : t('建立通道失敗，請檢查欄位內容'));
    } finally { setSubmitting(false); pending.current = false; }
  }
  const verified = useCallback((id: string) => {
    setDone(true); setEphemeralCfToken(undefined); save(undefined);
    if(channel) clearCheckpoint({p:platform,channelId:channel.channel_id,channelCreatedAt:channel.created_at});
    void check<{ browser_eligible: boolean; local: boolean; ego_configured?:boolean }>({ action: 'finish', id }).then(r => {
      if (r.browser_eligible||r.ego_configured) setOffer({ id, local:r.local, configured:r.ego_configured });
    }).catch(() => {});
  }, [save,platform,channel?.channel_id,channel?.created_at]);
  const showAutoRedirect = Boolean(channel && channel.kind === 'http_cloudflare' && (forceCfAuto || isAutoCloudflareChannel(channel)) && !skipCfAuto);
  const hasPendingRedirect = page === 'attach' && showAutoRedirect && Boolean(redirectUriDraft.trim());
  const action = missing ? clients.installing ? t('正在安裝…') : clients.found ? label('installNext') :
    clients.found === null ? label('reload') : t('檢查中...') :
    page === 'summary' ? submitting ? label('creating') :
    kind !== 'stdio_local' && form.start && !form.later ? label('createStart') : label('create')
    : page === 'attach' ? (redirectSaving ? cfLabel('redirectSaving') : hasPendingRedirect ? cfLabel('redirectNextBtn') : label(tunnel && !recheck ? 'pluginReady' : 'tryNow'))
    : page === 'activate' ? label('active') : label('next');
  const backButton = trail.length > 1 && !done &&
    <GlassDialogAction onClick={back} disabled={locked}>{label('back')}</GlassDialogAction>;
  const redirectHelper = showAutoRedirect ? (
    <CloudflareRedirectHelper
      uri={redirectUriDraft}
      disabled={redirectSaving}
      invalid={error?.field === 'cf-auto-redirect'}
      onUriChange={v => { setRedirectUriDraft(v); setError(''); }}
    />
  ) : undefined;
  const enableAutoRedirect = channel?.kind === 'http_cloudflare' && !redirectHelper ? () => {
    setSkipCfAuto(false);
    setForceCfAuto(true);
  } : undefined;
  return <div className="setup-shell" ref={shell}>
    <aside className="setup-side">
      <img width={38} height={38} src="/union.svg?v=2" alt="Union MCP" />
      <StepIndicator page={page} done={done} />
      {backButton}
    </aside>
    <div className="setup-page">
      <div className="setup-head">
        <div className="min-w-0">
          <div className="setup-progress">{done ? 'Union MCP' : stepLabel(page)}
            {page !== 'platform' && <span> · {title(platform)}</span>}
          </div>
          <GlassDialogTitle ref={heading} tabIndex={-1} className="text-balance wrap-anywhere outline-none">{name}</GlassDialogTitle>
        </div>
        <GlassDialogClose aria-label={t('關閉')} className="setup-close" disabled={locked}>×</GlassDialogClose>
      </div>
      <form className="setup-form" onSubmit={e => { e.preventDefault(); void submit(); }}
        onInvalidCapture={e => {
          const field = e.target;
          if (!(field instanceof HTMLInputElement)) return;
          const fieldName = field.labels?.[0]?.textContent?.trim();
          if (!fieldName) return;
          e.preventDefault();
          if (e.currentTarget.querySelector('input:invalid') !== field) return;
          field.focus();
          showError({ field: field.id, message: label(field.validity.valueMissing ? 'requiredField' : 'invalidField', fieldName) });
        }}>
        <div className="setup-scroll" ref={scroller} onClickCapture={revealDetails}>
          <div className="setup-body" key={page}>
            <Choices
              {...{ page, platform, channels, resume, go, select, choose, draft }}
              useChannel={attach}
              startCfAuto={() => void enterCloudflareRoute(true)}
              resumeDraft={resumeFromDraft}
            />
            <FormSteps {...{ page, platform, kind, fields }} reuse={ch => attach(platform, ch)} />
            {page === 'cf_key' && (
              <CloudflareKeyStep
                reason={cfKeyReturn?.reason}
                onManual={cfKeyReturn?.page === 'attach' ? undefined : () => { setCfKeyReturn(undefined); go('host'); }}
                onSkipManual={cfKeyReturn?.page === 'attach' ? () => {
                  setSkipCfAuto(true); setCfKeyReturn(undefined); setTrail(old => old.slice(0, -1));
                } : undefined}
                onLockChange={setAutoBusy}
                onFooterChange={setCfFooter}
                onVerified={({ persisted, ephemeralToken }) => {
                  setEphemeralCfToken(persisted ? undefined : ephemeralToken);
                  setUsedEphemeralCf(!persisted);
                  const target = cfKeyReturn?.page ?? 'cf_config';
                  setCfKeyReturn(undefined); setSkipCfAuto(false); setError('');
                  setTrail(old => {
                    const withoutKey = old[old.length - 1] === 'cf_key' ? old.slice(0, -1) : old;
                    return withoutKey[withoutKey.length - 1] === target ? withoutKey : [...withoutKey, target];
                  });
                }}
              />
            )}
            {page === 'cf_config' && (
              <CloudflareConfigStep
                platform={platform} channels={channels} clients={clients} portCheck={portCheck}
                ephemeralToken={ephemeralCfToken} draft={cfDraft}
                onDraftChange={patch => setCfDraft(old => ({ ...old, ...patch }))}
                onNeedKey={reason => openCfKey({ page: 'cf_config', reason })}
                onChangeKey={() => openCfKey({ page: 'cf_config' })}
                onManual={() => go('host')} onLockChange={setAutoBusy} onFooterChange={setCfFooter}
                onProvisioned={(ch,r) => {
                  clearCheckpoint({p:platform}); setReceipt({...r,id:ch.channel_id});
                  save(undefined); setForm(initial()); setCfDraft(emptyCfDraft(platform, channels));
                  setCreated(ch); setRedirectUriDraft(''); setSkipCfAuto(false); setForceCfAuto(false);
                  setTrail(['attach']); onCreated(ch);
                }}
              />
            )}
            {page === 'attach' && channel && <>
              {receipt?.id===channel.channel_id && !receipt.started && <p role="alert">{cfLabel('notStarted')}</p>}
              {diagnosis.pane}
              <ChannelRecovery channel={channel} />
              {!blocked && (recheck ? <>
                <p>{label('pluginRecheck', title(platform))}</p>
                <details>
                  <summary>{label('pluginSteps')}</summary>
                  <div className="grid min-w-0 gap-3">
                    <PlatformSetup channel={channel} platform={platform} confirmedUris={confirmedUris} autoRedirect={redirectHelper} onEnableAutoRedirect={enableAutoRedirect} />
                  </div>
                </details>
              </> : <PlatformSetup channel={channel} platform={platform} confirmedUris={confirmedUris} autoRedirect={redirectHelper} onEnableAutoRedirect={enableAutoRedirect} />)}
              {channel.kind==='http_cloudflare' && <div role="status">
                {confirmedUris?.length ? <details><summary>{cfLabel('callbacks')}</summary><ul>{confirmedUris.map(u=><li key={u}><code>{u}</code></li>)}</ul></details>
                  : <p>{cfLabel('noCallbacks')}</p>}
              </div>}
              <details><summary>{label('browserAsk')}</summary>
                <EgoStatus clients={clients}/><p>{cfLabel('browserAfterCheck')}</p></details>
              {!blocked && resume && channel.kind === 'http_cloudflare' && (
                <button type="button" className="setup-link min-h-8! text-xs" onClick={() => { setCreated(undefined); setForceCfAuto(false); setSkipCfAuto(false); setTrail(['platform']); }}>
                  {label('restartChoice')}
                </button>
              )}
            </>}
            {page === 'check' && channel && <>
              <ChannelRecovery channel={channel} />
              {!problem && <>
                {redirectAddedNotice && !done && (
                  <p role="status" className="rounded-xl bg-emerald-500/12 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {cfLabel('redirectAddedStep4', title(platform))}
                  </p>
                )}
                <Verification platform={platform} channel={channel} complete={verified}
                  inspect={onRequest && (request => onRequest(request))} />
              </>}
            </>}
            {done && usedEphemeralCf && (
              <p className="muted text-xs leading-relaxed">
                {cfLabel('revokeEphemeralHint')}{' '}
                <a className="setup-link text-xs" href={CLOUDFLARE_TOKENS_MANAGE_URL} target="_blank" rel="noopener noreferrer">
                  {cfLabel('openTokens')} ↗
                </a>
              </p>
            )}
            {offer && done && channel && <BrowserOffer channel={channel} offer={offer} />}
            {error && <p className="setup-error" role="alert" id="setup-error" ref={alert}>{error.message}</p>}
          </div>
        </div>
        {(next || page === 'summary' || page === 'cf_key' || page === 'cf_config' || trail.length > 1 || page === 'check' || blocked) &&
          <GlassDialogFooter stack={false} className="shrink-0">
            {backButton && <div className="setup-mobile-back">{backButton}</div>}
            {page === 'check' || page === 'missing' || blocked ?
              <GlassDialogClose variant={done ? 'solid' : 'quiet'}>{done ? t('完成') : page === 'check' ? label('skip') : label('later')}</GlassDialogClose> :
              (page === 'cf_key' || page === 'cf_config') && cfFooter ?
                <GlassDialogClose variant="solid" type="submit" disabled={cfFooter.disabled}>{cfFooter.label}</GlassDialogClose> :
              missing && clients.found === null ? <GlassDialogAction onClick={clients.refresh}>{action}</GlassDialogAction> :
              (next || page === 'summary') && <GlassDialogClose variant="solid" type="submit"
                disabled={locked || (!!missing && !clients.found) || (page === 'tunnel' && !portCheck.port) || !!duplicate(page, fields)}>{action}</GlassDialogClose>}
          </GlassDialogFooter>}
      </form>
    </div>
  </div>;
}
