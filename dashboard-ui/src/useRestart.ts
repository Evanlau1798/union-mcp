import { t } from '@/i18n';
import { useEffect, useLayoutEffect, useState } from 'react';
import type { RestartProgress } from '../../src/dashboard-restart';
import { api, ApiError } from './api';
import { useNavigation } from './navigation';

const key = 'union-mcp:restart';
export function pendingRestart() {
  try { return sessionStorage.getItem(key) || ''; }
  catch { return ''; }
}

// Only confirm a restart after the last service was checked, the handoff
// was acknowledged, and a different dashboard answered on the same origin.
const handoff = key + ':handoff';
export function restartResult(boot?: string) {
  if (!pendingRestart()) return;
  try {
    const previous = sessionStorage.getItem(handoff);
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(handoff);
    return previous && boot && previous !== boot ? 'complete' : 'unconfirmed';
  } catch { return 'unconfirmed'; }
}

export function useRestart() {
  const { guard } = useNavigation();
  const [id, setId] = useState(pendingRestart);
  const [error, setError] = useState('');
  const [step, setStep] = useState<RestartProgress>();
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [offset, setOffset] = useState(0);
  const busy = !!id;

  function finish(message: string) {
    try { sessionStorage.removeItem(key); sessionStorage.removeItem(handoff); } catch { /* Storage disabled. */ }
    setError(message);
    setId('');
    setStep(undefined);
  }

  useLayoutEffect(() => {
    if (!busy) return;
    const stay = () => {};
    guard.current = stay;
    return () => { if (guard.current === stay) guard.current = null; };
  }, [busy, guard]);

  useEffect(() => {
    if (!id) return;
    let disposed = false;
    let timer: number;
    let lastSeen = Date.now();
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    const poll = async () => {
      try {
        const {restart, now, boot_id} = await api.restartProgress();
        if (disposed) return;
        if (restart?.request_id !== id) {
          if (Date.now() - lastSeen > 15000) return finish(t('未能核對重新啟動的紀錄，請確認各線路狀態。'));
        } else {
          if (restart.stage === 'failed') return finish(restart.error || t('重新啟動失敗'));
          if (restart.stage === 'reconnect') {
            try { sessionStorage.setItem(handoff, boot_id); } catch { /* No persistent receipt. */ }
          }
          lastSeen = Date.now();
          setNow(lastSeen);
          setOffset(now - lastSeen);
          setStep(restart);
          setOffline(false);
        }
      } catch (err) {
        if (disposed) return;
        if (err instanceof ApiError && err.status === 401) {
          location.reload();
          return;
        }
        setOffline(true);
        if (Date.now() - lastSeen > 90000) return finish(t('尚未連回控制台，請先在主機確認服務狀態。'));
      }
      timer = window.setTimeout(poll, 800);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); clearInterval(clock); };
  }, [id]);

  async function restart(password: string) {
    if (!password || busy) return;
    const requestId = crypto.randomUUID();
    try { sessionStorage.removeItem(handoff); sessionStorage.setItem(key, requestId); } catch { /* Tracking still works in memory. */ }
    setOffline(false);
    setError('');
    setId(requestId);
    try { await api.systemRestart(password, requestId); }
    catch (err) {
      // Never resend a POST after an ambiguous disconnect. Poll the same id.
      if (err instanceof ApiError && err.status < 500) finish(err.message);
    }
  }

  return {restart, busy, step, error, offline, clearError: () => setError(''),
    elapsed: step ? Math.max(0, Math.floor((now + offset - step.started_at) / 1000)) : 0,
    stalled: !!step && now + offset - step.stage_at > 20000};
}
