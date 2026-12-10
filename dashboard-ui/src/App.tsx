import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshIcon, ShutDownIcon, WifiDisconnected01Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { api, ApiError } from './api';
import { AddChannelDialog } from './components/AddChannelDialog';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { ChannelsView } from './components/ChannelsView';
import { LoginView } from './components/LoginView';
import { OverviewView } from './components/OverviewView';
import { SessionsView } from './components/SessionsView';
import { SettingsView } from './components/SettingsView';
import { TopBar, type TabKey } from './components/TopBar';
import { TrafficView } from './components/TrafficView';
import { GlassButton, GlassCard } from './components/liquid-glass';
import { GlassToaster, toast } from './components/liquid-glass/glass-toast';
import { useTheme } from './theme';
import type { AuthState, ChannelView, OverviewSnapshot, RequestView } from './types';

const VALID_TABS = new Set<TabKey>(['overview', 'traffic', 'sessions', 'channels', 'settings']);

function readHashTab(): TabKey {
  const raw = window.location.hash.replace(/^#\/?/, '') as TabKey;
  return VALID_TABS.has(raw) ? raw : 'overview';
}

export function App() {
  const { theme, setTheme, toggleTheme } = useTheme();
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [snapshot, setSnapshot] = useState<OverviewSnapshot | null>(null);
  const [streamError, setStreamError] = useState(false);
  const [connected, setConnected] = useState(false);
  const [tab, setTab] = useState<TabKey>(() => readHashTab());
  const [selectedRequest, setSelectedRequest] = useState<RequestView | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => {
    const onHashChange = () => setTab(readHashTab());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleTabChange = useCallback((next: TabKey) => {
    setTab(next);
    const targetHash = `#${next}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash);
    }
  }, []);

  const markUnauthorized = useCallback(() => {
    setSnapshot(null);
    setConnected(false);
    setAuth(prev => (prev ? { ...prev, authenticated: false, username: undefined, csrf_token: undefined } : null));
  }, []);

  const loadAuth = useCallback(async (): Promise<AuthState | null> => {
    try {
      const state = await api.me();
      setConnectionError(null);
      setShutdownDone(false);
      setAuth(state);
      return state;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '無法連線至本機 Dashboard 服務，請確認服務已啟動。';
      setConnectionError(msg);
      return null;
    }
  }, []);

  useEffect(() => {
    void loadAuth();
  }, [loadAuth]);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await api.overview();
      setStreamError(false);
      setSnapshot(prev => ({
        ...data,
        recent_requests: prev?.recent_requests ?? [],
      }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        markUnauthorized();
      }
    }
  }, [markUnauthorized]);

  useEffect(() => {
    if (!auth?.authenticated || shutdownDone) return;
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | undefined;
    let failCount = 0;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/stream');
      source.addEventListener('snapshot', event => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as OverviewSnapshot;
          failCount = 0;
          setStreamError(false);
          setSnapshot(data);
          setConnected(true);
        } catch { /* Ignore malformed frame. */ }
      });
      source.onerror = () => {
        setConnected(false);
        source?.close();
        failCount += 1;
        if (failCount >= 2) setStreamError(true);
        if (!closed) {
          retryTimer = window.setTimeout(() => {
            void api.me().then(state => {
              setAuth(state);
              if (state.authenticated) connect();
            }).catch(() => {
              if (!closed) retryTimer = window.setTimeout(connect, 2500);
            });
          }, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      source?.close();
      setConnected(false);
    };
  }, [auth?.authenticated, shutdownDone]);

  const handleApiError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      markUnauthorized();
      toast.warning('登入已過期，請重新登入');
      return;
    }
    toast.error(err instanceof ApiError ? err.message : fallback);
  };

  const handleToggleFreeze = async (freeze: boolean) => {
    try {
      await api.setFreeze(freeze, freeze ? '管理員於設定頁啟動全域急停' : undefined);
      await refreshOverview();
      if (freeze) toast.warning('已啟動全域急停');
      else toast.success('已解除全域急停');
    } catch (err) {
      handleApiError(err, '急停操作失敗');
      throw err;
    }
  };

  const handleTogglePause = async (channelId: string, paused: boolean) => {
    try {
      await api.setChannelPaused(channelId, paused);
      await refreshOverview();
      toast(paused ? `已熔斷通道 ${channelId}` : `已恢復通道 ${channelId} 放行`);
    } catch (err) {
      handleApiError(err, '更新通道熔斷狀態失敗');
      throw err;
    }
  };

  const handleToggleAutostart = async (channelId: string, autostart: boolean) => {
    try {
      await api.updateChannel(channelId, { autostart });
      await refreshOverview();
      toast.success(autostart ? '已加入開機自動啟動' : '已移出開機自動啟動');
    } catch (err) {
      handleApiError(err, '更新開機自啟失敗');
      throw err;
    }
  };

  const handleRotateSecret = async (ch: ChannelView, secret: string) => {
    try {
      const payload = ch.kind === 'http_cloudflare'
        ? { cloudflare_tunnel_token: secret }
        : { openai_api_key: secret };
      await api.updateChannel(ch.channel_id, payload);
      await refreshOverview();
      toast.success('已透過 Windows DPAPI 加密儲存，請重啟該通道服務套用');
    } catch (err) {
      handleApiError(err, '加密寫入憑證失敗');
      throw err;
    }
  };

  const handleServiceAction = async (channelId: string, action: 'start' | 'stop' | 'restart') => {
    const label = action === 'start' ? '啟動' : action === 'stop' ? '停止' : '重啟';
    try {
      await toast.promise(
        api.controlService(channelId, action).then(() => refreshOverview()),
        {
          loading: `正在${label} ${channelId}...`,
          success: `已${label} ${channelId}`,
          error: err => (err instanceof ApiError ? err.message : `${label}失敗`),
        },
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) markUnauthorized();
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    try {
      await api.deleteChannel(channelId);
      await refreshOverview();
      toast.success(`已移除通道 ${channelId}`);
    } catch (err) {
      handleApiError(err, '移除通道失敗');
    }
  };

  const handleImportAutostart = async () => {
    try {
      const res = await api.importAutostart();
      await refreshOverview();
      if (res.imported.length > 0) {
        toast.success(`已匯入 ${res.imported.length} 個通道`);
      } else {
        toast.info(`沒有新的可匯入通道（略過 ${res.skipped.length} 項已納管或系統服務）`);
      }
    } catch (err) {
      handleApiError(err, '匯入自啟動設定失敗');
    }
  };

  const handleCloseContext = async (contextId: string, backendInstance: string) => {
    try {
      await api.closeContext(contextId, backendInstance, true);
      await refreshOverview();
      toast.success('已派發強制關閉工作階段指令');
    } catch (err) {
      handleApiError(err, '關閉工作階段失敗');
    }
  };

  const handleCancelJob = async (jobId: string, backendInstance: string) => {
    try {
      await api.cancelJob(jobId, backendInstance);
      await refreshOverview();
      toast.warning('已派發強制取消背景工作指令');
    } catch (err) {
      handleApiError(err, '取消背景工作失敗');
    }
  };

  const handleDisconnectMcp = async (backendInstance: string, serverId: string, instanceId: string) => {
    try {
      await api.disconnectMcp(backendInstance, serverId, instanceId);
      await refreshOverview();
      toast.success(`已派發斷開 ${serverId} 指令`);
    } catch (err) {
      handleApiError(err, '斷開下游連線失敗');
    }
  };

  const handleSystemShutdown = async () => {
    try {
      await api.systemShutdown();
      setShutdownDone(true);
      setConnected(false);
    } catch (err) {
      handleApiError(err, '維護停機失敗');
    }
  };

  const handleLogout = async () => {
    try { await api.logout(); } finally {
      markUnauthorized();
    }
  };

  const frozen = Boolean(snapshot?.control_state.global_freeze);
  const navVars = { '--nav-offset': frozen ? '132px' : '76px' } as CSSProperties;

  return (
    <>
      <AmbientBackdrop frozen={frozen} />
      <GlassToaster side="bottom" align="end" title="通知" labels={{ less: '收合', clear: '清除' }} />

      {shutdownDone ? (
        <div className="grid h-dvh place-items-center p-6">
          <GlassCard className="flex w-full max-w-md flex-col items-center gap-4 p-7 text-center">
            <div className="flex size-11 items-center justify-center rounded-2xl bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]">
              <HugeiconsIcon icon={ShutDownIcon} className="size-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                Dashboard 與工作列圖示已安全停機
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                所有運作中的 MCP 通道未受影響。您現在可以關閉此瀏覽器分頁；日後若需重新開啟，請點選 Windows 開始功能表的「Union MCP」。
              </p>
            </div>
            <GlassButton size="md" material="clear" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void loadAuth()}>
              檢查是否已重新啟動
            </GlassButton>
          </GlassCard>
        </div>
      ) : connectionError && !auth ? (
        <div className="grid h-dvh place-items-center p-6">
          <GlassCard className="flex w-full max-w-md flex-col items-center gap-4 p-7 text-center">
            <div className="flex size-11 items-center justify-center rounded-2xl bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]">
              <HugeiconsIcon icon={WifiDisconnected01Icon} className="size-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                無法連線至本機 Dashboard 服務
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                {connectionError} 若已執行維護停機，可透過 Windows 開始功能表「Union MCP」重新啟動。
              </p>
            </div>
            <GlassButton
              size="md"
              material="tinted"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
              icon={<HugeiconsIcon icon={RefreshIcon} />}
              onClick={() => void loadAuth()}
            >
              重新連線
            </GlassButton>
          </GlassCard>
        </div>
      ) : !auth ? (
        <div className="grid h-dvh place-items-center text-xs text-[#6E6E73] dark:text-[#98989D]">
          正在檢查本機驗證狀態...
        </div>
      ) : !auth.authenticated ? (
        <LoginView
          auth={auth}
          theme={theme}
          onToggleTheme={toggleTheme}
          onRecheck={loadAuth}
          onAuthenticated={username => {
            setAuth(prev => (prev ? { ...prev, authenticated: true, username } : { configured: true, authenticated: true, lockout_remaining_ms: 0, username }));
          }}
        />
      ) : (
        <div className="relative h-dvh w-full overflow-hidden" style={navVars}>
          <TopBar
            tab={tab}
            onTabChange={handleTabChange}
            theme={theme}
            onToggleTheme={toggleTheme}
            username={auth.username}
            frozen={frozen}
            freezeReason={snapshot?.control_state.freeze_reason}
            connected={connected}
            onUnfreeze={() => handleToggleFreeze(false)}
            onOpenAddChannel={() => setAddOpen(true)}
            onLogout={handleLogout}
          />

          <main className="h-full w-full overflow-hidden">
            {!snapshot ? (
              <div className="grid h-full place-items-center p-6 pt-[var(--nav-offset)]">
                <div className="flex flex-col items-center gap-3 text-center">
                  <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                    {streamError ? '無法取得即時監控串流，請檢查本機服務狀態。' : '正在同步即時監控資料...'}
                  </span>
                  {streamError ? (
                    <GlassButton size="sm" material="clear" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void refreshOverview()}>
                      手動重試
                    </GlassButton>
                  ) : null}
                </div>
              </div>
            ) : tab === 'overview' ? (
              <OverviewView
                snapshot={snapshot}
                onSelectRequest={req => {
                  setSelectedRequest(req);
                  handleTabChange('traffic');
                }}
                onOpenTraffic={() => handleTabChange('traffic')}
                onOpenChannels={() => handleTabChange('channels')}
                onOpenSessions={() => handleTabChange('sessions')}
              />
            ) : tab === 'traffic' ? (
              <TrafficView
                channels={snapshot.channels}
                liveRequests={snapshot.recent_requests ?? []}
                initialSelected={selectedRequest}
                onConsumeInitialSelected={() => setSelectedRequest(null)}
                onUnauthorized={markUnauthorized}
                onOpenSettings={() => handleTabChange('settings')}
              />
            ) : tab === 'sessions' ? (
              <SessionsView
                snapshot={snapshot}
                onOpenSettings={() => handleTabChange('settings')}
              />
            ) : tab === 'channels' ? (
              <ChannelsView
                channels={snapshot.channels}
                instances={snapshot.instances}
                onOpenAdd={() => setAddOpen(true)}
                onImportAutostart={handleImportAutostart}
                onToggleAutostart={handleToggleAutostart}
                onRotateSecret={handleRotateSecret}
                onServiceAction={handleServiceAction}
                onDeleteChannel={handleDeleteChannel}
                onOpenSettings={() => handleTabChange('settings')}
              />
            ) : (
              <SettingsView
                auth={auth}
                theme={theme}
                onThemeChange={setTheme}
                snapshot={snapshot}
                onToggleFreeze={handleToggleFreeze}
                onToggleChannelPause={handleTogglePause}
                onCloseContext={handleCloseContext}
                onCancelJob={handleCancelJob}
                onDisconnectMcp={handleDisconnectMcp}
                onSystemShutdown={handleSystemShutdown}
              />
            )}
          </main>

          <AddChannelDialog
            open={addOpen}
            onOpenChange={setAddOpen}
            onCreated={() => {
              void refreshOverview();
            }}
          />
        </div>
      )}
    </>
  );
}
