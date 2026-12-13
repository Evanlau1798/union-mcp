import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';

// Keep the kit's styled, interactive hosts in the first frame. Only the
// decorative canvas needs to wait its turn to sample colours and draw.
function paintQueue(panel: RefObject<HTMLElement | null>) {
  const pending = new Set<() => void>();
  let frame = 0;
  let waiting = false;
  let lastPaint = -Infinity;
  function paint(now: number) {
    frame = 0;
    // The renderer measures a new canvas on a later frame. Leave room
    // for that work even on high-refresh displays.
    const next = pending.values().next().value;
    if (next && now - lastPaint >= 12) {
      lastPaint = now;
      pending.delete(next);
      next();
    }
    if (pending.size) frame = requestAnimationFrame(paint);
  }
  function start() {
    waiting = false;
    if (pending.size && !frame) frame = requestAnimationFrame(paint);
  }
  return (draw: () => void) => {
    pending.add(draw);
    if (!frame && !waiting) {
      const slide = panel.current?.getAnimations().find(a => a.id === 'page-slide');
      if (slide) {
        waiting = true;
        slide.finished.then(start, start);
      } else start();
    }
    return () => {
      pending.delete(draw);
      if (!pending.size && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
  };
}

const Paint = createContext<ReturnType<typeof paintQueue> | null>(null);

export function PagePaint({ page, panel, children }: { page: string; panel: RefObject<HTMLElement | null>; children: ReactNode }) {
  const queue = useMemo(() => page === 'settings' || page === 'traffic' ? paintQueue(panel) : null, [page, panel]);
  return <Paint.Provider value={queue}>{children}</Paint.Provider>;
}

export function useGlassPaint() {
  const queue = useContext(Paint);
  const [painted, setPainted] = useState<typeof queue>(null);
  const ready = !queue || painted === queue;
  const activate = useCallback(() => setPainted(() => queue), [queue]);
  useEffect(() => {
    if (!ready && queue) return queue(activate);
  }, [queue, ready, activate]);
  return { ready, activate };
}
