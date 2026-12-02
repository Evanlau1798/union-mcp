import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import { type CodexSendRequest, type CodexStopRequest } from './codex-contracts.js';
import { type DaemonSession } from './codex-daemon.js';
import { type CodexAcknowledgment } from './codex-delivery.js';
import { daemonSnapshot, daemonTurnPage, isLocalCodex } from './codex-observation.js';
import { UnionError } from './errors.js';
import { canonicalPath, directoryPath, isWithin } from './native.js';

const loadedPage = z.object({ data: z.array(z.uuid()), nextCursor: z.string().min(1).max(8192).nullable() });
const resumedState = z.object({
  thread: z.object({ id: z.uuid() }), cwd: z.string(), model: z.string(), modelProvider: z.string(),
  reasoningEffort: z.string().nullish(), approvalPolicy: z.json().optional(), sandbox: z.json().optional(),
});
const savedSettings = z.object({
  turn_id: z.string(), cwd: z.string(), model: z.string(), effort: z.string().nullish(),
  approval_policy: z.union([z.string().min(1), z.record(z.string(), z.json())]),
  sandbox_policy: z.object({ type: z.string().min(1) }).passthrough(),
});
const startedTurn = z.object({ turn: z.object({ id: z.string().min(1).max(512) }) });
const steeredTurn = z.object({ turnId: z.string().min(1).max(512) });
const goalState = z.object({ goal: z.object({ status: z.string() }).nullable() });
const extendedDrivePrefix = path.win32.toNamespacedPath('C:\\').slice(0, 4);

export async function readDaemonThread(session: DaemonSession, threadId: string) {
  const result = daemonSnapshot.safeParse(await session.read('thread/read', { threadId, includeTurns: false }));
  if (!result.success) throw new UnionError('CODEX_DAEMON_PROTOCOL_ERROR', 'The daemon returned an invalid thread.');
  if (result.data.thread.id !== threadId || !isLocalCodex(result.data.thread)) {
    throw new UnionError('CODEX_THREAD_MISMATCH', 'The daemon response does not identify the requested local Codex thread.');
  }
  const { cwd } = result.data.thread;
  if (!cwd) throw new UnionError('CODEX_SCOPE_UNCONFIRMED', 'The daemon returned no working directory for the target.');
  return { ...result.data.thread, cwd: directoryPath(cwd) };
}

type DaemonThread = Awaited<ReturnType<typeof readDaemonThread>>;

async function latestTurn(session: DaemonSession, threadId: string) {
  const result = daemonTurnPage.safeParse(await session.read('thread/turns/list', { threadId, limit: 1, itemsView: 'notLoaded' }));
  if (!result.success || result.data.data.length > 1) throw new UnionError('CODEX_DAEMON_PROTOCOL_ERROR', 'The daemon returned an invalid turn baseline.');
  return result.data.data[0] ?? null;
}

