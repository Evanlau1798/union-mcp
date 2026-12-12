import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Image01Icon, Search01Icon, FilterIcon } from '@hugeicons/core-free-icons';
import { api, ApiError } from '@/api';
import { TrafficInspector } from './TrafficInspector';
import { channelColor, formatTime, isSlow, requestStatus, toolLabel } from '@/request-display';
import { describeRequest } from '../../../src/dashboard-request-summary';
import type { ChannelView, RequestView } from '@/types';
import { ChannelPicker } from './ChannelPicker';
import { GlassButton, GlassSelect, GlassInput } from './liquid-glass';

type Props = {
  channels: ChannelView[];
  liveRequests: RequestView[];
  initialSelected: RequestView | null;
  target: { tool?: string; channel?: string };
  threshold?: number;
  onConsumeInitialSelected: () => void;
  onUnauthorized: () => void;
};
const searchOptics = { shadow: 0.25 };
const statuses = [
  ['', '全部'],
  ['running', '執行中'],
  ['errors', '異常'],
];
// The list API returns flat records. Compare all fields so a completed request
// can replace its running preview without reparsing the other 99 summaries.
function sameRequest(a: RequestView, b: RequestView) {
  if (a === b) return true;
  const fields = Object.keys(a) as (keyof RequestView)[];
  return fields.length === Object.keys(b).length && fields.every(key => a[key] === b[key]);
}

const TrafficRow = memo(function TrafficRow({ req, selected, name, color, slow, onSelect }: {
  req: RequestView;
  selected: boolean;
  name: string;
  color: string;
  slow: boolean;
  onSelect: (req: RequestView, source: HTMLButtonElement) => void;
}) {
  const st = requestStatus[req.status], desc = describeRequest(req);
  return (
    <button
      aria-pressed={selected}
      className="traffic-row data-row grid w-full items-center gap-y-1 text-left text-[13px]"
      onClick={(e) => onSelect(req, e.currentTarget)}
      onKeyDown={(e) => {
        if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
          e.preventDefault();
          const next = (
            e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling
          ) as HTMLButtonElement | null;
          next?.focus();
          if (innerWidth >= 1024) next?.click();
        }
      }}
    >
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span title={st.label} className={'size-2 shrink-0 rounded-full ' + st.dot} />
          <strong className="truncate font-mono">{toolLabel(req)}</strong>
          {req.has_images && <HugeiconsIcon icon={Image01Icon} aria-label="含圖片" className="size-4 shrink-0 text-blue-500" />}
          <span className="sr-only">{st.label}</span>
        </span>
        <span className="muted mt-1 block truncate border-l-2 pl-2 text-xs" style={{ borderColor: color }}>
          {name}
        </span>
      </span>
      <span className="col-span-2 truncate sm:col-span-1" title={desc.command}>
        {desc.command}
      </span>
      <span className="muted col-span-2 truncate sm:col-span-1" title={desc.response}>
        {desc.response}
      </span>
      <span className="col-start-2 row-start-1 text-right text-xs tabular-nums sm:col-start-auto sm:row-auto">
        <span className={slow ? 'slow' : ''}>
          {req.duration_ms === null ? st.label : req.duration_ms + ' ms'}
        </span>
        <span className="muted mt-1 block">{formatTime(req.started_at)}</span>
      </span>
    </button>
  );
}, (a, b) => a.selected === b.selected && a.name === b.name && a.color === b.color &&
  a.slow === b.slow && a.onSelect === b.onSelect && sameRequest(a.req, b.req));

