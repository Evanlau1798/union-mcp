import { t } from '@/i18n';
import { channelText as c } from './channelCopy';
import { clientPath, emptyWake, HttpHint, SetupHelp, WakeFields, wakeFields } from './ChannelSetup';
import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { api, ApiError } from '@/api';
import { GlassButton, GlassTabs } from '@/components/liquid-glass';
import { Switch } from '@/components/liquid-glass/controls/Switch';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogAction,
  GlassDialogFooter,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ChannelKind, ChannelView } from '@/types';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (channel: ChannelView) => void;
};

const DEFAULT_CF_EXE = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';

const kindDescriptions = (): Record<ChannelKind, string> => ({
  http_cloudflare: t('以 Cloudflare Tunnel 與 Access 提供遠端存取。'),
  stdio_openai_tunnel: t('透過 OpenAI Tunnel 連接 ChatGPT。'),
  stdio_local: t('產生 Claude Desktop、Cursor 等客戶端的設定檔。'),
});

function Field({ label, hint, field, ...props }: ComponentProps<typeof GlassInput> & {
  label: string; hint?: string; field?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={props.id} className="text-xs font-medium">
        {label}{props.required && <span aria-hidden="true" className="ml-1 text-red-600 dark:text-red-400">*</span>}
      </label>
      <GlassInput material="tinted" optics={{ shadow: 0 }} clearLabel={t('清除')} className="w-full"
        aria-describedby={field ? 'hint-' + field : hint ? props.id + '-hint' : undefined} {...props} />
      {hint && <span id={props.id + '-hint'} className="muted text-xs">{hint}</span>}
      {field && <HttpHint field={field} port={field === 'port' ? String(props.value) : undefined} />}
    </div>
  );
}

