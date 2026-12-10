export function AmbientBackdrop({ frozen }: { frozen: boolean }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none fixed inset-0 -z-10 transition-colors duration-200 ${
        frozen
          ? 'bg-[#fff5f6] dark:bg-[#170c11]'
          : 'bg-[#f4f6f9] dark:bg-[#0c0f14]'
      }`}
    />
  );
}
