import { useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/api';
import { t } from '@/i18n';
import { GlassButton, GlassInput } from './liquid-glass';
import { toast } from './liquid-glass/glass-toast';
import { channelText as c } from './channelCopy';

type Tunnel = 'openai' | 'cloudflared';
type Detected = Awaited<ReturnType<typeof api.tunnelClients>>;
export type Clients = ReturnType<typeof useClients>;

export function clientPath(value: string) {
  return value.trim().replace(/^"([^"]+)"$/, '$1').trim();
}

export function useClients(open: boolean) {
  const [found, setFound] = useState<Detected | null>();
  const [attempt, retry] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState<Tunnel>();
  const generation = useRef(0);
  useLayoutEffect(() => {
    if (!open) return;
    const id = generation.current;
    setFound(undefined);
    setInstalling(false);
    setFailed(undefined);
    void api.tunnelClients().then(result => {
      if (generation.current === id) setFound(result);
    }).catch(() => {
      if (generation.current === id) setFound(null);
    });
    return () => { generation.current++; };
  }, [open, attempt]);

  async function install(client: Tunnel, change: (path: string) => void): Promise<string | undefined> {
    if (!found || installing) return;
    const id = generation.current;
    setInstalling(true);
    setFailed(undefined);
    try {
      const { path } = await api.installTunnel(client);
      if (generation.current !== id || !path?.trim()) return;
      setFound({ ...found, [client]: path });
      change(path);
      toast.success(t('已安裝並驗證用戶端'));
      return path;
    } catch {
      if (generation.current === id) setFailed(client);
    } finally {
      if (generation.current === id) setInstalling(false);
    }
  }
  return { found, installing, failed, install, refresh: () => retry(n => n + 1) };
}

export function EgoStatus({ clients }: { clients: Clients }) {
  const { found, installing, refresh } = clients;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span role="status">Ego CLI · {found === undefined ? t('檢查中...') : found === null ? c('unavailable')
        : found.ego ? c('detected') : found.ego_status==='unknown' ? c('unavailable') : c('missing')}</span>
      {found && !found.ego && <a href="https://lite.ego.app/" target="_blank" rel="noopener noreferrer"
        className="inline-flex min-h-8 items-center rounded-full bg-[var(--wash)] px-3 underline">
        {c('installEgo')} <span aria-hidden="true">↗</span><span className="sr-only">{c('newTab')}</span>
      </a>}
      {found !== undefined && !found?.ego &&
        <GlassButton type="button" size="sm" disabled={installing} onClick={refresh}>{c('check')}</GlassButton>}
    </div>
  );
}

type PathProps = { clients: Clients; value: string; onChange: (path: string) => void; disabled: boolean };

export function TunnelClient({ client, clients, value, onChange, disabled, installHint }: PathProps & { client: Tunnel; installHint?: string }) {
  const { found, installing, failed, install } = clients;
  const detected = found?.[client];
  const label = client === 'cloudflared' ? t('cloudflared 執行檔路徑') : t('OpenAI Tunnel 執行檔路徑');
  const specified = clientPath(value);
  return (
    <div className="min-w-0 space-y-2 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status">{client === 'cloudflared' ? 'cloudflared' : 'OpenAI Tunnel Client'} · {
          specified && specified !== detected ? c('specified') : found === undefined ? t('檢查中...') :
          found === null ? c('unavailable') : detected ? c('detected') : c('missing')
        }</span>
        {found && !detected && !installHint &&
          <GlassButton type="button" size="sm" disabled={installing || disabled} onClick={() => install(client, onChange)}>
            {installing ? t('正在安裝…') : t('下載並安裝')}
          </GlassButton>}
      </div>
      {found && !detected && !specified && <p className="muted">{installHint ?? c('choose')}</p>}
      {failed === client && <p role="alert">{t('安裝失敗，請檢查網路後重試，或展開進階設定選用現有程式。')}</p>}
      <details className="space-y-2">
        <summary className="cursor-pointer">{c('advanced')}</summary>
        <label className="block space-y-1">
          <span>{label}</span>
          <GlassInput aria-label={label} material="tinted" className="w-full" clearLabel={t('清除')}
            disabled={disabled || installing} value={value} onValueChange={onChange}
            placeholder={detected || t('選填，可手動指定路徑')} />
        </label>
        {detected && specified !== detected &&
          <GlassButton type="button" size="sm" disabled={disabled} onClick={() => onChange(detected)}>{c('found')}</GlassButton>}
      </details>
    </div>
  );
}

export function EgoProvider({ clients, value, onChange, disabled }: PathProps) {
  const detected = clients.found?.ego;
  return (
    <details className="space-y-2 rounded-xl border border-current/15 p-3 text-xs [overflow-wrap:anywhere]">
      <summary className="cursor-pointer font-medium">{c('browser')} {value && '· ' + c('specified')}</summary>
      <p className="muted leading-relaxed">{c('browserHint')}</p>
      {detected && detected !== clientPath(value) && <>
        <code className="block select-text">{detected}</code>
        <GlassButton type="button" size="sm" disabled={disabled} onClick={() => onChange(detected)}>{c('found')}</GlassButton>
      </>}
      <details className="space-y-2" open={!!value}>
        <summary className="cursor-pointer">{c('advanced')}</summary>
        <label className="block space-y-1">
          <span>{t('Ego Browser 執行檔')}</span>
          <GlassInput aria-label={t('Ego Browser 執行檔')} material="tinted" className="w-full" clearLabel={t('清除')}
            value={value} onValueChange={onChange} disabled={disabled} placeholder="ego-browser.exe" />
        </label>
      </details>
    </details>
  );
}
