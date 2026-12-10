import {TrafficInspector} from './TrafficInspector';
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

  const channelOptions = [
    { value: 'all', label: '全部通道' },
    ...channels.map(ch => ({ value: ch.channel_id, label: ch.name })),
  ];

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 pt-[var(--nav-offset)] pb-6 sm:px-6 xl:overflow-hidden">
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-5">
        <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-2 px-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">流量</h1>
          <span className="text-xs text-[#6E6E73] tabular-nums dark:text-[#98989D]">
            {isFiltered ? `即時篩選最新 ${items.length} 筆` : `即時串流最新 ${items.length} 筆`}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <GlassSelect
            label="篩選通道"
            hideLabel
            material="tinted"
            className="w-full! shrink-0 gap-0! sm:w-72!"
            value={channelFilter}
            onValueChange={val => setChannelFilter(val ?? 'all')}
            options={channelOptions}
          />

          <div className="min-w-52 flex-1">
            <GlassInput
              size="lg"
              material="tinted"
              optics={{shadow:0}}
              placeholder="搜尋工具名稱、檔案路徑、錯誤碼..."
              aria-label="搜尋流量"
              clearLabel="清除"
              value={search}
              onValueChange={setSearch}
              start={<HugeiconsIcon icon={Search01Icon} />}
              className="w-full bg-white text-[#1D1D1F] shadow-none dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"
            />
          </div>

          <Checkbox
            label="僅顯示異常"
            color="#007AFF"
            checked={errorsOnly}
            onChange={setErrorsOnly}
          />

        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          {/* Request Table Grouped Surface */}
          <section className="flex min-h-72 flex-col overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] xl:min-h-0 dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="min-w-[580px]">
                <div className="sticky top-0 z-10 grid grid-cols-[72px_124px_132px_72px_72px_minmax(0,1fr)] gap-2 border-b border-black/[0.07] bg-[#F5F5F7]/95 px-4 py-2.5 text-[11px] font-medium text-[#6E6E73] backdrop-blur-sm dark:border-white/[0.08] dark:bg-[#1C1C1E]/95 dark:text-[#98989D]">
                  <span>時間</span>
                  <span>通道</span>
                  <span>工具</span>
                  <span>狀態</span>
                  <span className="text-right">耗時</span>
                  <span>目標／摘要</span>
                </div>

                {items.length === 0 ? (
                  <div className="grid min-h-48 place-items-center text-xs text-[#6E6E73] dark:text-[#98989D]">
                    {loading ? '正在查詢流量紀錄...' : '沒有符合條件的請求紀錄。'}
                  </div>
                ) : (
                  <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07]">
                    {items.map(req => {
                      const st = statusLabel(req.status);
                      const active = selected?.request_id === req.request_id;
                      return (
                        <button
                          key={req.request_id}
                          type="button"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => setSelected(req)}
                          className={`grid w-full cursor-pointer grid-cols-[72px_124px_132px_72px_72px_minmax(0,1fr)] items-center gap-2 px-4 py-2.5 text-left text-xs transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#007AFF] ${
                            active
                              ? 'bg-[#007AFF]/10 text-[#1D1D1F] dark:bg-[#0A84FF]/16 dark:text-[#F5F5F7]'
                              : 'text-[#1D1D1F] hover:bg-black/[0.025] dark:text-[#F5F5F7] dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <span className="font-mono text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                            {new Date(req.started_at).toLocaleTimeString('zh-TW', { hour12: false })}
                          </span>
                          <span className="truncate text-[11px] text-[#6E6E73] dark:text-[#98989D]">{req.channel_name}</span>
                          <span className="truncate font-mono text-[11px] font-medium">
                            {req.tool}
                            {req.action ? `.${req.action}` : ''}
                          </span>
                          <span className="flex items-center gap-1.5 text-[11px] text-[#1D1D1F] dark:text-[#F5F5F7]">
                            <span className={`size-2 shrink-0 rounded-full ${st.dot}`} />
                            <span className="truncate">{st.badge}</span>
                          </span>
                          <span className="text-right font-mono text-[11px] text-[#6E6E73] tabular-nums dark:text-[#98989D]">
                            {req.duration_ms !== null ? `${req.duration_ms}ms` : '…'}
                          </span>
                          <span className="truncate font-mono text-[11px] text-[#86868B] dark:text-[#8E8E93]">
                            {req.target_summary || req.error_code || '—'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Inspector Grouped Surface */}
          <aside className="flex min-h-72 flex-col overflow-hidden rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ring-1 ring-black/[0.06] xl:min-h-0 dark:bg-[#1C1C1E] dark:shadow-none dark:ring-white/[0.08]">
            <TrafficInspector request={selected} onOpenSettings={onOpenSettings}/>
          </aside>
        </div>
      </div>
    </div>
  );
}
