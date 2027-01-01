import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type CfTokenStatus } from '@/api';
import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassInput } from '@/components/liquid-glass';
import { FieldLink } from '@/components/ChannelSetup';
import { label } from './words';
import { cfLabel } from './cfAutoWords';

export function mapCfError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'CF_UNAUTHORIZED' || err.code === 'CF_TOKEN_EXPIRED') return cfLabel('errUnauthorized');
    if (err.code === 'CF_FORBIDDEN') return cfLabel('errForbidden');
    if (err.code === 'HOSTNAME_IN_USE' || err.code === 'ACCESS_APP_EXISTS' || err.code === 'HOST_IN_USE') {
      return cfLabel('errHostnameUsed');
    }
    if (err.code === 'ZERO_TRUST_REQUIRED') return cfLabel('noZeroTrust');
    if (err.code === 'PORT_CONFLICT') return label('portBusy');
    return err.message;
  }
  return err instanceof Error ? err.message : cfLabel('errUnauthorized');
}

export function isCfKeyAuthError(err: unknown): 'expired' | 'missing' | 'forbidden' | undefined {
  if (!(err instanceof ApiError)) return undefined;
  if (err.code === 'CF_TOKEN_MISSING') return 'missing';
  if (err.code === 'CF_FORBIDDEN') return 'forbidden';
  if (err.code === 'CF_TOKEN_EXPIRED' || err.code === 'CF_UNAUTHORIZED') {
    return 'expired';
  }
  return undefined;
}

export function validRedirectUriInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || trimmed.includes('*')) return false;
  try {
    const u = new URL(trimmed);
    const rawHost = u.hostname.toLowerCase();
    const h = rawHost.replace(/\.$/, '');
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash &&
      !rawHost.startsWith('[') && !rawHost.endsWith(']') && !rawHost.startsWith('.') && !rawHost.includes('..') &&
      Boolean(h) && h.includes('.') && h !== 'localhost' && !h.endsWith('.localhost') && !/^\d+(?:\.\d+){3}$/.test(h);
  } catch {
    return false;
  }
}

export function isMcpEndpoint(uri: string, publicUrl: unknown): boolean {
  if (typeof publicUrl !== 'string') return false;
  try {
    const url = new URL(uri);
    return url.origin === new URL(publicUrl).origin && /^\/mcp\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function callbackBinding(channel?: ChannelView) {
  return channel && JSON.stringify([
    channel.channel_id, channel.created_at, channel.config.public_url, channel.config.issuer, channel.config.audience,
    channel.config.cf_account_id, channel.config.cf_access_app_id,
  ]);
}

export function callbackHostname(publicUrl: unknown): string | undefined {
  if (typeof publicUrl !== 'string') return undefined;
  try { return new URL(publicUrl).hostname; }
  catch { return undefined; }
}

export function useCallbackTokenStatus(enabled: boolean, ephemeralToken?: string) {
  const [status, setStatus] = useState<CfTokenStatus>();
  useEffect(() => {
    setStatus(undefined);
    if (!enabled || ephemeralToken) return;
    let active = true;
    void api.cfTokenStatus().then(result => {
      if (active) setStatus(result);
    }).catch(() => { /* Adding the callback can still check the key. */ });
    return () => { active = false; };
  }, [enabled, ephemeralToken]);
  return {
    configured: Boolean(ephemeralToken || status?.configured),
    manual: !ephemeralToken && Boolean(status && ['missing', 'expired', 'invalid', 'forbidden'].includes(status.status)),
  };
}

export function CloudflareRedirectHelper({
  uri,
  disabled,
  invalid,
  gemini,
  confirmed,
  manualOpen,
  feedback,
  onUriChange,
}: {
  uri: string;
  disabled?: boolean;
  invalid?: boolean;
  gemini?: boolean;
  confirmed?: boolean;
  manualOpen?: boolean;
  feedback?: ReactNode;
  onUriChange: (next: string) => void;
}) {
  const geminiHint = confirmed ? cfLabel('geminiConfirmedHint') : uri.trim() ? cfLabel('geminiPendingHint') : label('geminiCallbackNote');
  return (
    <div className={gemini ? 'grid min-w-0 gap-1' : 'grid min-w-0 gap-2'}>
      <label htmlFor="cf-auto-redirect" className={gemini ? 'sr-only' : 'text-[13px] font-medium'}>{cfLabel(gemini ? 'geminiRedirectTitle' : 'redirectTitle')}</label>
      {gemini && <p id="cf-redirect-hint">{geminiHint}</p>}
      <GlassInput
        id="cf-auto-redirect"
        size="lg"
        material="tinted"
        optics={{ shadow: 0 }}
        className="w-full min-w-0"
        clearLabel={t('清除')}
        spellCheck={false}
        autoComplete="off"
        inputMode="url"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'setup-error' : 'cf-redirect-hint'}
        placeholder={gemini ? 'https://…' : cfLabel('redirectPlaceholder')}
        value={uri}
        onValueChange={onUriChange}
      />
      {feedback}
      {!gemini && <>
        <p id="cf-redirect-hint" className="muted text-xs leading-relaxed">{cfLabel('redirectHint')}</p>
        <details open={manualOpen || undefined}>
          <summary>{cfLabel('manualCallback')}</summary>
          <p>{label('exact')}</p>
          <FieldLink field="audience" />
        </details>
      </>}
    </div>
  );
}
