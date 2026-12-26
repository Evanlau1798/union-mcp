import {useChannelImpact} from './components/ChannelImpact';
import { t, applyLanguage, languageState, useLanguage } from '@/i18n';
import { GlassAppearance } from './components/liquid-glass/appearance';
import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshIcon, WifiDisconnected01Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { sweepAction } from './components/liquid-glass/glass-action-button';
import { api, ApiError } from './api';
import { AvailableChannels } from './components/ChannelRecovery';
import { SetupSession } from './onboarding/SetupSession';
import { AddChannelDialog } from './components/AddChannelDialog';
import { ChannelsView, ChannelList } from './components/ChannelsView';
import { LoginView } from './components/LoginView';
import { OverviewView } from './components/OverviewView';
import { SessionsView } from './components/SessionsView';
import { SettingsPage } from './components/SettingsPage';
import { SettingsView } from './components/SettingsView';
import { SystemEndedScreen, type EndedState } from './components/SystemEndedScreen';
import { NavigationContext, tabs, useDashboardNavigation } from './navigation';
import { TopBar } from './components/TopBar';
import { TrafficView } from './components/TrafficView';
import { TablePage } from './components/TablePage';
import { GlassButton, GlassCard } from './components/liquid-glass';
import { GlassToaster, toast } from './components/liquid-glass/glass-toast';
import { authSweepColors, useSlide } from './motion';
import { pendingRestart, restartResult } from './useRestart';
import { useKeyboardViewport } from './useKeyboardViewport';
import { useTheme } from './theme';
import { WorkView } from './work/WorkView';
import { onboardingPreview, workEnabled } from './features';
import { label as onboarding } from './onboarding/words';
import { clearChannelProgress } from './onboarding/flow';
import type { AuthState, OverviewSnapshot } from './types';

