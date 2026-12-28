import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, request } from '../api';
import { toast } from '../components/liquid-glass/glass-toast';
import { w } from './words';

export type Agent = {
  bio?: string; avatar?: string; scope?:string|null;
  id: string; name: string; platform: string; parent_id: string | null; archived: boolean;
  last_seen: number; wake_at: number | null; interval_min: number; until: number | null;
};
export type Room = {
  max_chain?: number;
  round?: {root_id:number; used:number; total:number; expires_at:number};
  orphaned?: boolean;
  avatar?: string;
  pinned?: boolean;
  id: string; name: string; kind: 'dm' | 'group' | 'development'; members: string[]; archived: boolean; unread: number;
};
export type Task = {
  id: string; room_id: string; title: string; agent_id: string; creator_id: string;
  cwd: string; thread_id: string | null; created_at: number; public_room_id?: string | null;
  status: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'unknown' | 'stopped';
};
export type Attachment = { id:string; name:string; mime:string; size:number; expired?:boolean };
export type DeliveryStatus = 'pending' | 'notified' | 'retrieved' | 'processing' | 'replied' | 'acknowledged' |
  'ignored' | 'blocked' | 'cancelled' | 'delayed' | 'failed';
export type Msg = {
  automation?:{rule_id:string;run_id:string;title:string};
  // The recipient of this particular turn, including for past discussions.
  discussion?: { actor: string; peer: string; turn: number; total: number; expires_at?: number; closed?: 'expired' | 'stopped' };
  receipts?: { actor: string; read?: boolean; read_at?: number; retrieved_at?: number; acknowledged_at?: number; replying_until?: number; replied_at?: number;
    working?: boolean; attention?: boolean; progress_at?: number; resumed_at?: number; reminded_at?: number; closed_unconfirmed_at?: number;
    status?: DeliveryStatus; reminders?: number }[];
  attachments?: Attachment[];
  phase?: 'started' | 'delta' | 'completed';
  detail?: string;
  id: number; room_id: string; sender_id: string; text: string; task_id: string | null;
  reply_to: number | null; mentions: string[]; created_at: number; state: string; image_id?: string | null;
  kind: 'message' | 'steer' | 'tool' | 'file' | 'search' | 'mcp' | 'image' | 'result' |
    'plan' | 'status' | 'stop' | 'commentary';
};
type Snapshot = {
  me: string; revision: number; ask: boolean; agents: Agent[]; rooms: Room[]; tasks: Task[];
  approvals: { id: string; actor: string; action: string; summary: string; created_at: number }[];
  messages: Msg[]; cursor: number;
};
export type Share = { target_id:string; name:string };
type Result = { pending?: boolean; id?: string; room_id?: string; message_id?: number; task_id?: string; shares?:Share[] };
export type Change = (input: Record<string, unknown>, password?: string) => Promise<Result | undefined>;
export type Draft = {
  text: string; links?: string[]; reply?: Msg; mentions?: Record<string,string>; image?: string; filename?: string;
  attachments?: Attachment[]; files?: File[];
};
export type Session = Map<string, unknown>;

export { botNames } from '../../../src/dashboard-connections';

export function roomName(room: Room, names: Map<string,string>) {
  if (room.kind !== 'dm' || room.name !== 'DM') return room.name;
  if(room.orphaned)return w('已移除的 Bot');
  return room.members.filter(id => id !== 'user').map(id => names.get(id) ?? id).join(', ') || room.name;
}

export function useWork(session: Session, onUnauthorized: () => void) {
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh(id => id + 1), []);
  const error = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) return onUnauthorized();
    toast.error(err instanceof ApiError ? err.message : w('操作失敗'));
  }, [onUnauthorized]);

  const change = useCallback<Change>(async (input,password) => {
    // Retain the receipt key across ambiguous failures, including tab changes.
    const key = JSON.stringify(input);
    const previous = session.get(key) as { id: string; busy: boolean } | undefined;
    if (previous?.busy) return;
    const op = { id: previous?.id ?? crypto.randomUUID(), busy: true };
    session.set(key, op);
    try {
      const result = await request<Result>('/api/work', {
        method: 'POST', body: JSON.stringify({ ...input, password, operation_id: op.id }), signal: AbortSignal.timeout(60000),
      });
      session.delete(key);
      if (result.pending) toast.info(w('等待核准'));
      if(input.action!=='list_shares')reload();
      return result;
    } catch (err) {
      op.busy = false;
      if (err instanceof ApiError && err.status < 500) session.delete(key);
      error(err);
    }
  }, [error, reload, session]);
  return { change, refresh, reload, error };
}

