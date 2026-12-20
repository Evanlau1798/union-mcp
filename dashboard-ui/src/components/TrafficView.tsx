import { t, languageState } from '@/i18n';
import { Activity, useEffect, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Search01Icon, FilterIcon } from '@hugeicons/core-free-icons';
import { api, ApiError } from '@/api';
import { useNavigation, useVisitState } from '@/navigation';
import { botNames, buildConnectionView } from '../../../src/dashboard-connections';
import { ActivityTable } from './ActivityTable';
import type { OverviewSnapshot, RequestView } from '@/types';
import { connectText as say } from './connectionCopy';
import { CopyButton } from './CopyButton';
import { ChannelPicker } from './ChannelPicker';
import { BotDiagnostics } from '@/work-admin/BotDiagnostics';
import { workEnabled } from '@/features';
import { GlassButton, GlassSelect, GlassInput } from './liquid-glass';

const searchOptics = { shadow: 0.25, cursorLight: false };
const statuses = () => [
  ['', t('全部')],
  ['running', t('執行中')],
  ['errors', t('異常')],
];

export function TrafficView({ snapshot, connected, onUnauthorized }: {
  snapshot: OverviewSnapshot;
  connected: boolean;
  onUnauthorized: () => void;
}) {
  const { entry: { visit }, hidden } = useNavigation();
  const [channelId, channel] = useVisitState('channel', visit.channel ?? '');
  const [search, query] = useVisitState('search', visit.tool ?? '');
  const [status, setStatus] = useVisitState('status', '');
  const [bots, setBots] = useVisitState('bots', false);
  const [sources, setSources] = useState(new Map<string,string>());
  const [images, setImages] = useVisitState('images', false);
  const [slow, setSlow] = useVisitState('slow', false);
  const [minutes, setMinutes] = useVisitState('minutes', 0);
  const [tool, setTool] = useVisitState('tool', '');
  const [more, setMore] = useVisitState('more', false);
  const [pages, setPages] = useVisitState<number[]>('pages', []);
  const [paused, pause] = useState<OverviewSnapshot | null>(() => visit.listScroll > 5 ? snapshot : null);
  const [refreshId, reload] = useState(0);
  const [loaded, setItems] = useState<RequestView[] | null>(null);
  const [total, count] = useState<number | null>(null);
  const [error, report] = useState(''), [loading, load] = useState(true);
  const live = paused ?? snapshot;
  const {channels, recent_requests: liveRequests = []} = live;
  const unfiltered = !channelId && !search && !status && !bots && !images && !slow && !minutes && !tool && !pages.length;
  const items = loaded ?? (unfiltered ? liveRequests : []);
  const tasks = buildConnectionView(live, live.timestamp).tasks;
  const criteria = JSON.stringify({ channelId, status, bots, search: search.trim(), tool, slow, images, minutes });
  const before = pages.at(-1);
  const names = new Map(channels.map((ch) => [ch.channel_id, ch]));
  const tools = [
    ...new Set(
      [...liveRequests, ...items]
        .map((r) => r.tool)
        .concat(tool)
        .filter(Boolean),
    ),
  ].sort();
  useEffect(() => {
    if (hidden) return;
    let stopped = false,
      timer: number;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const data = await api.requests(
          { ...JSON.parse(criteria), before, limit: 100 },
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        );
        if (stopped) return;
        report('');
        setItems(data.requests);
        setSources(botNames(data.bots ?? []));
        count(data.total);
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && e.status === 401) {
          stopped = true;
          onUnauthorized();
        } else report(t('無法載入流量，請重試'));
      } finally {
        if (!stopped) {
          load(false);
          if (!paused && !before) timer = window.setTimeout(refresh, 2500);
        }
      }
    };
    if (!paused || loading) timer = window.setTimeout(refresh, 150);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [hidden, criteria, before, paused, onUnauthorized, refreshId]);
  function change(action: () => void) {
    visit.listScroll = 0;
    action();
    reload((n) => n + 1);
    load(true);
    count(null);
    setItems([]);
    setPages([]);
  }
  function page(next: number[]) {
    change(() => {});
    setPages(next);
  }
  function latest() {
    page([]);
    pause(null);
  }
  return (
    <div className="h-full px-4 pb-4 sm:px-6">
      <div className="mx-auto flex h-full max-w-[1760px] flex-col gap-3">
        <div className="page-head">
          <h1>{t('流量')}</h1>
          <span className="muted text-xs">{loading ? t('更新中…') : total === null ? '' : t('符合 {0} 筆', total.toLocaleString(languageState().resolved))}</span>
          <GlassButton size="sm" onClick={() => (paused || before ? latest() : pause(snapshot))}>
            {paused || before ? t('回到最新') : t('暫停更新')}
          </GlassButton>
        </div>
        <div className="glass-tools space-y-2">
          <div className="traffic-search flex min-w-0 items-center gap-2">
            {/* Dispose popups when leaving, even on browser history navigation. */}
            {!hidden && <ChannelPicker label={t('篩選通道')} channels={channels} value={channelId} onChange={(id) => change(() => channel(id))} />}
            <GlassInput
              type="search"
              aria-label={t('搜尋流量')}
              className="w-0 min-w-0 flex-1"
              clearLabel={t('清除搜尋')}
              optics={searchOptics}
              start={<HugeiconsIcon icon={Search01Icon} className="size-4" />}
              value={search}
              placeholder={t('搜尋工具、指令、內容…')}
              onValueChange={(v) => change(() => query(v))}
            />
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip advanced-filter"
              aria-label={t('進階篩選')}
              aria-expanded={more}
              aria-pressed={Boolean(tool || minutes || more)}
              onClick={() => setMore(!more)}
            >
              <HugeiconsIcon icon={FilterIcon} className="size-4" />
              <span className="hidden sm:inline">{t('篩選')}</span>
            </GlassButton>
          </div>
          {more && !hidden && (
            <div className="flex flex-wrap gap-2">
              <GlassSelect
                label={t('工具')}
                hideLabel
                tempo="quick"
                className="w-48 max-w-full"
                value={tool}
                options={[{ value: '', label: t('所有工具') }, ...tools.map((t) => ({ value: t, label: t }))]}
                onValueChange={(v) => change(() => setTool(v ?? ''))}
              />
              <GlassSelect
                label={t('時間範圍')}
                hideLabel
                tempo="quick"
                className="w-36"
                value={String(minutes)}
                options={[t('不限時間'), t('近 5 分鐘'), t('近 15 分鐘'), t('近 1 小時'), t('近 24 小時')].map((label, i) => ({
                  label,
                  value: String([0, 5, 15, 60, 1440][i]),
                }))}
                onValueChange={(v) => change(() => setMinutes(Number(v)))}
              />
              <GlassButton
                size="md"
                pull={false}
                material="tinted"
                className="chip link"
                onClick={() =>
                  change(() => {
                    query('');
                    channel('');
                    setStatus('');
                    setBots(false);
                    setMinutes(0);
                    setTool('');
                    setSlow(false);
                    setImages(false);
                  })
                }
              >
                {t('清除篩選')}
              </GlassButton>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {statuses().map(([value, label]) => (
              <GlassButton
                size="md"
                pull={false}
                material="tinted"
                key={value}
                className="chip"
                aria-pressed={status === value && (value !== '' || (!bots && !slow && !images))}
                onClick={() =>
                  change(() => {
                    setStatus(value);
                    if (!value) {
                      setBots(false);
                      setSlow(false);
                      setImages(false);
                    }
                  })
                }
              >
                {label}
              </GlassButton>
            ))}
            {workEnabled && <GlassButton size="md" pull={false} material="tinted" className="chip" aria-pressed={bots}
              onClick={() => change(() => setBots(!bots))}>Bots</GlassButton>}
            {workEnabled && bots && <BotDiagnostics rows={items} names={sources} />}
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip"
              aria-pressed={slow}
              onClick={() => change(() => setSlow(!slow))}
            >
              {t('慢請求')}
            </GlassButton>
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip"
              aria-pressed={images}
              onClick={() => change(() => setImages(!images))}
            >
              {t('包含圖片')}
            </GlassButton>
          </div>
        </div>
        <section className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {error && <p role="alert" className="p-3 text-sm text-red-500">{error}</p>}
            <Activity mode={hidden ? 'hidden' : 'visible'}>
              <ActivityTable rows={items} tasks={tasks} recent={liveRequests} channels={names} sources={sources}
                threshold={live.monitoring?.slow_ms} timestamp={live.timestamp} ticking={connected && !paused && !before}
                loading={loading} empty={unfiltered && total === 0 && !error && !paused
                  ? <div className="grid max-w-md justify-items-center gap-3 px-5 py-4 text-center">
                    <p>{say('trafficStart')}</p>
                    <CopyButton compact value={say('sample')} label={say('check')} />
                  </div> : t('沒有符合條件的請求')}
                onReadHistory={() => { if (!before && !paused) pause(snapshot); }} />
            </Activity>
            {(before || items.length === 100) && (
              <div className="flex items-center justify-between border-t border-[var(--edge)] px-4 py-2 text-xs">
                <GlassButton
                  size="sm"
                  pull={false}
                  material="tinted"
                  className="chip link"
                  disabled={!before}
                  onClick={() => page(pages.slice(0, -1))}
                >
                  {t('上一頁')}
                </GlassButton>
                {t('第 {0} 頁', pages.length + 1)}
                <GlassButton
                  size="sm"
                  pull={false}
                  material="tinted"
                  className="chip link"
                  disabled={total === null || items.length < 100 || (pages.length + 1) * 100 >= total}
                  onClick={() => page([...pages, items.at(-1)!.seq])}
                >
                  {t('下一頁')}
                </GlassButton>
              </div>
            )}
        </section>
      </div>
    </div>
  );
}
