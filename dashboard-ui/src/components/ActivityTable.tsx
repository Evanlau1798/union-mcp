import { activityDuration } from '@/request-display';
import { t, useLanguage, translateLabel } from '@/i18n';
import { type CSSProperties, type ReactNode, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Alert02Icon, Image01Icon } from '@hugeicons/core-free-icons';
import { activityCwd, sameActivity, type ConnectionTask } from '../../../src/dashboard-connections';
import { describeRequest } from '../../../src/dashboard-request-summary';
import { api } from '@/api';
import { useNavigation } from '@/navigation';
import { workEnabled } from '@/features';
import { channelColor, failed, formatTime, requestStatus, toolLabel } from '@/request-display';
import type { Activity, ChannelView, RequestView } from '@/types';
import { ActivityClock, Elapsed } from './ActivityClock';
import { useEventPreview } from './activity/useEventPreview';
import { useRowHighlight } from './activity/useRowHighlight';
import { RequestDetailDialog } from './RequestDetailDialog';
import './activity.css';

type Props = {
  timeline?: React.RefObject<HTMLElement|null>;
  events?: Activity[];
  rows: Activity[];
  channels: Map<string, ChannelView>;
  sources: Map<string,string>;
  tasks: ConnectionTask[];
  recent: RequestView[];
  timestamp: number;
  ticking: boolean;
  threshold?: number;
  empty: ReactNode;
  loading?: boolean;
  dated?: boolean;
  from?: number;
  carryLabel?:string;
  onReadHistory?: (reading:boolean) => void;
};

// All rows use the same single-line layout at each breakpoint. Measure an
// actual row so density, zoom and mobile typography also apply to the spacers.
function useActivityWindow(list: React.RefObject<HTMLDivElement | null>, count: number) {
  const [range, setRange] = useState({ start: 0, size: 16, height: 59 });
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || count <= 16) return;
    let observer: ResizeObserver;
    let measured: HTMLElement | null = null;
    function update() {
      const row = box!.querySelector<HTMLElement>('.data-row');
      if (!row) return;
      if (row !== measured) {
        if (measured) observer.unobserve(measured);
        observer.observe(row);
        measured = row;
      }
      const height = row.getBoundingClientRect().height;
      if (!height) return;
      const size = Math.ceil(box!.clientHeight / height) + 8;
      const start = Math.max(0, Math.min(count - size, Math.floor(box!.scrollTop / height) - 4));
      setRange(prev => prev.start === start && prev.size === size && prev.height === height
        ? prev : {start, size, height});
    }
    // ResizeObserver delivers the initial measurement after layout. Reading
    // the row here forces a synchronous layout on every Activity reveal.
    observer = new ResizeObserver(update);
    observer.observe(box);
    box.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener('scroll', update);
    };
  }, [list, count, range.start]);
  const start = count <= 16 ? 0 : Math.min(range.start, Math.max(0, count - range.size));
  const end = count <= 16 ? count : Math.min(count, start + range.size);
  return { start, end, before: start * range.height, after: (count - end) * range.height };
}

function isFull(row?: Activity): row is RequestView {
  return !!row && 'args_preview' in row;
}

type RowProps = {
  pinned?:boolean;
  row: Activity;
  dated?:boolean;
  carried?:string;
  name: string;
  bot?: string;
  color: string;
  threshold: number;
  stage?: ConnectionTask['stage'];
  start: number;
  inspect: (row: Activity) => void;
};

function timelineCommand(row: Activity) {
  const text = row.command_summary;
  if (!text || !row.command_labels) return text;
  let localized = '', cursor = 0;
  for (const [start, end] of row.command_labels) {
    localized += text.slice(cursor, start) + translateLabel(text.slice(start, end));
    cursor = end;
  }
  return localized + text.slice(cursor);
}

