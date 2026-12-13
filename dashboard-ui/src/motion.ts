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
    return () => motion.cancel();
  }, [position, kind]);
  return panel;
}
