export function AmbientBackdrop({ frozen: _frozen }: { frozen: boolean }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 -z-10 bg-[#F5F5F7] transition-colors duration-200 dark:bg-[#111113]"
    />
  );
}
