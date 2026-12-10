import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon, RefreshIcon, Search01Icon, Settings02Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/api';
import { GlassButton } from '@/components/liquid-glass';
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
    case 'running': return { badge: '執行中', dot: 'bg-sky-500 dark:bg-sky-400' };
    case 'completed': return { badge: '成功', dot: 'bg-emerald-500 dark:bg-emerald-400' };
    case 'blocked_frozen': return { badge: '急停阻擋', dot: 'bg-amber-500 dark:bg-amber-400' };
    case 'blocked_paused': return { badge: '已熔斷', dot: 'bg-amber-500 dark:bg-amber-400' };
    case 'aborted': return { badge: '已中止', dot: 'bg-rose-500 dark:bg-rose-400' };
    default: return { badge: '失敗', dot: 'bg-rose-600 dark:bg-rose-500' };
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
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 xl:overflow-hidden">
      <h1 className="sr-only">即時流量與請求明細</h1>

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
          color="#F43F5E"
          checked={errorsOnly}
          onChange={setErrorsOnly}
        />

        {historyMode && !isFiltered ? (
          <GlassButton
            size="md"
            material="clear"
            onClick={handleReturnLive}
            title="切換回即時串流（最新 80 筆）"
          >
            回到即時串流
          </GlassButton>
        ) : null}

        <GlassButton
          size="md"
          material="clear"
          aria-label="查詢最新 200 筆歷史紀錄"
          title="查詢最新 200 筆歷史紀錄"
          className="w-10 shrink-0 px-0!"
          icon={<HugeiconsIcon icon={RefreshIcon} className={loading ? 'animate-spin' : ''} />}
          onClick={handleManualRefresh}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className="flex min-h-72 flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white xl:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="min-w-[580px]">
              <div className="sticky top-0 z-10 grid grid-cols-[72px_124px_132px_72px_72px_minmax(0,1fr)] gap-2 border-b border-neutral-200 bg-neutral-50 px-4 py-2.5 text-[11px] font-medium text-neutral-600 dark:border-white/10 dark:bg-[#101622] dark:text-white/65">
                <span>時間</span>
                <span>通道</span>
                <span>工具</span>
                <span>狀態</span>
                <span className="text-right">耗時</span>
                <span>目標／摘要</span>
              </div>

              {items.length === 0 ? (
                <div className="grid min-h-48 place-items-center text-xs text-neutral-500 dark:text-white/60">
                  {loading ? '正在查詢流量紀錄...' : '沒有符合條件的請求紀錄。'}
                </div>
              ) : (
                items.map(req => {
                  const st = statusLabel(req.status);
                  const active = selected?.request_id === req.request_id;
                  return (
                    <button
                      key={req.request_id}
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => setSelected(req)}
                      className={`grid w-full cursor-pointer grid-cols-[72px_124px_132px_72px_72px_minmax(0,1fr)] items-center gap-2 border-b border-neutral-100 px-4 py-2.5 text-left text-xs transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#3291FF] dark:border-white/[0.05] ${
                        active
                          ? 'bg-[#0A84FF]/12 text-neutral-900 dark:bg-[#0A84FF]/18 dark:text-white'
                          : 'text-neutral-800 hover:bg-neutral-50 dark:text-white/85 dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="font-mono text-[11px] text-neutral-500 tabular-nums dark:text-white/65">
                        {new Date(req.started_at).toLocaleTimeString('zh-TW', { hour12: false })}
                      </span>
                      <span className="truncate text-[11px] text-neutral-700 dark:text-white/80">{req.channel_name}</span>
                      <span className="truncate font-mono text-[11px] font-medium text-neutral-900 dark:text-white">
                        {req.tool}
                        {req.action ? `.${req.action}` : ''}
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] text-neutral-800 dark:text-white/85">
                        <span className={`size-1.5 shrink-0 rounded-full ${st.dot}`} />
                        <span className="truncate">{st.badge}</span>
                      </span>
                      <span className="text-right font-mono text-[11px] text-neutral-600 tabular-nums dark:text-white/70">
                        {req.duration_ms !== null ? `${req.duration_ms}ms` : '…'}
                      </span>
                      <span className="truncate font-mono text-[11px] text-neutral-500 dark:text-white/65">
                        {req.target_summary || req.error_code || '—'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </section>

        <aside className="flex min-h-72 flex-col rounded-2xl border border-neutral-200 bg-white p-4 xl:min-h-0 dark:border-white/10 dark:bg-[#131924]">
          {!selected ? (
            <div className="grid flex-1 place-items-center py-8 text-xs text-neutral-500 dark:text-white/60">
              點選左側請求列以檢視參數與回傳明細
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
              <div className="flex items-center justify-between gap-2">
                <h2 className="truncate font-mono text-sm font-semibold text-neutral-900 dark:text-white">
                  {selected.tool}
                  {selected.action ? `.${selected.action}` : ''}
                </h2>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-neutral-200 bg-neutral-100 px-2.5 py-0.5 text-[11px] font-medium text-neutral-800 dark:border-white/12 dark:bg-white/8 dark:text-white/90">
                  <span className={`size-1.5 rounded-full ${statusLabel(selected.status).dot}`} />
                  {statusLabel(selected.status).badge}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs sm:grid-cols-3 xl:grid-cols-2 dark:border-white/10 dark:bg-[#192130]">
                <div className="min-w-0">
                  <div className="text-[11px] text-neutral-500 dark:text-white/60">通道</div>
                  <div className="mt-0.5 truncate font-medium text-neutral-900 dark:text-white">{selected.channel_name}</div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-neutral-500 dark:text-white/60">耗時</div>
                  <div className="mt-0.5 font-mono text-neutral-900 tabular-nums dark:text-white">
                    {selected.duration_ms !== null ? `${selected.duration_ms} ms` : '執行中'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] text-neutral-500 dark:text-white/60">回傳大小</div>
                  <div className="mt-0.5 font-mono text-neutral-800 tabular-nums dark:text-white/85">
                    {formatBytes(selected.response_bytes)}
                    {selected.has_images ? ' · 含圖片' : ''}
                  </div>
                </div>
                {selected.error_code ? (
                  <div className="min-w-0">
                    <div className="text-[11px] text-neutral-500 dark:text-white/60">錯誤碼</div>
                    <div className="mt-0.5 truncate font-mono text-rose-600 dark:text-rose-300">{selected.error_code}</div>
                  </div>
                ) : null}
                {selected.context_id ? (
                  <div className="col-span-2 min-w-0 sm:col-span-3 xl:col-span-2">
                    <div className="text-[11px] text-neutral-500 dark:text-white/60">工作階段識別碼（Context ID）</div>
                    <div className="mt-0.5 truncate font-mono text-neutral-800 dark:text-white/85">{selected.context_id}</div>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-600 dark:text-white/70">請求參數（去敏截斷預覽）</span>
                  {selected.args_preview ? (
                    <button
                      type="button"
                      onClick={() => void copyPreview('請求參數', selected.args_preview)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#0A84FF] transition hover:bg-neutral-100 dark:text-sky-300 dark:hover:bg-white/8"
                    >
                      <HugeiconsIcon icon={Copy01Icon} className="size-3" />
                      複製
                    </button>
                  ) : null}
                </div>
                <pre className="max-h-44 overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-3 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-white/10 dark:bg-[#0d121b] dark:text-sky-100/90">
                  {prettyJson(selected.args_preview)}
                </pre>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-neutral-600 dark:text-white/70">回傳結果（去敏截斷預覽）</span>
                  {selected.result_preview ? (
                    <button
                      type="button"
                      onClick={() => void copyPreview('回傳結果', selected.result_preview)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#0A84FF] transition hover:bg-neutral-100 dark:text-sky-300 dark:hover:bg-white/8"
                    >
                      <HugeiconsIcon icon={Copy01Icon} className="size-3" />
                      複製
                    </button>
                  ) : null}
                </div>
                <pre className="max-h-52 overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-3 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-white/10 dark:bg-[#0d121b] dark:text-white/85">
                  {prettyJson(selected.result_preview)}
                </pre>
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] text-neutral-600 dark:border-white/10 dark:bg-[#192130] dark:text-white/60">
                <span>如需熔斷通道或強制關閉工作階段，已獨立收斂至設定頁。</span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[#0A84FF] hover:opacity-80 dark:text-sky-300"
                >
                  <HugeiconsIcon icon={Settings02Icon} className="size-3.5" />
                  前往設定
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