export function AddChannelDialog({ open, onOpenChange, onCreated }: Props) {
  const [kind, setKind] = useState<ChannelKind>('http_cloudflare');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [autostart, setAutostart] = useState(true);
  const [startNow, setStartNow] = useState(true);
  const [step, setStep] = useState(0);
  const [external, setExternal] = useState(false);
  const [wake, setWake] = useState(emptyWake);
  const [ego, setEgo] = useState('');
  const [detected, setDetected] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const http = kind === 'http_cloudflare';
  const next = http && step < 2;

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

  const [tunnelId, setTunnelId] = useState('');
  const [openaiExe, setOpenaiExe] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');

  const [createdSnippet, setCreatedSnippet] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setKind('http_cloudflare');
    setName('');
    setSlug('');
    setAutostart(true);
    setStartNow(true);
    setStep(0);
    setExternal(false);
    setWake(emptyWake);
    setEgo('');
    setDetected('');
    setPort('28331');
    setPublicUrl('');
    setIssuer('');
    setAudience('');
    setAllowedEmail('');
    setCfExe('');
    setCfToken('');
    setTunnelId('');
    setOpenaiExe('');
    setOpenaiKey('');
    setError(null);
    setCreatedSnippet(null);
    setCreatedName('');
  };

  const [canInstall,setCanInstall]=useState(false);
  const [installing,setInstalling]=useState(false);
  const missing = http && !external && !clientPath(cfExe) ? 'cloudflared'
    : kind === 'stdio_openai_tunnel' && !clientPath(openaiExe) ? 'openai' : null;
  const [installError, setInstallError] = useState('');
  useLayoutEffect(()=>{
    if(!open)return;
    resetForm();
    setCanInstall(false);
    setInstallError('');
    let active=true;
    void api.tunnelClients().then(found=>{
      if(!active)return;
      setDetected(found.ego ?? '');
      setCfExe(current=>clientPath(current) ? current : found.cloudflared || '');
      setOpenaiExe(current=>clientPath(current) ? current : found.openai || '');
      setCanInstall(true);
    }).catch(()=>{});
    return ()=>{active=false;};
  },[open]);

  async function installClient(){
    if(!missing || installing)return;
    setInstalling(true);
    setInstallError('');
    setError(null);
    try {
      const result=await api.installTunnel(missing);
      (missing==='cloudflared'?setCfExe:setOpenaiExe)(current=>clientPath(current) ? current : result.path);
      toast.success(t('已安裝並驗證用戶端'));
    } catch(err){setInstallError(err instanceof ApiError?err.message:t('安裝失敗，請手動指定用戶端路徑'));}
    finally {setInstalling(false);}
  }

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {setCfToken('');setOpenaiKey('');}
    onOpenChange(nextOpen);
  };

  const copySnippet = async () => {
    if (!createdSnippet) return;
    try {
      await navigator.clipboard.writeText(createdSnippet);
      toast.success(t('已複製客戶端 MCP 設定 JSON'));
    } catch {
      toast.error(t('無法存取剪貼簿，請手動選取複製'));
    }
  };

  const submit = async () => {
    setError(null);
    if (submitting || installing) return;
    if (next) {
      setStep(step + 1);
      return;
    }
    const settings = http ? wakeFields(wake, publicUrl, port) : {};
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
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
        };
      } else if (kind === 'http_cloudflare') {
        payload = {
          kind,
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          autostart,
          start_immediately: startNow,
          port: Number(port),
          public_url: publicUrl.trim().replace(/\/+$/, ''),
          issuer: issuer.trim().replace(/\/+$/, ''),
          audience: audience.trim(),
          allowed_email: allowedEmail.trim(),
          ...settings,
          ...(!external ? { cloudflared_executable: clientPath(cfExe) } : {}),
          ...(!external && cfToken.trim() ? { cloudflare_tunnel_token: cfToken.trim() } : {}),
        };
      } else {
        payload = {
          kind,
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          autostart,
          start_immediately: startNow,
          tunnel_id: tunnelId.trim(),
          openai_tunnel_executable: clientPath(openaiExe),
          ...(openaiKey.trim() ? { openai_api_key: openaiKey.trim() } : {}),
        };
      }

      if (clientPath(ego)) payload.providers = {ego_browser_executable: clientPath(ego)};
      const res = await api.createChannel(payload);
      setCfToken('');
      setOpenaiKey('');
      onCreated(res.channel);
      toast.success(t('已建立通道 {0}', res.channel.name));

      if (res.channel.client_snippet) {
        setCreatedName(res.channel.name);
        setCreatedSnippet(JSON.stringify(res.channel.client_snippet, null, 2));
      } else {
        handleClose(false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('建立通道失敗，請檢查欄位內容'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={handleClose}>
      <GlassDialogContent tint={0.86} className="w-[min(36rem,calc(100vw-2rem))]!">
        <GlassDialogTitle>{createdSnippet ? t('已建立本機通道「{0}」', createdName) : t('新增 MCP 通道')}</GlassDialogTitle>

        {createdSnippet ? (
          <div className="mt-2 flex min-h-0 flex-1 flex-col gap-3">
            <GlassDialogDescription>
              {t('請將以下設定加入 Claude Desktop、Cursor 或其他本機 MCP 客戶端的')} <code className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">mcpServers</code> {t('設定檔中即可連線。')}
            </GlassDialogDescription>
            <pre className="max-h-72 overflow-auto rounded-2xl bg-[#F5F5F7] p-3.5 font-mono text-xs leading-relaxed text-[#1D1D1F] dark:bg-[#141416] dark:text-[#F5F5F7]">
              {createdSnippet}
            </pre>
            <GlassDialogFooter className="shrink-0">
              <GlassDialogAction onClick={() => void copySnippet()}>
                <HugeiconsIcon icon={Copy01Icon} className="size-4" />
                {t('複製設定 JSON')}
              </GlassDialogAction>
              <GlassDialogClose variant="solid">{t('完成')}</GlassDialogClose>
            </GlassDialogFooter>
          </div>
        ) : (
          <form
            className="mt-2 flex min-h-0 min-w-0 flex-1 flex-col gap-3"
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="flex shrink-0 flex-col gap-2">
              <GlassTabs
                aria-label={t('通道類型')}
                className="[&_[role=radio]]:min-w-0 [&_[role=radio]]:flex-1 max-sm:[&_[role=radio]]:h-11 max-sm:[&_[role=radio]]:whitespace-normal!"
                size="md"
                value={kind}
                onValueChange={val => {
                  if (installing || submitting) return;
                  setKind(val as ChannelKind);
                  setEgo('');
                  setStep(0);
                  setInstallError('');
                  setCfToken('');
                  setOpenaiKey('');
                  setError(null);
                }}
                options={[
                  { value: 'http_cloudflare', label: t('HTTP 遠端') },
                  { value: 'stdio_openai_tunnel', label: t('OpenAI 通道') },
                  { value: 'stdio_local', label: t('本機 Stdio') },
                ]}
              />
              <p className="px-0.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                {kindDescriptions()[kind]}
              </p>
            </div>

            <div key={kind + step} className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto px-1 py-1">
              {http && <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
                {[c('route'), c('access'), c('tunnel')][step]}
              </h3>}
              {step === 0 && (
                <>
                  <Field id="ch-name" label={t('通道名稱')} required maxLength={80} pattern=".*\S.*"
                    placeholder={t('例如：個人雲端工作區')} value={name} onValueChange={setName} />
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
                    onChange={value => { setExternal(value); setCfToken(''); setError(null); setInstallError(''); }} />
                  <p className="muted text-xs leading-relaxed">{external ? c('externalHelp') : c('managed')}</p>
                  <Field id="ch-public-url" label={t('對外網址')} field="public_url" required type="url"
                    pattern="https://[^\/?#@]+/?" placeholder="https://mcp.example.com" value={publicUrl} onValueChange={setPublicUrl} />
                  <Field id="ch-port" label={t('本機連接埠')} field="port" required type="number"
                    min={1024} max={65535} placeholder="28331" value={port} onValueChange={setPort} />
                </>
              )}
              {http && step === 1 && (
                <>
                  <Field id="ch-email" label={t('允許登入信箱')} field="allowed_email" required type="email"
                    autoComplete="off" placeholder="you@example.com" value={allowedEmail} onValueChange={setAllowedEmail} />
                  <Field id="ch-issuer" label="Cloudflare Access Issuer" field="issuer" required type="url"
                    pattern="https://[a-z0-9\-]+\.cloudflareaccess\.com/?" placeholder="https://your-team.cloudflareaccess.com"
                    value={issuer} onValueChange={setIssuer} />
                  <Field id="ch-aud" label={t('Access Audience（AUD 標籤）')} field="audience" required maxLength={256}
                    pattern=".*\S.*" value={audience} onValueChange={setAudience} />
                </>
              )}
              {http && step === 2 && (
                <>
                  {!external && <>
                    <Field id="ch-cf-exe" label={t('cloudflared.exe 路徑')} required pattern={'[\\s"]*[^\\s"].*'}
                      placeholder={DEFAULT_CF_EXE} value={cfExe} disabled={installing}
                      onValueChange={path => { setCfExe(path); setError(null); setInstallError(''); }} />
                    <Field id="ch-cf-token" label="Cloudflare Tunnel Token" hint={t('選填，以 Windows DPAPI 加密儲存')}
                      type="password" autoComplete="new-password" placeholder={t('可留空，日後再至通道頁更新')}
                      value={cfToken} onValueChange={setCfToken} />
                  </>}
                </>
              )}
              {kind === 'stdio_openai_tunnel' && (
                <>
                  <Field id="ch-tunnel-id" label="Tunnel ID" hint={t('OpenAI 控制平面提供的識別碼')}
                    required placeholder="tunnel_..." value={tunnelId} onValueChange={setTunnelId} />
                  <Field id="ch-openai-exe" label={t('openai-tunnel-client.exe 絕對路徑')} required disabled={installing}
                    placeholder={t('例如：C:\\Tools\\openai-tunnel-client.exe')} value={openaiExe}
                    onValueChange={path => { setOpenaiExe(path); setError(null); setInstallError(''); }} />
                  <Field id="ch-openai-key" label="Control Plane API Key" hint={t('選填，以 Windows DPAPI 加密儲存')}
                    type="password" autoComplete="new-password" placeholder={t('可留空，日後再至通道頁更新')}
                    value={openaiKey} onValueChange={setOpenaiKey} />
                </>
              )}
              {!next && kind !== 'stdio_local' && <>
                {(!http || !external) && <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  {!missing ? c('supplied') : canInstall && <>
                    <span>{c('detect')}</span>
                    <GlassButton type="button" disabled={installing || submitting} onClick={installClient}>
                      {installing ? t('驗證中…') : t('下載並安裝')}
                    </GlassButton>
                    {installError && <span role="alert">{installError}</span>}
                  </>}
                </div>}
                {http && <WakeFields value={wake} onChange={value => { setWake(value); setError(null); }} />}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
                  <Switch size="sm" label={t('開機自動啟動')} color="#007AFF" checked={autostart} onChange={setAutostart} />
                  <Switch size="sm" label={t('建立後立即啟動')} color="#34C759" checked={startNow} onChange={setStartNow} />
                </div>
              </>}
              {!next && <details className="space-y-2 rounded-xl border border-current/15 p-3">
                <summary className="cursor-pointer font-medium">{c('browser')}</summary>
                <Field id="ch-ego" label={t('Ego Browser 執行檔')} hint={c('browserHint')}
                  value={ego} onValueChange={setEgo} placeholder="ego-browser.exe" />
                {detected && !ego && <GlassButton type="button" size="sm" onClick={() => setEgo(detected)}>{c('found')}</GlassButton>}
              </details>}
              <SetupHelp kind={kind} external={external} muse={!!wake.origin.trim()} />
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
                : <GlassDialogClose>{t('取消')}</GlassDialogClose>}
              <GlassDialogClose type="submit" variant="solid" disabled={submitting || installing}>
                {next ? c('next') : submitting ? t('建立中...') : t('建立通道')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );
}
