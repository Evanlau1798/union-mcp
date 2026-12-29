import { t } from '@/i18n';
import {CloudflareGrant} from './CloudflareGrant';
import { label as onboarding } from '@/onboarding/words';
import { extractCloudflareTunnelToken, normalizeCloudflareTunnelToken, validTunnelCredential } from '../../../src/tunnel-credential';
import { onboardingPreview, workEnabled } from '@/features';
import { channelText as c } from './channelCopy';
import { clientPath, EgoProvider, TunnelClient, useClients } from './ChannelClients';
import { normalizeIssuer, FieldLink, SetupHelp, emptyWake, HttpHint, usesExternalTunnel, WakeFields, wakeFields } from './ChannelSetup';
import { HistoryAccess } from './ChatGPTSetup';
import { useNavigation } from '@/navigation';
import { channelColor } from '@/request-display';
import { useEffect, useRef, useState } from 'react';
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
];
const providerFields = () => [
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
  onClose: (after?:()=>void) => void;
  onSave: (id: string, patch: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState(channel.name),
    [autostart, setAutostart] = useState(channel.autostart),
    [fields, setFields] = useState<Record<string, string>>({}),
    [providers, setProviders] = useState<Record<string, string>>({});
  const http = channel.kind === 'http_cloudflare';
  const external = usesExternalTunnel(channel);
  const serviceFields = http ? httpFields() : channel.kind === 'stdio_openai_tunnel' ? [['tunnel_id', 'Tunnel ID']] : [];
  const clients = useClients(channel.managed);
  const client = http && !external ? 'cloudflared' : channel.kind === 'stdio_openai_tunnel' ? 'openai' : null;
  const executable = http ? 'cloudflared_executable' : 'openai_tunnel_executable';
  const [wake, setWake] = useState(emptyWake);
  const [initial, setInitial] = useState<Record<string, unknown> | null>(null),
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
  const [grantOpen,showGrant]=useState(false),[grantBusy,lockGrant]=useState(false);
  const [discard] = useState(() => createConfirm());
  const dismiss = async (fn?: () => void) => {
    if (!grantBusy && !saving && !clients.installing && (!dirty || (await discard()))) {
      onClose(fn);
    }
  };
  const { guard } = useNavigation();
  useEffect(() => {
    if(!dirty&&!saving&&!grantBusy&&!clients.installing)return;
    const protect=()=>{if(!clients.installing)void dismiss();};
    guard.current=protect;
    return ()=>{if(guard.current===protect)guard.current=null;};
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
        if (workEnabled && typeof configuration.wake_origin === 'string') {
          setWake({ origin: configuration.wake_origin.replace(/^wss:/, 'https:'), port: String(configuration.wake_port) });
        }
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
  const historyField = useRef<HTMLDivElement>(null);
  const repairHistory = initial?.history_choice_required === true;
  const history = providers.antigravity_enabled;
  const save = async () => {
    if (saving || grantBusy || (grantOpen&&!dirty) || clients.installing || !initial) return;
    const patch: Record<string, unknown> = { monitoring: monitor };
    if (workEnabled && http && channel.managed) {
      const settings = wakeFields(wake, fields.public_url, fields.port);
      if (!settings) {
        setError(c('invalidWake'));
        return;
      }
      if (settings.wake_origin !== initial.wake_origin || settings.wake_port !== initial.wake_port) {
        patch.wake_origin = settings.wake_origin ?? null;
        patch.wake_port = settings.wake_port ?? null;
      }
    }
    if (name !== channel.name) patch.name = name;
    if (channel.managed) {
      if (channel.service_names.length && autostart !== channel.autostart) patch.autostart = autostart;
      for (const [key] of serviceFields)
        if ((fields[key] ?? '') !== String(initial[key] ?? '')) {
          const value = key === 'issuer' ? normalizeIssuer(fields[key]) : fields[key];
          if (value !== String(initial[key] ?? '')) patch[key] = key === 'port' ? Number(value) : value;
        }
      if (client && (fields[executable] ?? '') !== (initial[executable] ?? '')) {
        const path = clientPath(fields[executable]) || clients.found?.[client];
        if (!path) {
          setError(c('choose'));
          return;
        }
        if (path !== initial[executable]) patch[executable] = path;
      }
      if (canEditProviders && JSON.stringify(providers) !== JSON.stringify(initial.providers ?? {})) {
        if (repairHistory && history === undefined) {
          const choice = historyField.current?.querySelector('input');
          if (choice) {
            const section = choice.closest('details');
            if (section) section.open = true;
            choice.focus();
          }
          return;
        }
        const updated = { ...providers, ego_browser_executable: clientPath(providers.ego_browser_executable ?? '') };
        patch.providers = Object.fromEntries(Object.entries(updated).filter(([, v]) => v.trim()));
      }
      if (secret && !external) {
        const normalized = http ? normalizeCloudflareTunnelToken(secret) : secret.trim();
        if (!validTunnelCredential(normalized)) {
          setError(onboarding(http ? 'noRawToken' : 'invalidKey'));
          return;
        }
        patch[http ? 'cloudflare_tunnel_token' : 'openai_api_key'] = normalized;
      }
    }
    setSaving(true);
    setError('');
    try {
      await onSave(channel.channel_id, patch);
      setSecret('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('儲存失敗'));
    } finally {
      setSaving(false);
    }
  };
  const input = (key: string, label: string, value: string, set: (value: string) => void, type = 'text') => (
    <div key={key} className="min-w-0 space-y-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <label htmlFor={'edit-' + key}>{label}</label>
        <FieldLink field={key} />
      </div>
      <GlassInput
        id={'edit-' + key}
        aria-label={label}
        aria-describedby={http && ['port', 'public_url', 'issuer', 'audience', 'allowed_email'].includes(key) ? 'hint-' + key : undefined}
        type={type}
        autoComplete={type === 'password' ? 'new-password' : undefined}
        value={value}
        onValueChange={set}
        clearable={false}
        material="tinted"
        className="w-full min-w-0 max-w-full"
      />
      {http && <HttpHint field={key} port={fields.port} />}
    </div>
  );
  return (
    <>
      <GlassDialog
        open
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <GlassDialogContent className="channel-history w-[calc(100vw_-_2rem)]! max-w-xl!">
          <GlassDialogTitle>{t('通道設定')}</GlassDialogTitle>
          <GlassDialogDescription>{channel.name}</GlassDialogDescription>
          <form
            onChange={() => mark(true)}
            className="flex min-h-0 min-w-0 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="max-h-[55dvh] min-w-0 space-y-4 overflow-x-hidden overflow-y-auto px-1 pb-2">
              {channel.managed && <SetupHelp kind={channel.kind} external={external}
                muse={!!wake.origin.trim()} clients={clients} editing />}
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
              {http && channel.managed && initial && !onboardingPreview && ['localhost','127.0.0.1'].includes(location.hostname) &&
                <CloudflareGrant key={channel.channel_id+':'+channel.created_at} channel={channel} dirty={dirty}
                  busy={saving||clients.installing||grantBusy} lock={lockGrant} opened={showGrant}/>}
              {channel.managed && initial && (
                <details className="space-y-3">
                  <summary>{t('服務設定')}</summary>
                  {client && <TunnelClient client={client} clients={clients} disabled={saving}
                    value={fields[executable] ?? ''}
                    onChange={value => {
                      mark(true);
                      setError('');
                      setFields(prev => ({ ...prev, [executable]: value }));
                    }} />}
                  {serviceFields.map(([key, label]) =>
                    input(key, label, fields[key] ?? '', value => setFields(prev => ({ ...prev, [key]: value })),
                      key === 'port' ? 'number' : 'text'),
                  )}
                  {external && <p className="muted text-xs">{c('external')}</p>}
                  {workEnabled && http && !initial.imported_from_autostart && (
                    <WakeFields value={wake} editing={!!initial.wake_origin}
                      onChange={value => { mark(true); setWake(value); setError(''); }} />
                  )}
                  {canEditProviders ? (
                    <>
                      {(client === 'openai' || repairHistory) && (
                        <div ref={historyField}>
                          <HistoryAccess disabled={saving} repair={repairHistory}
                            checked={repairHistory && history === undefined ? undefined : history !== '0'}
                            onChange={enabled => {
                              mark(true);
                              setProviders(prev => ({ ...prev, antigravity_enabled: enabled ? '1' : '0' }));
                            }} />
                        </div>
                      )}
                      <EgoProvider clients={clients} disabled={saving} value={providers.ego_browser_executable ?? ''}
                        onChange={value => {
                          mark(true);
                          setProviders(prev => ({ ...prev, ego_browser_executable: value }));
                        }} />
                      <details>
                        <summary className="cursor-pointer text-xs">{t('工具提供者設定')} · {c('advanced')}</summary>
                        <div className="mt-3 space-y-3">
                          {providerFields().map(([key, label]) =>
                            input(key, label, providers[key] ?? '', (value) => setProviders((prev) => ({ ...prev, [key]: value }))),
                          )}
                        </div>
                      </details>
                    </>
                  ) : (
                    <p className="text-xs text-[#86868B]">{t('工具提供者設定由原啟動檔管理。')}</p>
                  )}
                  {client &&
                    input(http ? 'cloudflare_tunnel_token' : 'openai_api_key', t('新憑證（留白表示保留，僅寫入加密檔案）'), secret, raw => {
                      setSecret(http ? (extractCloudflareTunnelToken(raw) ?? raw) : raw);
                    }, 'password')}
                  {channel.service_names.length > 0 && (
                    <Switch
                      label={onboardingPreview ? onboarding('previewStart') : t('開機自動啟動')}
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
              {error && (
                <p role="alert" ref={node => node?.scrollIntoView({ block: 'nearest' })} className="text-xs text-red-600 dark:text-red-400">
                  {error}
                </p>
              )}
            </div>
            <GlassDialogFooter className="mx-0!">
              <GlassDialogClose disabled={saving||grantBusy}>{grantOpen&&!dirty?t('關閉'):t('取消')}</GlassDialogClose>
              {(!grantOpen||dirty)&&<GlassDialogClose variant="solid" type="submit" disabled={saving || grantBusy || clients.installing || !initial}>
                {saving ? t('儲存中…') : t('確認儲存')}
              </GlassDialogClose>}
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