function merge(a: Msg[], b: Msg[]) {
  const rows = new Map(a.map(m => [m.id, m]));
  for (const m of b) rows.set(m.id, m);
  return [...rows.values()].sort((x,y) => x.id - y.id);
}

type Page = { key: string; data: Snapshot; more: boolean };
// Project after merging pages. Private rows still count toward the server's pagination boundary.
export function conversations(data: Snapshot) {
  const rooms = data.rooms.filter(r => r.kind === 'dm' || r.kind === 'group');
  const ids = new Set(rooms.map(r => r.id));
  const messages = data.messages.filter(m => ids.has(m.room_id));
  const plans = new Map(messages.filter(m => m.kind === 'plan' && m.task_id).map(m => [m.task_id,m]));
  const tasks: Task[] = [];
  for (const t of data.tasks) {
    if (ids.has(t.room_id)) tasks.push(t);
    else if (t.public_room_id && ids.has(t.public_room_id)) {
      const plan = plans.get(t.id);
      tasks.push({ id:t.id, room_id:t.room_id, public_room_id:t.public_room_id,
        title:plan?.room_id === t.public_room_id ? plan.text : w('工作階段'),
        agent_id:t.agent_id, creator_id:t.creator_id, created_at:t.created_at, status:t.status, cwd:'', thread_id:null });
    }
  }
  const { me, revision, ask, agents, approvals, cursor } = data;
  return { me, revision, ask, agents, approvals, cursor, rooms, messages, tasks };
}

export function useFeed(key: string | null, version: string, error: (e: unknown) => void, development = false) {
  const [page, update] = useState<Page>();
  const [failed, setFailed] = useState(false);
  const [paging, setPaging] = useState(false);
  const older = useRef<AbortController | null>(null);
  const current = key !== null && page?.key === key ? page : undefined;
  const fetchPage = useCallback((signal: AbortSignal, before?: number) => {
    const init = key || before ? { method: 'POST', body: JSON.stringify({
      action: 'snapshot', ...JSON.parse(key || '{}'), ...(before ? { before } : {}),
    }) } : {};
    return request<Snapshot>('/api/work', { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  }, [key]);
  useEffect(() => {
    setPaging(false);
    return () => { older.current?.abort(); older.current = null; };
  }, [key]);
  useEffect(() => {
    setFailed(false);
    if (key === null) { update(undefined); return; }
    const controller = new AbortController();
    const { signal } = controller;
    void fetchPage(signal).then(data => {
      if (signal.aborted) return;
      update(prev => {
        const more = data.messages.length === 120;
        if (prev?.key !== key || !more || !prev.data.messages.some(m => m.id === data.messages[0].id))
          return { key, data, more };
        return { key, data: { ...data, messages: merge(prev.data.messages, data.messages) }, more: prev.more };
      });
    }).catch(err => { if (!signal.aborted) { setFailed(true); error(err); } });
    return () => controller.abort();
  }, [key, version, error, fetchPage]);

  async function earlier() {
    if (!current?.more || older.current) return;
    const controller = older.current = new AbortController();
    setPaging(true);
    try {
      const before = current.data.messages[0].id;
      const { messages } = await fetchPage(controller.signal, before);
      if (!controller.signal.aborted) update(prev => prev?.key === key && prev.data.messages[0]?.id === before
        ? { key, data: { ...prev.data, messages: merge(messages, prev.data.messages) }, more: messages.length === 120 } : prev);
      return true;
    } catch (err) {
      if (!controller.signal.aborted) error(err);
      return false;
    } finally {
      if (!controller.signal.aborted) { older.current = null; setPaging(false); }
    }
  }
  const data = useMemo(() => current && (development ? current.data : conversations(current.data)), [current, development]);
  return { data, more: current?.more, earlier, paging, failed };
}
export type Feed = ReturnType<typeof useFeed>;
