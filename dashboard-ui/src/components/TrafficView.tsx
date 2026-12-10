import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshIcon, Search01Icon, Shield01Icon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/api';
import { GlassButton } from '@/components/liquid-glass';
import { Checkbox } from '@/components/liquid-glass/controls/Checkbox';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { GlassSelect } from '@/components/liquid-glass/glass-select';
import type { ChannelView, RequestView } from '@/types';

type Props = {
  channels: ChannelView[];
  liveRequests: RequestView[];
  initialSelected: RequestView | null;
  onPauseChannel: (channelId: string) => Promise<void>;
  onCloseContext: (contextId: string, backendInstance: string) => Promise<void>;
};

function statusLabel(status: RequestView['status']): { badge: string; dot: string } {
  switch (status) {
    case 'running': return { badge: 'RUN', dot: 'bg-sky-400' };
    case 'completed': return { badge: 'OK', dot: 'bg-emerald-400' };
    case 'blocked_frozen': return { badge: 'FROZEN', dot: 'bg-amber-400' };
    case 'blocked_paused': return { badge: 'PAUSED', dot: 'bg-amber-400' };
    case 'aborted': return { badge: 'ABORT', dot: 'bg-rose-400' };
    default: return { badge: 'ERROR', dot: 'bg-rose-500' };
  }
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
  onPauseChannel,
  onCloseContext,
}: Props) {
  const [channelFilter, setChannelFilter] = useState<string | null>('__all__');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<RequestView[]>(liveRequests);
  const [selected, setSelected] = useState<RequestView | null>(initialSelected ?? liveRequests[0] ?? null);
  const [loading, setLoading] = useState(false);

  const isFiltered = (channelFilter && channelFilter !== '__all__') || errorsOnly || search.trim().length > 0;

  const fetchFiltered = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.requests({
        channelId: channelFilter && channelFilter !== '__all__' ? channelFilter : undefined,
        status: errorsOnly ? 'errors' : undefined,
        search: search.trim() || undefined,
        limit: 200,
      });
      setItems(res.requests);
      setSelected(prev => (prev ? res.requests.find(r => r.request_id === prev.request_id) ?? prev : res.requests[0] ?? null));
    } finally {
      setLoading(false);
    }
  }, [channelFilter, errorsOnly, search]);

  useEffect(() => {
    if (!isFiltered) {
      setItems(liveRequests);
      setSelected(prev => (prev ? liveRequests.find(r => r.request_id === prev.request_id) ?? prev : liveRequests[0] ?? null));
      return;
    }
    const timer = setTimeout(() => { void fetchFiltered(); }, 180);
    return () => clearTimeout(timer);
  }, [isFiltered, liveRequests, fetchFiltered]);

  useEffect(() => {
    if (initialSelected) setSelected(initialSelected);
  }, [initialSelected]);

  const channelOptions = [
    { value: '__all__', label: '全部通道' },
    ...channels.map(ch => ({ value: ch.channel_id, label: ch.name })),
  ];

  return (
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <GlassSelect
          label={<span className="sr-only">篩選通道</span>}
          className="w-56 !gap-0 [&>label]:sr-only"
          value={channelFilter}
          onValueChange={setChannelFilter}
          options={channelOptions}
        />

        <GlassInput
          size="lg"
          placeholder="搜尋工具、目標、錯誤碼"
          aria-label="搜尋流量"
          value={search}
          onValueChange={setSearch}
          start={<HugeiconsIcon icon={Search01Icon} />}
          className="w-72 flex-1 sm:flex-none"
        />

        <div className="flex items-center px-2">
          <Checkbox
            size="sm"
            label="僅異常"
            checked={errorsOnly}
            onChange={setErrorsOnly}
          />
        </div>

        <GlassButton
          size="lg"
          aria-label="重新整理"
          className="ml-auto w-12 !px-0"
          disabled={loading}
          icon={<HugeiconsIcon icon={RefreshIcon} />}
          onClick={() => void fetchFiltered()}
        />
      </div>

      <div className="grid min-h-0 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]">
          <div className="grid grid-cols-[78px_130px_140px_72px_72px_minmax(0,1fr)] gap-2 border-b border-white/10 px-4 py-2.5 text-[11px] font-medium text-white/45">
            <span>時間</span>
            <span>通道</span>
            <span>工具</span>
            <span>狀態</span>
            <span className="text-right">耗時</span>
            <span>目標</span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {items.length === 0 ? (
              <div className="grid h-48 place-items-center text-xs text-white/40">無符合請求</div>
            ) : (
              items.map(req => {
                const st = statusLabel(req.status);
                const active = selected?.request_id === req.request_id;
                return (
                  <button
                    key={req.request_id}
                    type="button"
                    onClick={() => setSelected(req)}
                    className={`grid w-full cursor-pointer grid-cols-[78px_130px_140px_72px_72px_minmax(0,1fr)] items-center gap-2 border-b border-white/[0.05] px-4 py-2.5 text-left text-xs transition-colors ${
                      active ? 'bg-[#0A84FF]/15' : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="font-mono text-[11px] text-white/45 tabular-nums">
                      {new Date(req.started_at).toLocaleTimeString('zh-TW', { hour12: false })}
                    </span>
                    <span className="truncate text-white/80">{req.channel_name}</span>
                    <span className="truncate font-mono text-white">
                      {req.tool}
                      {req.action ? <span className="text-white/50">.{req.action}</span> : null}
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-[11px]">
                      <span className={`size-2 rounded-full ${st.dot}`} />
                      <span className="text-white/75">{st.badge}</span>
                    </span>
                    <span className="text-right font-mono text-[11px] text-white/60 tabular-nums">
                      {req.duration_ms !== null ? `${req.duration_ms}ms` : '...'}
                    </span>
                    <span className="truncate font-mono text-[11px] text-white/55">
                      {req.error_code ? `[${req.error_code}] ` : ''}
                      {req.target_summary ?? '—'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <aside className="flex min-h-0 flex-col rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          {!selected ? (
            <div className="grid flex-1 place-items-center text-xs text-white/40">選取請求檢視明細</div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto pr-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-sm font-semibold text-white">
                  {selected.tool}
                  {selected.action ? `.${selected.action}` : ''}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/12 bg-white/8 px-2.5 py-0.5 font-mono text-[10px] font-medium text-white/85">
                  <span className={`size-1.5 rounded-full ${statusLabel(selected.status).dot}`} />
                  {statusLabel(selected.status).badge}
                </span>
              </div>

              <div className="grid gap-1.5 rounded-xl border border-white/10 bg-black/25 p-3 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-white/45">通道</span>
                  <span className="truncate font-medium text-white">{selected.channel_name}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-white/45">耗時</span>
                  <span className="font-mono text-white tabular-nums">
                    {selected.duration_ms !== null ? `${selected.duration_ms} ms` : '執行中'}
                  </span>
                </div>
                {selected.error_code ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-white/45">錯誤碼</span>
                    <span className="font-mono text-rose-300">{selected.error_code}</span>
                  </div>
                ) : null}
                {selected.context_id ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-white/45">Context</span>
                    <span className="truncate font-mono text-white/80">{selected.context_id}</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3">
                  <span className="text-white/45">大小</span>
                  <span className="font-mono text-white/75 tabular-nums">
                    {selected.response_bytes} B{selected.has_images ? ' · IMG' : ''}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <GlassButton
                  size="sm"
                  material="tinted"
                  className="bg-amber-600 text-white"
                  icon={<HugeiconsIcon icon={Shield01Icon} />}
                  iconPosition="start"
                  onClick={() => void onPauseChannel(selected.channel_id)}
                >
                  熔斷通道
                </GlassButton>
                {selected.context_id ? (
                  <GlassButton
                    size="sm"
                    onClick={() => void onCloseContext(selected.context_id!, selected.backend_instance)}
                  >
                    關閉 Session
                  </GlassButton>
                ) : null}
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-white/45">Args</span>
                <pre className="max-h-48 overflow-auto rounded-xl border border-white/10 bg-black/35 p-3 font-mono text-[11px] leading-relaxed text-sky-100/90">
                  {prettyJson(selected.args_preview)}
                </pre>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-white/45">Result</span>
                <pre className="max-h-60 overflow-auto rounded-xl border border-white/10 bg-black/35 p-3 font-mono text-[11px] leading-relaxed text-emerald-100/85">
                  {prettyJson(selected.result_preview)}
                </pre>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
