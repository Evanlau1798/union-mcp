import * as z from 'zod/v4';
import { isLocalCodex, publicTurn } from './codex-observation.js';
import { UnionError } from './errors.js';
import { directoryPath, isWithin } from './native.js';
import { redactCliString } from './telemetry-display-redact.js';
import { openCodex } from './work-codex-rpc.js';

type Task = { id: string; title: string; cwd: string; thread_id: string | null };
type Emit = (event: { text: string; kind?: string; status?: string; thread_id?: string }) => void;
type Frame = Record<string, unknown>;
type Active = {
  rpc: ReturnType<typeof openCodex>; threadId: string | null; turnId?: string; emit: Emit;
  interrupt?: Promise<void>; stopped?: boolean;
};
const thread = z.object({
  id: z.uuid(), cwd: z.string(), status: z.object({ type: z.enum(['idle', 'notLoaded']) }),
  kind: z.string().optional(), hostId: z.string().optional(),
});
const session = z.object({
  thread, cwd: z.string(), approvalPolicy: z.literal('never'),
  sandbox: z.discriminatedUnion('type', [
    z.object({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
    z.object({ type: z.literal('workspaceWrite'), networkAccess: z.literal(false), writableRoots: z.array(z.string()),
      excludeTmpdirEnvVar: z.literal(true), excludeSlashTmp: z.literal(true) }),
  ]),
});
const turnId = z.string().min(1).max(512);
const invalid = () => new UnionError('CODEX_IDENTITY_MISMATCH', 'Cannot confirm the Codex session, working directory or permissions.');
const inactive = () => new UnionError('CODEX_NOT_ACTIVE', 'The requested Codex turn is not active.');
const input = (text: string) => [{ type: 'text', text, text_elements: [] }];

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}

function localDirectory(value: string) {
  // Refuse network shares before a native path lookup can initiate authentication.
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) throw invalid();
  const resolved = directoryPath(value);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(resolved)) throw invalid();
  return resolved;
}

function verifyThread(value: z.infer<typeof thread>, cwd: string, expected: string | null) {
  if (!isLocalCodex(value) || (expected && value.id !== expected) || localDirectory(value.cwd) !== cwd) throw invalid();
}

// Only publish known error categories. Stderr and patch diagnostics can contain arbitrary file contents.
function diagnostic(value: unknown) {
  if (typeof value !== 'string') return;
  if (/blocked by policy|rejected by policy|approval required/i.test(value)) return 'blocked by policy';
  if (/access (?:is )?denied|permission denied|拒絕存取|存取被拒|os error 5\b/i.test(value)) return 'access denied';
  if (/not found|cannot find|no such file|找不到|os error [23]\b/i.test(value)) return 'not found';
  if (/sandbox/i.test(value)) return 'sandbox error';
  if (/timed? out|timeout/i.test(value)) return 'timeout';
  if (/verification failed|failed to find expected lines/i.test(value)) return 'patch context mismatch';
}

function itemEvent(raw: unknown, emit: Emit, diagnostics?: Map<string, string>) {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as Frame;
  function show(kind: string, value: unknown) {
    if (typeof value !== 'string' || !value.trim()) return;
    const [message] = publicTurn({ id: '', items: [{ type: 'agentMessage', text: value }] }, 16000).messages;
    emit({ kind, text: message.text.replace(/\buw_[a-f0-9]{64}\b/gi, '[REDACTED]') });
  }
  function operation(kind: string, label: unknown) {
    const exit = Number.isSafeInteger(item.exitCode) ? item.exitCode : undefined;
    const declined = item.status === 'declined';
    const failed = declined || item.status === 'failed' || item.success === false || (exit !== undefined && exit !== 0);
    const ok = !failed && (item.status === 'completed' || item.success === true || exit === 0);
    const state = declined ? 'declined' : failed ? 'failed' : ok ? 'success' : 'unconfirmed';
    const reason = diagnostic(item.aggregatedOutput) ?? diagnostic((item.error as Frame)?.message ?? item.error)
      ?? (typeof item.id === 'string' ? diagnostics?.get(item.id) : undefined);
    if (typeof item.id === 'string') diagnostics?.delete(item.id);
    const details = [state, exit !== undefined && 'exit ' + exit, failed && reason].filter(Boolean).join(' · ');
    show(kind, '[' + details + '] ' + (typeof label === 'string' && label ? redactCliString(label) : kind));
    return !ok;
  }
  switch (item.type) {
    case 'agentMessage':
      if (item.phase == null) show('message', item.text);
      else if (item.phase === 'commentary') show('commentary', item.text);
      else if (item.phase === 'final_answer' || item.phase === 'final') show('result', item.text);
      break;
    case 'plan': show('plan', item.text); break;
    case 'commandExecution': return operation('tool', item.command);
    case 'dynamicToolCall':
    case 'collabAgentToolCall': return operation('tool', item.tool);
    case 'fileChange': return operation('file', Array.isArray(item.changes)
      ? item.changes.map(change => change?.path).join('\n') : '');
    case 'mcpToolCall':
      return operation('mcp', typeof item.server === 'string' && typeof item.tool === 'string' ? item.server + '/' + item.tool : '');
    case 'webSearch': show('search', item.query); break;
  }
}

