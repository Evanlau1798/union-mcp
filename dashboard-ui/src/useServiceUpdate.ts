import { t } from '@/i18n';
import { useEffect, useLayoutEffect, useState } from 'react';
import { api, ApiError } from './api';
import { useNavigation } from './navigation';
import type { DashboardVersion } from '../../src/dashboard-updates';

type Ticket = {
  requestId: string;
  id?: string;
  commit: string;
  tag?: string;
  notes?: string;
  refreshed?: boolean;
};
type Request = { mode: 'open' | 'manual' } | { mode: 'track'; ticket: Ticket };
type Dialog = 'closed' | 'confirm' | 'progress' | 'result' | 'notes';

const key = 'union-mcp:update';
function resume(): Request {
  try {
    const ticket: Ticket = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (ticket && /^[a-f0-9-]{36}$/.test(ticket.requestId) && /^[a-f0-9]{40}$/.test(ticket.commit)
      && (!ticket.notes || typeof ticket.notes === 'string') && (!ticket.tag || typeof ticket.tag === 'string'))
      return { mode: 'track', ticket };
  } catch { /* Storage can be disabled. */ }
  return { mode: 'open' };
}
function remember(ticket?: Ticket) {
  try {
    if (!ticket) sessionStorage.removeItem(key);
    else {
      try { sessionStorage.setItem(key, JSON.stringify(ticket)); }
      catch { sessionStorage.setItem(key, JSON.stringify({...ticket, notes: undefined})); }
    }
    return true;
  } catch { return false; }
}

const pending = (data: DashboardVersion | null) => ['running', 'unknown'].includes(data?.job?.status ?? '');

export function useServiceUpdate() {
  const { guard } = useNavigation();
  const [request, setRequest] = useState<Request>(resume);
  const [dialog, setDialog] = useState<Dialog>(request.mode === 'track' ? 'progress' : 'closed');
  const [version, setVersion] = useState<DashboardVersion | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const locked = dialog === 'progress';

  useLayoutEffect(() => {
    if (!locked) return;
    const stay = () => {};
    guard.current = stay;
    return () => { if (guard.current === stay) guard.current = null; };
  }, [guard, locked]);

  useEffect(() => {
    let disposed = false;
    let timer: number;
    let ticket = request.mode === 'track' ? request.ticket : undefined;
    let poll = !!ticket;
    let missing = 0;

    function finish(dialog: Dialog, message = '') {
      remember();
      ticket = undefined;
      setError(message);
      setDialog(dialog);
    }
    function reconcile(data: DashboardVersion) {
      const job = data.job;
      if (!ticket) return;
      // The server may have accepted the POST before the connection dropped.
      // Reconcile the request identifier without ever retrying the installation.
      if (!ticket.id && job?.request_id !== ticket.requestId && ++missing < 4) {
        poll = true;
        return;
      }
      if (!job || job.request_id !== ticket.requestId || (ticket.id && job.id !== ticket.id) || job.target_commit !== ticket.commit) {
        finish('result', t('無法核對這次更新的紀錄，請確認服務版本。'));
        return;
      }
      if (pending(data)) return;
      if (job.status !== 'updated') {
        finish('result');
      } else if (data.check.installed_commit !== ticket.commit || data.commit !== ticket.commit || !data.versions_match) {
        finish('result', t('安裝版本與更新目標不符，請檢查服務紀錄。'));
      } else if (!ticket.refreshed && remember({ ...ticket, refreshed: true })) {
        // Persist before navigating. A second reload must never replay this update.
        window.location.reload();
      } else {
        finish('notes');
      }
    }

    const load = async () => {
      try {
        const notesFor = ticket?.refreshed && !ticket.notes ? ticket.requestId : undefined;
        let data = await (request.mode === 'manual' && !poll ? api.checkVersion() : api.version(notesFor));
        if (disposed) return;
        const age = Date.now() - Date.parse(data.check.checked_at ?? '');
        const ttl = data.check.status === 'unavailable' ? 60000 : 3600000;
        if (!ticket && !pending(data) && request.mode !== 'manual' && !(age >= 0 && age < ttl)) {
          setVersion(data);
          data = await api.checkVersion();
          if (disposed) return;
        }
        poll = pending(data);
        setVersion(data);
        setError('');
        if (ticket) reconcile(data);
      } catch (err) {
        if (disposed) return;
        if (ticket && err instanceof ApiError && err.status === 401) {
          window.location.reload();
          return;
        }
        if (ticket) {
          setError(location.protocol === 'https:' ? t('正在重新連線。若持續中斷，請在主機檢查區網連入與新憑證指紋。') : t('正在重新連線至控制台…'));
        } else {
          setError(err instanceof ApiError ? err.message : t('無法確認更新，請重試'));
        }
      } finally {
        if (!disposed) {
          setBusy(false);
          if (poll) timer = window.setTimeout(load, 2000);
        }
      }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [request]);

  function check() {
    if (busy || pending(version)) return;
    setBusy(true);
    setError('');
    setRequest({mode: 'manual'});
  }
  async function install(password: string) {
    const commit = version?.check.latest_commit;
    if (busy || !version?.can_install || !commit || dialog !== 'confirm') return;
    setBusy(true);
    setError('');
    setDialog('progress');
    const attempt = {requestId: crypto.randomUUID(), commit, tag: version.check.latest_release};
    remember(attempt);
    try {
      const job = await api.installVersion(password, commit, attempt.requestId);
      const ticket = {...attempt, id: job.id, notes: job.release_notes};
      remember(ticket);
      setVersion({...version, job, can_install: false});
      setRequest({mode: 'track', ticket});
    } catch (err) {
      if (!(err instanceof ApiError) || err.status >= 500) {
        setRequest({mode: 'track', ticket: attempt});
        return;
      }
      remember();
      setBusy(false);
      if (err.status === 403) {
        setDialog('confirm');
        setError(err.message);
      } else {
        setDialog('result');
        setError(err.message);
        setVersion({...version, can_install: false});
      }
    }
  }
  return {
    version, busy, error, check, install, dialog, locked, pending: pending(version),
    ticket: request.mode === 'track' ? request.ticket : undefined,
    confirm() { setError(''); setDialog('confirm'); },
    close() { if (!locked) { setDialog('closed'); setError(''); } },
  };
}
