import { useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Alert02Icon } from '@hugeicons/core-free-icons';
import { api, ApiError } from '@/api';
import { t } from '@/i18n';
import { Checkbox, GlassButton, GlassInput } from './liquid-glass';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';

export function UninstallControl({
  disabled,
  onUninstallAccepted,
}: {
  disabled: boolean;
  onUninstallAccepted: (requestedRemoveData: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [removeData, setRemoveData] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remote = location.protocol === 'https:';

  async function handleConfirm() {
    if (busy || !password) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.systemUninstall(password, removeData);
      if (!res.uninstalling || res.state !== 'accepted') throw new Error('Uninstall was not accepted.');
      setOpen(false);
      setPassword('');
      onUninstallAccepted(res.remove_data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('解除安裝失敗，請檢查本機權限與紀錄。'));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
      <div className="min-w-0">
        <span className="text-sm font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{t('解除安裝 Union MCP')}</span>
        {remote && <p className="muted mt-0.5 text-xs">{t('請在主機上解除安裝 Union MCP。')}</p>}
      </div>
      <GlassButton
        size="sm"
        pull={false}
        material="tinted"
        type="button"
        disabled={disabled || busy || remote}
        className="chip danger shrink-0"
        onClick={() => {
          setRemoveData(false);
          setPassword('');
          setError('');
          setOpen(true);
        }}
      >
        {busy ? t('解除安裝中...') : t('解除安裝')}
      </GlassButton>

      <GlassDialog
        open={open}
        onOpenChange={next => {
          if (busy) return;
          setOpen(next);
          if (!next) {
            setPassword('');
            setError('');
          }
        }}
      >
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Alert02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>{t('解除安裝 Union MCP？')}</GlassDialogTitle>
          <GlassDialogDescription>
            {t('此操作會停止所有受管 MCP 服務、工作列圖示與控制台，並移除開機自動啟動、開始功能表捷徑與通訊協定登錄。')}
          </GlassDialogDescription>
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault();
              void handleConfirm();
            }}
          >
            <div className="rounded-2xl bg-black/[0.04] p-3.5 dark:bg-white/[0.05]">
              <Checkbox
                size="sm"
                checked={removeData}
                disabled={busy}
                onChange={setRemoveData}
                label={t('同時清除所有設定與資料')}
                description={t('包含控制台帳密、通道設定、加密憑證、流量與 Work 資料庫。取消勾選則保留設定與資料。')}
              />
            </div>
            <label className="block text-xs">
              {t('再次輸入控制台密碼')}
              <GlassInput
                material="tinted"
                className="mt-2 w-full"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onValueChange={v => {
                  setPassword(v);
                  setError('');
                }}
                clearable={false}
                required
              />
            </label>
            {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
            <GlassDialogFooter>
              <GlassDialogClose disabled={busy}>{t('取消')}</GlassDialogClose>
              <GlassDialogClose type="submit" variant="destructive" disabled={!password || busy}>
                {busy ? t('解除安裝中...') : t('確認解除安裝')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
}
