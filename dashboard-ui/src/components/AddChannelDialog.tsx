import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type MouseEvent } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelKind, ChannelView, RequestView } from '@/types';
import { BrowserOffer, useDiagnostics, type Offer } from '@/onboarding/Diagnostics';
import { captions, progressOf, useSetupSession } from '@/onboarding/SetupSession';
import { StepIndicator, stepLabel } from '@/onboarding/StepIndicator';
import { usePortCheck } from '@/onboarding/usePortCheck';
import { Choices } from '@/onboarding/Choices';
import { FormSteps, duplicate, issue, requiredClient } from '@/onboarding/FormSteps';
import { PlatformSetup } from '@/onboarding/Platform';
import { Verification } from '@/onboarding/Verification';
import { CloudflareAuto, CloudflareRedirectHelper, type CfAutoFooter, type CfAutoSession } from '@/onboarding/CloudflareAuto';
import { cfLabel, CLOUDFLARE_TOKENS_MANAGE_URL } from '@/onboarding/cfAutoWords';
import {
  check, initial, makeDraft, matches, payload, platforms, resumeStep, saveStep, title, type Page, type Platform, type SetupDraft, type Values,
} from '@/onboarding/flow';
import { label } from '@/onboarding/words';
import { useClients } from './ChannelClients';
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
const nextPage: Partial<Record<Page, Page>> = {
  activate:'host', host:'identity', identity:'access', access:'tunnel', tunnel:'token', token:'summary', id:'key',
  key:'summary', desktop:'summary', attach:'check',
};

// Only follow disclosures the user opens. Initial open sections must not move the wizard.
function revealDetails({target, currentTarget}: MouseEvent<HTMLDivElement>) {
  const section = target instanceof Element && target.closest('summary')?.parentElement;
  if (!(section instanceof HTMLDetailsElement) || section.open) return;
  section.addEventListener('toggle', () => requestAnimationFrame(() => {
    if (!section.open || !section.isConnected) return;
    const pane = getComputedStyle(currentTarget).overflowY === 'visible'
      ? currentTarget.closest('.setup-shell') ?? currentTarget : currentTarget;
    const frame = pane.getBoundingClientRect();
    const rect = section.getBoundingClientRect();
    // Preserve the summary for keyboard users even when the panel is taller than the viewport.
    const shift = Math.min(rect.top - frame.top, rect.bottom - frame.bottom + 6);
    if (shift > 0) pane.scrollTop += shift;
  }), {once:true});
}

function restoredSteps(draft: SetupDraft, channels: ChannelView[]) {
  if (draft.page === 'reuse' && !channels.some(c => matches(c, draft.p))) {
    const fallback: Page = draft.p === 'chatgpt' ? 'route' : draft.p === 'desktop' ? 'desktop' : 'domain';
    return [...draft.trail.slice(0, -1), fallback];
  }
  const guard = draft.kind === 'stdio_openai_tunnel' ? 'id' : 'host';
  const at = draft.trail.indexOf(guard);
  const collision = at >= 0 && duplicate(guard, { form:{ ...initial(), ...draft.values }, channels });
  return collision ? draft.trail.slice(0, at + 1) : draft.trail;
}

export function AddChannelDialog(props: Props) {
  const [locked, lock] = useState(false);
  const [draft, save] = useState<SetupDraft>();
  const {report} = useSetupSession();
  useEffect(() => {
    if (props.open) return;
    // Bot setup has its own dialog. Opening it must not reset the welcome draft.
    if (props.reportToWelcome) report(progressOf(draft));
    if (!draft) return;
    const timer = window.setTimeout(() => save(undefined), 30 * 60_000);
    return () => window.clearTimeout(timer);
  }, [props.open, props.reportToWelcome, draft, report]);
  return <GlassDialog open={props.open} onOpenChange={open => { if (!locked) props.onOpenChange(open); }}>
    <GlassDialogContent finalFocus={props.finalFocus} tint={0.94} className="setup-dialog">
      <Wizard {...props} lock={lock} draft={draft} save={save} />
    </GlassDialogContent>
  </GlassDialog>;
}