async function confirmsLoaded(session: DaemonSession, threadId: string): Promise<boolean> {
  let cursor: string | null = null;
  for (let page = 0; page < 4; page++) {
    const result = loadedPage.safeParse(await session.read('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) }));
    if (!result.success || result.data.data.length > 100) throw new UnionError('CODEX_DAEMON_PROTOCOL_ERROR', 'The daemon returned an invalid owner page.');
    if (result.data.data.includes(threadId)) return true;
    cursor = result.data.nextCursor;
    if (!cursor) return false;
  }
  throw new UnionError('CODEX_BACKEND_OWNER_UNCONFIRMED', 'The daemon owner search did not reach its final page.');
}

function policy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(policy);
  if (value === null || typeof value !== 'object') return value;
  const fields = Object.entries(value).map(([name, setting]) => [
    name.replaceAll('_', '').toLowerCase(),
    name === 'type' && typeof setting === 'string' ? setting.replaceAll('-', '').toLowerCase() : policy(setting),
  ] as const).sort(([a], [b]) => a.localeCompare(b));
  if (new Set(fields.map(([key]) => key)).size !== fields.length) throw new Error('Ambiguous policy.');
  return Object.fromEntries(fields);
}

function settingsError(): UnionError {
  return new UnionError('CODEX_RESUME_SETTINGS_UNCONFIRMED', 'The original daemon resume settings could not be verified.');
}

function readSettings(session: DaemonSession, thread: DaemonThread, turnId: string | null): z.infer<typeof savedSettings> {
  if (!thread.path || !turnId) throw settingsError();
  let fd: number | undefined;
  try {
    const raw = thread.path;
    const dosPath = raw.startsWith(extendedDrivePrefix) && /^[A-Z]:\\/i.test(raw.slice(4)) ? raw.slice(4) : raw;
    const file = canonicalPath(dosPath);
    const within = ['sessions', 'archived_sessions'].some(name => {
      try { return isWithin(file, directoryPath(path.join(session.home, name))); }
      catch { return false; }
    });
    if (!within || path.extname(file).toLowerCase() !== '.jsonl') throw settingsError();
    const original = statSync(file, { bigint: true });
    if (!original.isFile() || original.size > BigInt(Number.MAX_SAFE_INTEGER)) throw settingsError();
    fd = openSync(file, 'r');
    const unchanged = () => {
      const current = fstatSync(fd!, { bigint: true });
      return current.isFile() && current.dev === original.dev && current.ino === original.ino && current.size === original.size && current.mtimeNs === original.mtimeNs;
    };
    if (!unchanged()) throw settingsError();
    const size = Number(original.size);
    const offset = Math.max(0, size - 4 * 1024 * 1024);
    const body = Buffer.alloc(size - offset);
    let consumed = 0;
    while (consumed < body.length) {
      const count = readSync(fd, body, consumed, body.length - consumed, offset + consumed);
      if (!count) throw settingsError();
      consumed += count;
    }
    if (!unchanged()) throw settingsError();
    const lines = body.toString('utf8').trimEnd().split(/\r?\n/);
    if (offset) lines.shift();
    for (let pos = lines.length - 1; pos >= 0; pos--) {
      const row = JSON.parse(lines[pos]);
      if (row?.type !== 'turn_context') continue;
      const settings = savedSettings.parse(row.payload);
      if (settings.turn_id === turnId && directoryPath(settings.cwd) === thread.cwd && settings.model === thread.model) return settings;
      break;
    }
    throw settingsError();
  } catch {
    throw settingsError();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function prepareDaemonControl(
  session: DaemonSession, expected: DaemonThread, request: CodexSendRequest | CodexStopRequest,
  verifyPeer: () => Promise<void>, check: () => void,
): Promise<() => Promise<CodexAcknowledgment>> {
  const threadId = request.thread_id;
  const verify = async () => {
    check();
    await verifyPeer();
    const thread = await readDaemonThread(session, threadId);
    const turn = await latestTurn(session, threadId);
    if (thread.cwd !== expected.cwd || thread.title !== expected.title) throw new UnionError('CODEX_THREAD_MISMATCH', 'The daemon thread identity changed.');
    if ((turn?.id ?? null) !== request.expected_baseline_turn_id) throw new UnionError('CODEX_BASELINE_CHANGED', 'The last daemon native turn changed.');
    const loaded = await confirmsLoaded(session, threadId);
    if ((thread.status.type === 'notLoaded') === loaded || !['notLoaded', 'idle', 'active'].includes(thread.status.type)) {
      throw new UnionError('CODEX_BACKEND_OWNER_UNCONFIRMED', 'The daemon thread owner or live state could not be confirmed.');
    }
    return { thread, turn, loaded };
  };
  const before = await verify();
  if (!before.loaded && !('message' in request)) {
    return async () => ({ delivery_state: 'not-active', native_turn_id: null, stop_confirmed: true });
  }
  if (!before.thread.model || !before.thread.modelProvider) throw settingsError();
  const settings = before.loaded ? undefined : readSettings(session, before.thread, before.turn?.id ?? null);
  const notSent = (code: string): CodexAcknowledgment => ({ delivery_state: 'not-sent', native_turn_id: null, error_code: code });
  return async () => {
    let current: Awaited<ReturnType<typeof verify>>;
    try {
      check();
      const resumed = resumedState.parse(await session.control('thread/resume', { threadId, excludeTurns: true }));
      const unchanged = resumed.thread.id === threadId && directoryPath(resumed.cwd) === before.thread.cwd &&
        resumed.model === before.thread.model && resumed.modelProvider === before.thread.modelProvider &&
        (resumed.reasoningEffort ?? null) === (settings?.effort ?? before.thread.reasoningEffort ?? null) &&
        (!settings || (JSON.stringify(policy(resumed.approvalPolicy)) === JSON.stringify(policy(settings.approval_policy)) &&
          JSON.stringify(policy(resumed.sandbox)) === JSON.stringify(policy(settings.sandbox_policy))));
      if (!unchanged) return notSent('CODEX_RESUME_SETTINGS_CHANGED');
      current = await verify();
      if (!current.loaded || current.thread.status.type !== (before.loaded ? before.thread.status.type : 'idle')) {
        return notSent('CODEX_BACKEND_OWNER_UNCONFIRMED');
      }
      check();
    } catch (error) {
      return notSent(error instanceof UnionError ? error.code : 'CODEX_RESUME_UNCONFIRMED');
    }
    if ('message' in request) {
      const input = [{ type: 'text', text: request.message, text_elements: [] }];
      if (current.thread.status.type === 'active') {
        const expectedTurnId = current.turn?.id;
        if (!expectedTurnId || current.turn?.status !== 'inProgress') return notSent('CODEX_TURN_UNCONFIRMED');
        const response = steeredTurn.parse(await session.control('turn/steer', { threadId, input, expectedTurnId }));
        if (response.turnId !== expectedTurnId) throw new UnionError('CODEX_TURN_UNCONFIRMED', 'The daemon acknowledged a different turn.');
        return { delivery_state: 'accepted', native_turn_id: response.turnId };
      }
      const response = startedTurn.parse(await session.control('turn/start', { threadId, input }));
      return { delivery_state: 'accepted', native_turn_id: response.turn.id };
    }
    const native_turn_id = current.thread.status.type === 'active' ? current.turn?.id ?? null : null;
    if (current.thread.status.type === 'active' && !native_turn_id) return notSent('CODEX_TURN_UNCONFIRMED');
    let acknowledged = false;
    try {
      const { goal } = goalState.parse(await session.control('thread/goal/get', { threadId }));
      check();
      if (goal && !['paused', 'complete'].includes(goal.status)) {
        await session.control('thread/goal/set', { threadId, status: 'paused', origin: 'user' });
        acknowledged = true;
      }
      if (native_turn_id) {
        await session.control('turn/interrupt', { threadId, turnId: native_turn_id });
        acknowledged = true;
      }
      await session.control('thread/backgroundTerminals/clean', { threadId });
      acknowledged = true;
      const after = await readDaemonThread(session, threadId);
      const afterTurn = native_turn_id ? await latestTurn(session, threadId) : null;
      const stop_confirmed = after.cwd === expected.cwd && after.title === expected.title && after.status.type === 'idle' &&
        (!native_turn_id || (afterTurn?.id === native_turn_id && afterTurn.status === 'interrupted'));
      return { delivery_state: 'accepted', native_turn_id, stop_confirmed };
    } catch (error) {
      if (!acknowledged) throw error;
      return { delivery_state: 'partial', native_turn_id, stop_confirmed: false };
    }
  };
}
