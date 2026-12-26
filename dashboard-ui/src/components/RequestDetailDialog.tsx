import { useNavigation } from '@/navigation';
import { activityDuration } from '@/request-display';
import { t, languageState, translateLabel } from '@/i18n';
import { formatTime, requestStatus, toolLabel } from '@/request-display';
import { activityCwd, jobOutcome, type ConnectionTask } from '../../../src/dashboard-connections';
import { useSlide } from '../motion';
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { RequestView } from '@/types';
import { describeRequest, previewNote, summarizeRequest } from '../../../src/dashboard-request-summary';
import { sanitizeRequestPreviews } from '../../../src/telemetry-display-redact';
import { api } from '@/api';
import { GlassButton, GlassTabs } from './liquid-glass';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
} from './liquid-glass/glass-dialog';
const json = (value: string | null) => {
  if (value?.startsWith('[') && previewNote(value)) return translateLabel(previewNote(value));
  try {
    return JSON.stringify(JSON.parse(value ?? ''), null, 2);
  } catch {
    return value ?? '—';
  }
};
function Picture({
  id,
  version,
  index,
  select,
}: {
  id: string;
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
        {loading ? t('載入圖片…') : t('圖片未保存或已過期')}
      </p>
    );
  return (
    <section className="min-w-0 space-y-2">
      <div className="muted flex flex-wrap items-center gap-2 text-xs">
        {pic.direction === 'input' ? t('請求圖片') : t('回應圖片')} · {index + 1}/{images.length} {size}
        {images.length > 1 &&
          [
            [-1, t('上一張')],
            [1, t('下一張')],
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
        <p className="muted text-xs">{t('圖片已失效')}</p>
      ) : (
        <div
          tabIndex={0}
          className="overflow-auto rounded-xl bg-black/5 dark:bg-white/5"
          style={{ maxHeight: '43dvh' }}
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
            alt={t('圖片 ') + (index + 1)}
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              measure(img.naturalWidth + ' × ' + img.naturalHeight);
            }}
            onError={() => fail(true)}
            className="mx-auto object-contain"
            style={zoom ? { maxWidth: 'none', width: parseInt(size) * zoom, cursor: 'grab' } : { maxHeight: '43dvh' }}
          />
        </div>
      )}
        <div className="flex flex-wrap items-center gap-1">
          <GlassTabs staticOptions
            size="sm"
            className="detail-tabs"
            aria-label={t('圖片縮放')}
            value={String(zoom)}
            options={[0, 0.5, 1, 2, 4].map((z) => ({ value: String(z), label: z ? z * 100 + '%' : t('符合視窗') }))}
            onValueChange={(v) => scale(Number(v))}
          />
          <span className="muted ml-auto text-xs">
            {pic.mime} · {pic.bytes.toLocaleString(languageState().resolved)} B
          </span>
        </div>
    </section>
  );
}

const sections = ['摘要', '請求', '回應', '圖片', '技術資訊'] as const;

