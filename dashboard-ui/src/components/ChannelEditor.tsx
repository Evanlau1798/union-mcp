import { t } from '@/i18n';
import { useNavigation } from '@/navigation';
import { channelColor } from '@/request-display';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import type { ChannelView } from '@/types';
import { GlassInput, Switch } from './liquid-glass';
import {
  createConfirm,
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
} from './liquid-glass/glass-dialog';

const httpFields = () => [
  ['port', t('本機連接埠')],
  ['public_url', t('對外 HTTPS 網址')],
  ['issuer', 'Cloudflare Access Issuer'],
  ['audience', 'Access Audience'],
  ['allowed_email', t('允許登入信箱')],
  ['cloudflared_executable', t('cloudflared 執行檔')],
];
const openaiFields = () => [
  ['tunnel_id', 'Tunnel ID'],
  ['openai_tunnel_executable', t('OpenAI Tunnel 執行檔')],
];
const providerFields = () => [
  ['ego_browser_executable', t('Ego Browser 執行檔')],
  ['codex_caller_thread_id', 'Codex Caller Thread ID'],
  ['codex_daemon_home', 'Codex Daemon Home'],
  ['codex_daemon_executable', t('Codex Daemon 執行檔')],
  ['antigravity_root', t('Antigravity 目錄')],
  ['agent_desktop_executable', t('Agent Desktop 執行檔')],
  ['agent_desktop_sha256', 'Agent Desktop SHA-256'],
  ['cua_driver_executable', t('CUA Driver 執行檔')],
  ['cua_driver_sha256', 'CUA Driver SHA-256'],
];
export function ChannelEditor({
  channel,
  onClose,
  onSave,
  info,
  actions,
}: {
  info: React.ReactNode;
  actions: (done: (fn: () => void) => void) => React.ReactNode;
  channel: ChannelView;
  onClose: () => void;
  onSave: (id: string, patch: Record<string, unknown>, password: string) => Promise<void>;
}) {
  const [name, setName] = useState(channel.name),
    [autostart, setAutostart] = useState(channel.autostart),
    [fields, setFields] = useState<Record<string, string>>({}),
    [providers, setProviders] = useState<Record<string, string>>({});
  const [initial, setInitial] = useState<Record<string, unknown> | null>(null),
    [password, setPassword] = useState(''),
    [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false);
  const [monitor, setMonitor] = useState(() => ({
    color: channelColor(channel),
    pinned: false,
    images: true,
    slow_ms: null as number | null,
    ...channel.config.monitoring,
  }));
  const [dirty, mark] = useState(false);
  const [discard] = useState(() => createConfirm());
  const dismiss = async (fn?: () => void) => {
    if (!saving && (!dirty || (await discard()))) {
      onClose();
      fn?.();
    }
  };
  const { guard } = useNavigation();
  useEffect(() => {
    guard.current = () => { void dismiss(); };
    return () => { guard.current = null; };
  });
  const canEditProviders =
    channel.managed && ((channel.kind === 'stdio_local' && channel.service_names.length === 0) || typeof initial?.launcher_path === 'string');
  useEffect(() => {
    let active = true;
    api
      .channelConfiguration(channel.channel_id)
      .then(({ configuration }) => {
        if (!active) return;
        setInitial(configuration);
        setFields(
          Object.fromEntries(
            Object.entries(configuration)
              .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
              .map(([k, v]) => [k, String(v)]),
          ),
        );
        setProviders((configuration.providers ?? {}) as Record<string, string>);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [channel.channel_id]);
  const save = async () => {
    if (saving || !initial) return;
    setSaving(true);
    setError('');
    const patch: Record<string, unknown> = { monitoring: monitor };
    if (name !== channel.name) patch.name = name;
    if (channel.managed) {
      if (channel.service_names.length && autostart !== channel.autostart) patch.autostart = autostart;
      for (const [key] of channel.kind === 'http_cloudflare' ? httpFields() : channel.kind === 'stdio_openai_tunnel' ? openaiFields() : [])
        if (fields[key] !== String(initial[key] ?? '')) patch[key] = key === 'port' ? Number(fields[key]) : fields[key];
      if (canEditProviders && JSON.stringify(providers) !== JSON.stringify(initial.providers ?? {}))
        patch.providers = Object.fromEntries(Object.entries(providers).filter(([, v]) => v.trim()));
      if (secret) patch[channel.kind === 'http_cloudflare' ? 'cloudflare_tunnel_token' : 'openai_api_key'] = secret;
    }
    try {
      await onSave(channel.channel_id, patch, password);
      setSecret('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('儲存失敗'));
    } finally {
      setPassword('');
      setSaving(false);
    }
  };
  const input = (key: string, label: string, value: string, set: (value: string) => void, type = 'text') => (
    <label key={key} className="block min-w-0 space-y-1.5 text-xs">
      <span className="text-[#86868B]">{label}</span>
      <GlassInput
        aria-label={label}
        type={type}
        value={value}
        onValueChange={set}
        clearable={false}
        material="tinted"
        className="w-full min-w-0 max-w-full"
      />
    </label>
  );
  return (
    <>
      <GlassDialog
        open
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <GlassDialogContent className="w-[calc(100vw_-_2rem)]! max-w-xl!">
          <GlassDialogTitle>{t('通道設定')}</GlassDialogTitle>
          <GlassDialogDescription>{channel.name}</GlassDialogDescription>
          <form
            onChange={(e) => {
              if (e.target.getAttribute('aria-label') !== t('確認修改密碼')) mark(true);
            }}
            className="flex min-h-0 min-w-0 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="max-h-[55dvh] min-w-0 space-y-4 overflow-x-hidden overflow-y-auto px-1 pb-2">
              {input('name', t('通道名稱'), name, setName)}
              <div className="settings-group">
                <label>
                  {t('識別色')}
                  <input type="color" value={monitor.color} onChange={(e) => setMonitor({ ...monitor, color: e.target.value })} />
                </label>
                <Switch
                  size="sm"
                  label={t('置頂通道')}
                  labelSide="left"
                  checked={monitor.pinned}
                  onChange={(checked) => {
                    mark(true);
                    setMonitor({ ...monitor, pinned: checked });
                  }}
                />
                <Switch
                  size="sm"
                  label={t('收集圖片')}
                  labelSide="left"
                  checked={monitor.images}
                  onChange={(checked) => {
                    mark(true);
                    setMonitor({ ...monitor, images: checked });
                  }}
                />
                <label>
                  {t('慢請求門檻（ms）')}
                  <GlassInput
                    size="sm"
                    material="tinted"
                    clearable={false}
                    type="number"
                    className="number-field w-32"
                    min={1}
                    max={3600000}
                    placeholder={t('全域設定')}
                    value={String(monitor.slow_ms ?? '')}
                    onValueChange={(value) => setMonitor({ ...monitor, slow_ms: value ? +value : null })}
                  />
                </label>
              </div>
              <details>
                <summary>{t('連線資訊')}</summary>
                {info}
              </details>
              {channel.managed && (
                <details className="space-y-3">
                  <summary>{t('服務設定')}</summary>
                  {channel.managed &&
                    (channel.kind === 'http_cloudflare' ? httpFields() : channel.kind === 'stdio_openai_tunnel' ? openaiFields() : [])
                      .filter(([key]) => key !== 'cloudflared_executable' || channel.service_names.some((name) => name.includes('cloudflare')))
                      .map(([key, label]) =>
                        input(
                          key,
                          label,
                          fields[key] ?? '',
                          (value) => setFields((prev) => ({ ...prev, [key]: value })),
                          key === 'port' ? 'number' : 'text',
                        ),
                      )}
                  {canEditProviders ? (
                    <details>
                      <summary className="cursor-pointer text-xs">{t('工具提供者設定')}</summary>
                      <div className="mt-3 space-y-3">
                        {providerFields().map(([key, label]) =>
                          input(key, label, providers[key] ?? '', (value) => setProviders((prev) => ({ ...prev, [key]: value }))),
                        )}
                      </div>
                    </details>
                  ) : (
                    channel.managed && <p className="text-xs text-[#86868B]">{t('工具提供者設定由原啟動檔管理。')}</p>
                  )}
                  {channel.managed &&
                    channel.kind !== 'stdio_local' &&
                    input('secret', t('新憑證（留白表示保留，僅寫入加密檔案）'), secret, setSecret, 'password')}
                  {channel.service_names.length > 0 && (
                    <Switch
                      label={t('開機自動啟動')}
                      size="sm"
                      checked={autostart}
                      onChange={(checked) => {
                        mark(true);
                        setAutostart(checked);
                      }}
                    />
                  )}
                </details>
              )}
              <details>
                <summary>{t('進階操作')}</summary>
                {actions((fn) => dismiss(fn))}
              </details>
              <label className="block min-w-0 space-y-1.5 text-xs">
                <span>{t('再次輸入控制台密碼以確認修改')}</span>
                <GlassInput
                  aria-label={t('確認修改密碼')}
                  type="password"
                  material="tinted"
                  autoComplete="current-password"
                  value={password}
                  onValueChange={setPassword}
                  clearable={false}
                  required
                  className="w-full min-w-0 max-w-full"
                />
              </label>
              {error && (
                <p role="alert" className="text-xs text-red-500">
                  {error}
                </p>
              )}
            </div>
            <GlassDialogFooter className="mx-0!">
              <GlassDialogClose disabled={saving}>{t('取消')}</GlassDialogClose>
              <GlassDialogClose variant="solid" type="submit" disabled={saving || !initial || !password}>
                {saving ? t('儲存中…') : t('確認儲存')}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
      <GlassDialog alert controller={discard.controller}>
        <GlassDialogContent>
          <GlassDialogTitle>{t('捨棄尚未儲存的變更？')}</GlassDialogTitle>
          <GlassDialogDescription>{t('「{0}」會保留原本的設定。', channel.name)}</GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('繼續編輯')}</GlassDialogClose>
            <GlassDialogClose variant="destructive" value="confirm">
              {t('捨棄變更')}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
