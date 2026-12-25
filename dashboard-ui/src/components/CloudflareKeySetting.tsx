import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type CfTokenStatus } from '@/api';
import { t } from '@/i18n';
import { cfLabel, CLOUDFLARE_TOKEN_TEMPLATE_URL } from '@/onboarding/cfAutoWords';
import { mapCfError } from '@/onboarding/CloudflareRedirect';
import { GlassButton, GlassInput } from './liquid-glass';
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import { toast } from './liquid-glass/glass-toast';
import { HugeiconsIcon } from '@hugeicons/react';
import { Delete02Icon } from '@hugeicons/core-free-icons';

function statusMeta(state: CfTokenStatus | null): { label: string; dot: string } {
  if (!state || !state.configured || state.status === 'missing') {
    return { label: cfLabel('settingsMissing'), dot: 'bg-[#AEAEB2] dark:bg-[#636366]' };
  }
  switch (state.status) {
    case 'valid': return { label: cfLabel('settingsValid'), dot: 'bg-[#34C759]' };
    case 'expired':
    case 'invalid': return { label: cfLabel('settingsExpired'), dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' };
    case 'forbidden': return { label: cfLabel('settingsForbidden'), dot: 'bg-[#FF9500]' };
    case 'unreachable': return { label: cfLabel('settingsUnreachable'), dot: 'bg-[#FF9500]' };
    default: return { label: cfLabel('settingsConfigured'), dot: 'bg-[#0A84FF]' };
  }
}

export function CloudflareKeySetting() {
  const [status, setStatus] = useState<CfTokenStatus | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove] = useState(() => createConfirm());

  const load = useCallback(async (opts?: { verify?: boolean; force?: boolean }) => {
    setChecking(true);
    setError('');
    try {
      const res = await api.cfTokenStatus(opts);
      setStatus(res);
      setLocalOnly(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'LOCAL_ONLY') {
        setLocalOnly(true);
      } else {
        setError(mapCfError(err));
      }
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load({ verify: true });
  }, [load]);

  async function handleSave() {
    const trimmed = token.trim();
    if (trimmed.length < 10 || /\s/.test(trimmed)) {
      setError(cfLabel('errUnauthorized'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const next = await api.cfTokenSave(trimmed);
      setStatus(next);
      setToken('');
      setEditing(false);
      toast.success(cfLabel('settingsSaved'));
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    if (!(await confirmRemove())) return;
    setRemoving(true);
    setError('');
    try {
      const next = await api.cfTokenDelete();
      setStatus(next);
      setEditing(false);
      setToken('');
      toast.success(cfLabel('settingsRemoved'));
    } catch (err) {
      setError(mapCfError(err));
    } finally {
      setRemoving(false);
    }
  }

  const meta = statusMeta(status);
  const busy = checking || saving || removing;
  const expiresLabel = status?.expires_on
    ? (() => {
      const ms = Date.parse(status.expires_on);
      return Number.isFinite(ms)
        ? cfLabel('settingsExpires', new Date(ms).toLocaleDateString(document.documentElement.lang || undefined))
        : null;
    })()
    : null;

  return (
    <>
      <div className="grid gap-3 px-5 py-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`size-2 shrink-0 rounded-full ${localOnly ? 'bg-[#AEAEB2] dark:bg-[#636366]' : meta.dot}`} />
              <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{cfLabel('settingsKeyTitle')}</span>
            </div>
            <p className="muted mt-0.5 text-xs">
              {localOnly
                ? cfLabel('settingsLocalOnly')
                : [meta.label, expiresLabel].filter(Boolean).join(' · ')}
            </p>
          </div>
          {!localOnly && (
            <div className="flex flex-wrap items-center gap-2">
              {status?.configured && (
                <GlassButton
                  size="sm"
                  pull={false}
                  material="tinted"
                  type="button"
                  className="chip"
                  disabled={busy}
                  onClick={() => void load({ verify: true, force: true })}
                >
                  {checking ? t('檢查中...') : cfLabel('settingsCheckBtn')}
                </GlassButton>
              )}
              <GlassButton
                size="sm"
                pull={false}
                material="tinted"
                type="button"
                className="chip link"
                disabled={busy}
                onClick={() => { setEditing(v => !v); setError(''); }}
              >
                {editing ? t('取消') : cfLabel(status?.configured ? 'settingsUpdateBtn' : 'settingsAddBtn')}
              </GlassButton>
              {status?.configured && (
                <GlassButton
                  size="sm"
                  pull={false}
                  material="tinted"
                  type="button"
                  className="chip danger"
                  disabled={busy}
                  onClick={() => void handleRemove()}
                >
                  {removing ? t('處理中...') : cfLabel('settingsRemoveBtn')}
                </GlassButton>
              )}
            </div>
          )}
        </div>

        {editing && !localOnly && (
          <div className="grid gap-2.5 rounded-2xl bg-black/[0.03] p-3.5 dark:bg-white/[0.04]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="settings-cf-token" className="text-xs font-medium">{cfLabel('tokenLabel')}</label>
              <a
                className="text-xs text-[#007AFF] underline underline-offset-2 dark:text-[#0A84FF]"
                href={CLOUDFLARE_TOKEN_TEMPLATE_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                {cfLabel('openCfLogin')} ↗
              </a>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <GlassInput
                id="settings-cf-token"
                type="password"
                size="md"
                material="tinted"
                optics={{ shadow: 0 }}
                className="min-w-0 flex-1"
                autoComplete="new-password"
                clearable={false}
                spellCheck={false}
                disabled={saving}
                placeholder={cfLabel('tokenPlaceholder')}
                value={token}
                onValueChange={v => { setToken(v); setError(''); }}
              />
              <GlassButton
                size="sm"
                pull={false}
                material="tinted"
                type="button"
                className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                disabled={saving || token.trim().length < 10}
                onClick={() => void handleSave()}
              >
                {saving ? cfLabel('connecting') : t('確認儲存')}
              </GlassButton>
            </div>
          </div>
        )}

        {error && <p role="alert" className="text-xs text-[#FF3B30] dark:text-[#FF453A]">{error}</p>}
      </div>

      <GlassDialog alert controller={confirmRemove.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Delete02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>{cfLabel('settingsRemoveTitle')}</GlassDialogTitle>
          <GlassDialogDescription>{cfLabel('settingsRemoveDesc')}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('取消')}</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">
              {cfLabel('settingsRemoveBtn')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
