import type { CSSProperties } from 'react';

const GRID_STYLE: CSSProperties = {
  backgroundImage:
    'linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)',
  backgroundSize: '84px 84px',
  maskImage: 'radial-gradient(ellipse 72% 72% at 50% 45%, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.12) 100%)',
  WebkitMaskImage: 'radial-gradient(ellipse 72% 72% at 50% 45%, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.12) 100%)',
};

export function AmbientBackdrop({ frozen }: { frozen: boolean }) {
  const palette: CSSProperties = {
    background: frozen
      ? 'linear-gradient(145deg, #1b0b12 0%, #120c1b 48%, #0a0f1c 100%)'
      : 'linear-gradient(145deg, #091326 0%, #0b1020 48%, #091722 100%)',
  };
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" style={palette}>
      <span
        className="absolute -top-24 left-[6%] size-[28rem] rounded-full"
        style={{
          background: frozen
            ? 'radial-gradient(circle, rgba(244,63,94,0.42) 0%, rgba(244,63,94,0) 70%)'
            : 'radial-gradient(circle, rgba(10,132,255,0.38) 0%, rgba(10,132,255,0) 70%)',
        }}
      />
      <span
        className="absolute top-[18%] right-[4%] size-[30rem] rounded-full"
        style={{
          background: frozen
            ? 'radial-gradient(circle, rgba(255,149,0,0.28) 0%, rgba(255,149,0,0) 70%)'
            : 'radial-gradient(circle, rgba(94,92,230,0.32) 0%, rgba(94,92,230,0) 70%)',
        }}
      />
      <span
        className="absolute -bottom-28 left-[32%] size-[32rem] rounded-full"
        style={{
          background: frozen
            ? 'radial-gradient(circle, rgba(225,29,72,0.25) 0%, rgba(225,29,72,0) 70%)'
            : 'radial-gradient(circle, rgba(48,209,88,0.22) 0%, rgba(48,209,88,0) 70%)',
        }}
      />
      <div className="absolute inset-0" style={GRID_STYLE} />
    </div>
  );
}
