import { formatTime, requestStatus } from '@/request-display';
import {TrafficInspector} from './TrafficInspector';
import {describeRequest} from '../../../src/dashboard-request-summary';
import { HugeiconsIcon } from '@hugeicons/react';
import { Search01Icon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/api';
import { Checkbox } from '@/components/liquid-glass/controls/Checkbox';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { GlassSelect } from '@/components/liquid-glass/glass-select';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ChannelView, RequestView } from '@/types';

type Props = {
  channels: ChannelView[];
  liveRequests: RequestView[];
  initialSelected: RequestView | null;
  onConsumeInitialSelected: () => void;
  onUnauthorized: () => void;
};

export function TrafficView({
  channels,
  liveRequests,
  initialSelected,
  onConsumeInitialSelected,
  onUnauthorized,
}: Props) {
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<RequestView[]>(liveRequests);
  const [selected, setSelected] = useState<RequestView | null>(initialSelected ?? liveRequests[0] ?? null);
  const [loading, setLoading] = useState(false);

  const [inspecting, setInspecting] = useState(() => Boolean(initialSelected) && window.matchMedia('(width < 64rem)').matches);
  const back = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const wasFiltered = useRef(false);
  const isFiltered = channelFilter !== 'all' || errorsOnly || search.trim().length > 0;

  useEffect(() => {
    if (initialSelected) {
      setSelected(initialSelected);
      onConsumeInitialSelected();
    }
  }, [initialSelected, onConsumeInitialSelected]);

  useEffect(() => {
    if (isFiltered) return;
    setItems(liveRequests);
    if (wasFiltered.current) {
      setSelected(liveRequests[0] ?? null);
      wasFiltered.current = false;
      return;
    }
    setSelected(prev => {
      if (!prev) return liveRequests[0] ?? null;
      return liveRequests.find(item => item.request_id === prev.request_id) ?? prev;
    });
  }, [isFiltered, liveRequests]);

  useEffect(() => {
    if (!isFiltered) { setLoading(false); return; }
    wasFiltered.current = true;
    const controller = new AbortController();
    let timer: number;
    let stopped = false;
    setItems([]);
    setSelected(null);
    setLoading(true);
    const refresh = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const query = {
          channelId: channelFilter !== 'all' ? channelFilter : undefined,
          status: errorsOnly ? 'errors' : undefined,
          search: search.trim() || undefined,
          limit: 200,
        };
        let { requests } = await api.requests(query, signal);
        if (stopped) return;
        // Preserve literal filename searches. The API stores tool and action separately.
        const pair = query.search?.match(/^(\w+)\.(\w+)$/);
        if (!requests.length && pair) {
          const [, tool, action] = pair;
          const fallback = await api.requests({ ...query, tool: tool.toLowerCase(), search: action }, signal);
          if (stopped) return;
          requests = fallback.requests.filter(item => item.action?.toLowerCase() === action.toLowerCase());
        }
        setItems(requests);
        setSelected(prev => requests.find(item => item.request_id === prev?.request_id) ?? requests[0] ?? null);
      } catch (err) {
        if (stopped) return;
        if (err instanceof ApiError && err.status === 401) {
          stopped = true;
          onUnauthorized();
          return;
        }
        toast.error(err instanceof ApiError ? err.message : '查詢流量紀錄失敗');
      } finally {
        if (!stopped) {
          setLoading(false);
          // Schedule after settlement so slow queries never overlap or get starved by SSE frames.
          timer = window.setTimeout(() => void refresh(), 2000);
        }
      }
    };
    timer = window.setTimeout(() => void refresh(), 220);
    return () => { stopped = true; controller.abort(); window.clearTimeout(timer); };
  }, [isFiltered, channelFilter, errorsOnly, search, onUnauthorized]);

  useEffect(() => {
    if (inspecting) back.current?.focus();
    else origin.current?.focus({ preventScroll: true });
  }, [inspecting]);

  const channelOptions=[{value:'all',label:'全部通道'},...channels.map(c=>({value:c.channel_id,label:c.name}))];
  return (
    <div className="h-full overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-6">
      <div className="mx-auto flex h-full min-h-80 max-w-[1760px] flex-col gap-4">
        <div className="flex items-baseline justify-between gap-2 px-1">
          <h1 className="text-2xl font-semibold tracking-tight">流量</h1>
          <span className="muted text-xs tabular-nums">{loading ? '查詢中' : `${isFiltered ? '符合' : '最新'} ${items.length} 筆`}</span>
        </div>
        <div className={`traffic-filters shrink-0 items-center gap-3 ${inspecting ? 'hidden' : 'grid'} lg:grid`}>
          <GlassSelect label="篩選通道" hideLabel material="tinted" className="w-full! min-w-0 gap-0!" value={channelFilter}
            onValueChange={v => setChannelFilter(v ?? 'all')} options={channelOptions}/>
          <div className="col-span-2 row-start-2 min-w-0 sm:col-span-1 sm:row-auto">
            <GlassInput size="md" material="tinted" optics={{shadow:0}} placeholder="搜尋工具、通道、目標或錯誤" aria-label="搜尋流量"
              clearLabel="清除" value={search} onValueChange={setSearch} start={<HugeiconsIcon icon={Search01Icon}/>}
              className="w-full bg-white text-[#1D1D1F] shadow-none dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"/>
          </div>
          <Checkbox label="僅顯示異常" color="#007AFF" checked={errorsOnly} onChange={setErrorsOnly}/>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1 gap-4 lg:grid-cols-[minmax(0,1fr)_clamp(310px,28vw,440px)]">
          <section aria-label="請求清單" className={`panel min-w-0 overflow-y-auto ${inspecting ? 'hidden' : ''} ${selected ? '' : 'lg:col-span-2'} lg:block`}>
            <div className="traffic-row muted sticky top-0 z-10 hidden border-b border-black/5 bg-[#F5F5F7] py-3 text-xs sm:grid dark:border-white/10 dark:bg-[#252528]">
              <span>工具與通道</span><span>執行內容</span><span>回傳</span><span className="text-right">耗時 / 時間</span>
            </div>
            {!items.length ? <div className="muted grid h-40 place-items-center text-sm">{loading ? '正在查詢…' : isFiltered ? '沒有符合條件的請求' : '尚無請求'}</div>
            : <div className="divide-y divide-black/5 dark:divide-white/5">{items.map(req => {
              const summary = describeRequest(req);
              const st = requestStatus[req.status] ?? requestStatus.error;
              const active = selected?.request_id === req.request_id;
              return (
                <button key={req.request_id} type="button" aria-current={active ? 'true' : undefined}
                  onClick={event => {
                    origin.current = event.currentTarget;
                    setSelected(req);
                    if (window.matchMedia('(width < 64rem)').matches) setInspecting(true);
                  }}
                  className="traffic-row grid w-full cursor-pointer items-center gap-y-1 py-3 text-left text-[13px] hover:bg-black/4 focus-visible:outline-offset-[-3px] lg:aria-current:bg-blue-500/10 lg:aria-current:shadow-[inset_3px_0_#3285ff] dark:hover:bg-white/5">
                  <span className="min-w-0">
                    <span className="flex items-center gap-2"><span title={st.label} className={`size-2 shrink-0 rounded-full ${st.dot}`}/>
                      <strong className="truncate font-mono">{req.tool}{req.action ? `.${req.action}` : ''}</strong>
                      <span className="sr-only">{st.label}</span>
                    </span>
                    <span className="muted mt-1 block truncate text-xs" title={req.channel_name}>{req.channel_name}</span>
                  </span>
                  <span className="col-span-2 truncate sm:col-span-1" title={summary.command}>{summary.command}</span>
                  <span className="muted col-span-2 truncate sm:col-span-1" title={summary.response}>{summary.response}</span>
                  <span className="muted col-start-2 row-start-1 text-right text-xs whitespace-nowrap tabular-nums sm:col-start-auto sm:row-auto">
                    {req.duration_ms === null ? st.label : `${req.duration_ms} ms`}
                    <span className="mt-1 block">{formatTime(req.started_at)}</span>
                  </span>
                </button>
              );
            })}</div>}
          </section>
          <aside aria-label="請求執行資訊" className={`panel min-h-0 min-w-0 flex-col overflow-hidden p-5 ${inspecting ? 'flex' : 'hidden'} ${selected ? 'lg:flex' : 'lg:hidden'}`}
            onKeyDown={e => { if (e.key === 'Escape' && !(e.target as Element).closest('[role="dialog"]')) setInspecting(false); }}>
            <button type="button" ref={back} onClick={() => setInspecting(false)} className="mb-3 self-start py-2 text-sm text-blue-600 lg:hidden dark:text-blue-400">‹ 返回清單</button>
            <TrafficInspector key={selected?.request_id} request={selected}/>
          </aside>
        </div>
      </div>
    </div>
  );
}
