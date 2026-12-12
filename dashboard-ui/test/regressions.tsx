import { GlassAppearance } from '../src/components/liquid-glass/appearance';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { api, ApiError } from '../src/api';
import { TrafficView } from '../src/components/TrafficView';
import { TopBar, type TabKey } from '../src/components/TopBar';
import { VersionPanel } from '../src/components/VersionPanel';
import { useTheme } from '../src/theme';
import type { RequestView, ChannelView } from '../src/types';
import '../src/index.css';

const requests: Array<{ params: unknown; resolve: (value: { requests: RequestView[]; total: number }) => void; reject: (error: unknown) => void }> = [];
let honorAbort = false;
api.requests = (params, signal) => !params.search&&!params.channelId?Promise.resolve({requests:live,total:live.length}):new Promise((resolve, reject) => {
  requests.push({ params, resolve, reject });
  if (honorAbort) signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
});
let unauthorized = 0;
let root = createRoot(document.getElementById('root')!);
let live: RequestView[] = [];
let withHeader = false;
let tab: TabKey = 'traffic';
let freezeReason: string | null = null;
const onUnauthorized = () => { unauthorized += 1; };
const channels = [{ channel_id: 'long', config:{},name: 'Local stdio (union-production-openai-state)' }] as ChannelView[];
const row = (id: string): RequestView => ({
  seq: 1, request_id: id, backend_instance: 'fixture', channel_id: 'long', channel_name: channels[0].name, transport: 'stdio',
  tool: id, action: null, status: 'completed', started_at: 1,
  finished_at: 2, duration_ms: 1, target_summary: id, response_bytes: 0, context_id: null, operation_id: null,
  args_preview: '{}', result_preview: null, error_code: null, has_images: false,
});
function ThemeControls({children}:{children:ReactNode}) {
  const { theme, setTheme, toggleTheme } = useTheme();
  Object.assign(window, { themeTest: { set: setTheme, theme } });
  return <GlassAppearance value={theme}><button id="theme-toggle" className="transition-colors bg-white dark:bg-black" onClick={toggleTheme}>{theme}</button>{children}</GlassAppearance>;
}
const render = () => flushSync(() => root.render(<ThemeControls>
  {withHeader && <TopBar tab={tab} onTabChange={next => { tab = next; render(); }} theme="dark" onToggleTheme={() => {}}
    connected frozen={freezeReason !== null} freezeReason={freezeReason} onUnfreeze={async () => {}} onOpenAddChannel={() => {}} onLogout={async () => {}} />}
  <main style={{ height: '800px', '--nav-offset': withHeader ? undefined : '0px' } as React.CSSProperties}>
    {tab === 'overview' ? <div className="page-scroll h-full overflow-y-auto"><div style={{ height: 2400 }} /></div> :
    <TrafficView target={{}} channels={channels} liveRequests={live} initialSelected={null}
      onConsumeInitialSelected={() => {}} onUnauthorized={onUnauthorized} />}
  </main>
</ThemeControls>));

Object.assign(window, { dashboardTest: {
  versions() {
    let checks = 0;
    const current = { version: '1.0.0', service_version: '1.0.0', commit: null, dirty: false, job: null, can_install: false };
    const base = { repository: 'fixture', installed_commit: 'a'.repeat(40) };
    api.version = async () => ({ ...current, check: checks
      ? { ...base, status: 'current', checked_at: new Date().toISOString() }
      : { ...base, status: 'unavailable' } });
    api.checkVersion = async () => {
      checks++;
      return checks === 1 ? api.version() : { ...current, check: { ...base, status: 'unavailable', checked_at: new Date().toISOString() } };
    };
    let mount = 0;
    const show = () => flushSync(() => root.render(<VersionPanel key={++mount} instances={[]} />));
    Object.assign(window, { versionTest: { show, checks: () => checks } });
    show();
  },
  async mountAuth() {
    const { App } = await import('../src/App');
    const state = { attempts: 0, logouts: 0 };
    Object.assign(window, { authTest: state, EventSource: class extends EventTarget { close() {} } });
    api.me = async () => ({
      authenticated: false, configured: true, lockout_remaining_ms: 0,
      init_command: 'node "' + 'folder/'.repeat(14) + 'dashboard.js" init-auth',
    });
    api.login = async username => {
      state.attempts++;
      await new Promise(resolve => setTimeout(resolve, 350));
      if (state.attempts === 1) throw new ApiError(401, 'INVALID', 'fixture login failed');
      return { authenticated: true, username, csrf_token: 'fixture' };
    };
    api.logout = async () => { state.logouts++; };
    flushSync(() => root.render(<App />));
  },
  mount(ids = ['live-one'], header = false) {
    flushSync(() => root.unmount());
    root = createRoot(document.getElementById('root')!);
    live = ids.map(row); requests.length = 0; unauthorized = 0; honorAbort = false;
    tab = 'traffic'; withHeader = header; freezeReason = null;
    render();
  },
  feed(ids: string[]) { live = ids.map(row); render(); },
  requests: () => requests.map(r => r.params),
  resolve(index: number, ids: string[], action: string | null = null) {
    requests[index].resolve({ requests: ids.map(id => ({ ...row(id), action })), total: ids.length });
  },
  reject(index: number, status: number) { requests[index].reject(new ApiError(status, 'TEST_FAILURE', 'fixture error')); },
  unauthorized: () => unauthorized,
  honorAbort: () => { honorAbort = true; },
  freeze(reason: string | null) { freezeReason = reason; render(); },
} });
render();
