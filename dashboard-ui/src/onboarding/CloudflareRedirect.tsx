import { useState } from 'react';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import type { ChannelView } from '@/types';
import { GlassButton, GlassInput } from '@/components/liquid-glass';
import { FieldLink } from '@/components/ChannelSetup';
import { label } from './words';
import {
  cfLabel,
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  CLOUDFLARE_TOKENS_MANAGE_URL,
} from './cfAutoWords';

export type CfAutoSession = {
  apiToken: string;
  accountId: string;
  appId: string;
  hostname: string;
};

export function mapCfError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'CF_UNAUTHORIZED') return cfLabel('errUnauthorized');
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

export function CloudflareRedirectHelper({
  channel,
  session,
  onSession,
  onClear,
}: {
  channel: ChannelView;
  session?: CfAutoSession;
  onSession?: (next: CfAutoSession) => void;
  onClear: () => void;
}) {
  const [uri, setUri] = useState('');
  const [localToken, setLocalToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedUris, setSavedUris] = useState<string[]>([]);
  const [error, setError] = useState('');

  const accountId = session?.accountId ?? (typeof channel.config.cf_account_id === 'string' ? channel.config.cf_account_id : undefined);
  const appId = session?.appId ?? (typeof channel.config.cf_access_app_id === 'string' ? channel.config.cf_access_app_id : undefined);
  const hostname = session?.hostname ?? (() => {
    try { return typeof channel.config.public_url === 'string' ? new URL(channel.config.public_url).hostname : undefined; }
    catch { return undefined; }
  })();
  const effectiveToken = session?.apiToken || localToken.trim();

  async function saveUri() {
    const trimmed = uri.trim();
    if (!trimmed || !effectiveToken) return;
    setError('');
    setSaving(true);
    try {
      const res = await api.cfRedirectUri({
        api_token: effectiveToken,
        redirect_uri: trimmed,
        ...(accountId && appId ? { account_id: accountId, app_id: appId } : hostname ? { hostname } : {}),
      });
      setSavedUris(res.allowed_uris);
      setUri('');
      if (!session && onSession && hostname) {
        onSession({ apiToken: effectiveToken, accountId: accountId ?? '', appId: res.app_id, hostname });
      }
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor="cf-auto-redirect" className="text-[13px] font-medium">{cfLabel('redirectTitle')}</label>
      {!session && (
        <div className="grid min-w-0 gap-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="cf-resume-token" className="muted text-xs">{cfLabel('tokenLabel')}</label>
            <a className="muted text-xs underline underline-offset-2" href={CLOUDFLARE_TOKEN_TEMPLATE_URL} target="_blank" rel="noopener noreferrer">
              {cfLabel('openCfLogin')} ↗
            </a>
          </div>
          <GlassInput
            id="cf-resume-token"
            type="password"
            size="lg"
            material="tinted"
            optics={{ shadow: 0 }}
            className="w-full"
            autoComplete="new-password"
            clearable={false}
            spellCheck={false}
            disabled={saving}
            placeholder={cfLabel('tokenPlaceholder')}
            value={localToken}
            onValueChange={v => { setLocalToken(v); setError(''); }}
          />
          <p className="muted text-xs leading-relaxed">{cfLabel('resumeTokenHint')}</p>
        </div>
      )}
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
          onValueChange={v => { setUri(v); setError(''); }}
        />
        <GlassButton
          type="button"
          size="md"
          material="clear"
          pull={false}
          disabled={saving || !effectiveToken || !uri.trim().startsWith('https://')}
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
      <div className="flex flex-wrap items-center gap-3">
        <a className="muted text-xs underline underline-offset-2" href={CLOUDFLARE_TOKENS_MANAGE_URL} target="_blank" rel="noopener noreferrer">
          {cfLabel('openTokens')} ↗
        </a>
        {session && (
          <button type="button" className="muted cursor-pointer text-xs underline underline-offset-2" onClick={onClear}>
            {cfLabel('clearToken')}
          </button>
        )}
      </div>
      <details>
        <summary>{cfLabel('manualCallback')}</summary>
        <p>{label('exact')}</p>
        <FieldLink field="audience" />
      </details>
    </div>
  );
}
