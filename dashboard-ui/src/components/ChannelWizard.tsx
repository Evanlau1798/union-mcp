import { useSetupHistory, useWizardBoot, type CallbackReceipt, type useGeminiCallbackReceipt } from '@/onboarding/setupHistory';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelKind, ChannelView } from '@/types';
import type { ProvisionReceipt } from '@/onboarding/cfReceipt';
import { BrowserOffer, useDiagnostics, type Offer } from '@/onboarding/Diagnostics';
import { captions } from '@/onboarding/SetupSession';
import { StepIndicator, stepLabel } from '@/onboarding/StepIndicator';
import { usePortCheck } from '@/onboarding/usePortCheck';
import { Choices } from '@/onboarding/Choices';
import { FormSteps, duplicate, issue, requiredClient } from '@/onboarding/FormSteps';
import { PlatformAttachment } from '@/onboarding/PlatformAttachment';
import { Verification } from '@/onboarding/Verification';
import {
  CloudflareConfigStep, CloudflareKeyStep, CloudflareRedirectHelper, type CfAutoFooter,
} from '@/onboarding/CloudflareAuto';
import { callbackBinding, callbackHostname, isCfKeyAuthError, isMcpEndpoint, mapCfError, useCallbackTokenStatus, validRedirectUriInput } from '@/onboarding/CloudflareRedirect';
import { GeminiClientPanel, isGeminiCallback, useGeminiClient, type GeminiClientAttempts, type GeminiClientSession } from '@/onboarding/GeminiClient';
import { cfLabel, CLOUDFLARE_TOKENS_MANAGE_URL } from '@/onboarding/cfAutoWords';
import {
  check, clearCheckpoint, emptyCfDraft, initial, isAutoCloudflareChannel, loadChannelProgress, matches,
  payload, title, type CfDraft, type Page, type Platform, type SetupDraft, type Values,
} from '@/onboarding/flow';
import {
  channelAttachTrail, nextPage, persistWizardState, restoredSteps, revealDetails, type CfKeyReturn,
} from '@/onboarding/wizardState';
import { label } from '@/onboarding/words';
import { useClients } from './ChannelClients';
import { ChannelRecovery, nextChannelStep } from './ChannelRecovery';
import { clientSettings } from './ConnectionGuide';
import {
  GlassDialogAction, GlassDialogClose, GlassDialogFooter, GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import type { AddChannelProps } from './AddChannelDialog';

export function Wizard({ open, first, resume, continueDraft, channels, onCreated, onRequest, lock, draft, save, geminiReceipt, geminiAttempts, geminiSession }: AddChannelProps & {
  lock: (v: boolean) => void; draft?: SetupDraft; save: (draft?: SetupDraft) => void;
  geminiReceipt: ReturnType<typeof useGeminiCallbackReceipt>;
  geminiAttempts: GeminiClientAttempts;
  geminiSession: GeminiClientSession;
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
  const [callbackReceipt, setCallbackReceipt] = useState<CallbackReceipt>();
  const [geminiReadBack, rememberGemini] = geminiReceipt;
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
  const geminiCf = platform === 'gemini' && channel?.kind === 'http_cloudflare';
  const binding = callbackBinding(channel);
  const readBack = geminiCf ? geminiReadBack : callbackReceipt;
  const callbacksReadBack = readBack?.key === binding ? readBack : undefined;
  const creationUris=channel===created && receipt && channel?.channel_id===receipt.id ? receipt.uris :
    Array.isArray(persistedUris)&&persistedUris.every((u:unknown)=>typeof u==='string') ? persistedUris as string[] : undefined;
  const confirmedUris = callbacksReadBack?.uris ?? creationUris;
  const tunnel = kind === 'stdio_openai_tunnel';
  const next = page === 'tunnel' && form.external ? 'summary' : nextPage[page];
  const missing = requiredClient(page, fields);
  const problem = (page === 'attach' || (page === 'check' && !done)) && channel ? nextChannelStep(channel) : undefined;
  const diagnosis = useDiagnostics(channel, page === 'attach' && !problem);
  const blocked = !!problem || diagnosis.block;
  const recheck = page === 'attach' && channel?.setup_checks?.some(c => c.platform === platform);
  const enteredCallback = redirectUriDraft.trim();
  const confirmedGeminiUri = callbacksReadBack?.uri;
  const verifyConfirmedCallback = geminiCf && !!confirmedGeminiUri && (!enteredCallback || enteredCallback === confirmedGeminiUri);
  const callbackAvailable = channel?.kind === 'http_cloudflare' && Boolean(clientSettings(channel));
  const geminiClientKey = open && !done && !problem && (page === 'attach' || page === 'check') &&
    channel?.managed && binding && verifyConfirmedCallback && confirmedGeminiUri && isGeminiCallback(confirmedGeminiUri)
    ? JSON.stringify([binding, confirmedGeminiUri]) : undefined;
  const geminiClient = useGeminiClient(geminiClientKey, geminiAttempts, geminiSession);
  const callbackToken = useCallbackTokenStatus(open && !done && page === 'attach' && callbackAvailable && !blocked, ephemeralCfToken);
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
  function leaveCallbackKey(keepDraft: boolean) {
    setSkipCfAuto(true); setCfKeyReturn(undefined); setError('');
    if (!keepDraft) setRedirectUriDraft('');
    setTrail(old => old.slice(0, -1));
  }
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
  const clearRedirectConfirmation = () => { setRedirectAddedNotice(false); rememberGemini(undefined); };
  function returnToCallback(withKey?: NonNullable<ReturnType<typeof isCfKeyAuthError>>) {
    setError(''); setSkipCfAuto(false); setForceCfAuto(true);
    if (withKey) {
      setEphemeralCfToken(undefined);
      setCfKeyReturn({ page: 'attach', reason: withKey });
    } else {
      setRedirectUriDraft(confirmedGeminiUri ?? enteredCallback);
      clearRedirectConfirmation();
    }
    setTrail(old => {
      const attachTrail = old.slice(0, old.lastIndexOf('attach') + 1);
      const target = attachTrail.length ? attachTrail : ['attach' as const];
      return withKey ? [...target, 'cf_key'] : target;
    });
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
    setKind(route); setPlatform(p); setCreated(undefined); setSkipCfAuto(false); setForceCfAuto(false); clearRedirectConfirmation();
    setRedirectUriDraft(''); setForm(initial()); setCfDraft(emptyCfDraft(p, channels)); setError('');
    if (step) { setTrail(old => (old[old.length - 1] === step ? old : [...old, step])); return; }
    if (route === 'http_cloudflare') { void enterCloudflareRoute(false); return; }
    const target: Page = route === 'stdio_local' ? 'desktop' : 'id';
    setTrail(old => (old[old.length - 1] === target ? old : [...old, target]));
  }
  function resumeFromDraft(saved: { draft: SetupDraft; channel?: ChannelView }) {
    const d = saved.draft;
    setPlatform(d.p); setKind(d.kind); setError(''); setSkipCfAuto(false); setForceCfAuto(false); clearRedirectConfirmation();
    setRedirectUriDraft(d.redirectUriDraft ?? '');
    if (saved.channel) {
      setCreated(saved.channel); setForm(initial());
      setTrail(channelAttachTrail(saved.channel, d.p, d.page));
      return;
    }
    setCreated(undefined); setForm({ ...initial(), ...d.values }); setCfDraft(d.cfDraft ?? emptyCfDraft(d.p, channels));
    if (d.page === 'cf_key') setCfKeyReturn({ page: 'cf_config' });
    setTrail(restoredSteps(d, channels));
  }
  function attach(p: Platform, c: ChannelView) {
    const progress = loadChannelProgress(c,p);
    setPlatform(p); setKind(c.kind); setCreated(c); setForm(initial()); setSkipCfAuto(false); setForceCfAuto(false); clearRedirectConfirmation();
    setRedirectUriDraft(progress?.redirectUriDraft ?? '');
    save(undefined);
    const nextStep = channelAttachTrail(c, p, progress?.page);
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
      leaveCallbackKey(geminiCf && callbackAvailable);
      return;
    }
    if (page === 'cf_key') {
      const popConfig = previous === 'cf_config' && Boolean(cfKeyReturn?.reason);
      setCfKeyReturn(undefined); setError('');
      setTrail(old => old.slice(0, popConfig && old.length > 2 ? -2 : -1));
      return;
    }
    if (page === 'attach') { setCreated(undefined); setEphemeralCfToken(undefined); setSkipCfAuto(false); setForceCfAuto(false); clearRedirectConfirmation(); }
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
    if (page === 'attach' && geminiCf) {
      if (!showAutoRedirect) return;
      if (verifyConfirmedCallback) { setRedirectUriDraft(''); return go('check'); }
    }
    if (page === 'attach' && channel && binding && showAutoRedirect && (geminiCf || enteredCallback)) {
      const trimmed = enteredCallback;
      if (!validRedirectUriInput(trimmed)) {
        showError({ field: 'cf-auto-redirect', message: cfLabel('errInvalidRedirect') });
        return;
      }
      if (isMcpEndpoint(trimmed, channel.config.public_url)) {
        showError({ field: 'cf-auto-redirect', message: cfLabel('errMcpRedirect') });
        return;
      }
      const accountId = typeof channel.config.cf_account_id === 'string' ? channel.config.cf_account_id : undefined;
      const appId = typeof channel.config.cf_access_app_id === 'string' ? channel.config.cf_access_app_id : undefined;
      const hostname = callbackHostname(channel.config.public_url);
      if(!hostname){setError(cfLabel('errHostnameUsed'));return;}
      pending.current = true;
      setRedirectSaving(true);
      setError('');
      try {
        const result = await api.cfRedirectUri({
          ...(ephemeralCfToken ? { api_token: ephemeralCfToken } : {}),
          redirect_uri: trimmed,
          channel_id:channel.channel_id,created_at:channel.created_at,hostname,account_id:accountId,app_id:appId,
        });
        if (!Array.isArray(result?.allowed_uris) || !result.allowed_uris.includes(trimmed) || result.allowed_uris.some(u => typeof u !== 'string')) {
          throw new Error(cfLabel('errCallbackUnconfirmed'));
        }
        if (geminiCf) rememberGemini({ key: binding, uris: result.allowed_uris, uri: trimmed });
        else setCallbackReceipt({ key: binding, uris: result.allowed_uris });
        setRedirectUriDraft('');
        setRedirectAddedNotice(true);
        setTrail(old => [...old, 'check']);
      } catch (err) {
        const authFailure = isCfKeyAuthError(err);
        if (authFailure) {
          setEphemeralCfToken(undefined);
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
  const showAutoRedirect = Boolean(channel && callbackAvailable &&
    (geminiCf || (!skipCfAuto && (forceCfAuto || callbackToken.configured || isAutoCloudflareChannel(channel)))));
  const geminiActions = page === 'attach' && geminiCf && showAutoRedirect && !blocked;
  const canSkipManualCallback = geminiActions && !enteredCallback && !verifyConfirmedCallback;
  const hasPendingRedirect = page === 'attach' && showAutoRedirect && Boolean(enteredCallback);
  const geminiAction = cfLabel(verifyConfirmedCallback ? 'geminiVerifyCallback' : 'geminiAddCallback');
  const action = missing ? clients.installing ? t('正在安裝…') : clients.found ? label('installNext') :
    clients.found === null ? label('reload') : t('檢查中...') :
    page === 'summary' ? submitting ? label('creating') :
    kind !== 'stdio_local' && form.start && !form.later ? label('createStart') : label('create')
    : page === 'attach' ? (redirectSaving ? cfLabel('redirectSaving') : geminiCf ? geminiAction : hasPendingRedirect ? cfLabel('redirectNextBtn') : label(tunnel && !recheck ? 'pluginReady' : 'tryNow'))
    : page === 'activate' ? label('active') : label('next');
  const backButton = trail.length > 1 && !done &&
    <GlassDialogAction onClick={back} disabled={locked}>{label('back')}</GlassDialogAction>;
  const errorMessage = error && <p className="setup-error" role="alert" id="setup-error" ref={alert}>{error.message}</p>;
  const geminiClientPanel = geminiCf && channel && callbackAvailable && !done && !blocked &&
    (page === 'check' || (page === 'attach' && verifyConfirmedCallback)) && <GeminiClientPanel
      key={geminiClientKey} outcome={geminiClient.outcome} disabled={locked} canRegister={Boolean(geminiClientKey)}
      onRegister={() => { if (confirmedGeminiUri) void geminiClient.register(channel, confirmedGeminiUri, ephemeralCfToken); }}
      onRecheck={() => returnToCallback()} onNeedKey={returnToCallback} />;
  const redirectHelper = showAutoRedirect ? (
    <><CloudflareRedirectHelper
      uri={redirectUriDraft}
      disabled={locked}
      invalid={error?.field === 'cf-auto-redirect'}
      gemini={geminiCf}
      confirmed={verifyConfirmedCallback}
      manualOpen={skipCfAuto || callbackToken.manual}
      feedback={geminiActions ? errorMessage : undefined}
      onUriChange={v => {
        if (geminiCf && confirmedGeminiUri && v.trim() !== confirmedGeminiUri) clearRedirectConfirmation();
        setRedirectUriDraft(v); setError('');
      }}
    />{page === 'attach' && geminiClientPanel}</>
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
                onSkipManual={cfKeyReturn?.page === 'attach' ? () => leaveCallbackKey(false) : undefined}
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
            {page === 'attach' && channel && <PlatformAttachment
              {...{ channel, platform, clients, blocked, recheck, confirmedUris }}
              diagnosticPane={diagnosis.pane} diagnosticHealthy={diagnosis.healthy}
              notStarted={receipt?.id === channel.channel_id && !receipt.started}
              callbacksReadBack={Boolean(callbacksReadBack)} autoRedirect={redirectHelper}
              manualOpen={skipCfAuto || callbackToken.manual} onEnableAutoRedirect={enableAutoRedirect}
              onRestartChoice={resume ? () => { setCreated(undefined); setForceCfAuto(false); setSkipCfAuto(false); clearRedirectConfirmation(); setTrail(['platform']); } : undefined}
            />}
            {page === 'check' && channel && <>
              <ChannelRecovery channel={channel} />
              {!problem && <>
                {(geminiCf ? verifyConfirmedCallback : redirectAddedNotice) && !done && (
                  <p role="status" className="rounded-xl bg-emerald-500/12 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {geminiCf ? cfLabel('geminiAdded') : cfLabel('redirectAddedStep4', title(platform))}
                  </p>
                )}
                {geminiCf && !done && geminiClient.outcome?.kind !== 'ready' && <p>{cfLabel('geminiContinue')}</p>}
                {geminiClientPanel}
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
            {!geminiActions && errorMessage}
          </div>
        </div>
        {(next || page === 'summary' || page === 'cf_key' || page === 'cf_config' || trail.length > 1 || page === 'check' || blocked) &&
          <GlassDialogFooter stack={false} className={canSkipManualCallback ? 'shrink-0 setup-gemini-footer' : 'shrink-0'}>
            {backButton && <div className="setup-mobile-back">{backButton}</div>}
            {canSkipManualCallback && <GlassDialogAction disabled={locked} onClick={() => {
              if (locked || pending.current) return;
              setRedirectUriDraft(''); setRedirectAddedNotice(false); go('check');
            }}>{cfLabel('alreadyAllowed')}</GlassDialogAction>}
            {page === 'check' || page === 'missing' || blocked ?
              <GlassDialogClose variant={done ? 'solid' : 'quiet'}>{done ? t('完成') : page === 'check' ? label('skip') : label('later')}</GlassDialogClose> :
              (page === 'cf_key' || page === 'cf_config') && cfFooter ?
                <GlassDialogClose variant="solid" type="submit" disabled={cfFooter.disabled}>{cfFooter.label}</GlassDialogClose> :
              missing && clients.found === null ? <GlassDialogAction onClick={clients.refresh}>{action}</GlassDialogAction> :
              (next || page === 'summary') && <GlassDialogClose variant="solid" type="submit"
                disabled={locked || (page === 'attach' && geminiCf && (!showAutoRedirect || (!verifyConfirmedCallback && !enteredCallback))) || (!!missing && !clients.found) || (page === 'tunnel' && !portCheck.port) || !!duplicate(page, fields)}>{action}</GlassDialogClose>}
          </GlassDialogFooter>}
      </form>
    </div>
  </div>;
}
