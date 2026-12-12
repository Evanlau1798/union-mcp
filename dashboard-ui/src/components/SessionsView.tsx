import { useEffect, useRef, useState } from 'react';
import { buildConnectionView, jobOutcome, sameActivity, timelineGroups } from '../../../src/dashboard-connections';
import { LiveCommands, stageNames } from './LiveCommands';
import { api } from '@/api';
import type { Activity, OverviewSnapshot, RequestView, ChannelView } from '@/types';
import { channelColor, failed, formatTime, isSlow, requestStatus, toolLabel } from '@/request-display';
import { TrafficInspector } from './TrafficInspector';
import { ChannelPicker } from './ChannelPicker';
import { GlassButton, GlassSelect } from './liquid-glass';
import { readPreferences } from '@/preferences';

function Lane({
  events,
  ch,
  from,
  to,
  pick,
  group,
  queued,
}: {
  events: Activity[];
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
          ? events.length + ' 筆活動'
          : toolLabel(item) + ' · ' + formatTime(item.started_at) + ' · ' +
            (queued.has(item.request_id) ? '排隊中' : item.duration_ms === null ? '執行中' : item.duration_ms + ' ms');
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

export function SessionsView({
  snapshot,
  connected,
  initialChannel,
  onSelect,
}: {
  snapshot: OverviewSnapshot;
  connected: boolean;
  initialChannel?: string;
  onSelect: (r: RequestView) => void;
}) {
  const [frozen, freeze] = useState<OverviewSnapshot | null>(null),
    live = frozen ?? snapshot;
  const [minutes, range] = useState(() => readPreferences().minutes),
    [channel, filter] = useState(initialChannel ?? '');
  const [polls, expand] = useState(() => readPreferences().polls),
    [slow, setSlow] = useState(false),
    [errors, setErrors] = useState(false);
  const [history, save] = useState<Activity[]>([]),
    [total, count] = useState(0),
    [error, report] = useState('');
  const [selected, select] = useState<RequestView | null>(null),
    [cluster, group] = useState<Activity[] | null>(null);
  const inspector = useRef<HTMLElement>(null),
    revision = useRef(0);
  const now = live.timestamp,
    from = now - minutes * 60000;
  const view = buildConnectionView(live, now);
  const names = new Map(live.channels.map((ch) => [ch.channel_id, ch]));
  useEffect(() => {
    if (frozen) return;
    let closed = false,
      timer: number;
    const controller = new AbortController();
    async function load() {
      try {
        const result = await api.timeline(minutes, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
        if (!closed) {
          save(result.requests);
          count(result.total);
          report('');
        }
      } catch {
        if (!closed) report('活動載入失敗，正在重試');
      } finally {
        if (!closed) timer = window.setTimeout(load, 3500);
      }
    }
    void load();
    return () => {
      closed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [minutes, frozen]);
  const rows = new Map(history.map((item) => [item.request_id, item]));
  for (const r of live.recent_requests ?? []) if (r.status !== 'running' || !rows.get(r.request_id)?.finished_at) rows.set(r.request_id, r);
  for (const task of view.tasks) {
    const r = task.request;
    if (r.operation_id)
      for (const [id, old] of rows)
        if (sameActivity(old, r)) rows.delete(id);
    rows.set(r.request_id, r);
  }
  const relevant = (r: Activity) => !channel || r.channel_id === channel;
  const events = [...rows.values()]
    .filter(
      (r) =>
        (r.finished_at ?? now) >= from &&
        relevant(r) &&
        (!errors || failed(r)) &&
        (!slow || isSlow(r, names.get(r.channel_id), live.monitoring?.slow_ms, now)),
    )
    .sort((a, b) => b.started_at - a.started_at);
  const polling = (r: Activity) => toolLabel(r) === 'job.status' && !failed(r);
  const hidden = events.filter(polling).length;
  const visible = events.filter((r) => polls || !polling(r));
  const channels = [
    ...new Set([
      ...live.channels
        .filter((ch) => view.channels.some((item) => item.id === ch.channel_id) || visible.some((r) => r.channel_id === ch.channel_id))
        .map((ch) => ch.channel_id),
      ...visible.map((r) => r.channel_id),
    ]),
  ].filter((id) => !channel || id === channel);
  const tasks = view.tasks.filter((task) => relevant(task.request));
  const queued = new Set(tasks.filter(t => t.stage === 'queued').map(t => t.request.request_id));
  const current = selected?.status === 'running' ? tasks.find(t => sameActivity(t.request, selected)) : undefined;
  // Retain the observed job after dispatch. Its receipt only confirms the request returned.
  useEffect(() => {
    if (current?.background && selected?.seq) select(current.request);
  }, [current, selected]);
  const latest = selected && live.recent_requests?.find((r) => r.request_id === selected.request_id);
  const detail = current?.request ?? latest ?? selected;
  const preview = detail?.status === 'running' ? { ...detail, duration_ms: Math.max(0, now - detail.started_at) } : detail;
  const status = selected && rows.get(selected.request_id)?.status;
  useEffect(() => {
    if (!selected || frozen || selected.status !== 'running' || !selected.seq || !status || status === 'running') return;
    if (latest && latest.status !== 'running') {
      select(latest);
      return;
    }
    const number = revision.current;
    let closed = false;
    void api
      .detail(selected.request_id)
      .then((r) => {
        if (!closed && revision.current === number) select(r);
      })
      .catch(() => {});
    return () => { closed = true; };
  }, [selected, status, frozen, latest]);
  async function pick(item: Activity) {
    const number = ++revision.current;
    const available =
      tasks.find((t) => t.request.request_id === item.request_id)?.request ??
      live.recent_requests?.find((r) => r.request_id === item.request_id);
    try {
      const data = available ?? (await api.detail(item.request_id));
      if (number !== revision.current) return;
      select(data);
      requestAnimationFrame(() => {
        inspector.current?.focus({ preventScroll: true });
        inspector.current?.scrollIntoView({ block: 'nearest' });
      });
    } catch {
      report('這筆請求已無法讀取');
    }
  }
  function reset() {
    group(null);
    select(null);
    revision.current++;
  }
  return (
    <div className="page-scroll h-full overflow-y-auto px-4 pb-8 sm:px-6">
      <div className="mx-auto max-w-[1760px] space-y-4">
        <div className="page-head">
          <h1>連線</h1>
          <GlassSelect
            label="時間軸範圍"
            hideLabel
            tempo="quick"
            className="w-32"
            disabled={!!frozen}
            value={String(minutes)}
            options={[1, 5, 15, 60].map((m) => ({ value: String(m), label: '近 ' + m + ' 分鐘' }))}
            onValueChange={(v) => {
              if (v) {
                reset();
                range(Number(v));
              }
            }}
          />
          <GlassButton size="md" material="tinted" className="chip link" aria-label={frozen ? '恢復即時' : '暫停更新'}
            onClick={() => freeze(frozen ? null : snapshot)}>
            {frozen ? '恢復即時' : '暫停更新'}
          </GlassButton>
        </div>
        <section className="glass-tools flex flex-wrap items-center gap-2">
          <ChannelPicker
            label="連線通道"
            channels={live.channels}
            value={channel}
            onChange={(id) => {
              reset();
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
            只看異常
          </GlassButton>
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
            慢請求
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
            輪詢 {hidden}
          </GlassButton>
          <span className="muted ml-auto text-xs">
            {frozen ? '已暫停 · ' : !connected ? '重新連線中 · ' : ''}
            {formatTime(now)}
          </span>
        </section>
        <section className="panel space-y-3 p-4 sm:p-5" aria-label="即時連線與指令">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ['連線通道', view.channels.filter((c) => !channel || channel === c.id).length],
              ['MCP 處理中', tasks.filter((t) => t.stage === 'processing').length],
              ['下游執行中', tasks.filter((t) => t.stage === 'downstream').length],
              ['區間異常', events.filter(failed).length],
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
          {!channels.length && <div className="muted py-6 text-center text-sm">目前沒有連線或近期活動</div>}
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
                      ? '離線'
                      : (state.status === 'online' ? '在線' : state.status === 'paused' ? '已暫停' : '結束中') +
                        ' · ' +
                        state.transport +
                        ' · 排隊 ' +
                        state.queued +
                        ' · 背景 ' +
                        state.background}
                  </div>
                </div>
                <Lane
                  queued={queued}
                  events={visible.filter((r) => r.channel_id === id)}
                  ch={ch}
                  from={from}
                  to={now}
                  pick={pick}
                  group={(items) => {
                    group(items);
                    void pick(items[0]);
                  }}
                />
              </div>
            );
          })}
          <div className="muted flex justify-between text-[11px] tabular-nums md:ml-[calc(21%+20px)]">
            {[0, 1, 2, 3, 4].map((step) => (
              <span key={step}>{formatTime(from + step * minutes * 15000)}</span>
            ))}
          </div>
          <LiveCommands tasks={tasks} channels={names} threshold={live.monitoring?.slow_ms}
            selectedKey={current?.key} inspect={pick} timestamp={now} ticking={connected && !frozen} />
        </section>
        {error && (
          <p role="status" className="text-sm text-red-500">
            {error}
          </p>
        )}
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,34%)]">
          <section className="panel min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2 p-4">
              <h2>最近活動</h2>
              {cluster ? (
                <GlassButton size="sm" pull={false} material="tinted" className="chip link" onClick={() => group(null)}>
                  顯示全部
                </GlassButton>
              ) : (
                <span className="muted text-xs">
                  {visible.length} 筆{total > 2000 ? ' · 僅最近 2,000 筆' : ''}
                </span>
              )}
            </div>
            <div className="max-h-[45dvh] overflow-y-auto">
              {(cluster ? cluster.map(item => rows.get(item.request_id) ?? item) : visible).map((r) => (
                <button
                  className="data-row grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 px-4 text-left text-xs"
                  key={r.request_id}
                  aria-pressed={detail?.request_id === r.request_id}
                  onClick={() => pick(r)}
                >
                  <time className="muted tabular-nums">{formatTime(r.started_at)}</time>
                  <span className="min-w-0">
                    <b className="block truncate font-mono">{toolLabel(r)}</b>
                    <span className="muted block truncate">{names.get(r.channel_id)?.name ?? r.channel_name}</span>
                  </span>
                  <span className="text-right tabular-nums">
                    <span className={failed(r) ? 'text-red-500' : ''}>
                      {queued.has(r.request_id) ? '排隊中' : jobOutcome(r) ?? requestStatus[r.status].label}
                    </span>
                    <span className="muted block">{r.duration_ms ?? Math.max(0, now - r.started_at)} ms</span>
                  </span>
                </button>
              ))}
              {!visible.length && (
                <p className="muted p-8 text-center text-sm">{hidden && !polls ? '此區間只有輪詢紀錄' : '此區間沒有符合的指令'}</p>
              )}
            </div>
          </section>
          <aside
            tabIndex={-1}
            ref={inspector}
            aria-label="指令執行狀態"
            className="panel flex max-h-[65dvh] min-h-48 min-w-0 flex-col p-5 outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !(e.target as Element).closest('[role=dialog]')) reset();
            }}
          >
            <div className="mb-3 flex justify-between">
              <h2>指令詳細資訊</h2>
              {detail && (
                <GlassButton size="sm" pull={false} material="tinted" aria-label="關閉指令狀態" className="chip link" onClick={reset}>
                  關閉
                </GlassButton>
              )}
            </div>
            <TrafficInspector
              request={preview ? { ...preview, channel_name: names.get(preview.channel_id)?.name ?? preview.channel_name } : null}
              liveStage={current && stageNames[current.stage]}
              outcome={detail ? jobOutcome(detail) : undefined}
              liveTask={current}
              observedOnly={detail?.status === 'running' && !current && !latest}
              onTraffic={onSelect}
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
