import { t } from '@/i18n';
import { workEnabled } from '@/features';
import { channelText as c } from './channelCopy';
import { clientPath, EgoProvider, TunnelClient, useClients } from './ChannelClients';
import { normalizeIssuer, FieldLink, emptyWake, HttpHint, SetupHelp, WakeFields, wakeFields } from './ChannelSetup';
import { ArchiveDownload, HistoryAccess } from './ChatGPTSetup';
import { ChannelChoices, ConnectionNext } from './ConnectionGuide';
import { channelProblem } from './ChannelRecovery';
import { toast } from './liquid-glass/glass-toast';
import { connectText as say } from './connectionCopy';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { api, ApiError } from '@/api';

import { Switch } from '@/components/liquid-glass/controls/Switch';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogAction,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import type { ChannelKind, ChannelView } from '@/types';

type Props = {
  open: boolean;
  initialKind?: ChannelKind;
  forBot?: 'muse' | 'other';
  finalFocus?: ComponentProps<typeof GlassDialogContent>['finalFocus'];
  channels: ChannelView[];
  onOpenChange: (open: boolean) => void;
  onCreated: (channel: ChannelView) => void;
};

function suggestion(kind: ChannelKind, channels: ChannelView[]) {
  const base = kind === 'stdio_local' ? 'Local' : kind === 'http_cloudflare' ? 'Cloudflare' : 'OpenAI Tunnel';
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : base + ' ' + i;
    const slug = name.toLowerCase().replaceAll(' ', '-');
    if (!channels.some(ch => ch.name === name || ch.channel_id === slug)) return name;
  }
}

