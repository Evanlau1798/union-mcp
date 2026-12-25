import { createContext, useContext, useRef, useState } from 'react';
import type { ChannelView } from '@/types';
import { t } from '@/i18n';
import { GlassButton, GlassInput } from './liquid-glass';
import { FieldLink, usesExternalTunnel } from './ChannelSetup';
import { connectText as say } from './connectionCopy';
import { label as onboarding } from '@/onboarding/words';
import { extractCloudflareTunnelToken, normalizeCloudflareTunnelToken, validTunnelCredential } from '../../../src/tunnel-credential';

type Controls = {
  channels: ChannelView[];
  run?: (id: string, action: 'start' | 'restart') => Promise<void>;
  edit?: (id: string, patch: Record<string, unknown>) => Promise<void>;
};

export const AvailableChannels = createContext<Controls>({ channels: [] });

export function missingKey(channel: ChannelView) {
  if (!channel.managed || !channel.service_names.length || usesExternalTunnel(channel)) return false;
  if (channel.kind !== 'http_cloudflare' && channel.kind !== 'stdio_openai_tunnel') return false;
  // An empty service cache during refresh is not evidence of missing credentials.
  return channel.secret_status ? !channel.secret_status.configured : !channel.config.dpapi_token_file;
}

export function channelProblem(channel: ChannelView) {
  if (channel.paused) return 'paused';
  if (missingKey(channel)) return 'noSecret';
  if (channel.config.requires_restart) return 'applyRestart';
  if (channel.service_statuses.some(s => !s.ambiguous && !s.running)) return 'stopped';
}

export function nextChannelStep(channel: ChannelView) {
  switch (channelProblem(channel)) {
    case 'paused': return onboarding('pausedTitle');
    case 'noSecret': return onboarding(channel.kind === 'stdio_openai_tunnel' ? 'finishKey' : 'finishToken');
    case 'stopped': return say('startChannel');
    case 'applyRestart': return say('restartChannel');
  }
}

export function ChannelRecovery({ channel }: { channel: ChannelView }) {
  const { edit, run } = useContext(AvailableChannels);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [value, setValue] = useState('');
  const [extracted, setExtracted] = useState(false);
  const [error, setError] = useState(false);
  const reason = channelProblem(channel);
  if (!reason) return null;
  const openai = channel.kind === 'stdio_openai_tunnel';
  const field = openai ? 'openai_api_key' : 'cloudflare_tunnel_token';
  const label = openai ? say('runtimeKey') : 'Cloudflare Tunnel Token';
  const save = reason === 'noSecret';
  const normalized = openai ? value.trim() : normalizeCloudflareTunnelToken(value);
  const invalid = save && !!value && !validTunnelCredential(normalized);
  const restart = reason === 'applyRestart';
  async function apply() {
    if (pending.current || invalid || (save && !normalized)) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      if (save) await edit?.(channel.channel_id, { [field]: normalized });
      else await run?.(channel.channel_id, restart ? 'restart' : 'start');
      setValue('');
      setExtracted(false);
    } catch { setError(true); }
    finally { pending.current = false; setBusy(false); }
  }
  return (
    <section className="grid min-w-0 grid-cols-1 gap-2 rounded-2xl bg-(--wash) p-3 text-[13px] leading-relaxed wrap-anywhere">
      <p role="status"><strong><bdi>{channel.name}</bdi></strong> · {reason === 'paused' ? t('已熔斷（前往解除）') : say(reason)}</p>
      {save && edit && <>
        {openai && <p className="muted text-xs">{say('keyHint')}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2"><span>{label}</span><FieldLink field={field} /></div>
        <GlassInput type="password" aria-label={label} aria-invalid={invalid} className="min-w-0 w-full" autoComplete="new-password" disabled={busy}
          placeholder={say('secure')} clearable={false} value={value}
          onValueChange={raw => {
            const parsed = openai ? null : extractCloudflareTunnelToken(raw);
            setExtracted(Boolean(parsed));
            setValue(parsed ?? raw);
            setError(false);
          }} />
        {!openai && extracted && <p role="status" className="muted text-xs">{onboarding('tokenExtracted')}</p>}
        {invalid && <p role="alert">{onboarding(openai ? 'invalidKey' : 'noRawToken')}</p>}
      </>}
      {reason !== 'paused' && (save ? edit : run) &&
        <GlassButton type="button" size="sm" className="chip link min-h-10! justify-self-start" pull={false}
          disabled={busy || invalid || (save && !value.trim())} onClick={() => void apply()}>
          {save ? t('確認儲存') : say(restart ? 'restartChannel' : 'startChannel')}
        </GlassButton>}
      {error && <p role="alert">{t('修改通道失敗')}</p>}
    </section>
  );
}
