import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { GlassTabs } from '../components/liquid-glass';
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogTitle } from '../components/liquid-glass/glass-dialog';
import { t } from '../i18n';
import type { HistoryRow } from './ToolStack';
import { w } from './words';

// Window groups of variable-height messages. Keep a measured spacer so opening
// a tool or loading an image does not change the position of later pages.
function Block({ rows, render, initial, hit }: {
  rows: HistoryRow[]; render: (m: HistoryRow) => ReactNode; initial: boolean; hit: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const [visible, setVisible] = useState(initial || hit);
  const [focused, setFocused] = useState(false);
  const mounted = visible || focused || hit;
  useLayoutEffect(() => {
    const el = ref.current!;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      if (!entry.isIntersecting && el.clientHeight) height.current = el.clientHeight;
      setVisible(entry.isIntersecting);
    }, { root:el.closest('.wk-scroll'), rootMargin:'800px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} style={{ display:'flow-root', height:mounted ? undefined : height.current || rows.length * 95 }}
    onFocus={() => setFocused(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}>
    {mounted && rows.map(render)}
  </div>;
}

export function History({ rows, render, target }: {
  rows: HistoryRow[]; render: (m: HistoryRow) => ReactNode; target?: number;
}) {
  const first = useRef(rows[0]?.id);
  const blocks = [];
  // The first partial block absorbs prepends without changing existing keys.
  const partial = Math.max(0, rows.findIndex(m => m.id === first.current)) % 15;
  for (let i = 0; i < rows.length;) {
    const end = i === 0 && partial ? partial : i + 15;
    const block = rows.slice(i,end);
    const hit = target !== undefined && block.some(m => m.id === target || m.tools?.some(t => t.id === target));
    blocks.push(<Block key={rows[i].id} rows={block} initial={end >= rows.length} hit={hit} render={render}/>);
    i = end;
  }
  return <div role="log" aria-relevant="additions">{blocks}</div>;
}

export function Picture({ src, close, routed }: { routed?:boolean; src: string; close: () => void }) {
  const [scale, setScale] = useState(0);
  const [width, setWidth] = useState(0);
  const [failed, fail] = useState(false);
  return <GlassDialog open onOpenChange={open => { if (!open) close(); }}>
    <GlassDialogContent className={(routed?'picture-history ':'')+'w-[min(92vw,72rem)]!'} tint={0.96}>
      <div className="wk-tools">
        <GlassDialogTitle className="grow">{w('圖片')}</GlassDialogTitle>
        <GlassDialogClose>{t('關閉')}</GlassDialogClose>
      </div>
      {failed ? <p role="alert">{t('圖片已失效')}</p> : <>
        <div className="max-h-[60dvh] overflow-auto overscroll-contain rounded-xl" tabIndex={0}
          onPointerDown={e => {
            if (scale && e.pointerType === 'mouse') e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e => {
            if (e.pointerType === 'mouse' && e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.scrollBy(-e.movementX,-e.movementY);
          }}>
          <img src={src} alt={w('圖片')} draggable={false} className="mx-auto object-contain"
            onLoad={e => setWidth(e.currentTarget.naturalWidth)} onError={() => fail(true)}
            style={scale ? { maxWidth:'none', width:width*scale, cursor:'grab' } : { maxHeight:'60dvh' }}/>
        </div>
        <GlassTabs size="sm" className="detail-tabs" aria-label={t('圖片縮放')} value={String(scale)}
          options={[0,1,2,4].map(z => ({ value:String(z), label:z ? z*100 + '%' : t('符合視窗') }))}
          onValueChange={v => setScale(Number(v))}/>
      </>}
    </GlassDialogContent>
  </GlassDialog>;
}
