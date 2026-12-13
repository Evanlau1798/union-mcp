import { type JobRequest, type TaskCloseRequest } from './contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type HostState } from './host-state.js';
import { type HostRun, formatJobReceipt, raceWithTimeout } from './host-run.js';
import { terminateProcessTree } from './native-ops.js';
import { type JobRecord, type OutputStreamKind } from './store.js';

type OutputCursor = {
  token: string; key: string; owner: string; jobId: string; stream: OutputStreamKind; position: number;
};

export class HostJobs {
  constructor(private readonly state: HostState, private readonly run: HostRun) {}

  private readonly outputCursors = new Map<string, OutputCursor>();
  private readonly outputCursorKeys = new Map<string, string>();

  private nextOutputCursor(jobId: string, stream: OutputStreamKind, position: number): string {
    const key = JSON.stringify([this.state.owner, jobId, stream, position]);
    const existing = this.outputCursorKeys.get(key);
    if (existing) return existing;
    if (this.outputCursors.size >= this.state.maxCursors) {
      throw new UnionError('LIMIT_EXCEEDED', 'The bounded output cursor limit was reached.');
    }
    const token = this.state.id('outcur');
    this.outputCursors.set(token, { token, key, owner: this.state.owner, jobId, stream, position });
    this.outputCursorKeys.set(key, token);
    return token;
  }

  private getOutputCursor(token: string, jobId: string, stream: OutputStreamKind): OutputCursor {
    const cursor = this.outputCursors.get(token);
    if (!cursor || cursor.owner !== this.state.owner || cursor.jobId !== jobId || cursor.stream !== stream) {
      throw new UnionError('INVALID_CURSOR', 'The output cursor does not belong to this owner, job, and stream.');
    }
    return cursor;
  }

  sweep(): void {
    for (const [token, cursor] of this.outputCursors) {
      const job = this.state.store.getJob(this.state.owner, cursor.jobId);
      if (!job || this.state.store.isJobOutputExpired(job)) {
        this.outputCursors.delete(token);
        if (this.outputCursorKeys.get(cursor.key) === token) this.outputCursorKeys.delete(cursor.key);
      }
    }
  }

  private async wait(jobId: string, ms: number): Promise<JobRecord> {
    const store = this.state.store;
    if (ms > 0 && store.getJob(this.state.owner, jobId)) {
      const queued = this.run.waitQueued(jobId, ms);
      const live = this.run.liveProcesses.get(jobId);
      if (queued) await queued;
      else if (live) await raceWithTimeout(live.done, ms);
    }
    const job = store.getJob(this.state.owner, jobId);
    if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job does not exist for this owner.');
    return job;
  }