function publicOrigin(value: string) {
  const raw = value.trim();
  if (!/^https:\/\/[^/?#@\\\s]+(?:\/mcp)?\/?$/i.test(raw)) return;
  try { return new URL(raw).origin; } catch { return; }
}

function ports(channels: ChannelView[]) {
  return new Set(channels.flatMap(ch => [ch.config.port, ch.config.wake_port, ch.config.cloudflared_metrics_port]));
}

function Field({ label, hint, field, link, ...props }: ComponentProps<typeof GlassInput> & {
  label: string; hint?: string; field?: string; link?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <label htmlFor={props.id} className="text-xs font-medium">
          {label}{props.required && <span aria-hidden="true" className="ml-1 text-red-600 dark:text-red-400">*</span>}
        </label>
        <FieldLink field={link ?? field} />
      </div>
      <GlassInput material="tinted" optics={{ shadow: 0 }} clearLabel={t('清除')} className="w-full"
        aria-describedby={field ? 'hint-' + field : hint ? props.id + '-hint' : undefined} {...props} />
      {hint && <span id={props.id + '-hint'} className="muted text-xs">{hint}</span>}
      {field && <HttpHint field={field} port={field === 'port' ? String(props.value) : undefined} />}
    </div>
  );
}

export function AddChannelDialog({ open, initialKind, forBot, finalFocus, channels, onOpenChange, onCreated }: Props) {
  const [kind, setKind] = useState<ChannelKind | undefined>(initialKind);
  const suggested = kind && suggestion(kind, channels);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [autostart, setAutostart] = useState(true);
  const [startNow, setStartNow] = useState(true);
  const [step, setStep] = useState(0);
  const [external, setExternal] = useState(false);
  const [wake, setWake] = useState(emptyWake);
  const [ego, setEgo] = useState('');
  const clients = useClients(open && !!kind);
  const { installing, found } = clients;
  const heading = useRef<HTMLHeadingElement>(null);
  const http = kind === 'http_cloudflare';
  const next = http && step < 2;
  const showWake = workEnabled && http && forBot !== 'other';

  useLayoutEffect(() => {
    if (open && http) heading.current?.focus();
  }, [step]);

  const [port, setPort] = useState('28331');
  const [publicUrl, setPublicUrl] = useState('');
  const [issuer, setIssuer] = useState('');
  const [audience, setAudience] = useState('');
  const [allowedEmail, setAllowedEmail] = useState('');
  const [cfExe, setCfExe] = useState('');
  const [cfToken, setCfToken] = useState('');

  const [history, setHistory] = useState(false);
  const [tunnelId, setTunnelId] = useState('');
  const [openaiExe, setOpenaiExe] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');

  const [created, setCreated] = useState<ChannelView>();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const drafts = useRef<Partial<Record<ChannelKind, {
    name: string; slug: string; autostart: boolean; startNow: boolean; ego: string;
  }>>>({});
  // Keep non-secret drafts until the dialog closes. A key never follows a change of route.
  const choose = (type?: ChannelKind) => {
    if (kind) drafts.current[kind] = { name, slug, autostart, startNow, ego };
    const draft = type && drafts.current[type];
    setName(draft?.name ?? '');
    setSlug(draft?.slug ?? '');
    setAutostart(draft?.autostart ?? true);
    setStartNow(draft?.startNow ?? true);
    setEgo(draft?.ego ?? '');
    setCfToken('');
    setOpenaiKey('');
    setError(null);
    setKind(type);
  };
  const resetForm = (type?: ChannelKind) => {
    drafts.current = {};
    setKind(type);
    setName('');
    setSlug('');
    setAutostart(true);
    setStartNow(true);
    setStep(0);
    setExternal(false);
    setWake(emptyWake);
    setEgo('');
    const used = ports(channels);
    let available = 28331;
    while (used.has(available) || used.has(available + 1)) available += 2;
    setPort(String(available));
    setPublicUrl('');
    setIssuer('');
    setAudience('');
    setAllowedEmail('');
    setCfExe('');
    setCfToken('');
    setHistory(false);
    setTunnelId('');
    setOpenaiExe('');
    setOpenaiKey('');
    setError(null);
    setCreated(undefined);
  };

  const needsSecret = http ? !external && !cfToken.trim() : kind === 'stdio_openai_tunnel' && !openaiKey.trim();
  const cloudflared = clientPath(cfExe) || found?.cloudflared;
  const openai = clientPath(openaiExe) || found?.openai;
  const existingTunnel = kind === 'stdio_openai_tunnel' && !!tunnelId.trim() && channels.find(channel =>
    channel.managed && channel.kind === kind && channel.config.tunnel_id === tunnelId.trim());
  const missing = http ? !external && !cloudflared : kind === 'stdio_openai_tunnel' && !openai;

  useLayoutEffect(() => {
    if (open) resetForm(initialKind);
  }, [open]);

  const handleClose = (nextOpen: boolean) => {
    if (submitting || installing) return;
    if (!nextOpen) {setCfToken('');setOpenaiKey('');}
    onOpenChange(nextOpen);
  };

  const submit = async () => {
    setError(null);
    if (submitting || installing || !kind || existingTunnel) return;
    if (http && step === 0) {
      if (missing) { setError(c('choose')); return; }
      const origin = publicOrigin(publicUrl);
      if (!origin) { setError(say('blocked')); return; }
      const used = ports(channels);
      if (used.has(Number(port)) || (!external && used.has(Number(port) + 1))) {
        setError(say('conflict'));
        return;
      }
      setPublicUrl(origin);
    }
    if (http && step === 1) setIssuer(normalizeIssuer(issuer));
    if (next) {
      setStep(step + 1);
      return;
    }
    if (missing) return;
    const settings = showWake ? wakeFields(wake, publicUrl, port) : {};
    if (!settings) {
      setError(c('invalidWake'));
      return;
    }
    setSubmitting(true);
    try {
      let payload: Record<string, unknown>;
      if (kind === 'stdio_local') {
        payload = {
          kind,
          name: name.trim() || suggested,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
        };
      } else if (kind === 'http_cloudflare') {
        payload = {
          kind,
          name: name.trim() || suggested,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          autostart,
          start_immediately: startNow && !needsSecret,
          port: Number(port),
          public_url: publicUrl.trim().replace(/\/+$/, ''),
          issuer: issuer.trim().replace(/\/+$/, ''),
          audience: audience.trim(),
          allowed_email: allowedEmail.trim(),
          ...settings,
          ...(!external ? { cloudflared_executable: cloudflared } : {}),
          ...(!external && cfToken.trim() ? { cloudflare_tunnel_token: cfToken.trim() } : {}),
        };
      } else {
        payload = {
          kind,
          name: name.trim() || suggested,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          autostart,
          start_immediately: startNow && !needsSecret,
          tunnel_id: tunnelId.trim(),
          openai_tunnel_executable: openai,
          ...(openaiKey.trim() ? { openai_api_key: openaiKey.trim() } : {}),
        };
      }

      if (clientPath(ego) || kind === 'stdio_openai_tunnel') payload.providers = {
        ...(clientPath(ego) && { ego_browser_executable: clientPath(ego) }),
        ...(kind === 'stdio_openai_tunnel' && { antigravity_enabled: history ? '1' : '0' }),
      };
      const res = await api.createChannel(payload);
      setCfToken('');
      setOpenaiKey('');
      onCreated(res.channel);
      if (forBot && payload.start_immediately && !channelProblem(res.channel)) {
        onOpenChange(false);
        toast.success(t('已建立通道 {0}', res.channel.name));
      } else {
        setCreated(res.channel);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('建立通道失敗，請檢查欄位內容'));
    } finally {
      setSubmitting(false);
    }
  };

  const saved = created && (channels.find(item => item.channel_id === created.channel_id && item.created_at === created.created_at) ?? created);
  const canPair = !!saved && saved.service_statuses.some(s => s.running && !s.ambiguous) && !channelProblem(saved);
  return (
    <GlassDialog open={open} onOpenChange={handleClose}>
      <GlassDialogContent finalFocus={finalFocus} tint={0.94} className="w-[min(36rem,calc(100vw-2rem))]!">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <GlassDialogTitle className="wrap-anywhere">
            {created ? t('已建立通道 {0}', created.name) : !kind ? say('start') : http ? 'Cloudflare' : kind === 'stdio_local' ? say('desktop') : 'OpenAI Tunnel'}
          </GlassDialogTitle>
          {!created && kind && (!forBot || step !== 0) && <GlassDialogClose className="h-10! shrink-0 px-4! text-sm!" disabled={installing || submitting}>{t('關閉')}</GlassDialogClose>}
        </div>
        {saved ? <>
          <ConnectionNext channel={saved} forBot={forBot ? canPair ? 'ready' : 'waiting' : undefined} />
          <GlassDialogFooter className="shrink-0"><GlassDialogClose variant="solid">{forBot ? canPair ? say('resumeBot') : t('關閉') : t('完成')}</GlassDialogClose></GlassDialogFooter>
        </> : !kind ? <>
          <div className="min-h-0 overflow-y-auto px-1"><ChannelChoices start={choose} /></div>
          <GlassDialogFooter className="shrink-0"><GlassDialogClose>{t('取消')}</GlassDialogClose></GlassDialogFooter>
        </> : (
          <form
            className="mt-2 flex min-h-0 min-w-0 flex-1 flex-col gap-3"
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <div key={kind + step} className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto px-1 py-1">
              {kind === 'stdio_openai_tunnel' && <p className="text-sm leading-relaxed">{say('tunnelHelp')}</p>}
              {http && step === 0 && <p className="text-sm leading-relaxed">{say('requirements')}</p>}
              {step === 0 && kind !== 'stdio_local' && <SetupHelp kind={kind} external={external} muse={forBot === 'muse' || !!wake.origin.trim()} clients={clients} />}
              {kind === 'stdio_local' && <>
                <p className="muted text-sm">{say('tip')}</p>
                <details><summary className="cursor-pointer py-1.5 text-sm">{say('help')}</summary>
                  <SetupHelp kind={kind} external={false} muse={false} clients={clients} />
                </details>
              </>}
              {http && <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
                {[c('route'), c('access'), c(showWake ? 'tunnel' : 'startup')][step]}
              </h3>}
              {step === 0 && (
                <>
                  <Field id="ch-name" label={t('通道名稱')} hint={say('name')} maxLength={80} pattern=".*\S.*"
                    placeholder={suggested} value={name} onValueChange={setName} />
                  <details>
                    <summary>{t('通道識別碼')} · {t('留空則自動產生')}</summary>
                    <Field id="ch-slug" label={t('通道識別碼')} hint={t('小寫英數與 -，可留空')}
                      pattern="^[a-z0-9][a-z0-9\-]{0,47}$" value={slug} onValueChange={setSlug} />
                  </details>
                </>
              )}
              {http && step === 0 && (
                <>
                  <Switch size="sm" label={c('external')} checked={external} disabled={installing || submitting}
                    onChange={value => { setExternal(value); setCfToken(''); setError(null); }} />
                  <p className="muted text-xs leading-relaxed">{external ? c('externalHelp') : c('managed')}</p>
                  {!external && <TunnelClient client="cloudflared" clients={clients} disabled={submitting} value={cfExe}
                    onChange={path => { setCfExe(path); setError(null); }} />}
                  <Field id="ch-public-url" label={t('對外網址')} field="public_url" required type="url"
                    placeholder="https://mcp.example.com" value={publicUrl} onValueChange={setPublicUrl} />
                  <Field id="ch-port" label={t('本機連接埠')} field="port" required type="number"
                    min={1024} max={65535} placeholder="28331" value={port} onValueChange={setPort} />
                </>
              )}
              {http && step === 1 && (
                <>
                  <Field id="ch-email" label={t('允許登入信箱')} field="allowed_email" required type="email"
                    autoComplete="off" placeholder="you@example.com" value={allowedEmail} onValueChange={setAllowedEmail} />
                  <Field id="ch-issuer" label="Cloudflare Access Issuer" field="issuer" required type="text" inputMode="url"
                    pattern="(https://)?[a-z0-9\-]+\.cloudflareaccess\.com/?" placeholder="https://your-team.cloudflareaccess.com"
                    value={issuer} onValueChange={v => setIssuer(v.trim().toLowerCase())} />
                  <Field id="ch-aud" label={t('Access Audience（AUD 標籤）')} field="audience" required maxLength={256}
                    pattern=".*\S.*" value={audience} onValueChange={setAudience} />
                </>
              )}
              {http && step === 2 && <dl className="grid gap-1 rounded-xl bg-(--wash) p-3 text-sm wrap-anywhere sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-2 max-sm:[&_dd:not(:last-child)]:mb-2">
                <dt className="muted">{t('對外網址')}</dt><dd className="select-text">{publicUrl}</dd>
                <dt className="muted">{t('允許登入信箱')}</dt><dd className="select-text">{allowedEmail}</dd>
                <dt className="muted">Cloudflare Access Issuer</dt><dd className="select-text">{issuer}</dd>
                <dt className="muted">{t('本機連接埠')}</dt><dd>{port}</dd>
              </dl>}
              {http && step === 2 && !external && (
                <>
                  <Field id="ch-cf-token" link="cloudflare_tunnel_token" label="Cloudflare Tunnel Token" hint={say('tokenHint')}
                    type="password" autoComplete="new-password" placeholder={t('可留空，日後再至通道頁更新')}
                    value={cfToken} onValueChange={setCfToken} />
                </>
              )}
              {kind === 'stdio_openai_tunnel' && (
                <>
                  <Field id="ch-tunnel-id" link="tunnel_id" label="Tunnel ID" hint={say('idHint')}
                    required placeholder="tunnel_..." value={tunnelId} onValueChange={setTunnelId} />
                  <ArchiveDownload id={tunnelId.trim()} prepare />
                  {existingTunnel && <p role="alert" className="text-sm wrap-anywhere">
                    <bdi>{existingTunnel.name}</bdi> · {say('inUse')}
                  </p>}
                  <TunnelClient client="openai" clients={clients} disabled={submitting} value={openaiExe}
                    onChange={path => { setOpenaiExe(path); setError(null); }} />
                  <Field id="ch-openai-key" link="openai_api_key" label={say('runtimeKey')} hint={say('keyHint')}
                    type="password" autoComplete="new-password" placeholder={t('可留空，日後再至通道頁更新')}
                    value={openaiKey} onValueChange={setOpenaiKey} />
                  <HistoryAccess disabled={submitting} checked={history} onChange={setHistory} />
                </>
              )}
              {!next && kind !== 'stdio_local' && <>
                {showWake && wake.origin.trim() && <SetupHelp kind={kind} external={external} muse clients={clients} />}
                {showWake && <WakeFields value={wake} onChange={value => { setWake(value); setError(null); }} />}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
                  <Switch size="sm" label={t('開機自動啟動')} color="#007AFF" checked={autostart} onChange={setAutostart} />
                  <Switch size="sm" label={t('建立後立即啟動')} color="#34C759" disabled={!!needsSecret || submitting} checked={startNow && !needsSecret} onChange={setStartNow} />
                </div>
              </>}
              {!next && <EgoProvider clients={clients} value={ego} onChange={setEgo} disabled={submitting} />}
              {error ? (
                <div
                  role="alert"
                  ref={node => node?.scrollIntoView({ block: 'nearest' })}
                  className="flex items-start gap-2 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 text-xs leading-relaxed text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"
                >
                  <span className="mt-1 size-2 shrink-0 rounded-full bg-[#FF3B30] dark:bg-[#FF453A]" />
                  <span>{error}</span>
                </div>
              ) : null}
            </div>

            <GlassDialogFooter className="shrink-0">
              {step > 0
                ? <GlassDialogAction disabled={installing || submitting} onClick={() => { setStep(step - 1); setError(null); }}>{c('back')}</GlassDialogAction>
                : forBot ? <GlassDialogClose>{t('取消')}</GlassDialogClose>
                : <GlassDialogAction disabled={installing || submitting} onClick={() => choose()}>{say('other')}</GlassDialogAction>}
              <GlassDialogClose type="submit" variant="solid" disabled={submitting || installing || !!existingTunnel || (step !== 1 && missing)}>
                {next ? c('next') : submitting ? t('建立中...') : t('建立通道')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );
}