function rememberedPlatform(resume?: ChannelView): Platform | undefined {
  if (!resume) return;
  if (resume.kind === 'stdio_local') return 'desktop';
  if (resume.kind === 'stdio_openai_tunnel') return 'chatgpt';
  const stored = resume.config.onboarding_platform;
  if (typeof stored === 'string' && (platforms as readonly string[]).includes(stored)) return stored as Platform;
  const fromSession = resumeStep([resume]);
  if (fromSession?.channel?.channel_id === resume.channel_id) return fromSession.p;
  const checked = [...new Set((resume.setup_checks ?? []).map(c => c.platform))];
  if (checked.length === 1 && (platforms as readonly string[]).includes(checked[0])) return checked[0] as Platform;
  if (/^muse(?:\s+\d+)?$/i.test(resume.name)) return 'muse';
  if (/^grok(?:\s+\d+)?$/i.test(resume.name)) return 'grok';
  if (/^gemini(?:\s+\d+)?$/i.test(resume.name)) return 'gemini';
}

function Wizard({open, first, resume, continueDraft, channels, onCreated, onRequest, onOpenChange, lock, draft, save}: Props & {
  lock:(v:boolean)=>void; draft?:SetupDraft; save:(draft?:SetupDraft)=>void;
}) {
  const resumedPlatform = rememberedPlatform(resume);
  const single = Boolean(resumedPlatform);
  const saved = continueDraft && !resume ? draft : undefined;
  const [platform, setPlatform] = useState<Platform>(saved?.p ?? resumedPlatform ?? 'chatgpt');
  const [kind, setKind] = useState<ChannelKind>(saved?.kind ?? resume?.kind ?? 'stdio_openai_tunnel');
  const [trail, setTrail] = useState<Page[]>(() => saved ? restoredSteps(saved, channels) : single ? ['attach'] : ['platform']);
  const page = trail[trail.length - 1];
  const [form, setForm] = useState(() => ({ ...initial(), ...saved?.values }));
  const [created, setCreated] = useState<ChannelView | undefined>(single ? resume : undefined);
  const [submitting, setSubmitting] = useState(false);
  const [autoBusy, setAutoBusy] = useState(false);
  const [cfFooter, setCfFooter] = useState<CfAutoFooter>();
  const [cfSession, setCfSession] = useState<CfAutoSession>();
  const [usedCfAuto, setUsedCfAuto] = useState(false);
  const [offer, setOffer] = useState<Offer>();
  const [done, setDone] = useState(false);
  const [error, showError] = useState<{message:string; field?:string}>();
  const setError = (message: string) => showError(message ? {message} : undefined);
  const alert = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => { if (error) alert.current?.scrollIntoView({block:'nearest'}); }, [error]);
  const pending = useRef(false);
  const begin = useRef<Promise<unknown> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const clients = useClients(['key', 'token', 'summary', 'id', 'cf_auto'].includes(page));
  const locked = clients.installing || submitting || autoBusy;
  const portCheck = usePortCheck(page === 'tunnel' || page === 'cf_auto', form);
  const fields = { portCheck, form, update: (input: Partial<Values>) => {
    setError('');
    setForm(old => ({ ...old, ...input }));
  }, channels, clients, invalid: !!error, invalidField: error?.field };
  const channel = created && (channels.find(c => c.channel_id === created.channel_id && c.created_at === created.created_at) ?? created);
  const tunnel = kind === 'stdio_openai_tunnel';
  const next = page === 'tunnel' && form.external ? 'summary' : nextPage[page];
  const missing = requiredClient(page, fields);
  const problem = page === 'attach' && channel ? nextChannelStep(channel) : undefined;
  const diagnosis = useDiagnostics(channel, page === 'attach' && !problem);
  const blocked = !!problem || diagnosis.block;
  const recheck = page === 'attach' && channel?.setup_checks?.some(check => check.platform === platform);
  const name = done ? label('complete') : problem ?? (recheck ? label('checkAgain') : captions(platform, tunnel, !!resume)[page]);

  useLayoutEffect(() => { lock(locked); }, [locked, lock]);
  useLayoutEffect(() => {
    if (first && !begin.current) begin.current = check({action:'begin'}).catch(() => {});
  }, [first]);
  useLayoutEffect(() => {
    heading.current?.focus({preventScroll:true});
    shell.current?.scrollTo(0,0);
    scroller.current?.scrollTo(0,0);
  }, [page, done]);

  useEffect(() => {
    if (!open) setCfSession(undefined);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || resume || created || ['platform','attach','check','cf_auto'].includes(page)) return;
    if (page === 'other' || page === 'route' || page === 'reuse') {
      // The route is undecided. Retain just the choice, never the last platform's inputs.
      saveStep();
      save(makeDraft(platform, kind, trail, initial()));
      return;
    }
    save(makeDraft(platform, kind, trail, form));
  }, [open, resume, created, page, platform, kind, trail, form, save]);

  function go(step: Page) {
    setError('');
    if (['domain', 'zone', 'activate', 'host'].includes(step)) saveStep(platform,kind,undefined,step);
    setTrail(old => [...old, step]);
  }
  function choose(p: Platform, route: ChannelKind, step?: Page) {
    setKind(route);
    setPlatform(p);
    setCreated(undefined);
    if (step && draft?.p === p && draft.kind === route) {
      setForm({ ...initial(), ...draft.values });
      setError('');
      setTrail(restoredSteps(draft, channels));
      return;
    }
    setForm(initial());
    const start = step ?? (route === 'stdio_local' ? 'desktop' : route === 'stdio_openai_tunnel' ? 'id' : 'domain');
    setError('');
    saveStep(p, route, undefined, start);
    setTrail(old => [...old, start]);
  }
  function attach(p: Platform, c: ChannelView) {
    setPlatform(p); setKind(c.kind); setCreated(c); setForm(initial());
    save(undefined);
    saveStep(p, c.kind, c);
    go('attach');
  }
  function select(p: Platform) {
    if (resume) return attach(p,resume);
    setPlatform(p);
    setForm(initial());
    setKind(p === 'desktop' ? 'stdio_local' : p === 'chatgpt' ? 'stdio_openai_tunnel' : 'http_cloudflare');
    if (page === 'missing') setTrail(['platform']);
    if (p === 'other' && page === 'platform') return go('other');
    if (channels.some(c => matches(c, p))) return go('reuse');
    if (p === 'chatgpt') return go('route');
    choose(p, p === 'desktop' ? 'stdio_local' : 'http_cloudflare');
  }
  function back() {
    const previous = trail[trail.length-2];
    if (page === 'attach') { setCreated(undefined); setCfSession(undefined); }
    if (previous === 'platform' || previous === 'route' || previous === 'reuse' || previous === 'other') {
      setForm(initial());
      save(undefined);
      saveStep();
    } else {
      if (page === 'key' || page === 'token') fields.update({secret:'',later:false});
      if (page !== 'check') saveStep(platform,kind,undefined,previous);
    }
    setError(''); setTrail(old => old.slice(0,-1));
  }
  async function submit() {
    if (locked || pending.current || blocked || duplicate(page, fields)) return;
    const problem = issue(page, fields);
    if (problem) { setError(problem); return; }
    if (page === 'tunnel') {
      if (!portCheck.port) return;
      fields.update({port: String(portCheck.port)});
    }
    if (missing && next) {
      pending.current = true;
      try {
        await clients.install(missing, client => {
          fields.update({client});
          go(next);
        });
      } finally { pending.current = false; }
      return;
    }
    if (page === 'cf_auto' && cfFooter && !cfFooter.disabled) {
      cfFooter.onAction();
      return;
    }
    if (next) return go(next);
    if (page !== 'summary') return;
    pending.current = true;
    setSubmitting(true);
    setError('');
    try {
      await begin.current;
      const res = await api.createChannel(payload(kind, fields, platform));
      save(undefined);
      setForm(initial());
      setCreated(res.channel);
      saveStep(platform, kind, res.channel);
      setTrail(['attach']);
      onCreated(res.channel);
    } catch (err) {
      setError(err instanceof ApiError ? err.code === 'PORT_CONFLICT' ? label('portBusy') : err.message : t('建立通道失敗，請檢查欄位內容'));
    } finally { setSubmitting(false); pending.current = false; }
  }
  const verified = useCallback((id:string) => {
    setDone(true);
    setCfSession(undefined);
    void check<{initial:boolean;local:boolean;ego_status?:string}>({action:'finish', id}).then(r=>{
      if(r.initial && r.ego_status==='missing')setOffer({id,local:r.local});
    }).catch(() => {});
  }, []);
  const action = missing ? clients.installing ? t('正在安裝…') : clients.found ? label('installNext') :
    clients.found === null ? label('reload') : t('檢查中...') :
    page === 'summary' ? submitting ? label('creating') :
    kind !== 'stdio_local' && form.start && !form.later ? label('createStart') : label('create')
    : page === 'attach' ? label(tunnel && !recheck ? 'pluginReady' : 'tryNow')
    : page === 'activate' ? label('active') : label('next');
  const backButton = trail.length > 1 && !done &&
    <GlassDialogAction onClick={back} disabled={locked}>{label('back')}</GlassDialogAction>;
  return <div className="setup-shell" ref={shell}>
    <aside className="setup-side">
      <img width={38} height={38} src="/union.svg?v=2" alt="Union MCP"/>
      <StepIndicator page={page} done={done} />
      {backButton}
    </aside>
    <div className="setup-page">
    <div className="setup-head">
      <div className="min-w-0">
        <div className="setup-progress">{done?'Union MCP':stepLabel(page)}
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
        const name = field.labels?.[0]?.textContent?.trim();
        if (!name) return;
        e.preventDefault();
        if (e.currentTarget.querySelector('input:invalid') !== field) return;
        field.focus();
        showError({field:field.id, message:label(field.validity.valueMissing ? 'requiredField' : 'invalidField', name)});
      }}>
      <div className="setup-scroll" ref={scroller} onClickCapture={revealDetails}>
        <div className="setup-body" key={page}>
          <Choices {...{page, platform, channels, resume, go, select, choose, draft}} useChannel={attach} />
          <FormSteps {...{page, platform, kind, fields}} reuse={ch => attach(platform, ch)} />
          {page === 'cf_auto' && (
            <CloudflareAuto
              platform={platform}
              channels={channels}
              clients={clients}
              portCheck={portCheck}
              onLockChange={setAutoBusy}
              onFooterChange={setCfFooter}
              onManual={() => go('host')}
              onProvisioned={(ch, session) => {
                save(undefined);
                setForm(initial());
                setCreated(ch);
                setCfSession(session);
                setUsedCfAuto(true);
                saveStep(platform, ch.kind, ch);
                setTrail(['attach']);
                onCreated(ch);
              }}
            />
          )}
          {page === 'attach' && channel && <>
            {diagnosis.pane}
            <ChannelRecovery channel={channel}/>
            {!blocked && (recheck ? <>
              <p>{label('pluginRecheck',title(platform))}</p>
              <details>
                <summary>{label('pluginSteps')}</summary>
                <div className="grid min-w-0 gap-3">
                  <PlatformSetup
                    channel={channel}
                    platform={platform}
                    autoRedirect={channel.kind === 'http_cloudflare'
                      ? <CloudflareRedirectHelper channel={channel} session={cfSession} onSession={setCfSession} onClear={() => setCfSession(undefined)} />
                      : undefined}
                  />
                </div>
              </details>
            </> : <PlatformSetup
              channel={channel}
              platform={platform}
              autoRedirect={channel.kind === 'http_cloudflare'
                ? <CloudflareRedirectHelper channel={channel} session={cfSession} onSession={setCfSession} onClear={() => setCfSession(undefined)} />
                : undefined}
            />)}
            {!blocked && resume && channel.kind === 'http_cloudflare' && (
              <button type="button" className="setup-link min-h-8! text-xs" onClick={() => { setCreated(undefined); setTrail(['platform']); }}>
                {label('restartChoice')}
              </button>
            )}
          </>}
          {page === 'check' && channel && <Verification platform={platform} channel={channel} complete={verified}
            inspect={onRequest && (request => {onOpenChange(false); onRequest(request);})} />}
          {done && usedCfAuto && (
            <p className="muted text-xs leading-relaxed">
              {cfLabel('revokeHint')}{' '}
              <a className="setup-link text-xs" href={CLOUDFLARE_TOKENS_MANAGE_URL} target="_blank" rel="noopener noreferrer">
                {cfLabel('openTokens')} ↗
              </a>
            </p>
          )}
          {offer && done && channel && <BrowserOffer channel={channel} offer={offer}/>}
          {error && <p className="setup-error" role="alert" id="setup-error" ref={alert}>{error.message}</p>}
        </div>
      </div>
      {(next || page === 'summary' || trail.length > 1 || page === 'check' || blocked) &&
        <GlassDialogFooter stack={false} className="shrink-0">
          {backButton && <div className="setup-mobile-back">{backButton}</div>}
          {page === 'check' || page === 'missing' || blocked ?
            <GlassDialogClose variant={done ? 'solid' : 'quiet'}>{done ? t('完成') : page === 'check' ? label('skip') : label('later')}</GlassDialogClose> :
            page === 'cf_auto' && cfFooter ?
              <GlassDialogClose variant="solid" type="submit" disabled={cfFooter.disabled}>{cfFooter.label}</GlassDialogClose> :
            missing && clients.found === null ? <GlassDialogAction onClick={clients.refresh}>{action}</GlassDialogAction> :
            (next || page === 'summary') && <GlassDialogClose variant="solid" type="submit"
              disabled={locked || (!!missing && !clients.found) || (page === 'tunnel' && !portCheck.port) || !!duplicate(page, fields)}>{action}</GlassDialogClose>}
        </GlassDialogFooter>}
    </form>
    </div>
  </div>;
}