export function TrafficView({ channels, liveRequests, initialSelected, target, threshold, onConsumeInitialSelected, onUnauthorized }: Props) {
  const [channelId, channel] = useState(target.channel ?? ''),
    [search, query] = useState(target.tool ?? '');
  const [status, setStatus] = useState(''),
    [images, setImages] = useState(false),
    [slow, setSlow] = useState(false);
  const [minutes, setMinutes] = useState(0),
    [tool, setTool] = useState(''),
    [more, setMore] = useState(false);
  const [paused, pause] = useState(false),
    [refreshId, reload] = useState(0),
    [pages, setPages] = useState<number[]>([]);
  const [items, setItems] = useState<RequestView[]>([]),
    [total, count] = useState(0);
  const [selected, select] = useState(initialSelected),
    [inspecting, inspect] = useState(Boolean(initialSelected));
  const [error, report] = useState(''),
    [loading, load] = useState(true),
    [width, resize] = useState(34);
  const list = useRef<HTMLDivElement>(null),
    grid = useRef<HTMLDivElement>(null),
    back = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null),
    pinned = useRef(!!initialSelected);
  const choose = useCallback((req: RequestView, source: HTMLButtonElement) => {
    pinned.current = true;
    origin.current = source;
    select(req);
    inspect(true);
  }, []);
  const criteria = JSON.stringify({ channelId, status, search: search.trim(), tool, slow, images, minutes });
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
    if (initialSelected) onConsumeInitialSelected();
  }, [initialSelected, onConsumeInitialSelected]);
  useEffect(() => {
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
        if (list.current && list.current.scrollTop > 5 && !before) {
          pause(true);
          return;
        }
        report('');
        setItems(data.requests);
        count(data.total);
        select((prev) =>
          prev && pinned.current ? (data.requests.find((r) => r.request_id === prev.request_id) ?? prev) : (data.requests[0] ?? null),
        );
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && e.status === 401) {
          stopped = true;
          onUnauthorized();
        } else report('無法載入流量，請重試');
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
  }, [criteria, before, paused, onUnauthorized, refreshId]);
  useEffect(() => {
    if (inspecting && innerWidth < 1024) back.current?.focus();
  }, [inspecting]);
  function change(action: () => void) {
    pinned.current = false;
    action();
    reload((n) => n + 1);
    load(true);
    setItems([]);
    select(null);
    setPages([]);
    list.current?.scrollTo(0, 0);
  }
  function page(next: number[]) {
    change(() => {});
    setPages(next);
  }
  function latest() {
    page([]);
    pause(false);
  }
  function close() {
    inspect(false);
    requestAnimationFrame(() => origin.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (!selected || paused || before || selected.status !== 'running') return;
    const updated = liveRequests.find((r) => r.request_id === selected.request_id);
    if (updated && updated.status !== 'running') select(updated);
  }, [selected, liveRequests, paused, before]);
  const panel = selected && { ...selected, channel_name: names.get(selected.channel_id)?.name ?? selected.channel_name };
  return (
    <div className="h-full px-4 pb-4 sm:px-6">
      <div className="mx-auto flex h-full max-w-[1760px] flex-col gap-3">
        <div className="page-head">
          <h1>流量</h1>
          <span className="muted text-xs">符合 {total.toLocaleString()} 筆</span>
          <GlassButton size="sm" onClick={() => (paused || before ? latest() : pause(true))}>
            {paused || before ? '回到最新' : '暫停更新'}
          </GlassButton>
        </div>
        <div className={'glass-tools space-y-2 ' + (inspecting ? 'hidden lg:block' : '')}>
          <div className="traffic-search flex min-w-0 items-center gap-2">
            <ChannelPicker label="篩選通道" channels={channels} value={channelId} onChange={(id) => change(() => channel(id))} />
            <GlassInput
              type="search"
              aria-label="搜尋流量"
              className="w-0 min-w-0 flex-1"
              clearLabel="清除搜尋"
              optics={searchOptics}
              start={<HugeiconsIcon icon={Search01Icon} className="size-4" />}
              value={search}
              placeholder="搜尋工具、指令、內容…"
              onValueChange={(v) => change(() => query(v))}
            />
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip advanced-filter"
              aria-label="進階篩選"
              aria-expanded={more}
              aria-pressed={Boolean(tool || minutes || more)}
              onClick={() => setMore(!more)}
            >
              <HugeiconsIcon icon={FilterIcon} className="size-4" />
              <span className="hidden sm:inline">篩選</span>
            </GlassButton>
          </div>
          {more && (
            <div className="flex flex-wrap gap-2">
              <GlassSelect
                label="工具"
                hideLabel
                tempo="quick"
                className="w-48 max-w-full"
                value={tool}
                options={[{ value: '', label: '所有工具' }, ...tools.map((t) => ({ value: t, label: t }))]}
                onValueChange={(v) => change(() => setTool(v ?? ''))}
              />
              <GlassSelect
                label="時間範圍"
                hideLabel
                tempo="quick"
                className="w-36"
                value={String(minutes)}
                options={['不限時間', '近 5 分鐘', '近 15 分鐘', '近 1 小時', '近 24 小時'].map((label, i) => ({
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
                    setMinutes(0);
                    setTool('');
                    setSlow(false);
                    setImages(false);
                  })
                }
              >
                清除篩選
              </GlassButton>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {statuses.map(([value, label]) => (
              <GlassButton
                size="md"
                pull={false}
                material="tinted"
                key={value}
                className="chip"
                aria-pressed={status === value && (value !== '' || (!slow && !images))}
                onClick={() =>
                  change(() => {
                    setStatus(value);
                    if (!value) {
                      setSlow(false);
                      setImages(false);
                    }
                  })
                }
              >
                {label}
              </GlassButton>
            ))}
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip"
              aria-pressed={slow}
              onClick={() => change(() => setSlow(!slow))}
            >
              慢請求
            </GlassButton>
            <GlassButton
              size="md"
              pull={false}
              material="tinted"
              className="chip"
              aria-pressed={images}
              onClick={() => change(() => setImages(!images))}
            >
              包含圖片
            </GlassButton>
          </div>
        </div>
        <div ref={grid} className="traffic-grid grid min-h-0 flex-1" style={{ '--inspector': width + '%' } as CSSProperties}>
          <section className={'panel min-h-0 min-w-0 flex-col overflow-hidden ' + (inspecting ? 'hidden lg:flex' : 'flex')}>
            <div className="traffic-row muted hidden py-3 text-xs sm:grid">
              <span>工具與通道</span>
              <span>執行內容</span>
              <span>回傳</span>
              <span className="text-right">耗時 / 時間</span>
            </div>
            {error && (
              <p role="alert" className="p-3 text-sm text-red-500">
                {error}
              </p>
            )}
            <div
              className="min-h-0 flex-1 overflow-y-auto"
              ref={list}
              onScroll={(e) => {
                if (e.currentTarget.scrollTop > 5 && !before) pause(true);
              }}
            >
              {!items.length && (
                <div className="muted grid h-full place-items-center text-sm">{loading ? '載入中…' : '沒有符合條件的請求'}</div>
              )}
              {items.map(req => {
                const ch = names.get(req.channel_id);
                return (
                  <TrafficRow key={req.request_id} req={req} selected={selected?.request_id === req.request_id}
                    name={ch?.name ?? req.channel_name} color={channelColor(ch)} slow={isSlow(req, ch, threshold)}
                    onSelect={choose} />
                );
              })}
            </div>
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
                  上一頁
                </GlassButton>
                第 {pages.length + 1} 頁
                <GlassButton
                  size="sm"
                  pull={false}
                  material="tinted"
                  className="chip link"
                  disabled={items.length < 100 || (pages.length + 1) * 100 >= total}
                  onClick={() => page([...pages, items.at(-1)!.seq])}
                >
                  下一頁
                </GlassButton>
              </div>
            )}
          </section>
          <div
            role="separator"
            tabIndex={0}
            aria-label="調整預覽寬度"
            aria-orientation="vertical"
            aria-valuenow={width}
            aria-valuemin={28}
            aria-valuemax={48}
            className="hidden cursor-col-resize touch-none items-center justify-center lg:flex"
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                const box = grid.current!.getBoundingClientRect();
                resize(Math.min(48, Math.max(28, Math.round((100 * (box.right - e.clientX)) / box.width))));
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') resize(Math.min(48, Math.max(28, width + (e.key === 'ArrowLeft' ? 2 : -2))));
            }}
          >
            <span className="h-10 w-1 rounded-full bg-[var(--edge)]" />
          </div>
          <aside
            aria-label="請求執行資訊"
            className={'panel min-h-0 min-w-0 flex-col overflow-hidden p-4 sm:p-5 ' + (inspecting ? 'flex' : 'hidden lg:flex')}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !(e.target as Element).closest('[role="dialog"]')) close();
            }}
          >
            <GlassButton size="sm" pull={false} material="tinted" className="chip link mb-3 self-start lg:hidden" ref={back} onClick={close}>
              ‹ 返回清單
            </GlassButton>
            <TrafficInspector request={panel} onOpenDetails={() => { pinned.current = true; }} />
          </aside>
        </div>
      </div>
    </div>
  );
}