const ActivityRow = memo(function ActivityRow({ row, pinned, dated, carried, name, bot, color, threshold, stage, start, inspect }: RowProps) {
  const {resolved}=useLanguage();
  const text = (isFull(row) && describeRequest(row, translateLabel).command) || timelineCommand(row) || toolLabel(row);
  const dir = row.cwd || (isFull(row) && activityCwd(row)) || '';
  const split = Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\'));
  const status = stage === 'queued' ? t('排隊中') : stage ? t('執行中') : requestStatus[row.status].label;
  return (
    <button type="button" className="activity-line data-row" data-row-seq={row.seq} data-pinned={pinned||undefined} data-stage={stage} aria-haspopup="dialog" style={{'--channel-color': color} as CSSProperties}
      onClick={() => inspect(row)}
      onKeyDown={e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
        if (next instanceof HTMLButtonElement) next.focus();
      }}>
      <time className="muted tabular-nums" title={new Date(start).toLocaleString(resolved,{timeZoneName:'shortOffset'})}>
        {dated&&<span className="act-day">{new Date(start).toLocaleDateString(resolved,{month:'numeric',day:'numeric'})} </span>}
        {formatTime(start)}
      </time>
      <span className="activity-tool min-w-0">
        <span className="flex items-center gap-1.5">
          {carried&&<span className="act-carry">{carried}</span>}
          <b className="truncate font-mono" title={toolLabel(row)}>{toolLabel(row)}</b>
          {failed(row) && <HugeiconsIcon icon={Alert02Icon} className="size-4 shrink-0 text-red-500" />}
          {row.has_images && <HugeiconsIcon icon={Image01Icon} aria-label={t('含圖片')} className="size-4 shrink-0 text-blue-500" />}
          {bot && <span aria-hidden className="muted max-w-[45%] shrink-0 truncate text-[11px] min-[720px]:hidden">{bot}</span>}
          <span className="sr-only">{status}</span>
        </span>
        <span className="activity-channel muted block truncate text-xs" title={name}>{name}</span>
      </span>
      <span className="activity-command truncate font-mono" title={text}>{text}</span>
      <span className="activity-cwd muted flex min-w-0 text-xs" title={dir} aria-label={t('工作目錄 ') + (dir || '—')}>
        {split > 0 && <span className="truncate">{dir.slice(0, split)}</span>}
        <span className="shrink-0 truncate">{dir.slice(Math.max(0, split)) || '—'}</span>
      </span>
      <span className="activity-time text-right tabular-nums" title={status}>
        {stage ? <Elapsed start={start} threshold={threshold} /> :
          <span className={(row.duration_ms ?? 0) >= threshold ? 'slow' : ''}>
            {row.duration_ms == null ? '—' : activityDuration(row.duration_ms)}
          </span>}
      </span>
    </button>
  );
}, (a,b) => {
  if (a.pinned!==b.pinned||a.dated!==b.dated||a.carried!==b.carried||a.inspect !== b.inspect || a.name !== b.name || a.bot !== b.bot || a.color !== b.color || a.stage !== b.stage ||
    a.start !== b.start || a.threshold !== b.threshold) return false;
  if (a.row === b.row) return true;
  const fields = Object.keys(a.row) as (keyof Activity)[];
  return fields.length === Object.keys(b.row).length && fields.every(key => a.row[key] === b.row[key]);
});

export function botLabel(id: string, sources: Map<string,string>) {
  return 'Bot · ' + (sources.get(id) || id.slice(0,8));
}

function sourceName(row: Activity, {channels, sources}: Props) {
  const name = channels.get(row.channel_id)?.name ?? row.channel_name;
  return workEnabled && row.bot_id ? botLabel(row.bot_id, sources) + ' · ' + name : name;
}

function Inspection(props: Props) {
  const { rows, recent, tasks, timestamp } = props;
  const { entry: { selected }, close } = useNavigation();
  const [loaded, setLoaded] = useState<RequestView>();
  const [error, report] = useState('');
  const current = selected && rows.find(r => r.request_id === selected.request_id);
  const latest = selected && recent.find(r => r.request_id === selected.request_id);
  const task = selected && tasks.find(t => sameActivity(t.request, selected) &&
    (t.background || (selected.status === 'running' && current?.finished_at == null)));
  const id = selected?.request_id;
  const full = isFull(current) ? current : undefined;
  const cached = loaded?.request_id === id ? loaded : undefined;
  const last = useRef<RequestView | undefined>(undefined);
  const retained = last.current?.request_id === id ? last.current : undefined;
  const complete = [full, latest, cached, retained].find(r => r && r.status !== 'running');
  const data = (task?.background && complete) || task?.request || complete || full || latest || cached ||
    (isFull(selected) ? selected : undefined);
  const needsDetail = Boolean(selected?.seq && (!data || (!task && data.status === 'running' && current?.status !== 'running')));
  useEffect(() => {
    report('');
    if (!id || !needsDetail) return;
    let closed = false;
    void api.detail(id).then(r => { if (!closed) setLoaded(r); })
      .catch(() => { if (!closed) report(t('這筆請求已無法讀取')); });
    return () => { closed = true; };
  }, [id, needsDetail]);
  // Keep a selected record readable even if it falls out of the current time window.
  useLayoutEffect(() => {
    if (data) last.current = data;
  }, [data]);
  const record = data ?? (!selected || last.current?.request_id === id ? last.current : undefined);
  if (!selected && !record) return null;
  return <RequestDetailDialog open={!!selected} onClose={close} timestamp={timestamp}
    request={record && { ...record, channel_name: sourceName(record, props) }}
    liveTask={task} observedOnly={record?.status === 'running' && !task && !latest && !current}
    error={error} />;
}