export class WorkCodex {
  private readonly active = new Map<string, Active>();
  private readonly closing = new Set<Promise<void>>();
  private closed = false;

  private release(id: string, run: Active, status?: string, text = 'Codex turn ' + status) {
    if (this.active.get(id) !== run) return;
    this.active.delete(id);
    const done = run.rpc.close();
    this.closing.add(done);
    void done.then(() => this.closing.delete(done));
    if (status) run.emit({ kind: 'status', text, status });
  }

  async start({ id, cwd, title, thread_id }: Task, emit: Emit): Promise<void> {
    if (this.closed || !id || !title.trim() || this.active.has(id)) throw inactive();
    const occupied = (target: string) => [process.env.CODEX_THREAD_ID, process.env.UNION_CODEX_CALLER_THREAD_ID,
      ...[...this.active.values()].map(run => run.threadId)].some(value => value?.toLowerCase() === target.toLowerCase());
    if (thread_id !== null && (!z.uuid().safeParse(thread_id).success || occupied(thread_id))) throw invalid();
    const root = process.env.UNION_MCP_WORK_ROOT;
    cwd = localDirectory(cwd);
    const write = root !== undefined;
    if (write && !isWithin(cwd, localDirectory(root))) throw invalid();

    // The server may send a complete short turn before returning the turn/start receipt.
    const early: [string, Frame][] = [];
    const diagnostics = new Map<string, string>();
    let unconfirmed = false, downgraded = false;
    const receive = (method: string, params: Frame) => {
      if (params.threadId !== run.threadId || this.active.get(id) !== run) return;
      if (!['turn/completed', 'turn/plan/updated', 'item/completed', 'denied',
        'item/fileChange/outputDelta', 'item/commandExecution/outputDelta'].includes(method)) return;
      if (!run.turnId) {
        if (early.length >= 128) throw invalid();
        early.push([method, params]);
        return;
      }
      if (method === 'turn/completed') {
        const turn = params.turn as Frame | undefined;
        if (turn?.id !== run.turnId) return;
        const status = turn.status === 'interrupted' ? 'stopped' : turn.status === 'completed' ? 'completed'
          : turn.status === 'failed' ? 'failed' : 'unknown';
        if (status === 'completed' && (unconfirmed || downgraded)) {
          const reason = downgraded ? 'read-only sandbox' : 'failed or unconfirmed operations';
          this.release(id, run, 'unknown', 'Codex turn completed with ' + reason + '. Work outcome unverified.');
          return;
        }
        run.stopped = status === 'stopped';
        this.release(id, run, status);
      } else if (params.turnId === run.turnId) {
        if (method.endsWith('/outputDelta') && typeof params.itemId === 'string' && diagnostics.size < 128) {
          const reason = diagnostic(params.delta);
          if (reason) diagnostics.set(params.itemId, reason);
        }
        if (method === 'item/completed' && itemEvent(params.item, emit, diagnostics)) unconfirmed = true;
        if (method === 'denied') {
          unconfirmed = true;
          emit({ kind: 'status', text: 'Codex approval declined.' });
        }
        if (method === 'turn/plan/updated' && Array.isArray(params.plan)) {
          itemEvent({ type: 'plan', text: params.plan.map(entry => entry?.step).join('\n') }, emit);
        }
      }
    };
    const rpc = openCodex(receive, () => this.release(id, run, run.turnId ? 'unknown' : undefined));
    const run: Active = { rpc, threadId: thread_id, emit };
    this.active.set(id, run);
    try {
      const init = validate(z.object({ userAgent: z.string().min(1), codexHome: z.string() }),
        await rpc.request('initialize', { clientInfo: { name: 'union-mcp-work', version: '1' } }));
      if (directoryPath(init.codexHome) !== rpc.home) throw invalid();
      rpc.send({ method: 'initialized' });
      if (thread_id) {
        const result = await rpc.request('thread/read', { threadId: thread_id, includeTurns: false });
        verifyThread(validate(z.object({ thread }), result).thread, cwd, thread_id);
      }
      const config: Frame = { 'sandbox_workspace_write.writable_roots': [], 'sandbox_workspace_write.network_access': false,
        'sandbox_workspace_write.exclude_tmpdir_env_var': true, 'sandbox_workspace_write.exclude_slash_tmp': true };
      let allowWrite = write;
      if (write && process.platform === 'win32') {
        const settings = validate(z.object({ config: z.object({
          windows: z.object({ sandbox: z.string().nullish() }).nullish(), sandbox_mode: z.string().nullish(),
        }) }), await rpc.request('config/read', { cwd, includeLayers: false })).config;
        allowWrite = settings.sandbox_mode !== 'read-only';
        // Without a Windows sandbox Codex silently lowers workspace-write to read-only.
        if (allowWrite && settings.windows?.sandbox == null) config['windows.sandbox'] = 'unelevated';
      }
      const options = { cwd, approvalPolicy: 'never', sandbox: allowWrite ? 'workspace-write' : 'read-only', config };
      const opened = validate(session, thread_id
        ? await rpc.request('thread/resume', { ...options, threadId: thread_id, excludeTurns: true })
        : await rpc.request('thread/start', options));
      verifyThread(opened.thread, cwd, thread_id);
      const { sandbox } = opened;
      if (localDirectory(opened.cwd) !== cwd || (!thread_id && occupied(opened.thread.id)) ||
        (sandbox.type === 'workspaceWrite' && (!allowWrite || sandbox.writableRoots.some(path => !isWithin(localDirectory(path), cwd))))) {
        throw invalid();
      }
      run.threadId = opened.thread.id;
      const result = await rpc.request('turn/start', {
        threadId: run.threadId, input: input(title), cwd, approvalPolicy: 'never', sandboxPolicy: sandbox,
      });
      if (this.active.get(id) !== run) throw inactive();
      run.turnId = validate(z.object({ turn: z.object({ id: turnId, status: z.literal('inProgress') }) }), result).turn.id;
      const mode = sandbox.type === 'readOnly' ? 'read-only' : 'workspace-write';
      downgraded = write && sandbox.type === 'readOnly';
      emit({ kind: 'status', status: 'running', thread_id: run.threadId, text: 'Codex: running (' + mode + ')' });
      for (const [method, params] of early) receive(method, params);
      early.length = 0;
    } catch (error) {
      this.release(id, run);
      throw error;
    }
  }

  async steer(id: string, text: string): Promise<void> {
    const run = this.active.get(id);
    if (!run?.turnId || run.interrupt || this.closed || !text.trim()) throw inactive();
    const response = await run.rpc.request('turn/steer', {
      threadId: run.threadId, expectedTurnId: run.turnId, input: input(text),
    });
    if (validate(z.object({ turnId }), response).turnId !== run.turnId) throw invalid();
  }

  async stop(id: string): Promise<void> {
    const run = this.active.get(id);
    if (!run?.turnId) throw inactive();
    run.interrupt ??= run.rpc.request('turn/interrupt', { threadId: run.threadId, turnId: run.turnId }, 5000)
      .then(result => { validate(z.object({}), result); });
    // An interrupted turn/completed can arrive before the interrupt response.
    try { await run.interrupt; }
    catch (error) {
      if (error instanceof UnionError && error.code === 'CODEX_REQUEST_REJECTED') run.interrupt = undefined;
      if (!run.stopped) throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.active].map(async ([id, run]) => {
      if (run.turnId) await this.stop(id).catch(() => {});
      this.release(id, run, run.turnId ? 'unknown' : undefined);
    }));
    await Promise.all(this.closing);
  }
}
