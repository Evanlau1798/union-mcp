import { t } from '@/i18n';
import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { useLayoutEffect, useState } from 'react';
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

const fieldStyle = { material: 'tinted', optics: { shadow: 0 } } as const;

const kindDescriptions = (): Record<ChannelKind, string> => ({
  http_cloudflare: t('以 Cloudflare Tunnel 與 Access 提供遠端存取。'),
  stdio_openai_tunnel: t('透過 OpenAI Tunnel 連接 ChatGPT。'),
  stdio_local: t('產生 Claude Desktop、Cursor 等客戶端的設定檔。'),
});

function FieldLabel({ htmlFor, label, hint, required }: { htmlFor: string; label: string; hint?: string; required?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-1 px-0.5">
      <label htmlFor={htmlFor} className="text-xs font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
        {label}
        {required ? <span className="ml-0.5 text-[#FF3B30] dark:text-[#FF453A]">*</span> : null}
      </label>
      {hint ? <span className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">{hint}</span> : null}
    </div>
  );
}

export function AddChannelDialog({ open, onOpenChange, onCreated }: Props) {
  const [kind, setKind] = useState<ChannelKind>('http_cloudflare');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [autostart, setAutostart] = useState(true);
  const [startNow, setStartNow] = useState(false);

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
  const [password, setPassword] = useState('');

  const [createdSnippet, setCreatedSnippet] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setKind('http_cloudflare');
    setName('');
    setSlug('');
    setAutostart(true);
    setStartNow(false);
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
    setPassword('');
    setError(null);
    setCreatedSnippet(null);
    setCreatedName('');
  };

  const [canInstall,setCanInstall]=useState(false);
  const [installing,setInstalling]=useState(false);
  const missing = kind==='http_cloudflare' && !cfExe ? 'cloudflared' : kind==='stdio_openai_tunnel' && !openaiExe ? 'openai' : null;
  useLayoutEffect(()=>{
    if(!open)return;
    resetForm();
    setCanInstall(false);
    let active=true;
    void api.tunnelClients().then(found=>{
      if(!active)return;
      setCfExe(current=>current||found.cloudflared||'');
      setOpenaiExe(current=>current||found.openai||'');
      setCanInstall(true);
    }).catch(()=>{});
    return ()=>{active=false;};
  },[open]);

  async function installClient(){
    if(!missing || installing)return;
    setInstalling(true);
    setError(null);
    try {
      const result=await api.installTunnel(missing,password);
      (missing==='cloudflared'?setCfExe:setOpenaiExe)(current=>current||result.path);
      toast.success(t('已安裝並驗證用戶端'));
    } catch(err){setError(err instanceof ApiError?err.message:t('安裝失敗，請手動指定用戶端路徑'));}
    finally {setInstalling(false);setPassword('');}
  }

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) {setCfToken('');setOpenaiKey('');setPassword('');}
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
          ...(cfExe.trim() ? { cloudflared_executable: cfExe.trim() } : {}),
          ...(cfToken.trim() ? { cloudflare_tunnel_token: cfToken.trim() } : {}),
        };
      } else {
        payload = {
          kind,
          name: name.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          autostart,
          start_immediately: startNow,
          tunnel_id: tunnelId.trim(),
          openai_tunnel_executable: openaiExe.trim(),
          ...(openaiKey.trim() ? { openai_api_key: openaiKey.trim() } : {}),
        };
      }

      const res = await api.createChannel(payload, password);
      setCfToken('');
      setOpenaiKey('');
      setPassword('');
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
      setPassword('');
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
            className="mt-2 flex min-h-0 flex-1 flex-col gap-3.5"
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="flex shrink-0 flex-col gap-2">
              <GlassTabs
                aria-label={t('通道類型')}
                className="[&_[role=radio]]:flex-1"
                size="md"
                value={kind}
                onValueChange={val => {
                  setKind(val as ChannelKind);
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

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto px-1 py-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <FieldLabel htmlFor="ch-name" label={t('通道名稱')} required />
                  <GlassInput {...fieldStyle}
                    id="ch-name"
                    size="md"
                    required
                    clearLabel={t('清除')}
                    placeholder={t('例如：個人雲端工作區')}
                    value={name}
                    onValueChange={setName}
                    className="w-full"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <FieldLabel htmlFor="ch-slug" label={t('通道識別碼')} hint={t('小寫英數與 -，可留空')} />
                  <GlassInput {...fieldStyle}
                    id="ch-slug"
                    size="md"
                    clearLabel={t('清除')}
                    pattern="^[a-z0-9][a-z0-9-]{0,47}$"
                    placeholder={t('留空則自動產生')}
                    value={slug}
                    onValueChange={setSlug}
                    className="w-full"
                  />
                </div>
              </div>

              {kind === 'http_cloudflare' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <FieldLabel htmlFor="ch-port" label={t('本機連接埠')} hint="1024–65535" required />
                      <GlassInput {...fieldStyle}
                        id="ch-port"
                        size="md"
                        required
                        type="number"
                        min={1024}
                        max={65535}
                        clearLabel={t('清除')}
                        placeholder="28331"
                        value={port}
                        onValueChange={setPort}
                        className="w-full"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <FieldLabel htmlFor="ch-email" label={t('允許登入信箱')} hint={t('Cloudflare Access 帳號')} required />
                      <GlassInput {...fieldStyle}
                        id="ch-email"
                        size="md"
                        required
                        type="email"
                        autoComplete="off"
                        clearLabel={t('清除')}
                        placeholder="you@example.com"
                        value={allowedEmail}
                        onValueChange={setAllowedEmail}
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-public-url" label={t('對外網址')} hint={t('HTTPS 來源，勿加尾斜線')} required />
                    <GlassInput {...fieldStyle}
                      id="ch-public-url"
                      size="md"
                      required
                      type="url"
                      clearLabel={t('清除')}
                      placeholder="https://mcp.example.com"
                      value={publicUrl}
                      onValueChange={setPublicUrl}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-issuer" label="Cloudflare Access Issuer" hint={t('團隊驗證網域')} required />
                    <GlassInput {...fieldStyle}
                      id="ch-issuer"
                      size="md"
                      required
                      type="url"
                      clearLabel={t('清除')}
                      placeholder="https://your-team.cloudflareaccess.com"
                      value={issuer}
                      onValueChange={setIssuer}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-aud" label={t('Access Audience（AUD 標籤）')} hint={t('於 Zero Trust 應用程式取得')} required />
                    <GlassInput {...fieldStyle}
                      id="ch-aud"
                      size="md"
                      required
                      clearLabel={t('清除')}
                      placeholder={t('貼上 64 字元 AUD 雜湊標籤')}
                      value={audience}
                      onValueChange={setAudience}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-cf-exe" label={t('cloudflared.exe 路徑')} hint={t('選填，可手動指定路徑')} />
                    <GlassInput {...fieldStyle}
                      id="ch-cf-exe"
                      size="md"
                      clearLabel={t('清除')}
                      placeholder={DEFAULT_CF_EXE}
                      value={cfExe}
                      onValueChange={setCfExe}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-cf-token" label="Cloudflare Tunnel Token" hint={t('選填，以 Windows DPAPI 加密儲存')} />
                    <GlassInput {...fieldStyle}
                      id="ch-cf-token"
                      size="md"
                      type="password"
                      autoComplete="new-password"
                      clearLabel={t('清除')}
                      placeholder={t('可留空，日後再至通道頁更新')}
                      value={cfToken}
                      onValueChange={setCfToken}
                      className="w-full"
                    />
                  </div>
                </>
              ) : null}

              {kind === 'stdio_openai_tunnel' ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-tunnel-id" label="Tunnel ID" hint={t('OpenAI 控制平面提供的識別碼')} required />
                    <GlassInput {...fieldStyle}
                      id="ch-tunnel-id"
                      size="md"
                      required
                      clearLabel={t('清除')}
                      placeholder="tunnel_..."
                      value={tunnelId}
                      onValueChange={setTunnelId}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-openai-exe" label={t('openai-tunnel-client.exe 絕對路徑')} required />
                    <GlassInput {...fieldStyle}
                      id="ch-openai-exe"
                      size="md"
                      required
                      clearLabel={t('清除')}
                      placeholder={t('例如：C:\\Tools\\openai-tunnel-client.exe')}
                      value={openaiExe}
                      onValueChange={setOpenaiExe}
                      className="w-full"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <FieldLabel htmlFor="ch-openai-key" label="Control Plane API Key" hint={t('選填，以 Windows DPAPI 加密儲存')} />
                    <GlassInput {...fieldStyle}
                      id="ch-openai-key"
                      size="md"
                      type="password"
                      autoComplete="new-password"
                      clearLabel={t('清除')}
                      placeholder={t('可留空，日後再至通道頁更新')}
                      value={openaiKey}
                      onValueChange={setOpenaiKey}
                      className="w-full"
                    />
                  </div>
                </>
              ) : null}

              {kind !== 'stdio_local' ? (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 dark:bg-[#2C2C2E]">
                  <Switch size="sm" label={t('開機自動啟動')} color="#007AFF" checked={autostart} onChange={setAutostart} />
                  <Switch size="sm" label={t('建立後立即啟動')} color="#34C759" checked={startNow} onChange={setStartNow} />
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <FieldLabel htmlFor="ch-password" label={t('控制台密碼')} hint={t('再次輸入以確認建立通道')} required />
                <GlassInput {...fieldStyle}
                  id="ch-password"
                  size="md"
                  required
                  type="password"
                  autoComplete="current-password"
                  clearLabel={t('清除')}
                  value={password}
                  onValueChange={setPassword}
                  className="w-full"
                />
              </div>

              {canInstall && missing && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{t('找不到')} {missing==='cloudflared'?'cloudflared':'OpenAI Tunnel'}{t('。輸入密碼後從官方 GitHub 安裝？')}</span>
                <GlassButton type="button" disabled={!password || installing || submitting} onClick={installClient}>{installing?t('驗證中…'):t('下載並安裝')}</GlassButton>
              </div>}
              {error ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 text-xs leading-relaxed text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"
                >
                  <span className="mt-1 size-2 shrink-0 rounded-full bg-[#FF3B30] dark:bg-[#FF453A]" />
                  <span>{error}</span>
                </div>
              ) : null}
            </div>

            <GlassDialogFooter className="shrink-0">
              <GlassDialogClose>{t('取消')}</GlassDialogClose>
              <GlassDialogClose type="submit" variant="solid" disabled={submitting || installing}>
                {submitting ? t('建立中...') : t('建立通道')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );
}
