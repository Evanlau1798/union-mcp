import {TrafficInspector} from './TrafficInspector';
import {describeRequest} from '../../../src/dashboard-request-summary';
import { HugeiconsIcon } from '@hugeicons/react';
import { Search01Icon } from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';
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
  onOpenSettings: () => void;
};

function statusLabel(status: RequestView['status']): { badge: string; dot: string } {
  switch (status) {
    case 'running': return { badge: '執行中', dot: 'bg-[#007AFF] dark:bg-[#0A84FF]' };
    case 'completed': return { badge: '成功', dot: 'bg-[#34C759]' };
    case 'blocked_frozen': return { badge: '急停阻擋', dot: 'bg-[#FF9500]' };
    case 'blocked_paused': return { badge: '已熔斷', dot: 'bg-[#FF9500]' };
    case 'aborted': return { badge: '已中止', dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' };
    default: return { badge: '失敗', dot: 'bg-[#FF3B30] dark:bg-[#FF453A]' };
  }
}

export function TrafficView({
  channels,
  liveRequests,
  initialSelected,
  onConsumeInitialSelected,
  onUnauthorized,
  onOpenSettings,
}: Props) {
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<RequestView[]>(liveRequests);
  const [selected, setSelected] = useState<RequestView | null>(initialSelected ?? liveRequests[0] ?? null);
  const [loading, setLoading] = useState(false);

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
    setSelected(prev => {
      if (!prev) return liveRequests[0] ?? null;
      return liveRequests.find(item => item.request_id === prev.request_id) ?? prev;
    });
  }, [isFiltered, liveRequests]);

  useEffect(() => {
    if (!isFiltered) { setLoading(false); return; }
    const controller = new AbortController();
    let timer: number;
    let stopped = false;
    setItems([]);
    setSelected(null);
    setLoading(true);
    const refresh = async () => {
      try {
        const res = await api.requests({
          channelId: channelFilter !== 'all' ? channelFilter : undefined,
          status: errorsOnly ? 'errors' : undefined,
          search: search.trim() || undefined,
          limit: 200,
        }, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
        if (stopped) return;
        setItems(res.requests);
        setSelected(prev => res.requests.find(item => item.request_id === prev?.request_id) ?? res.requests[0] ?? null);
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

  const channelOptions=[{value:'all',label:'全部通道'},...channels.map(c=>({value:c.channel_id,label:c.name}))];
  return <div className="flex h-full flex-col overflow-y-auto px-4 pt-[var(--nav-offset)] pb-8 sm:px-6 2xl:overflow-hidden">
   <div className="mx-auto flex min-h-0 w-full max-w-[1760px] flex-1 flex-col gap-5">
    <div className="flex shrink-0 items-baseline justify-between gap-2 px-1"><h1 className="text-2xl font-semibold tracking-tight">流量</h1><span className="text-xs tabular-nums text-[#86868B]">{loading?'查詢中':`${items.length} 筆請求`}</span></div>
    <div className="flex shrink-0 flex-wrap items-center gap-3">
     <GlassSelect label="篩選通道" hideLabel material="tinted" className="w-full! shrink-0 gap-0! sm:w-64!" value={channelFilter} onValueChange={v=>setChannelFilter(v??'all')} options={channelOptions}/>
     <div className="min-w-48 flex-1"><GlassInput size="lg" material="tinted" optics={{shadow:0}} placeholder="搜尋工具、執行內容或錯誤…" aria-label="搜尋流量" clearLabel="清除" value={search} onValueChange={setSearch} start={<HugeiconsIcon icon={Search01Icon}/>} className="w-full bg-white shadow-none dark:bg-[#2C2C2E]"/></div>
     <Checkbox label="僅顯示異常" color="#007AFF" checked={errorsOnly} onChange={setErrorsOnly}/>
    </div>
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1fr)_400px]">
     <section aria-label="請求清單" className="flex min-h-60 min-w-0 flex-col overflow-hidden rounded-2xl border border-black/5 bg-white dark:border-white/10 dark:bg-[#1C1C1E]">
      <div className="max-h-[56dvh] min-h-0 flex-1 overflow-y-auto 2xl:max-h-none">
       <div className="sticky top-0 z-10 hidden grid-cols-[minmax(96px,.7fr)_64px_112px_minmax(0,1.3fr)_minmax(0,1.2fr)] gap-4 border-b border-black/5 bg-[#F5F5F7] px-5 py-3 text-xs text-[#86868B] md:grid dark:border-white/10 dark:bg-[#252528]"><span>通道名稱</span><span>耗時</span><span>使用工具</span><span>執行內容</span><span>回傳</span></div>
       {!items.length?<div className="grid min-h-48 place-items-center text-xs text-[#86868B]">{loading?'正在查詢…':'沒有符合條件的請求'}</div>:<div className="divide-y divide-black/5 dark:divide-white/5">{items.map(req=>{
        const summary=describeRequest(req),st=statusLabel(req.status),active=selected?.request_id===req.request_id;
        return <button key={req.request_id} type="button" aria-current={active?'true':undefined} onClick={()=>setSelected(req)}
         className={`grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-5 py-4 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#007AFF] md:grid-cols-[minmax(96px,.7fr)_64px_112px_minmax(0,1.3fr)_minmax(0,1.2fr)] ${active?'bg-[#007AFF]/8':'hover:bg-black/3 dark:hover:bg-white/5'}`}>
         <span className="flex min-w-0 items-center gap-2"><span title={st.badge} className={`size-1.5 shrink-0 rounded-full ${st.dot}`}/><span className="truncate">{req.channel_name}</span><span className="sr-only">{st.badge}</span></span>
         <span className="font-mono text-[11px] tabular-nums text-[#86868B]">{req.duration_ms??Math.max(0,Date.now()-req.started_at)} ms</span>
         <strong className="col-span-2 truncate font-mono text-[11px] md:col-span-1">{req.tool}{req.action?`.${req.action}`:''}</strong>
         <span className="col-span-2 min-w-0 break-words font-mono text-xs text-[#6E6E73] md:col-span-1 md:truncate dark:text-[#AEAEB2]" title={summary.command}>{summary.command}</span>
         <span className="col-span-2 line-clamp-2 min-w-0 break-words text-xs text-[#86868B] md:col-span-1" title={summary.response}>{summary.response}</span>
        </button>;
       })}</div>}
      </div>
     </section>
     <aside aria-label="請求執行資訊" className="flex min-h-72 min-w-0 flex-col overflow-hidden rounded-2xl border border-black/5 bg-white p-5 dark:border-white/10 dark:bg-[#1C1C1E]"><TrafficInspector key={selected?.request_id} request={selected} onOpenSettings={onOpenSettings}/></aside>
    </div>
   </div>
  </div>;
}
