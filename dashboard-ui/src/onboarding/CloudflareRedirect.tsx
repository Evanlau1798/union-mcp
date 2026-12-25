import { useState } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassButton, GlassInput } from '@/components/liquid-glass';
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

export function isCfKeyAuthError(err: unknown): 'expired' | 'missing' | undefined {
  if (!(err instanceof ApiError)) return undefined;
  if (err.code === 'CF_TOKEN_MISSING') return 'missing';
  if (err.code === 'CF_TOKEN_EXPIRED' || err.code === 'CF_UNAUTHORIZED' || err.code === 'CF_FORBIDDEN') {
    return 'expired';
  }
  return undefined;
}

export function CloudflareRedirectHelper({
  channel,
  ephemeralToken,
  uri,
  onUriChange,
  onTokenExpired,
}: {
  channel: ChannelView;
  ephemeralToken?: string;
  uri: string;
  onUriChange: (next: string) => void;
  onTokenExpired: (reason: 'expired' | 'missing') => void;
}) {
  const [saving, setSaving] = useState(false);
  const [savedUris, setSavedUris] = useState<string[]>([]);
  const [error, setError] = useState('');

  const accountId = typeof channel.config.cf_account_id === 'string' ? channel.config.cf_account_id : undefined;
  const appId = typeof channel.config.cf_access_app_id === 'string' ? channel.config.cf_access_app_id : undefined;
  const hostname = (() => {
    try { return typeof channel.config.public_url === 'string' ? new URL(channel.config.public_url).hostname : undefined; }
    catch { return undefined; }
  })();

  async function saveUri() {
    const trimmed = uri.trim();
    if (!trimmed) return;
    setError('');
    setSaving(true);
    try {
      const res = await api.cfRedirectUri({
        ...(ephemeralToken ? { api_token: ephemeralToken } : {}),
        redirect_uri: trimmed,
        ...(accountId && appId ? { account_id: accountId, app_id: appId } : hostname ? { hostname } : {}),
      });
      setSavedUris(res.allowed_uris);
      onUriChange('');
    } catch (err) {
      const authFailure = isCfKeyAuthError(err);
      if (authFailure) {
        onTokenExpired(authFailure);
        return;
      }
      setError(mapCfError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor="cf-auto-redirect" className="text-[13px] font-medium">{cfLabel('redirectTitle')}</label>
      <div className="flex flex-wrap items-center gap-2">
        <GlassInput
          id="cf-auto-redirect"
          size="lg"
          material="tinted"
          optics={{ shadow: 0 }}
          className="min-w-0 flex-1"
          clearLabel={t('清除')}
          spellCheck={false}
          disabled={saving}
          placeholder={cfLabel('redirectPlaceholder')}
          value={uri}
          onValueChange={v => { onUriChange(v); setError(''); }}
        />
        <GlassButton
          type="button"
          size="md"
          material="clear"
          pull={false}
          disabled={saving || !uri.trim().startsWith('https://')}
          onClick={() => void saveUri()}
        >
          {saving ? cfLabel('redirectSaving') : cfLabel('redirectBtn')}
        </GlassButton>
      </div>
      <p className="muted text-xs leading-relaxed">{cfLabel('redirectHint')}</p>
      {savedUris.length > 0 && (
        <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {cfLabel('redirectSaved')}
        </p>
      )}
      {error && <p role="alert" className="setup-error text-xs">{error}</p>}
      <details>
        <summary>{cfLabel('manualCallback')}</summary>
        <p>{label('exact')}</p>
        <FieldLink field="audience" />
      </details>
    </div>
  );
}