export function App() {
  useKeyboardViewport();
  const { theme, preference, setTheme, toggleTheme } = useTheme();
  const { resolved } = useLanguage();
  useEffect(() => { document.documentElement.lang = resolved; }, [resolved]);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [ended, setEnded] = useState<EndedState | null>(null);
  const [snapshot, setSnapshot] = useState<OverviewSnapshot | null>(null);
  const [streamError, setStreamError] = useState(false);
  const [connected, setConnected] = useState(false);
  const [workRevision, setWorkRevision] = useState<number | null>(null);
  const navigation = useDashboardNavigation(!!snapshot && !!auth?.authenticated);
  const { navigate: handleTabChange, clearVisits, entry: { visit: { tab } } } = navigation;
  const page = useSlide(tabs.indexOf(tab));
  const source=navigation.entry.setup?.flow.source;
  const adding=typeof source==='object'
    ? snapshot?.channels.find(c=>c.channel_id===source.channel_id&&c.created_at===source.created_at)
    : source;
  const setupTrigger = useRef<HTMLElement | null>(null);
  function openSetup(entry: NonNullable<typeof adding>) {
    const current = document.activeElement;
    setupTrigger.current = current instanceof HTMLElement && current !== document.body ? current : null;
    navigation.openSetup(entry);
  }

  useEffect(() => {
    if (!auth?.authenticated) {
      applyLanguage();
      const sync = () => applyLanguage();
      window.addEventListener('languagechange', sync);
      return () => window.removeEventListener('languagechange', sync);
    }
    if (['localhost', '127.0.0.1'].includes(location.hostname)) {
      void api.siteTheme(preference).catch(() => { /* Optional website integration. */ });
    }
  }, [auth?.authenticated, preference]);

  const markUnauthorized = useCallback(() => {
    setLoggingOut(false);
    clearVisits();
    setSnapshot(null);
    setConnected(false);
    setAuth(prev => (prev ? { ...prev, authenticated: false, username: undefined, csrf_token: undefined } : null));
  }, [clearVisits]);

  const loadAuth = useCallback(async (): Promise<AuthState | null> => {
    try {
      const state = await api.me();
      setConnectionError(null);
      setEnded(null);
      setAuth(state);
      if (!state.authenticated) {
        const result = restartResult(state.boot_id);
        if (result === 'complete') toast.success(t('所有線路與控制台已重啟，請重新登入。'));
        if (result === 'unconfirmed') toast.warning(t('控制台已連線，請登入確認各線路狀態。'));
      }
      return state;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t('無法連線至本機 Dashboard 服務，請確認服務已啟動。');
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
    if (!auth?.authenticated || ended || loggingOut) return;
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | undefined;
    let failCount = 0;

    const connect = () => {
      if (closed) return;
      source = new EventSource('/api/stream');
      const stream = source;
      const refreshLanguage = () => {
        const initial = languageState();
        void api.language().then(state => {
          if (!closed && source === stream && initial === languageState()) applyLanguage(state);
        }).catch(() => {
          if (!closed && source === stream) toast.warning(t('無法讀取語言偏好'));
        });
      };
      stream.addEventListener('language', event => {
        if (closed || source !== stream) return;
        try { applyLanguage(JSON.parse(event.data)); } catch { /* Ignore malformed frame. */ }
      });
      if (workEnabled) stream.addEventListener('work', event => {
        if (closed || source !== stream) return;
        try {
          const { revision } = JSON.parse(event.data);
          if (Number.isSafeInteger(revision)) setWorkRevision(revision);
        } catch { /* Ignore malformed frame. */ }
      });
      if (failCount) stream.onopen = () => { refreshLanguage(); setWorkRevision(null); };
      else refreshLanguage();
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
              if (closed) return;
              if (!state.authenticated) {
                if (pendingRestart()) return location.reload();
                markUnauthorized();
                return;
              }
              setAuth(state);
              connect();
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
  }, [auth?.authenticated, ended, loggingOut, markUnauthorized]);

  const handleApiError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      markUnauthorized();
      toast.warning(t('登入已過期，請重新登入'));
      return;
    }
    toast.error(err instanceof ApiError ? err.message : fallback);
  };

  const handleToggleFreeze = async (freeze: boolean) => {
    try {
      await api.setFreeze(freeze, freeze ? '管理員於設定頁啟動全域急停' : undefined);
      await refreshOverview();
      if (freeze) toast.warning(t('已啟動全域急停'));
      else toast.success(t('已解除全域急停'));
    } catch (err) {
      handleApiError(err, t('急停操作失敗'));
      throw err;
    }
  };

  const impact=useChannelImpact(snapshot?.channels);
  const handleTogglePause = async (channelId: string, paused: boolean) => {
    try {
      const scope=await impact.ask(channelId,paused?'pause':'resume');
      if(!scope)return;
      await api.setChannelPaused(channelId, paused,scope);
      await refreshOverview();
      toast(paused ? t('已熔斷通道 {0}', channelId) : t('已恢復通道 {0} 放行', channelId));
    } catch (err) {
      handleApiError(err, t('更新通道熔斷狀態失敗'));
      throw err;
    }
  };

  const handleEditChannel=async(id:string,patch:Record<string,unknown>)=>{
    try{const result=await api.updateChannel(id,patch);await refreshOverview();toast.success(result.channel.config.requires_restart?t('已儲存；連線參數與憑證需重啟後套用。'):t('已儲存。'));}
    catch(err){handleApiError(err,t('修改通道失敗'));throw err;}
  };

  const handleServiceAction = async (channelId: string, action: 'start' | 'stop' | 'restart') => {
    const label = action === 'start' ? t('啟動') : action === 'stop' ? t('停止') : t('重啟');
    try {
      const scope=await impact.ask(channelId,action);
      if(!scope)return;
      await toast.promise(
        api.controlService(channelId, action,scope).then(() => refreshOverview()),
        {
          loading: t('正在{0} {1}...', label, channelId),
          success: t('已{0} {1}', label, channelId),
          error: err => (err instanceof ApiError ? err.message : t('{0}失敗', label)),
        },
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) markUnauthorized();
    }
  };

  const handleDeleteChannel = async (channelId: string) => {
    try {
      const scope=await impact.ask(channelId,'delete');
      if(!scope)return;
      await api.deleteChannel(channelId,scope);
      clearChannelProgress(channelId);
      await refreshOverview();
      toast.success(t('已移除通道 {0}', channelId));
    } catch (err) {
      handleApiError(err, t('移除通道失敗'));
    }
  };

  const handleImportAutostart = async () => {
    try {
      const res = await api.importAutostart();
      await refreshOverview();
      if (res.imported.length > 0) {
        toast.success(t('已匯入 {0} 個通道', res.imported.length));
      } else {
        toast.info(t('沒有新的可匯入通道（略過 {0} 項已納管或系統服務）', res.skipped.length));
      }
    } catch (err) {
      handleApiError(err, t('匯入自啟動設定失敗'));
    }
  };

  const handleCloseContext = async (contextId: string, backendInstance: string) => {
    try {
      await api.closeContext(contextId, backendInstance, true);
      await refreshOverview();
      toast.success(t('已派發強制關閉工作階段指令'));
    } catch (err) {
      handleApiError(err, t('關閉工作階段失敗'));
    }
  };

  const handleCancelJob = async (jobId: string, backendInstance: string) => {
    try {
      await api.cancelJob(jobId, backendInstance);
      await refreshOverview();
      toast.warning(t('已派發強制取消背景工作指令'));
    } catch (err) {
      handleApiError(err, t('取消背景工作失敗'));
    }
  };

  const handleDisconnectMcp = async (backendInstance: string, serverId: string, instanceId: string) => {
    try {
      await api.disconnectMcp(backendInstance, serverId, instanceId);
      await refreshOverview();
      toast.success(t('已派發斷開 {0} 指令', serverId));
    } catch (err) {
      handleApiError(err, t('斷開下游連線失敗'));
    }
  };

  const handleSystemShutdown = async () => {
    try {
      await api.systemShutdown();
      setEnded('shutdown');
      setConnected(false);
    } catch (err) {
      handleApiError(err, t('維護停機失敗'));
    }
  };
  const handleSystemUninstallAccepted = (requestedRemoveData: boolean) => {
    setEnded(requestedRemoveData ? 'uninstall-clean' : 'uninstall-keep');
    setConnected(false);
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await sweepAction({
        at: { x: innerWidth / 2, y: innerHeight / 2 },
        from: 'center',
        colors: authSweepColors,
        tune: { look: 'band', gather: 130, hold: 0, strike: 0, snap: 0, run: 740, wake: 140, line: 12, dots: 0.18 },
        work: api.logout(),
        change: () => flushSync(markUnauthorized),
      });
    } catch {
      markUnauthorized();
      toast.warning(t('無法確認伺服器是否已登出，請檢查連線。'));
    }
  };

  const frozen = Boolean(snapshot?.control_state.global_freeze);

  return (
    <GlassAppearance value={theme}>
      <GlassToaster side={tab === 'work' ? 'top' : 'bottom'} align="end" title={t('通知')} labels={{ less: t('收合'), clear: t('清除') }} />

      {ended ? (
        <SystemEndedScreen state={ended} onRecheck={() => void loadAuth()} />
      ) : connectionError && !auth ? (
        <div className="grid h-dvh place-items-center p-6">
          <GlassCard className="flex w-full max-w-md flex-col items-center gap-4 p-7 text-center">
            <div className="flex size-11 items-center justify-center rounded-2xl bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]">
              <HugeiconsIcon icon={WifiDisconnected01Icon} className="size-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t('無法連線至本機 Dashboard 服務')}
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                {connectionError} {onboardingPreview ? onboarding('previewOpen') : t('若已執行維護停機，可透過 Windows 開始功能表「Union MCP」重新啟動。')}
              </p>
            </div>
            <GlassButton
              size="md"
              material="tinted"
              className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
              icon={<HugeiconsIcon icon={RefreshIcon} />}
              onClick={() => void loadAuth()}
            >
              {t('重新連線')}
            </GlassButton>
          </GlassCard>
        </div>
      ) : !auth ? (
        <div className="grid h-dvh place-items-center text-xs text-[#6E6E73] dark:text-[#98989D]">
          {t('正在檢查本機驗證狀態...')}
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
        <div inert={loggingOut} className="relative h-dvh w-full overflow-hidden">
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
            onOpenAddChannel={() => openSetup('choose')}
            onLogout={handleLogout}
          />

          <NavigationContext.Provider value={navigation}>
          <SetupSession>
          <AvailableChannels.Provider value={{ channels:snapshot?.channels ?? [], run:handleServiceAction, edit:handleEditChannel }}>
          {impact.dialog}
          <main className={`h-full w-full overflow-hidden ${tab === 'traffic' ? 'pb-[var(--bottom-nav-offset)]' : ''}`}>
            <div ref={page} className="h-full w-full">
            {!snapshot ? (
              <div className="grid h-full place-items-center p-6">
                <div className="flex flex-col items-center gap-3 text-center">
                  <span className="text-xs text-[#6E6E73] dark:text-[#98989D]">
                    {streamError ? t('無法取得即時監控串流，請檢查本機服務狀態。') : t('正在同步即時監控資料...')}
                  </span>
                  {streamError ? (
                    <GlassButton size="sm" material="clear" icon={<HugeiconsIcon icon={RefreshIcon} />} onClick={() => void refreshOverview()}>
                      {t('手動重試')}
                    </GlassButton>
                  ) : null}
                </div>
              </div>
            ) : <>
              <TablePage name="overview" navigation={navigation}>
                <OverviewView revision={workRevision}
                  snapshot={snapshot}
                  onSelectRequest={request => handleTabChange('traffic', {request})}
                  onOpenTraffic={channel => handleTabChange('traffic',channel?{channel}:undefined)}
                  onService={handleServiceAction} onPause={handleTogglePause}
                  onTool={tool => handleTabChange('traffic', {tool})}
                  onOpenChannels={() => navigation.openGroup('connections')}
                  onResume={openSetup}
                  onConnect={resume => openSetup(resume ? 'continue' : 'first')}
                  onOpenSessions={() => handleTabChange('sessions')}
                />
              </TablePage>
              <TablePage name="traffic" navigation={navigation}>
                <TrafficView snapshot={snapshot} connected={connected}
                  onUnauthorized={markUnauthorized}
                />
              </TablePage>
              <TablePage name="sessions" navigation={navigation}>
                <SessionsView snapshot={snapshot} connected={connected} />
              </TablePage>
              {tab === 'channels' && (
                <div className="h-full" data-current="">
                  <ChannelsView
                    channels={snapshot.channels}
                    instances={snapshot.instances}
                    onNavigate={(channel,tab) => handleTabChange(tab, {channel})}
                    onPause={handleTogglePause}
                    onOpenAdd={channel => openSetup(channel ?? 'choose')}
                    onImportAutostart={handleImportAutostart}
                    onEditChannel={handleEditChannel}
                    onServiceAction={handleServiceAction}
                    onDeleteChannel={handleDeleteChannel}
                    onOpenSettings={() => navigation.openGroup('advanced')}
                  />
                </div>
              )}
              {workEnabled && tab === 'work' && <WorkView revision={workRevision} onUnauthorized={markUnauthorized}
                location={navigation.entry.work} open={navigation.openWork} session={navigation.homes.work.filters} />}
              <SettingsPage active={tab === 'settings'}>
                <SettingsView
                  connections={<ChannelList
                    channels={snapshot.channels}
                    instances={snapshot.instances}
                    onNavigate={(channel,tab) => handleTabChange(tab, {channel})}
                    onPause={handleTogglePause}
                    onOpenAdd={channel => openSetup(channel ?? 'choose')}
                    onImportAutostart={handleImportAutostart}
                    onEditChannel={handleEditChannel}
                    onServiceAction={handleServiceAction}
                    onDeleteChannel={handleDeleteChannel}
                    onOpenSettings={() => navigation.openGroup('advanced')}
                  />}
                  auth={auth}
                  onLogout={handleLogout}
                  theme={preference}
                  onThemeChange={setTheme}
                  snapshot={snapshot}
                  onToggleFreeze={handleToggleFreeze}
                  onToggleChannelPause={handleTogglePause}
                  onCloseContext={handleCloseContext}
                  onCancelJob={handleCancelJob}
                  onDisconnectMcp={handleDisconnectMcp}
                  onSystemShutdown={handleSystemShutdown}
                  onSystemUninstallAccepted={handleSystemUninstallAccepted}
                />
              </SettingsPage>
            </>}
            </div>
          </main>
          <AddChannelDialog reportToWelcome
            open={!!adding} first={adding === 'first' || adding === 'continue'}
            continueDraft={adding === 'continue'} resume={typeof adding === 'object' ? adding : undefined}
            channels={snapshot?.channels ?? []}
            onOpenChange={open => { if (!open) navigation.closeSetup(); }}
            finalFocus={() => setupTrigger.current?.isConnected ? setupTrigger.current : null}
            onRequest={request => handleTabChange('traffic', {request})}
            onCreated={() => {
              void refreshOverview();
            }}
          />
          </AvailableChannels.Provider>
          </SetupSession>
          </NavigationContext.Provider>
        </div>
      )}
    </GlassAppearance>
  );
}
