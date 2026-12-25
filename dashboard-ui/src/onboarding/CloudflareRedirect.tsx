import { ApiError } from '@/api';
import { t } from '@/i18n';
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
  if (!trimmed || trimmed.includes('*')) return false;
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

export function CloudflareRedirectHelper({
  uri,
  disabled,
  invalid,
  onUriChange,
}: {
  uri: string;
  disabled?: boolean;
  invalid?: boolean;
  onUriChange: (next: string) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor="cf-auto-redirect" className="text-[13px] font-medium">{cfLabel('redirectTitle')}</label>
      <GlassInput
        id="cf-auto-redirect"
        size="lg"
        material="tinted"
        optics={{ shadow: 0 }}
        className="w-full"
        clearLabel={t('清除')}
        spellCheck={false}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        placeholder={cfLabel('redirectPlaceholder')}
        value={uri}
        onValueChange={onUriChange}
      />
      <p className="muted text-xs leading-relaxed">{cfLabel('redirectHint')}</p>
      <details>
        <summary>{cfLabel('manualCallback')}</summary>
        <p>{label('exact')}</p>
        <FieldLink field="audience" />
      </details>
    </div>
  );
}
