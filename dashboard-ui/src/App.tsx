import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { AddChannelDialog } from './components/AddChannelDialog';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { ChannelsView } from './components/ChannelsView';
import { LoginView } from './components/LoginView';
import { OverviewView } from './components/OverviewView';
import { SessionsView } from './components/SessionsView';
import { TopBar, type TabKey } from './components/TopBar';
import { TrafficView } from './components/TrafficView';
import { GlassToaster, toast } from './components/liquid-glass/glass-toast';
import type { AuthState, ChannelView, OverviewSnapshot, RequestView } from './types';

const VALID_TABS = new Set<TabKey>(['overview', 'traffic', 'sessions', 'channels']);

function readHashTab(): TabKey {
  const raw = window.location.hash.replace(/^#\/?/, '') as TabKey;
  return VALID_TABS.has(raw) ? raw : 'overview';
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [snapshot, setSnapshot] = useState<OverviewSnapshot | null>(null);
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

  const loadAuth = useCallback(async (): Promise<AuthState> => {
    try {
      const state = await api.me();
      setAuth(state);
      return state;
    } catch {
      const fallback: AuthState = { configured: false, authenticated: false, lockout_remaining_ms: 0 };
      setAuth(fallback);
      return fallback;
    }
  }, []);

  useEffect(() => {
    void loadAuth();
  }, [loadAuth]);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await api.overview();
      setSnapshot(prev => ({
        ...data,
        recent_requests: prev?.recent_requests ?? [],
      }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuth(prev => (prev ? { ...prev, authenticated: false } : null));
      }
    }
  }, []);

  useEffect(() => {
    if (!auth?.authenticated) return;
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/stream');
      source.addEventListener('snapshot', event => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as OverviewSnapshot;
          setSnapshot(data);
          setConnected(true);
        } catch { /* Ignore malformed frame. */ }
      });
      source.onerror = () => {
        setConnected(false);
        source?.close();
        if (!closed) {
          retryTimer = window.setTimeout(() => {
            void api.me().then(state => {
              setAuth(state);
              if (state.authenticated) connect();
            }).catch(() => {
              retryTimer = window.setTimeout(connect, 2500);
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
  }, [auth?.authenticated]);

  const handleToggleFreeze = async (freeze: boolean) => {
    try {
      await api.setFreeze(freeze, freeze ? 'Dashboard emergency freeze' : undefined);
      await refreshOverview();
      if (freeze) toast.warning('已啟動全域急停');
      else toast.success('已解除全域凍結');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '急停操作失敗');
      throw err;
    }
  };

  const handleTogglePause = async (channelId: string, paused: boolean) => {
    try {
      await api.setChannelPaused(channelId, paused);
      await refreshOverview();
      toast(paused ? `已熔斷 ${channelId}` : `已恢復 ${channelId}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '更新通道狀態失敗');
    }
  };

  const handleToggleAutostart = async (channelId: string, autostart: boolean) => {
    try {
      await api.updateChannel(channelId, { autostart });
      await refreshOverview();
      toast.success(autostart ? '已加入開機自啟' : '已移出開機自啟');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '更新開機自啟失敗');
    }
  };

  const handleRotateSecret = async (ch: ChannelView, secret: string) => {
    try {
      const payload = ch.kind === 'http_cloudflare'
        ? { cloudflare_tunnel_token: secret }
        : { openai_api_key: secret };
      await api.updateChannel(ch.channel_id, payload);
      await refreshOverview();
      toast.success('已透過 DPAPI 加密更新');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'DPAPI 寫入失敗');
    }
  };

  const handleServiceAction = async (channelId: string, action: 'start' | 'stop' | 'restart') => {
    const label = action === 'start' ? '啟動' : action === 'stop' ? '停止' : '重啟';
    await toast.promise(
      api.controlService(channelId, action).then(() => refreshOverview()),
      {
        loading: `${label} ${channelId}`,
        success: `已${label} ${channelId}`,
        error: err => (err instanceof ApiError ? err.message : `${label}失敗`),
      },
    );
  };

  const handleDeleteChannel = async (channelId: string) => {
    try {
      await api.deleteChannel(channelId);
      await refreshOverview();
      toast.success(`已移除 ${channelId}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '移除失敗');
    }
  };

  const handleImportAutostart = async () => {
    try {
      const res = await api.importAutostart();
      await refreshOverview();
      toast.success(`已匯入 ${res.imported.length} 個通道`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '匯入失敗');
    }
  };

  const handleCloseContext = async (contextId: string, backendInstance: string) => {
    try {
      await api.closeContext(contextId, backendInstance, true);
      toast.success('已派發關閉 Session 指令');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '關閉 Session 失敗');
    }
  };

  const handleCancelJob = async (jobId: string, backendInstance: string) => {
    try {
      await api.cancelJob(jobId, backendInstance);
      toast.warning('已派發取消工作指令');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '取消工作失敗');
    }
  };

  const handleDisconnectMcp = async (backendInstance: string, serverId: string, instanceId: string) => {
    try {
      await api.disconnectMcp(backendInstance, serverId, instanceId);
      toast.success(`已斷開 ${serverId}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '斷開下游連線失敗');
    }
  };

  const handleSystemShutdown = async () => {
    try {
      await api.systemShutdown();
      toast.warning('已啟動維護停機');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '維護停機失敗');
    }
  };

  const handleLogout = async () => {
    try { await api.logout(); } finally {
      setSnapshot(null);
      setConnected(false);
      setAuth(prev => (prev ? { ...prev, authenticated: false, username: undefined, csrf_token: undefined } : null));
    }
  };

  const frozen = Boolean(snapshot?.control_state.global_freeze);

  return (
    <>
      <AmbientBackdrop frozen={frozen} />
      <GlassToaster side="bottom" align="end" title="通知" labels={{ less: '收合', clear: '清除' }} />

      {!auth ? (
        <div className="grid h-dvh place-items-center text-xs text-white/55">正在檢查驗證狀態...</div>
      ) : !auth.authenticated ? (
        <LoginView
          auth={auth}
          onRecheck={loadAuth}
          onAuthenticated={username => {
            setAuth(prev => (prev ? { ...prev, authenticated: true, username } : { configured: true, authenticated: true, lockout_remaining_ms: 0, username }));
          }}
        />
      ) : (
        <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <TopBar
            tab={tab}
            onTabChange={handleTabChange}
            frozen={frozen}
            connected={connected}
            onToggleFreeze={handleToggleFreeze}
            onOpenAddChannel={() => setAddOpen(true)}
            onSystemShutdown={handleSystemShutdown}
            onLogout={handleLogout}
          />

          <main className="flex min-h-0 flex-col overflow-hidden">
            {!snapshot ? (
              <div className="grid flex-1 place-items-center text-xs text-white/55">正在同步即時監控資料...</div>
            ) : tab === 'overview' ? (
              <OverviewView
                snapshot={snapshot}
                onToggleChannelPause={handleTogglePause}
                onServiceAction={handleServiceAction}
                onSelectRequest={req => {
                  setSelectedRequest(req);
                  setTab('traffic');
                }}
              />
            ) : tab === 'traffic' ? (
              <TrafficView
                channels={snapshot.channels}
                liveRequests={snapshot.recent_requests ?? []}
                initialSelected={selectedRequest}
                onPauseChannel={chId => handleTogglePause(chId, true)}
                onCloseContext={handleCloseContext}
              />
            ) : tab === 'sessions' ? (
              <SessionsView
                snapshot={snapshot}
                onCloseContext={handleCloseContext}
                onCancelJob={handleCancelJob}
                onDisconnectMcp={handleDisconnectMcp}
              />
            ) : (
              <ChannelsView
                channels={snapshot.channels}
                onOpenAdd={() => setAddOpen(true)}
                onImportAutostart={handleImportAutostart}
                onTogglePause={handleTogglePause}
                onToggleAutostart={handleToggleAutostart}
                onRotateSecret={handleRotateSecret}
                onServiceAction={handleServiceAction}
                onDeleteChannel={handleDeleteChannel}
              />
            )}
          </main>

          <AddChannelDialog
            open={addOpen}
            onOpenChange={setAddOpen}
            onCreated={() => { void refreshOverview(); }}
          />
        </div>
      )}
    </>
  );
}
