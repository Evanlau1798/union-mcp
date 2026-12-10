import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowRight01Icon, Copy01Icon, RefreshIcon, Search01Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useState } from 'react';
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function prettyJson(raw: string | null): string {
  if (!raw) return '—';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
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
  const [historyMode, setHistoryMode] = useState(false);
  const [items, setItems] = useState<RequestView[]>(liveRequests);
  const [selected, setSelected] = useState<RequestView | null>(initialSelected ?? liveRequests[0] ?? null);
  const [loading, setLoading] = useState(false);

  const isFiltered = channelFilter !== 'all' || errorsOnly || search.trim().length > 0;
  const usingServerQuery = isFiltered || historyMode;

  useEffect(() => {
    if (initialSelected) {
      setSelected(initialSelected);
      onConsumeInitialSelected();
    }
  }, [initialSelected, onConsumeInitialSelected]);

  const fetchFiltered = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.requests({
        channelId: channelFilter !== 'all' ? channelFilter : undefined,
        status: errorsOnly ? 'errors' : undefined,
        search: search.trim() || undefined,
        limit: 200,
      });
      setItems(res.requests);
      setSelected(prev => {
        if (!prev) return res.requests[0] ?? null;
        return res.requests.find(item => item.request_id === prev.request_id) ?? prev;
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast.error(err instanceof ApiError ? err.message : '查詢流量紀錄失敗');
    } finally {
      setLoading(false);
    }
  }, [channelFilter, errorsOnly, search, onUnauthorized]);

  useEffect(() => {
    if (usingServerQuery) return;
    setItems(liveRequests);
    setSelected(prev => {
      if (!prev) return liveRequests[0] ?? null;
      return liveRequests.find(item => item.request_id === prev.request_id) ?? prev;
    });
  }, [usingServerQuery, liveRequests]);

  useEffect(() => {
    if (!usingServerQuery) return;
    const timer = window.setTimeout(() => void fetchFiltered(), 220);
    return () => window.clearTimeout(timer);
  }, [usingServerQuery, fetchFiltered]);

  const handleManualRefresh = () => {
    setHistoryMode(true);
    void fetchFiltered();
  };

  const handleReturnLive = () => {
    setChannelFilter('all');
    setErrorsOnly(false);
    setSearch('');
    setHistoryMode(false);
  };

  const copyPreview = async (label: string, text: string | null) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(prettyJson(text));
      toast.success(`已複製${label}`);
    } catch {
      toast.error('無法存取剪貼簿');
    }
  };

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
            {usingServerQuery ? `篩選／歷史結果 ${items.length} 筆` : `即時串流最新 ${items.length} 筆`}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <GlassSelect
            label="篩選通道"
            className="w-52! gap-0! [&>div:first-child]:sr-only"
            value={channelFilter}
            onValueChange={val => setChannelFilter(val ?? 'all')}
            options={channelOptions}
          />

          <div className="min-w-52 flex-1">
            <GlassInput
              size="lg"
              placeholder="搜尋工具名稱、檔案路徑、錯誤碼..."
              aria-label="搜尋流量"
              clearLabel="清除"
              value={search}
              onValueChange={setSearch}
              start={<HugeiconsIcon icon={Search01Icon} />}
              className="w-full"
            />
          </div>

          <Checkbox
            label="僅顯示異常"
            color="#007AFF"
            checked={errorsOnly}
            onChange={setErrorsOnly}
          />

          {historyMode && !isFiltered ? (
            <button
              type="button"
              onClick={handleReturnLive}
              className="cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#007AFF] transition hover:bg-black/[0.05] dark:text-[#0A84FF] dark:hover:bg-white/[0.07]"
            >
              回到即時串流
            </button>
          ) : null}

          <button
            type="button"
            aria-label="查詢最新 200 筆歷史紀錄"
            title="查詢最新 200 筆歷史紀錄"
            onClick={handleManualRefresh}
            className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#6E6E73] transition hover:bg-black/[0.06] hover:text-[#1D1D1F] focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#98989D] dark:hover:bg-white/[0.08] dark:hover:text-[#F5F5F7]"
          >
            <HugeiconsIcon icon={RefreshIcon} className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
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
            {!selected ? (
              <div className="grid flex-1 place-items-center py-8 text-xs text-[#6E6E73] dark:text-[#98989D]">
                點選左側請求列以檢視參數與回傳明細
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
                <div className="flex items-center justify-between gap-2 border-b border-black/[0.07] pb-3 dark:border-white/[0.08]">
                  <h2 className="truncate font-mono text-sm font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {selected.tool}
                    {selected.action ? `.${selected.action}` : ''}
                  </h2>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                    <span className={`size-2 rounded-full ${statusLabel(selected.status).dot}`} />
                    {statusLabel(selected.status).badge}
                  </span>
                </div>

                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-black/[0.07] pb-4 text-xs sm:grid-cols-3 xl:grid-cols-2 dark:border-white/[0.08]">
                  <div className="min-w-0">
                    <dt className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">通道</dt>
                    <dd className="mt-0.5 truncate font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{selected.channel_name}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">耗時</dt>
                    <dd className="mt-0.5 font-mono text-[#1D1D1F] tabular-nums dark:text-[#F5F5F7]">
                      {selected.duration_ms !== null ? `${selected.duration_ms} ms` : '執行中'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">回傳大小</dt>
                    <dd className="mt-0.5 font-mono text-[#1D1D1F] tabular-nums dark:text-[#F5F5F7]">
                      {formatBytes(selected.response_bytes)}
                      {selected.has_images ? ' · 含圖片' : ''}
                    </dd>
                  </div>
                  {selected.error_code ? (
                    <div className="min-w-0">
                      <dt className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">錯誤碼</dt>
                      <dd className="mt-0.5 truncate font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{selected.error_code}</dd>
                    </div>
                  ) : null}
                  {selected.context_id ? (
                    <div className="col-span-2 min-w-0 sm:col-span-3 xl:col-span-2">
                      <dt className="text-[11px] text-[#86868B] dark:text-[#8E8E93]">工作階段識別碼（Context ID）</dt>
                      <dd className="mt-0.5 truncate font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{selected.context_id}</dd>
                    </div>
                  ) : null}
                </dl>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">請求參數（去敏截斷預覽）</span>
                    {selected.args_preview ? (
                      <button
                        type="button"
                        onClick={() => void copyPreview('請求參數', selected.args_preview)}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#007AFF] hover:opacity-75 dark:text-[#0A84FF]"
                      >
                        <HugeiconsIcon icon={Copy01Icon} className="size-3" />
                        複製
                      </button>
                    ) : null}
                  </div>
                  <pre className="max-h-44 overflow-auto rounded-xl bg-[#F5F5F7] p-3 font-mono text-[11px] leading-relaxed text-[#1D1D1F] dark:bg-[#141416] dark:text-[#F5F5F7]">
                    {prettyJson(selected.args_preview)}
                  </pre>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">回傳結果（去敏截斷預覽）</span>
                    {selected.result_preview ? (
                      <button
                        type="button"
                        onClick={() => void copyPreview('回傳結果', selected.result_preview)}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[#007AFF] hover:opacity-75 dark:text-[#0A84FF]"
                      >
                        <HugeiconsIcon icon={Copy01Icon} className="size-3" />
                        複製
                      </button>
                    ) : null}
                  </div>
                  <pre className="max-h-52 overflow-auto rounded-xl bg-[#F5F5F7] p-3 font-mono text-[11px] leading-relaxed text-[#1D1D1F] dark:bg-[#141416] dark:text-[#F5F5F7]">
                    {prettyJson(selected.result_preview)}
                  </pre>
                </div>

                <div className="mt-auto flex items-center justify-between gap-2 border-t border-black/[0.07] pt-3 text-[11px] text-[#6E6E73] dark:border-white/[0.08] dark:text-[#98989D]">
                  <span>如需熔斷通道或強制關閉工作階段</span>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-medium text-[#007AFF] hover:opacity-75 dark:text-[#0A84FF]"
                  >
                    前往設定
                    <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
                  </button>
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
