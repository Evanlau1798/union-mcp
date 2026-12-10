import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { api, ApiError } from '@/api';
import { GlassButton, GlassTabs } from '@/components/liquid-glass';
import { Switch } from '@/components/liquid-glass/controls/Switch';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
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

export function AddChannelDialog({ open, onOpenChange, onCreated }: Props) {
  const [kind, setKind] = useState<ChannelKind>('http_cloudflare');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [autostart, setAutostart] = useState(true);
  const [startNow, setStartNow] = useState(false);

  // HTTP + Cloudflare
  const [port, setPort] = useState('28331');
  const [publicUrl, setPublicUrl] = useState('');
  const [issuer, setIssuer] = useState('');
  const [audience, setAudience] = useState('');
  const [allowedEmail, setAllowedEmail] = useState('');
  const [cfExe, setCfExe] = useState('C:\\Program Files (x86)\\cloudflared\\cloudflared.exe');
  const [cfToken, setCfToken] = useState('');

  // OpenAI Tunnel
  const [tunnelId, setTunnelId] = useState('');
  const [openaiExe, setOpenaiExe] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');

  const [createdSnippet, setCreatedSnippet] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setName('');
    setSlug('');
    setCfToken('');
    setOpenaiKey('');
    setError(null);
    setCreatedSnippet(null);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) resetForm();
    onOpenChange(nextOpen);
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
          public_url: publicUrl.trim(),
          issuer: issuer.trim(),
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

      const res = await api.createChannel(payload);
      setCfToken('');
      setOpenaiKey('');
      onCreated(res.channel);
      toast.success(`已建立通道 ${res.channel.name}`);

      if (res.channel.client_snippet) {
        setCreatedSnippet(JSON.stringify(res.channel.client_snippet, null, 2));
      } else {
        handleClose(false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '建立失敗');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={handleClose}>
      <GlassDialogContent className="max-h-[85dvh] w-[min(34rem,calc(100%-2rem))]">
        <GlassDialogTitle>新增通道</GlassDialogTitle>

        {createdSnippet ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
            <pre className="max-h-72 overflow-auto rounded-2xl border border-white/10 bg-black/45 p-3.5 font-mono text-xs text-sky-100">
              {createdSnippet}
            </pre>
            <GlassDialogFooter>
              <GlassButton
                size="md"
                icon={<HugeiconsIcon icon={Copy01Icon} />}
                iconPosition="start"
                onClick={async () => {
                  await navigator.clipboard.writeText(createdSnippet);
                  toast.success('已複製 JSON');
                }}
              >
                複製 JSON
              </GlassButton>
              <GlassDialogClose variant="solid">完成</GlassDialogClose>
            </GlassDialogFooter>
          </div>
        ) : (
          <form
            className="flex min-h-0 flex-1 flex-col gap-4"
            onSubmit={event => {
              event.preventDefault();
              void submit();
            }}
          >
            <GlassTabs
              aria-label="通道類型"
              size="md"
              value={kind}
              onValueChange={val => {
                setKind(val as ChannelKind);
                setError(null);
              }}
              options={[
                { value: 'http_cloudflare', label: 'HTTP / CF' },
                { value: 'stdio_openai_tunnel', label: 'OpenAI Tunnel' },
                { value: 'stdio_local', label: 'Local stdio' },
              ]}
            />

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <GlassInput
                  size="md"
                  required
                  placeholder="通道名稱"
                  aria-label="通道名稱"
                  value={name}
                  onValueChange={setName}
                  className="w-full"
                />
                <GlassInput
                  size="md"
                  placeholder="Slug（選填）"
                  aria-label="Slug"
                  value={slug}
                  onValueChange={setSlug}
                  className="w-full"
                />
              </div>

              {kind === 'http_cloudflare' ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <GlassInput
                      size="md"
                      required
                      type="number"
                      placeholder="本機 Port"
                      aria-label="本機 Port"
                      value={port}
                      onValueChange={setPort}
                      className="w-full"
                    />
                    <GlassInput
                      size="md"
                      required
                      type="email"
                      placeholder="Allowed Email"
                      aria-label="Allowed Email"
                      value={allowedEmail}
                      onValueChange={setAllowedEmail}
                      className="w-full"
                    />
                  </div>
                  <GlassInput
                    size="md"
                    required
                    placeholder="Public URL (https://mcp.example.com)"
                    aria-label="Public URL"
                    value={publicUrl}
                    onValueChange={setPublicUrl}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    required
                    placeholder="Cloudflare Access Issuer (https://team.cloudflareaccess.com)"
                    aria-label="Issuer"
                    value={issuer}
                    onValueChange={setIssuer}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    required
                    placeholder="Access Audience (AUD)"
                    aria-label="Audience"
                    value={audience}
                    onValueChange={setAudience}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    placeholder="cloudflared.exe 路徑（選填）"
                    aria-label="cloudflared 路徑"
                    value={cfExe}
                    onValueChange={setCfExe}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    type="password"
                    autoComplete="off"
                    placeholder="Cloudflare Tunnel Token（DPAPI Write-Only，選填）"
                    aria-label="Cloudflare Tunnel Token"
                    value={cfToken}
                    onValueChange={setCfToken}
                    className="w-full"
                  />
                </>
              ) : null}

              {kind === 'stdio_openai_tunnel' ? (
                <>
                  <GlassInput
                    size="md"
                    required
                    placeholder="Tunnel ID (tunnel_...)"
                    aria-label="Tunnel ID"
                    value={tunnelId}
                    onValueChange={setTunnelId}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    required
                    placeholder="openai-tunnel-client.exe 絕對路徑"
                    aria-label="OpenAI Tunnel 執行檔"
                    value={openaiExe}
                    onValueChange={setOpenaiExe}
                    className="w-full"
                  />
                  <GlassInput
                    size="md"
                    type="password"
                    autoComplete="off"
                    placeholder="CONTROL_PLANE_API_KEY（DPAPI Write-Only，選填）"
                    aria-label="CONTROL_PLANE_API_KEY"
                    value={openaiKey}
                    onValueChange={setOpenaiKey}
                    className="w-full"
                  />
                </>
              ) : null}

              {kind !== 'stdio_local' ? (
                <div className="flex items-center justify-between gap-4 px-1 pt-1">
                  <Switch size="sm" label="開機自啟動" color="#0A84FF" checked={autostart} onChange={setAutostart} />
                  <Switch size="sm" label="立即啟動" color="#34c759" checked={startNow} onChange={setStartNow} />
                </div>
              ) : null}

              {error ? (
                <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs text-rose-200">
                  {error}
                </div>
              ) : null}
            </div>

            <GlassDialogFooter>
              <GlassDialogClose>取消</GlassDialogClose>
              <GlassButton
                type="submit"
                size="lg"
                material="tinted"
                disabled={submitting}
                className="bg-[#0A84FF] text-white"
              >
                {submitting ? '建立中' : '建立'}
              </GlassButton>
            </GlassDialogFooter>
          </form>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );
}