  async job(request: Exclude<JobRequest, { action: 'image' }>): Promise<Record<string, unknown>> {
    if (request.action === 'status') {
      if (!request.job_id && !request.operation_id) {
        throw new UnionError('INVALID_ARGUMENT', 'Provide either job_id or operation_id for job status.');
      }
      let job: JobRecord | undefined;
      if (request.job_id) {
        job = this.state.store.getJob(this.state.owner, request.job_id);
      } else if (request.operation_id) {
        const op = this.state.store.getOperation(this.state.owner, request.operation_id);
        if (!op) throw new UnionError('JOB_NOT_FOUND', 'No matching job or operation record exists for this owner.');
        if (this.state.store.isOperationExpired(op)) {
          throw new UnionError('OUTPUT_EXPIRED', 'The operation receipt has expired; do not resend automatically.', {
            operation_id: op.operation_id,
            expires_at: op.expires_at,
          });
        }
        if ((op.tool === 'run' || op.tool === 'browser_use.run') && op.job_id) {
          job = this.state.store.getJob(this.state.owner, op.job_id);
        } else {
          return {
            operation_id: op.operation_id,
            tool: op.tool,
            dispatch_state: op.dispatch_state,
            job_id: op.job_id,
            backend_instance: op.backend_instance,
            result: op.result ?? null,
            error: op.error ?? null,
            created_at: op.created_at,
            updated_at: op.updated_at,
            expires_at: op.expires_at,
          };
        }
      }
      if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job does not exist for this owner.');
      const isLive = job.status === 'running' || job.status === 'queued';
      if (!isLive && this.state.now() >= job.expires_at) {
        throw new UnionError('OUTPUT_EXPIRED', 'The job record has expired.', {
          job_id: job.job_id,
          expires_at: job.expires_at,
        });
      }
      job = await this.wait(job.job_id, request.wait_ms);
      this.state.store.flushJob(job.job_id);
      return formatJobReceipt(this.state, job);
    }

    if (request.action === 'read') {
      const start = request.cursor
        ? this.getOutputCursor(request.cursor, request.job_id, request.stream).position
        : 0;
      const job = await this.wait(request.job_id, request.wait_ms);
      const page = this.state.store.readOutputPage(
        this.state.owner,
        request.job_id,
        request.stream,
        start,
        Math.min(request.max_bytes ?? this.state.pageBytes, this.state.documentPageBytes),
        (jobId, stream, nextByte) => this.nextOutputCursor(jobId, stream, nextByte),
      );
      return { job_id: job.job_id, status: job.status, dispatch_state: job.dispatch_state, exit_code: job.exit_code, ...page };
    }

    if (request.action === 'cancel') {
      const job = this.state.store.getJob(this.state.owner, request.job_id);
      if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job does not exist for this owner.');
      if (await this.run.cancelQueued(job.job_id)) {
        const updated = this.state.store.getJob(this.state.owner, job.job_id)!;
        return { ...formatJobReceipt(this.state, updated), requested: updated.cancel_requested,
          acknowledged: updated.cancel_acknowledged, stop_observed: updated.stop_observed };
      }
      const live = this.run.liveProcesses.get(job.job_id);
      if (!live) {
        const isOrphaned = job.status === 'orphaned';
        return {
          job_id: job.job_id,
          cancel_scope: job.cancel_scope,
          requested: true,
          acknowledged: !isOrphaned,
          stop_observed: job.stop_observed,
          status: job.status,
          note: isOrphaned
            ? 'Job belongs to a previous host instance and cannot be re-attached or canceled by PID.'
            : 'Job is no longer running.',
        };
      }
      let receiptPersisted = true;
      try {
        this.state.store.updateJob(job.job_id, { cancel_requested: true, cancel_acknowledged: true });
      } catch (error) {
        if (!(error instanceof UnionError) || error.code !== 'STATE_CONFLICT') throw error;
        receiptPersisted = false;
      } finally {
        if (job.cancel_scope === 'owned_process_tree' && live.child.pid) await terminateProcessTree(live.child.pid);
        else live.child.kill();
        await raceWithTimeout(live.done, 2000);
      }
      const updated = this.state.store.getJob(this.state.owner, job.job_id)!;
      return {
        job_id: updated.job_id,
        cancel_scope: updated.cancel_scope,
        requested: updated.cancel_requested,
        acknowledged: updated.cancel_acknowledged,
        stop_observed: updated.stop_observed,
        status: updated.status,
        exit_code: updated.exit_code,
        signal: updated.signal,
        ...(receiptPersisted ? {} : { receipt_persisted: false }),
      };
    }

    const context = this.state.getContext(request.context_id);
    const existingOp = this.state.store.getOperation(this.state.owner, request.operation_id);
    if (existingOp) return this.state.formatDuplicateOperation(existingOp);

    const extraDocs = ['guide:native-exec'];
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, undefined, undefined, extraDocs), extraDocs);
    const prepared = this.state.docs.requiredRevision(context, extraDocs);
    const scopeRevision = context.scopeRevision;

    const job = this.state.store.getJob(this.state.owner, request.job_id);
    if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job does not exist for this owner.');
    if (job.backend_instance !== this.state.backendInstance || job.backend_instance !== request.backend_instance || job.process_generation !== request.process_generation) {
      throw new UnionError('STALE_PROCESS_IDENTITY', 'The job backend_instance or process_generation does not match a live process on this host.');
    }
    const live = this.run.liveProcesses.get(job.job_id);
    if (!live || !job.stdin_writable || live.stdinClosed || !live.child.stdin || live.child.stdin.destroyed) {
      throw new UnionError('STDIN_UNAVAILABLE', 'The target job does not have an open writable stdin stream.');
    }

    const payloadHash = sha256(JSON.stringify({ job_id: request.job_id, text: request.text, close_stdin: request.close_stdin }));
    const { existing } = this.state.store.reserveOperation({
      owner: this.state.owner,
      operationId: request.operation_id,
      tool: 'job.input',
      payloadHash,
      backendInstance: this.state.backendInstance,
    });
    if (existing) return this.state.formatDuplicateOperation(existing);

    try {
      if (this.state.beforeStart) await this.state.beforeStart();
      const current = this.state.getContext(context.id);
      if (current.scopeRevision !== scopeRevision) {
        throw new UnionError('SCOPE_CHANGED', 'The context scope changed before stdin input was written.');
      }
      this.state.docs.assertReady(current, this.state.docs.synchronize(current, undefined, undefined, extraDocs), extraDocs);
      if (this.state.docs.requiredRevision(current, extraDocs) !== prepared) {
        throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before stdin input was written.');
      }
      const liveNow = this.run.liveProcesses.get(job.job_id);
      if (!liveNow || liveNow.generation !== request.process_generation || liveNow.stdinClosed || !liveNow.child.stdin || liveNow.child.stdin.destroyed) {
        throw new UnionError('STDIN_UNAVAILABLE', 'The target job stdin closed before input could be written.');
      }
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'dispatched', job_id: job.job_id });
      this.state.stats.protectedInputs++;
      const bytes = Buffer.from(request.text, 'utf8');
      await new Promise<void>((resolve, reject) => {
        liveNow.child.stdin!.write(bytes, (err) => (err ? reject(err) : resolve()));
      });
      if (request.close_stdin) {
        liveNow.stdinClosed = true;
        liveNow.child.stdin!.end();
        this.state.store.updateJob(job.job_id, { stdin_writable: false });
      }
      const result: Record<string, unknown> = {
        context_id: current.id,
        operation_id: request.operation_id,
        job_id: job.job_id,
        dispatch_state: 'completed',
        bytes_written: bytes.length,
        stdin_closed: request.close_stdin,
        deduplicated: false,
        payload_compared: false,
      };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'completed', result });
      return result;
    } catch (error) {
      const err = error instanceof UnionError
        ? { code: error.code, message: error.message, details: error.details }
        : { code: 'INTERNAL_ERROR', message: 'Job input failed.' };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'failed', error: err });
      throw error;
    }
  }

  async close(request: TaskCloseRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id, true);
    if (context.state !== 'closed') {
      this.state.release(context);
      context.state = 'closed';
      context.expiresAt = this.state.now() + this.state.ttlMs;
    }
    const ownedJobs = this.state.store.listContextJobs(this.state.owner, context.id);
    const cancelledQueue = new Set<string>();
    if (request.owned_jobs === 'cancel') {
      for (const job of ownedJobs) {
        if (await this.run.cancelQueued(job.job_id)) cancelledQueue.add(job.job_id);
      }
    }
    const jobSummaries: Array<Record<string, unknown>> = [];
    for (const job of ownedJobs) {
      if (request.owned_jobs === 'cancel' && (cancelledQueue.has(job.job_id) || this.run.liveProcesses.has(job.job_id))) {
        const canceled = await this.job({ action: 'cancel', job_id: job.job_id });
        jobSummaries.push({
          job_id: job.job_id,
          disposition: canceled.stop_observed ? 'cancelled' : 'cancel_requested',
          status: canceled.status,
          stop_observed: canceled.stop_observed,
        });
      } else {
        jobSummaries.push({ job_id: job.job_id, disposition: 'retained', status: job.status });
      }
    }
    return { context_id: context.id, state: 'closed', closed: true, owned_jobs: jobSummaries, user_files_changed: false };
  }
}
