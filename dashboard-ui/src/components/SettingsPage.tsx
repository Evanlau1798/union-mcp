import { Activity, memo, useEffect, useState, type ReactNode } from 'react';

// Prepare a fresh settings form at idle priority. Activity keeps the hidden
// tree out of layout and defers effects (network checks, dialogs and WebGL).
// Consume it once: leaving settings must discard passwords and modal state.
export const SettingsPage = memo(function SettingsPage({ active, children }: {
  active: boolean;
  children: ReactNode;
}) {
  const [prepared, prepare] = useState(false);
  useEffect(() => {
    if (active) {
      prepare(false);
      return;
    }
    if (typeof requestIdleCallback === 'undefined') return;
    const idle = requestIdleCallback(() => prepare(true));
    return () => cancelIdleCallback(idle);
  }, [active]);

  if (!active && !prepared) return null;
  return (
    <div className="h-full" hidden={!active} data-current={active ? '' : undefined} data-glass-skip={active ? undefined : ''}>
      <Activity mode={active ? 'visible' : 'hidden'}>
        {children}
      </Activity>
    </div>
  );
}, (prev, next) => !prev.active && !next.active);
