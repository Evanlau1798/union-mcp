import { t, languageState } from '@/i18n';
import { useEffect, useState } from 'react';
import { api, type LanStatus } from '@/api';
import { GlassButton, GlassInput, GlassSelect, Switch } from './liquid-glass';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import { toast } from './liquid-glass/glass-toast';

const autoCloseOptions = () => [
  { value: '30', label: t('30 分鐘後') },
  ...[1, 2, 4, 8, 24].map(hours => ({ value: String(hours * 60), label: t('{0} 小時後', hours) })),
  { value: 'never', label: t('永不') },
];

export function LanAccess() {
  const [status, setStatus] = useState<LanStatus>();
  const [address, choose] = useState('');
  const [duration, setDuration] = useState('480');
  const [password, setPassword] = useState('');
  const [error, report] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [revision, reload] = useState(0);

  useEffect(() => {
    if (busy || open) return;
    let stale = false;
    const refresh = async () => {
      try {
        const state = await api.lan();
        if (!stale) {
          setStatus(state);
          report('');
        }
      } catch (e) {
        if (!stale) report(e instanceof Error ? e.message : t('無法讀取網路設定'));
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [busy, open, revision]);

  function dialog(show: boolean) {
    setPassword('');
    report('');
    if (show) setDuration('480');
    setOpen(show);
  }

  async function apply(enable: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const next = await api.lan(enable ? {
        enabled: true, address, password,
        auto_close_minutes: duration === 'never' ? 'never' : Number(duration),
      } : { enabled: false });
      setStatus(next);
      dialog(false);
      toast.success(next.enabled ? t('已開啟區網連入') : t('已關閉區網連入'));
    } catch (e) {
      report(e instanceof Error ? e.message : t('無法更新區網設定'));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  const alert = error && (
    <p role="alert" className="text-sm text-red-500">
      {error}
    </p>
  );
  return (
    <>
      <h2 className="px-1">{t('區域網路')}</h2>
      {status?.remote ? (
        <p className="panel muted p-4 text-sm">{t('目前透過區網連入。請在主機上變更連入設定。')}</p>
      ) : (
        <section className="panel settings-group min-w-0">
          <Switch
            label={t('允許區網連入')}
            labelSide="left"
            size="sm"
            controlled
            checked={status?.enabled ?? false}
            disabled={busy || !status || (!status.enabled && !status.interfaces.length)}
            onChange={(enabled) => {
              if (!enabled) void apply(false);
              else if (status?.interfaces.length) {
                choose(status.interfaces[0].address);
                dialog(true);
              }
            }}
          />
          {status?.url ? (
            <>
              <div>
                <code className="break-all">{status.url}</code>
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="chip link"
                  onClick={() =>
                    void navigator.clipboard.writeText(status.url!).then(
                      () => toast.success(t('已複製網址')),
                      () => toast.warning(t('請手動複製網址')),
                    )
                  }
                >
                  {t('複製')}
                </GlassButton>
              </div>
              <section className="space-y-2 px-4 py-4 text-xs">
                <p>{t('請在手機開啟完整的 https:// 網址，核對憑證 SHA-256 指紋後再輸入帳密。')}</p>
                <code className="block break-all muted">{status.fingerprint}</code>
                <p>{status.until === null ? t('自動關閉：永不') : status.until ? t('將於 {0} 關閉', new Date(status.until).toLocaleString(languageState().resolved)) : null}</p>
                <details>
                  <summary className="cursor-pointer">{t('手機無法連線？')}</summary>
                  <p className="mt-2">
                    {t('確認連到同一私人子網路。若防火牆阻擋，請在主機專案目錄用系統管理員 PowerShell 執行下列指令。停止使用後加上 -Remove 撤銷規則。')}
                  </p>
                  <code className="mt-2 block break-all">
                    .\scripts\dashboard-firewall.ps1 -Address {new URL(status.url).hostname} -Port {status.port}
                  </code>
                </details>
              </section>
            </>
          ) : (
            <div>
              <span className="muted text-xs">
                {!status
                  ? error
                    ? t('網路狀態不明')
                    : t('正在檢查私人網路…')
                  : status.interfaces.length
                    ? t('限同一私人子網路，使用 HTTPS 連線。')
                    : t('找不到 Windows 私人網路的 IPv4 位址。')}
              </span>
              {(!status?.interfaces.length || error) && (
                <GlassButton size="sm" material="tinted" className="chip link" onClick={() => reload((n) => n + 1)}>
                  {t('重試')}
                </GlassButton>
              )}
            </div>
          )}
          {!open && error && <section className="px-4 pb-3">{alert}</section>}
        </section>
      )}
      <GlassDialog
        open={open}
        onOpenChange={(v) => {
          if (!busy) dialog(v);
        }}
      >
        <GlassDialogContent tint={0.94}>
          <GlassDialogTitle>{t('允許區網裝置連入？')}</GlassDialogTitle>
          <GlassDialogDescription>
            {t('僅限信任的私人網路。登入者可查看圖片與流量、管理服務。選擇「永不」時，從控制台更新後會在原私人網路恢復連線，請重新核對憑證指紋。')}
          </GlassDialogDescription>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void apply(true);
            }}
          >
            <GlassSelect
              label={t('私人網路')}
              value={address}
              tempo="quick"
              disabled={busy}
              options={status?.interfaces?.map((n) => ({ value: n.address, label: n.name + ' · ' + n.address })) ?? []}
              onValueChange={(v) => {
                if (v) choose(v);
              }}
            />
            <GlassSelect
              label={t('自動關閉')}
              value={duration}
              tempo="quick"
              disabled={busy}
              options={autoCloseOptions()}
              onValueChange={(value) => {
                if (value) setDuration(value);
              }}
            />
            <GlassInput
              type="password"
              required
              clearable={false}
              material="tinted"
              className="w-full"
              aria-label={t('控制台密碼')}
              autoComplete="current-password"
              placeholder={t('控制台密碼')}
              value={password}
              onValueChange={setPassword}
            />
            {alert}
            <GlassDialogFooter>
              <GlassDialogClose disabled={busy}>{t('取消')}</GlassDialogClose>
              <GlassDialogClose type="submit" variant="solid" disabled={busy || !password}>
                {busy ? t('正在開啟…') : t('開啟區網連入')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