export function ActivityTable(props: Props) {
  const {rows, channels, timestamp, ticking, threshold, empty, loading, onReadHistory} = props;
  const { entry: { visit, selected }, inspect } = useNavigation();
  const list = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!restored.current && !loading && rows.length && list.current) {
      list.current.scrollTop = visit.listScroll;
      restored.current = true;
    }
  }, [loading, rows.length, visit]);
  useLayoutEffect(() => {
    if (selected) origin.current = document.activeElement as HTMLElement;
    else if (origin.current) {
      const target = origin.current;
      origin.current = null;
      const frame = requestAnimationFrame(() => (target.isConnected ? target : list.current)?.focus({preventScroll:true}));
      return () => cancelAnimationFrame(frame);
    }
  }, [selected]);
  const pin=useEventPreview(props.timeline,props.events,rows);
  useRowHighlight(list,props.timeline);
  const rest=pin?rows.filter(r=>r.seq!==pin.seq):rows;
  const windowed = useActivityWindow(list, rest.length);
  function render(row:Activity){
    const channel=channels.get(row.channel_id);
    // A later SSE job snapshot must never rewrite a historical page.
    const stage=row.status!=='running'?undefined:row.job_status==='queued'?'queued':
      row.job_started_at!=null||['mcp','browser_use','computer_use'].includes(row.tool)||row.tool.startsWith('codex_')?'downstream':'processing';
    return <ActivityRow key={row.request_id} pinned={row===pin} dated={props.dated}
      carried={props.from!==undefined&&row.started_at<props.from?props.carryLabel:undefined} row={row} inspect={inspect}
      name={sourceName(row,props)} color={channelColor(channel)}
      bot={workEnabled&&row.bot_id?props.sources.get(row.bot_id)||'Bot':undefined}
      threshold={channel?.config.monitoring?.slow_ms??threshold??2000}
      stage={stage} start={Math.min(row.job_started_at??row.started_at,row.started_at)}/>;
  }
  return (
    <div className="activity-table flex min-h-0 min-w-0 flex-1 flex-col" data-ticking={ticking}>
      <div className="activity-line activity-head muted">
        <span className="max-[719px]:hidden">{t('時間')}</span><span className="max-[719px]:hidden">{t('工具與通道')}</span>
        <span>{t('執行內容')}</span><span className="text-right max-[719px]:hidden">{t('工作目錄')}</span><span className="text-right">{t('執行時間')}</span>
      </div>
      <div data-glass-skip="" className="activity-scroll min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]" ref={list} tabIndex={-1}
        onScroll={e => {
          visit.listScroll = e.currentTarget.scrollTop;
          if (visit.listScroll > 5 || visit.listScroll <= 1) onReadHistory?.(visit.listScroll > 5);
        }}>
        {!rows.length && <div role="status" className="muted grid min-h-32 place-items-center text-sm">{loading ? t('載入中…') : empty}</div>}
        <ActivityClock timestamp={timestamp} ticking={ticking && (pin?.status==='running'||rows.some(r => r.status === 'running'))}>
          {pin&&render(pin)}
          {windowed.before > 0 && <div aria-hidden style={{height:windowed.before}} />}
          {rest.slice(windowed.start, windowed.end).map(render)}
          {windowed.after > 0 && <div aria-hidden style={{height:windowed.after}} />}
        </ActivityClock>
      </div>
      <Inspection {...props} />
    </div>
  );
}
