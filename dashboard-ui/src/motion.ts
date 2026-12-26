import { useLayoutEffect, useRef } from 'react';

export const authSweepColors = ['#0055cc', '#007AFF', '#5aa9ff', '#e0efff'];

export function useSlide(position: number, kind: 'page' | 'section' = 'page') {
  const panel = useRef<HTMLDivElement>(null);
  const previous = useRef(position);
  useLayoutEffect(() => {
    const direction = Math.sign(position - previous.current);
    previous.current = position;
    if (!direction || !panel.current || document.documentElement.dataset.reduced === 'true' ||
        matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const distance = kind === 'page' ? 36 : 14;
    const motion = panel.current.animate(
      [{ transform: `translateX(${direction * distance}px)`, opacity: 0.42 }, { transform: 'translateX(0)', opacity: 1 }],
      { id: kind + '-slide', duration: kind === 'page' ? 270 : 190, easing: 'cubic-bezier(.2,.72,.2,1)' },
    );
    // During the slide adjacent controls would snapshot one another's canvases,
    // forcing synchronous GPU readbacks. Keep the real panel background and
    // each live lens, but omit peers until the slide ends or interaction starts.
    const peers = kind === 'page' ? panel.current.querySelectorAll<HTMLElement>(
      '[data-current] :is(.act-page .page-head,.act-bar,.traffic-search,.settings-group > *):not([data-glass-skip])',
    ) : [];
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      for (const peer of peers) delete peer.dataset.glassSkip;
      document.removeEventListener('pointerdown', restore, true);
      document.removeEventListener('keydown', restore, true);
    };
    let pending = 0;
    const settle = () => {
      restore();
      // Removing the exclusion alone does not invalidate a cached glass snapshot.
      // Let the engine remeasure at rest, including after an early interaction.
      const hosts = panel.current?.querySelectorAll('[data-current] [data-glass-host]');
      if (!hosts) return;
      // A full activity toolbar in one frame can stall the end of the slide.
      let next = 0;
      const refresh = () => {
        const end = Math.min(next + 2, hosts.length);
        while (next < end) {
          const host = hosts[next++]!;
          if (host.closest('[data-current]')) host.dispatchEvent(new Event('glass-measure'));
        }
        if (next < hosts.length) pending = requestAnimationFrame(refresh);
      };
      refresh();
    };
    if (peers.length) {
      for (const peer of peers) peer.dataset.glassSkip = '';
      document.addEventListener('pointerdown', restore, true);
      document.addEventListener('keydown', restore, true);
      motion.onfinish = motion.oncancel = settle;
    }
    return () => {
      cancelAnimationFrame(pending);
      motion.onfinish = motion.oncancel = null;
      restore();
      motion.cancel();
    };
  }, [position, kind]);
  return panel;
}
