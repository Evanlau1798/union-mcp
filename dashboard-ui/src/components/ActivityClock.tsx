import { t } from '@/i18n';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { activityDuration } from '@/request-display';

const Clock = createContext(0);

// Share one timer across the list. Only elapsed labels subscribe to ticks.
export function ActivityClock({ timestamp, ticking, children }: { timestamp: number; ticking: boolean; children: ReactNode }) {
  const [now, setNow] = useState(timestamp);
  useEffect(() => {
    if (!ticking) return;
    const origin = performance.now();
    let timer: number;
    const update = () => setNow(timestamp + performance.now() - origin);
    function resume() {
      window.clearInterval(timer);
      if (document.hidden) return;
      update();
      timer = window.setInterval(update, 1000);
    }
    resume();
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [timestamp, ticking]);
  return <Clock.Provider value={ticking ? Math.max(timestamp, now) : timestamp}>{children}</Clock.Provider>;
}

export function Elapsed({ start, threshold }: { start: number; threshold: number }) {
  const ms = Math.max(0, Math.floor(useContext(Clock) - start));
  return (
    <span className={ms >= threshold ? 'slow' : ''}>
      <span className="sr-only">{ms >= threshold ? t('慢請求，') : ''}{t('已經過')}</span>{activityDuration(ms)}
    </span>
  );
}