function DetailBody({ section, children }: { section: string; children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const body = useSlide(sections.findIndex(key => key === section), 'section');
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

const stageNames = () => ({ queued: t('排隊中'), processing: t('MCP 處理中'), downstream: t('下游執行中') });

export function RequestDetailDialog({ request, liveTask, open, onClose, timestamp, observedOnly, error }: {
  request?: RequestView;
  liveTask?: ConnectionTask;
  open: boolean;
  onClose: () => void;
  timestamp: number;
  observedOnly: boolean;
  error: string;
}) {
  const [index, select] = useState(0);
  const {entry,media}=useNavigation();
  const [detail, tab] = useState('摘要');
  const section=entry.media&&request?.has_images?'圖片':detail;
  useLayoutEffect(() => {
    if (open) { select(0); tab('摘要'); }
  }, [open]);
  if (!request) return (
    <GlassDialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <GlassDialogContent className="request-history">
        <GlassDialogTitle>{t('請求詳細資訊')}</GlassDialogTitle>
        <GlassDialogDescription>{error || t('載入中…')}</GlassDialogDescription>
        <GlassDialogFooter><GlassDialogClose>{t('關閉')}</GlassDialogClose></GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
  const r = sanitizeRequestPreviews(request);
  const summary = describeRequest(r, translateLabel);
  const parameters=r.tool==='run'?summarizeRequest(r.args_preview,null).parameters:[];
  const cwd = liveTask?.cwd ?? activityCwd(r);
  const outcome = translateLabel(jobOutcome(r) ?? '') || undefined;
  const status = observedOnly ? t('結果未回報') : liveTask ? stageNames()[liveTask.stage] : outcome ?? requestStatus[r.status].label;
  if (observedOnly) summary.response = t('已離開運行清單，結果未回報');
  else if (liveTask) summary.response = status;
  else if (outcome && (r.job_status || summary.response === t('已完成'))) summary.response = outcome;
  const start = liveTask ? Math.min(liveTask.startedAt, r.started_at) : r.started_at;
  const elapsed = liveTask || r.status === 'running' ? timestamp - start : r.duration_ms;
  const info = [
    ['Context ID', r.context_id],
    ['Operation ID', r.operation_id],
    ['Request ID', r.request_id],
    [t('時間'), new Date(r.started_at).toLocaleString(languageState().resolved)],
    [t('首次回應耗時'), r.first_response_ms == null ? null : activityDuration(r.first_response_ms)],
    [t('回傳大小'), r.response_bytes + ' B'],
  ].filter(([, value]) => value);
  const text = section === '請求' ? json(r.args_preview) : section === '回應' ? json(r.result_preview) : '';
  const content = (
    <div className="space-y-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
      <section>
        <h3 className="muted mb-1 text-xs">{t('執行內容')}</h3>
        <p className="whitespace-pre-wrap font-mono">{summary.command}</p>
        {parameters.length===1 && parameters[0].label==='路徑' &&
          <p className="muted mt-1 text-xs">{t('這筆紀錄只保留路徑，無法確認完整指令。')}</p>}
      </section>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px] tabular-nums">
        <dt className="muted">{t('工作目錄')}</dt><dd className="font-mono">{cwd || '—'}</dd>
        <dt className="muted">{t('開始時間')}</dt><dd>{new Date(start).toLocaleString(languageState().resolved)}</dd>
        <dt className="muted">{t('執行時間')}</dt><dd>{observedOnly || elapsed == null ? '—' : activityDuration(elapsed)}</dd>
        {liveTask?.output && <>
          <dt className="muted">{t('標準輸出')}</dt><dd>{bytes(liveTask.output.stdout)}</dd>
          <dt className="muted">{t('錯誤輸出')}</dt><dd>{bytes(liveTask.output.stderr)}</dd>
        </>}
      </dl>
      <section className="border-t border-[var(--edge)] pt-4">
        <h3 className="muted mb-1 text-xs">{liveTask ? t('目前狀態') : t('回傳')}</h3>
        <p className="whitespace-pre-wrap">{summary.response}</p>
      </section>
      {r.error_code && r.error_code !== summary.response && <p className="text-xs text-red-500">{r.error_code}</p>}
    </div>
  );
  return (
      <GlassDialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
        <GlassDialogContent tint={0.92} className="request-history w-[calc(100vw_-_2rem)]! max-w-3xl!">
          <GlassDialogTitle>{toolLabel(r)} · {status}</GlassDialogTitle>
          <GlassDialogDescription className="wrap-anywhere">
            {formatTime(start)} · {r.channel_name}
          </GlassDialogDescription>
          <GlassTabs
            size="sm"
            className="detail-tabs"
            aria-label={t('請求詳細資訊')}
            value={section}
            options={sections
              .filter(name => name === '圖片' ? r.has_images : name === '請求' ? !!r.args_preview : name === '回應' ? !!r.result_preview : true)
              .map((value) => ({ value, label: t(value) }))}
            onValueChange={value=>{
              if(value!=='圖片')tab(value);
              media(value==='圖片');
            }}
          />
          <DetailBody section={section}>
            {section === '摘要' ? (
              content
            ) : section === '圖片' ? (
              <Picture key={r.request_id} id={r.request_id} version={r.status} index={index} select={select} />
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
          <GlassDialogFooter>
            <GlassDialogClose>{t('關閉')}</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
  );
}
