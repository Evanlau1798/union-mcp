import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type CodexDeliveryRequest } from './codex-delivery.js';
import { type JobRequest } from './contracts.js';
import { raceWithTimeout } from './host-run.js';
import { type ContextState, type HostState } from './host-state.js';
import { type OperationRecord } from './store.js';

const prefix = 'watch:';
const terminal = new Set(['completed', 'interrupted', 'failed']);
const maxWatches = 32;
const pollMs = 750;

export type WatchRequest = CodexDeliveryRequest & { native_turn_id: string; timeout_ms: number };
type Event = { native_status: string; observed_at: number };
type LiveWatch = { contextId: string; done: Promise<void>; finish(): void };

export class CodexWatchJobs {
  private readonly live = new Map<string, LiveWatch>();

  constructor(private readonly state: HostState) {}

  private receipt(record: OperationRecord): Record<string, unknown> {
    const { events, status, ...rest } = record.result ?? {};
    return {
      ...rest, status: record.dispatch_state === 'unknown' ? 'unknown' : status,
      dispatch_state: record.dispatch_state, expires_at: record.expires_at,
    };
  }

  private checkRecord(record: OperationRecord | undefined): OperationRecord {
    if (!record || record.tool !== 'codex_watch') throw new UnionError('JOB_NOT_FOUND', 'No matching Codex observation job exists for this owner.');
    if (this.state.store.isOperationExpired(record)) throw new UnionError('OUTPUT_EXPIRED', 'The Codex observation job expired.');
    return record;
  }

  async start(context: ContextState, request: WatchRequest, cwd: string, observed: string, inspect: () => Promise<string | null>) {
    const { store, owner, backendInstance } = this.state;
    const operation_id = request.operation_id;
    const job_id = prefix + operation_id;
    const payloadHash = sha256(JSON.stringify([
      request.thread_id, request.expected_title, request.execution_backend, request.backend_instance_id, request.native_turn_id,
    ]));
    const current = store.getOperation(owner, operation_id);
    if (current) {
      if (current.tool !== 'codex_watch' || current.payload_sha256 !== payloadHash) throw new UnionError('OPERATION_CONFLICT', 'This operation ID identifies a different request.');
      return { ...this.receipt(this.checkRecord(current)), deduplicated: true };
    }
    if (this.live.size >= maxWatches) throw new UnionError('LIMIT_EXCEEDED', 'The active Codex watch limit was reached.');
    const identity = {
      job_id, operation_id, context_id: context.id, thread_id: request.thread_id, native_turn_id: request.native_turn_id,
      execution_backend: request.execution_backend, backend_instance_id: request.backend_instance_id, cwd, cancel_scope: 'observation_only',
    };
    const now = () => this.state.now();
    const events: Event[] = [{ native_status: observed, observed_at: now() }];
    const { record } = store.reserveOperation({
      owner, operationId: operation_id, tool: 'codex_watch', backendInstance, payloadHash,
      result: { ...identity, status: 'running', events: [...events] },
    });
    const update = (status: string, reason?: string) => store.updateOperation(owner, operation_id, {
      dispatch_state: status === 'running' ? 'dispatched' : status === 'unknown' ? 'unknown' : 'completed',
      result: { ...identity, status, events: [...events], ...(reason ? { reason } : {}) },
    });
    update(terminal.has(observed) ? observed : 'running');
    if (terminal.has(observed)) return this.receipt(record);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveDone!: () => void;
    const done = new Promise<void>(resolve => { resolveDone = resolve; });
    const deadline = performance.now() + request.timeout_ms;
    const job: LiveWatch = {
      contextId: context.id, done,
      finish: () => {
        if (timer) clearTimeout(timer);
        this.live.delete(job_id);
        resolveDone();
      },
    };
    this.live.set(job_id, job);
    const active = () => this.live.get(job_id) === job;
    const schedule = () => {
      timer = setTimeout(() => {
        void inspectNext().catch(() => {
          if (active()) job.finish();
        });
      }, Math.min(pollMs, Math.max(1, deadline - performance.now())));
      timer.unref?.();
    };
    async function inspectNext() {
      if (!active()) return;
      if (performance.now() >= deadline) {
        job.finish();
        update('unknown', 'OBSERVATION_DEADLINE');
        return;
      }
      let status: string | null;
      try { status = await inspect(); }
      catch { status = null; }
      if (!active()) return;
      if (!status || (status !== 'inProgress' && !terminal.has(status))) {
        job.finish();
        update('unknown', 'OBSERVATION_UNCONFIRMED');
      } else if (terminal.has(status)) {
        events.push({ native_status: status, observed_at: now() });
        job.finish();
        update(status);
      } else {
        schedule();
      }
    }
    schedule();
    return this.receipt(record);
  }

  handles(request: JobRequest): boolean {
    if (request.job_id?.startsWith(prefix)) return true;
    return request.action === 'status' && Boolean(!request.job_id && request.operation_id &&
      this.state.store.getOperation(this.state.owner, request.operation_id)?.tool === 'codex_watch');
  }

  settled(jobId: string): Promise<void> | undefined {
    return this.live.get(jobId)?.done;
  }

  async job(request: JobRequest): Promise<Record<string, unknown>> {
    const id = request.job_id ? request.job_id.slice(prefix.length) : request.action === 'status' ? request.operation_id : undefined;
    const { owner, store } = this.state;
    const record = this.checkRecord(id ? store.getOperation(owner, id) : undefined);
    const jobId = prefix + record.operation_id;
    const running = this.live.get(jobId);
    if (request.action === 'status') {
      if (running) await raceWithTimeout(running.done, request.wait_ms);
      return this.receipt(record);
    }
    if (request.action === 'cancel') {
      if (running) {
        running.finish();
        store.updateOperation(owner, record.operation_id, {
          dispatch_state: 'completed', result: { ...record.result, status: 'cancelled' },
        });
      }
      return { ...this.receipt(record), acknowledged: Boolean(running) };
    }
    if (request.action !== 'read' || request.stream !== 'combined') {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'Codex watch jobs provide observation events and have no input or process streams.');
    }
    const cursorPrefix = jobId + '/';
    const cursor = request.cursor?.startsWith(cursorPrefix) ? request.cursor.slice(cursorPrefix.length) : undefined;
    const offset = request.cursor ? cursor === '1' || cursor === '2' ? Number(cursor) : -1 : 0;
    const events = Array.isArray(record.result?.events) ? record.result.events : [];
    if (offset < 0 || offset > events.length) throw new UnionError('INVALID_CURSOR', 'The event cursor does not match this watch.');
    const active = record.dispatch_state === 'dispatched' || record.dispatch_state === 'reserved';
    return {
      job_id: jobId, events: events.slice(offset), eof: !active,
      next_cursor: active ? cursorPrefix + events.length : null,
    };
  }

  async closeContext(contextId: string, cancel: boolean): Promise<Record<string, unknown>[]> {
    const summaries = [];
    for (const [job_id, job] of this.live) {
      if (job.contextId !== contextId) continue;
      if (cancel) await this.job({ action: 'cancel', job_id });
      summaries.push({ job_id, disposition: cancel ? 'cancelled' : 'retained', status: cancel ? 'cancelled' : 'running' });
    }
    return summaries;
  }

  get liveCount(): number { return this.live.size; }

  shutdown(): void {
    for (const job of this.live.values()) job.finish();
  }
}
