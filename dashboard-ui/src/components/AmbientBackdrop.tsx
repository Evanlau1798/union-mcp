import type { CSSProperties } from 'react';

const COLS = 16;
const ROWS = 9;

function fade(col: number, row: number): number {
  const dx = (col - (COLS - 1) / 2) / (COLS / 2);
  const dy = (row - (ROWS - 1) / 2) / (ROWS / 2);
  const distance = Math.hypot(dx, dy);
  return Math.min(1, Math.max(0.08, (1 - distance * 0.85) * 0.45));
}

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
      <div className="absolute inset-0 grid grid-cols-16 grid-rows-9">
        {Array.from({ length: COLS * ROWS }, (_, i) => (
          <span
            key={i}
            className="relative"
            style={{ opacity: fade(i % COLS, Math.floor(i / COLS)) }}
          >
            <span className="absolute inset-x-0 top-0 h-px bg-white/10" />
            <span className="absolute inset-y-0 left-0 w-px bg-white/10" />
          </span>
        ))}
      </div>
    </div>
  );
}
