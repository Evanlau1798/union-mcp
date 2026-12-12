import { formatTime, requestStatus } from '@/request-display';
import type { ConnectionTask } from '../../../src/dashboard-connections';
import { useSlide } from '../motion';
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { RequestView } from '@/types';
import { describeRequest, previewNote } from '../../../src/dashboard-request-summary';
import { sanitizeRequestPreviews } from '../../../src/telemetry-display-redact';
import { api } from '@/api';
import { GlassButton, GlassTabs } from './liquid-glass';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
  GlassDialogDescription,
  GlassDialogAction,
  GlassDialogFooter,
  GlassDialogClose,
} from './liquid-glass/glass-dialog';
const json = (value: string | null) => {
  if (value?.startsWith('[') && previewNote(value)) return previewNote(value);
  try {
    return JSON.stringify(JSON.parse(value ?? ''), null, 2);
  } catch {
    return value ?? '—';
  }
};
function Picture({
  id,
  full = false,
  version,
  index,
  select,
}: {
  id: string;
  full?: boolean;
  version: string;
  index: number;
  select: (i: number) => void;
}) {
  const [images, setImages] = useState<Awaited<ReturnType<typeof api.images>>['images']>([]);
  const [zoom, scale] = useState(0),
    [failed, fail] = useState(false),
    [size, measure] = useState('');
  const [loading, load] = useState(true);
  useEffect(() => {
    let closed = false,
      timer: number;
    async function refresh(attempt = 0) {
      try {
        const result = await api.images(id);
        if (closed) return;
        setImages(result.images);
        if (attempt < 3 && (!result.images.length || attempt === 0)) timer = window.setTimeout(() => refresh(attempt + 1), 1200);
        else load(false);
      } catch {
        if (!closed) load(false);
      }
    }
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [id, version]);
  useEffect(() => {
    fail(false);
    scale(0);
  }, [index]);
  const pic = images[index];
  if (!pic)
    return (
      <p role="status" className="muted text-xs">
        {loading ? '載入圖片…' : '圖片未保存或已過期'}
      </p>
    );
  return (
    <section className="min-w-0 space-y-2">
      <div className="muted flex flex-wrap items-center gap-2 text-xs">
        {pic.direction === 'input' ? '請求圖片' : '回應圖片'} · {index + 1}/{images.length} {size}
        {images.length > 1 &&
          [
            [-1, '上一張'],
            [1, '下一張'],
          ].map(([dir, text]) => (
            <GlassButton
              size="sm"
              pull={false}
              material="tinted"
              key={text}
              className="chip link"
              onClick={() => {
                select((index + Number(dir) + images.length) % images.length);
                scale(0);
                fail(false);
                measure('');
              }}
            >
              {text}
            </GlassButton>
          ))}
      </div>
      {failed ? (
        <p className="muted text-xs">圖片已失效</p>
      ) : (
        <div
          tabIndex={full ? 0 : undefined}
          className="overflow-auto rounded-xl bg-black/5 dark:bg-white/5"
          style={{ maxHeight: full ? '43dvh' : '240px' }}
          onPointerDown={(e) => {
            if (zoom) e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.scrollBy(-e.movementX, -e.movementY);
          }}
        >
          <img
            key={pic.ordinal}
            src={'/api/requests/' + encodeURIComponent(id) + '/images/' + pic.ordinal}
            alt={'圖片 ' + (index + 1)}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              measure(img.naturalWidth + ' × ' + img.naturalHeight);
            }}
            onError={() => fail(true)}
            className="mx-auto object-contain"
            style={zoom ? { maxWidth: 'none', width: parseInt(size) * zoom, cursor: 'grab' } : { maxHeight: full ? '43dvh' : '240px' }}
          />
        </div>
      )}
      {full && (
        <div className="flex flex-wrap items-center gap-1">
          <GlassTabs
            size="sm"
            className="detail-tabs"
            aria-label="圖片縮放"
            value={String(zoom)}
            options={[0, 0.5, 1, 2, 4].map((z) => ({ value: String(z), label: z ? z * 100 + '%' : '符合視窗' }))}
            onValueChange={(v) => scale(Number(v))}
          />
          <span className="muted ml-auto text-xs">
            {pic.mime} · {pic.bytes.toLocaleString()} B
          </span>
        </div>
      )}
    </section>
  );
}

