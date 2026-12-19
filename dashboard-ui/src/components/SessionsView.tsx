import { activityDuration } from '@/request-display';
import { t } from '@/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { botNames, buildConnectionView, mergeActivities, timelineGroups } from '../../../src/dashboard-connections';
import { useNavigation, useVisitState } from '@/navigation';
import { api } from '@/api';
import type { Activity, OverviewSnapshot, ChannelView } from '@/types';
import { channelColor, failed, formatTime, isSlow, requestStatus, toolLabel } from '@/request-display';
import { ActivityTable, botLabel } from './ActivityTable';
import { ChannelPicker } from './ChannelPicker';
import { GlassButton, GlassSelect } from './liquid-glass';
import { readPreferences } from '@/preferences';
import { BotDiagnostics } from '@/work-admin/BotDiagnostics';
import { workEnabled } from '@/features';

function Lane({
  events,
  sources,
  ch,
  from,
  to,
  pick,
  group,
  queued,
}: {
  events: Activity[];
  sources: Map<string,string>;
  queued: Set<string>;
  ch?: ChannelView;
  from: number;
  to: number;
  pick: (r: Activity) => void;
  group: (r: Activity[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(300);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="time-track">
      {timelineGroups(events, from, to, width).map(({ left, width, lane, events }) => {
        const item = events[0],
          multi = events.length > 1;
        const label = multi
          ? events.length + t(' 筆活動')
          : (workEnabled && item.bot_id ? botLabel(item.bot_id,sources) + ' · ' : '') + toolLabel(item) + ' · ' + formatTime(item.started_at) + ' · ' +
            (queued.has(item.request_id) ? t('排隊中') : item.duration_ms === null ? requestStatus[item.status].label : activityDuration(item.duration_ms));
        return (
          <button
            key={item.request_id}
            title={label}
            aria-label={label}
            className="event"
            onClick={() => (multi ? group(events) : pick(item))}
            style={{
              left,
              width,
              top: lane * 18 + 2,
              backgroundColor: events.some(failed) ? '#ee534d' : queued.has(item.request_id) ? '#d98816' :
                item.status === 'running' ? '#17a478' : channelColor(ch),
            }}
          >
            {multi ? events.length : ''}
          </button>
        );
      })}
    </div>
  );
}

export function SessionsView({ snapshot, connected }: { snapshot: OverviewSnapshot; connected: boolean }) {
  const { entry: { visit }, inspect } = useNavigation();
  const [frozen, freeze] = useState<OverviewSnapshot | null>(null);
  const live = frozen ?? snapshot;
  const [defaults, setDefaults] = useState(readPreferences);
  const [minutes, range] = useVisitState('minutes', defaults.minutes);
  const [channel, filter] = useVisitState('channel', visit.channel ?? '');
  const [polls, expand] = useVisitState('polls', defaults.polls);
  const [slow, setSlow] = useVisitState('slow', false);
  const [errors, setErrors] = useVisitState('errors', false);
  const [bots, showBots] = useVisitState('bots', false);
  const [sources, setSources] = useState(new Map<string,string>());
  const [loading, loadState] = useState(true);
  const [history, save] = useState<Activity[]>([]),
    [total, count] = useState(0),
    [error, report] = useState('');
  const [cluster, group] = useState<Activity[] | null>(null);
  const [historyTime, syncTime] = useState(0);
  // Activity reconnects effects on reveal. Keep the user's filters unless
  // the corresponding default was explicitly changed in Settings.
  useLayoutEffect(() => {
    const next = readPreferences();
    if (next.minutes === defaults.minutes && next.polls === defaults.polls) return;
    if (next.minutes !== defaults.minutes) range(next.minutes);
    if (next.polls !== defaults.polls) expand(next.polls);
    group(null);
    setDefaults(next);
  }, [defaults, range, expand]);
  const now = Math.max(live.timestamp, historyTime), from = now - minutes * 60000;
  const view = buildConnectionView(live, now);
  const names = new Map(live.channels.map((ch) => [ch.channel_id, ch]));
  useEffect(() => {
    if (frozen) {
      loadState(false);
      return;
    }
    let closed = false,
      timer: number;
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.timeline(minutes, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), bots);
        if (!closed) {
          syncTime(result.timestamp ?? 0);
          save(result.requests);
          setSources(botNames(result.bots ?? []));
          count(result.total);
          report('');
        }
      } catch {
        if (!closed) report(t('活動載入失敗，正在重試'));
      } finally {
        if (!closed) { loadState(false); timer = window.setTimeout(load, 3500); }
      }
    }
    void load();
    return () => {
      closed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [minutes, frozen, bots]);
  const rows = mergeActivities(history, live.recent_requests ?? [], view.tasks);
  const relevant = (r: Activity) => (!channel || r.channel_id === channel) && (!bots || !!r.bot_id);
  const events = rows
    .filter(
      (r) =>
        (r.finished_at ?? now) >= from &&
        relevant(r) &&
        (!errors || failed(r)) &&
        (!slow || isSlow(r, names.get(r.channel_id), live.monitoring?.slow_ms, now)),
    );
  const polling = (r: Activity) => toolLabel(r) === 'job.status' && !failed(r);
  const hidden = events.filter(polling).length;
  const visible = events.filter((r) => polls || !polling(r));
  const channels = [
    ...new Set([
      ...live.channels
        .filter((ch) => (!bots && view.channels.some((item) => item.id === ch.channel_id)) || visible.some((r) => r.channel_id === ch.channel_id))
        .map((ch) => ch.channel_id),
      ...visible.map((r) => r.channel_id),
    ]),
  ].filter((id) => !channel || id === channel);
  const activeIds = new Set(rows.filter(r => r.status === 'running').map(r => r.request_id));
  const tasks = view.tasks.filter(task => relevant(task.request) && activeIds.has(task.request.request_id));
  const queued = new Set(tasks.filter(t => t.stage === 'queued').map(t => t.request.request_id));
  const selectedIds = cluster && new Set(cluster.map(r => r.request_id));
  const displayed = selectedIds ? visible.filter(r => selectedIds.has(r.request_id)) : visible;
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 pb-8 sm:px-6">
      <div className="mx-auto flex min-h-full max-w-[1760px] flex-col gap-4">
        <div className="page-head">
          <h1>{t('連線')}</h1>
          <GlassSelect
            label={t('時間軸範圍')}
            hideLabel
            tempo="quick"
            className="w-32"
            disabled={!!frozen}
            value={String(minutes)}
            options={[1, 5, 15, 60].map((m) => ({ value: String(m), label: t('近 ') + m + t(' 分鐘') }))}
            onValueChange={(v) => {
              if (v) {
                group(null);
                range(Number(v));
              }
            }}
          />
          <GlassButton size="md" material="tinted" className="chip link" aria-label={frozen ? t('恢復即時') : t('暫停更新')}
            onClick={() => freeze(frozen ? null : snapshot)}>
            {frozen ? t('恢復即時') : t('暫停更新')}
          </GlassButton>
        </div>
        <section className="glass-tools flex flex-wrap items-center gap-2">
          <ChannelPicker
            label={t('連線通道')}
            channels={live.channels}
            value={channel}
            onChange={(id) => {
              group(null);
              filter(id);
            }}
          />
          <GlassButton
            size="md"
            pull={false}
            material="tinted"
            className="chip"
            aria-pressed={errors}
            onClick={() => {
              group(null);
              setErrors(!errors);
            }}
          >
            {t('只看異常')}
          </GlassButton>
          {workEnabled && <GlassButton size="md" pull={false} material="tinted" className="chip" aria-pressed={bots}
            onClick={() => { group(null); showBots(!bots); }}>Bots</GlassButton>}
          {workEnabled && bots && <BotDiagnostics rows={displayed} names={sources} />}
          <GlassButton
            size="md"
            pull={false}
            material="tinted"
            className="chip"
            aria-pressed={slow}
            onClick={() => {
              group(null);
              setSlow(!slow);
            }}
          >
            {t('慢請求')}
          </GlassButton>
          <GlassButton
            size="md"
            pull={false}
            material="tinted"
            className="chip"
            aria-pressed={polls}
            onClick={() => {
              group(null);
              expand(!polls);
            }}
          >
            {t('輪詢')} {hidden}
          </GlassButton>
          <span className="muted ml-auto text-xs">
            {frozen ? t('已暫停 · ') : !connected ? t('重新連線中 · ') : ''}
            {formatTime(now)}
          </span>
        </section>
        <section className="panel space-y-3 p-4 sm:p-5" aria-label={t('即時連線與指令')}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              [t('連線通道'), view.channels.filter((c) => channels.includes(c.id)).length],
              [t('MCP 處理中'), tasks.filter((t) => t.stage === 'processing').length],
              [t('下游執行中'), tasks.filter((t) => t.stage === 'downstream').length],
              [t('區間異常'), events.filter(failed).length],
            ].map(([key, value]) => (
              <div
                key={key}
                className="flex items-center justify-between gap-1 rounded-xl bg-[var(--wash)] px-3 py-2"
              >
                <span className="muted text-xs">{key}</span>
                <b className="tabular-nums">{value}</b>
              </div>
            ))}
          </div>
          {!channels.length && <div className="muted py-6 text-center text-sm">{t('目前沒有連線或近期活動')}</div>}
          {channels.map((id) => {
            const ch = names.get(id),
              state = view.channels.find((c) => c.id === id);
            return (
              <div key={id} className="grid gap-1 md:grid-cols-[minmax(160px,21%)_1fr] md:items-center md:gap-5">
                <div className="min-w-0">
                  <h3 className="truncate border-l-[3px] pl-2 text-sm font-semibold" style={{ borderColor: channelColor(ch) }} title={ch?.name}>
                    {ch?.name ?? id}
                  </h3>
                  <div className="muted mt-1 text-xs">
                    {!state
                      ? t('離線')
                      : (state.status === 'online' ? t('在線') : state.status === 'paused' ? t('已暫停') : t('結束中')) +
                        ' · ' +
                        state.transport +
                        t(' · 排隊 ') +
                        state.queued +
                        t(' · 背景 ') +
                        state.background}
                  </div>
                </div>
                <Lane
                  sources={sources}
                  queued={queued}
                  events={visible.filter((r) => r.channel_id === id)}
                  ch={ch}
                  from={from}
                  to={now}
                  pick={inspect}
                  group={group}
                />
              </div>
            );
          })}
          <div className="muted flex justify-between text-[11px] tabular-nums md:ml-[calc(21%+20px)]">
            {[0, 1, 2, 3, 4].map((step) => (
              <span key={step}>{formatTime(from + step * minutes * 15000)}</span>
            ))}
          </div>
        </section>
        {error && (
          <p role="status" className="text-sm text-red-500">
            {error}
          </p>
        )}
        <section className="panel flex min-w-0 flex-auto flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <h2>{t('最近活動')}</h2>
            {cluster ? (
              <GlassButton size="sm" pull={false} material="tinted" className="chip link" onClick={() => group(null)}>
                {t('顯示全部')}
              </GlassButton>
            ) : (
              <span className="muted text-xs">{visible.length} {t('筆')}{total > 2000 ? t(' · 僅最近 2,000 筆') : ''}</span>
            )}
          </div>
          <div className="relative min-h-72 flex-1 max-md:min-h-[44dvh]">
            <div className="absolute inset-0 flex flex-col">
              <ActivityTable rows={displayed} tasks={tasks} channels={names} timestamp={now} sources={sources}
                ticking={connected && !frozen} threshold={live.monitoring?.slow_ms}
                recent={live.recent_requests ?? []} loading={loading}
                empty={hidden && !polls ? t('此區間只有輪詢紀錄') : t('此區間沒有符合的指令')} />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