const sections = ['摘要', '請求', '回應', '圖片', '技術資訊'];

function DetailBody({ section, children }: { section: string; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const body = useSlide(sections.indexOf(section), 'section');
  useLayoutEffect(() => {
    const frame = viewport.current!, inner = body.current!;
    const sync = () => { frame.style.height = `min(55dvh, ${inner.offsetHeight}px)`; };
    sync();
    // Image dimensions may arrive after the user has switched sections.
    const observer = new ResizeObserver(sync);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [body]);
  useLayoutEffect(() => { viewport.current!.scrollTop = 0; }, [section]);
  return (
    <div ref={viewport} className="detail-body min-h-0 overflow-x-hidden overflow-y-auto text-xs">
      <div ref={body} className="min-w-0">{children}</div>
    </div>
  );
}

function bytes(n: number) {
  if (n < 1024) return n + ' B';
  return n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB';
}

export function TrafficInspector({
  request,
  observedOnly = false,
  liveStage,
  outcome,
  liveTask,
  onTraffic,
  onOpenDetails,
}: {
  request: RequestView | null;
  observedOnly?: boolean;
  liveStage?: string;
  outcome?: string;
  liveTask?: ConnectionTask;
  onOpenDetails?: () => void;
  onTraffic?: (req: RequestView) => void;
}) {
  const [index, select] = useState(0),
    [open, setOpen] = useState(false),
    [copyState, setCopyState] = useState(''),
    [section, tab] = useState('摘要');
  const viewport = useRef<HTMLDivElement>(null);
  const copyRevision = useRef(0);
  useLayoutEffect(() => {
    // Reset the inspected record without tearing down and reinitializing the glass controls.
    if (viewport.current) viewport.current.scrollTop = 0;
    copyRevision.current++;
    setCopyState('');
    setOpen(false);
    select(0);
    tab('摘要');
  }, [request?.request_id]);
  if (!request) return <div className="muted grid flex-1 place-items-center text-sm">選擇一筆請求</div>;
  const r = sanitizeRequestPreviews(request),
    summary = describeRequest(r);
  if (observedOnly) summary.response = '已離開運行清單，結果未回報';
  else if (liveStage) summary.response = liveStage;
  else if (outcome && summary.response === '已完成') summary.response = outcome;
  const copy = (value: string) => {
    const revision = ++copyRevision.current;
    void navigator.clipboard.writeText(value).then(
      () => { if (revision === copyRevision.current) setCopyState('已複製'); },
      () => { if (revision === copyRevision.current) setCopyState('無法使用剪貼簿，請手動複製。'); },
    );
  };
  const info = [
    ['Context ID', r.context_id],
    ['Operation ID', r.operation_id],
    ['Request ID', r.request_id],
    ['時間', new Date(r.started_at).toLocaleString()],
    ['回傳大小', r.response_bytes + ' B'],
  ].filter(([, value]) => value);
  const text =
    section === '請求'
      ? json(r.args_preview)
      : section === '回應'
        ? json(r.result_preview)
        : section === '技術資訊'
          ? info.map((pair) => pair.join(' ')).join('\n')
          : summary.command + '\n' + summary.response;
  const content = (
    <div className="space-y-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
      <section>
        <h3 className="muted mb-1 text-xs">執行內容</h3>
        <p className="whitespace-pre-wrap font-mono">{summary.command}</p>
      </section>
      {liveTask && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px] tabular-nums">
          {liveTask.cwd && <><dt className="muted">工作目錄</dt><dd className="font-mono">{liveTask.cwd}</dd></>}
          {liveTask.output && <>
            <dt className="muted">標準輸出</dt><dd>{bytes(liveTask.output.stdout)}</dd>
            <dt className="muted">錯誤輸出</dt><dd>{bytes(liveTask.output.stderr)}</dd>
          </>}
        </dl>
      )}
      <section className="border-t border-[var(--edge)] pt-4">
        <h3 className="muted mb-1 text-xs">{liveTask ? '目前狀態' : '回傳'}</h3>
        <p className="whitespace-pre-wrap">{summary.response}</p>
      </section>
      {r.error_code && r.error_code !== summary.response && <p className="text-xs text-red-500">{r.error_code}</p>}
    </div>
  );
  return (
    <>
      <div ref={viewport} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <header className="space-y-2 border-b border-[var(--edge)] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="break-all font-mono font-semibold">
              {r.tool}
              {r.action ? '.' + r.action : ''}
            </h3>
            <span className="muted text-xs">{observedOnly ? '最近觀察' : liveStage ?? outcome ?? requestStatus[r.status].label}</span>
          </div>
          <p className="muted break-all text-[13px]">{r.channel_name}</p>
          <p className="muted text-xs tabular-nums">
            {formatTime(r.started_at)}
            {!observedOnly && ' · ' + (r.duration_ms ?? Math.max(0, Date.now() - r.started_at)) + ' ms'}
            {r.response_bytes > 0 && ' · ' + r.response_bytes.toLocaleString() + ' B'}
          </p>
        </header>
        {r.has_images && <Picture key={r.request_id} id={r.request_id} version={r.status} index={index} select={select} />}
        {content}
        <div className="flex flex-wrap items-center gap-3">
          <GlassButton
            size="sm"
            material="tinted"
            className="bg-blue-600 text-white"
            onClick={() => {
              onOpenDetails?.();
              tab(r.has_images ? '圖片' : '摘要');
              setOpen(true);
              setCopyState('');
            }}
          >
            顯示詳細資訊
          </GlassButton>
          <GlassButton
            size="sm"
            pull={false}
            material="tinted"
            className="chip link"
            onClick={() => copy(summary.command + '\n' + summary.response)}
          >
            複製
          </GlassButton>
          {onTraffic && r.seq > 0 && (
            <GlassButton size="sm" pull={false} material="tinted" className="chip link" onClick={() => onTraffic(r)}>
              查看流量紀錄
            </GlassButton>
          )}
        </div>
        {!open && copyState && (
          <p role="status" className="muted text-xs">
            {copyState}
          </p>
        )}
      </div>
      <GlassDialog open={open} onOpenChange={setOpen}>
        <GlassDialogContent tint={0.92} className="w-[calc(100vw_-_2rem)]! max-w-3xl!">
          <GlassDialogTitle>請求詳細資訊</GlassDialogTitle>
          <GlassDialogDescription>
            {r.tool} · {formatTime(r.started_at)} · {r.channel_name}
          </GlassDialogDescription>
          <GlassTabs
            size="sm"
            className="detail-tabs"
            aria-label="請求詳細資訊"
            value={section}
            options={sections
              .filter(name => name === '圖片' ? r.has_images : name === '請求' ? !!r.args_preview : name === '回應' ? !!r.result_preview : true)
              .map((value) => ({ value, label: value }))}
            onValueChange={(value) => {
              tab(value);
              setCopyState('');
            }}
          />
          <DetailBody section={section}>
            {section === '摘要' ? (
              content
            ) : section === '圖片' ? (
              <Picture key={r.request_id} full id={r.request_id} version={r.status} index={index} select={select} />
            ) : section === '技術資訊' ? (
              <dl className="space-y-3 break-all">
                {info.map(([label, value]) => (
                  <div key={label}>
                    <dt className="muted">{label}</dt>
                    <dd className="font-mono">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <pre className="whitespace-pre-wrap break-all rounded-xl bg-black/5 p-3 dark:bg-white/5">{text}</pre>
            )}
          </DetailBody>
          {copyState && (
            <span role="status" className="text-xs">
              {copyState}
            </span>
          )}
          <GlassDialogFooter>
            {section !== '圖片' && <GlassDialogAction onClick={() => copy(text)}>複製{section}</GlassDialogAction>}
            <GlassDialogClose>關閉</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
