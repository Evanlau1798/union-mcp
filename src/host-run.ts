import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { type RunRequest } from './contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type HostState } from './host-state.js';
import { canonicalPath, directoryPath } from './native.js';
import { resolveProgramExecution, resolveShellExecution, terminateProcessTree } from './native-ops.js';
import { type JobRecord, type OperationRecord } from './store.js';

export type LiveProcess = {
  child: ChildProcess;
  jobId: string;
  generation: string;
  done: Promise<void>;
  deadlineTimer?: ReturnType<typeof setTimeout>;
  timedOut: boolean;
  stdinClosed: boolean;
};

export async function raceWithTimeout(promise: Promise<void>, ms: number): Promise<void> {
  if (ms <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function formatJobReceipt(state: HostState, job: JobRecord): Record<string, unknown> {
  const preview = state.store.readPreview(job, 'combined', state.pageBytes);
  return {
    job_id: job.job_id,
    operation_id: job.operation_id,
    context_id: job.context_id,
    backend_instance: job.backend_instance,
    process_generation: job.process_generation,
    lifetime: job.lifetime,
    stdin: { keep_open: job.stdin_keep_open, writable: job.stdin_writable },
    tty: job.tty,
    cancel_scope: job.cancel_scope,
    resolved_cwd: job.cwd,
    resolved_executable: job.executable,
    status: job.status,
    dispatch_state: job.dispatch_state,
    exit_code: job.exit_code,
    signal: job.signal,
    cancel: {
      requested: job.cancel_requested,
      acknowledged: job.cancel_acknowledged,
      stop_observed: job.stop_observed,
      cancel_scope: job.cancel_scope,
    },
    output: {
      output_id: job.output_id,
      preview: preview.text,
      total_bytes: preview.total_bytes,
      stdout_bytes: job.stream_bytes.stdout,
      stderr_bytes: job.stream_bytes.stderr,
      truncated: preview.truncated,
      sha256: preview.sha256,
      media_type: 'text/plain; charset=utf-8',
      expires_at: job.expires_at,
    },
    created_at: job.created_at,
    updated_at: job.updated_at,
    expires_at: job.expires_at,
  };
}


export class HostRun {
  constructor(private readonly state: HostState) {}

  readonly liveProcesses = new Map<string, LiveProcess>();
  private activeRunSlots = 0;
  private readonly runQueueWaiters: Array<() => void> = [];

  private async acquireRunSlot(deadlineAt: number | undefined): Promise<void> {
    while (this.activeRunSlots >= this.state.maxConcurrentRuns) {
      if (deadlineAt !== undefined && this.state.now() >= deadlineAt) {
        throw new UnionError('DEADLINE_EXCEEDED', 'The execution deadline expired while queued; nothing was dispatched.');
      }
      let deadlineFired = false;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let done = false;
        const wake = () => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          resolve();
        };
        this.runQueueWaiters.push(wake);
        if (deadlineAt !== undefined) {
          const remaining = Math.max(1, deadlineAt - this.state.now());
          timer = setTimeout(() => {
            deadlineFired = true;
            const idx = this.runQueueWaiters.indexOf(wake);
            if (idx >= 0) this.runQueueWaiters.splice(idx, 1);
            wake();
          }, remaining);
          timer.unref?.();
        }
      });
      if (deadlineFired) {
        throw new UnionError('DEADLINE_EXCEEDED', 'The execution deadline expired while queued; nothing was dispatched.');
      }
    }
    this.activeRunSlots++;
  }

  private releaseRunSlot(): void {
    this.activeRunSlots = Math.max(0, this.activeRunSlots - 1);
    const next = this.runQueueWaiters.shift();
    if (next) next();
  }

  async run(request: RunRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    const existingOp = this.state.store.getOperation(this.state.owner, request.operation_id);
    if (existingOp) return this.state.formatDuplicateOperation(existingOp);

    if (request.tty) {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'PTY/ConPTY execution (tty=true) is not supported on this host build.');
    }
    const stdinKeepOpen = request.stdin?.keep_open
      ?? (request.lifetime === 'interactive' ? true : false);
    if (request.lifetime === 'oneshot' && stdinKeepOpen) {
      throw new UnionError('INVALID_ARGUMENT', 'stdin.keep_open must be false when lifetime is oneshot.');
    }

    const cwdInput = request.cwd ?? context.cwd;
    const resolvedCwd = directoryPath(path.isAbsolute(cwdInput) ? cwdInput : canonicalPath(cwdInput, context.cwd));
    this.state.checkScope(context, resolvedCwd);
    const logicalCwdTarget = path.resolve(context.cwd, cwdInput);
    const extraDocs = ['guide:native-exec'];
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, logicalCwdTarget, undefined, extraDocs), extraDocs);

    const resolvedExec = request.execution.kind === 'command'
      ? resolveShellExecution(resolvedCwd, request.execution.shell_id, request.execution.command)
      : resolveProgramExecution(request.execution.executable, request.execution.args, resolvedCwd);

    const prepared = this.state.docs.requiredRevision(context, extraDocs);
    const scopeRevision = context.scopeRevision;
    const deadlineAt = request.execution_deadline_ms !== undefined
      ? this.state.now() + request.execution_deadline_ms
      : undefined;

    const payloadHash = sha256(JSON.stringify({
      cwd: resolvedCwd,
      execution: request.execution,
      lifetime: request.lifetime,
      stdinKeepOpen,
    }));
    const { existing } = this.state.store.reserveOperation({
      owner: this.state.owner,
      operationId: request.operation_id,
      tool: 'run',
      payloadHash,
      backendInstance: this.state.backendInstance,
    });
    if (existing) return this.state.formatDuplicateOperation(existing);

    const jobId = this.state.id('job');
    const outputId = this.state.id('output');
    const processGeneration = this.state.id('gen');

    let live: LiveProcess;
    let slotAcquired = false;
    let spawned = false;
    try {
      await this.acquireRunSlot(deadlineAt);
      slotAcquired = true;
      if (this.state.beforeStart) await this.state.beforeStart();
      if (deadlineAt !== undefined && this.state.now() >= deadlineAt) {
        throw new UnionError('DEADLINE_EXCEEDED', 'The execution deadline expired before the operation started; nothing was dispatched.');
      }

      const current = this.state.getContext(context.id);
      const startedCwd = directoryPath(path.isAbsolute(cwdInput) ? cwdInput : canonicalPath(cwdInput, current.cwd));
      if (current.scopeRevision !== scopeRevision || startedCwd !== resolvedCwd) {
        throw new UnionError('SCOPE_CHANGED', 'The prepared run cwd or context scope changed before start.');
      }
      this.state.checkScope(current, startedCwd);
      this.state.docs.assertReady(current, this.state.docs.synchronize(current, logicalCwdTarget, undefined, extraDocs), extraDocs);
      if (this.state.docs.requiredRevision(current, extraDocs) !== prepared) {
        throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before the process started.');
      }

      const job = this.state.store.createJob({
        jobId,
        operationId: request.operation_id,
        owner: this.state.owner,
        contextId: current.id,
        backendInstance: this.state.backendInstance,
        processGeneration,
        lifetime: request.lifetime,
        stdinKeepOpen,
        tty: false,
        cwd: startedCwd,
        executable: resolvedExec.executable,
        outputId,
      });

      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'dispatched', job_id: job.job_id });
      this.state.stats.protectedSpawns++;
      const env = request.env_overrides
        ? { ...process.env, ...request.env_overrides }
        : { ...process.env };
      const child = spawn(resolvedExec.executable, resolvedExec.args, {
        cwd: startedCwd,
        env,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: !(request.execution.kind === 'program' && request.execution.show_window === true),
      });
      spawned = true;

      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => { resolveDone = resolve; });
      const entry: LiveProcess = {
        child,
        jobId: job.job_id,
        generation: processGeneration,
        done,
        timedOut: false,
        stdinClosed: !stdinKeepOpen,
      };
      this.liveProcesses.set(job.job_id, entry);

      if (child.stdin) {
        child.stdin.on('error', () => { /* Ignore EPIPE if child exits before consuming stdin. */ });
        if (request.stdin?.initial_text !== undefined && request.stdin.initial_text.length > 0) {
          child.stdin.write(request.stdin.initial_text, 'utf8');
        }
        if (!stdinKeepOpen) {
          child.stdin.end();
        }
      }

      let outputFailed = false;
      const appendOutput = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
        if (outputFailed) return;
        try { this.state.store.appendOutput(job.job_id, stream, chunk); }
        catch {
          outputFailed = true;
          if (child.pid) void terminateProcessTree(child.pid);
        }
      };
      child.stdout?.on('data', (chunk: Buffer) => appendOutput('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer) => appendOutput('stderr', chunk));

      if (deadlineAt !== undefined) {
        const remainingMs = Math.max(1, deadlineAt - this.state.now());
        entry.deadlineTimer = setTimeout(() => {
          entry.timedOut = true;
          if (child.pid) void terminateProcessTree(child.pid);
        }, remainingMs);
        entry.deadlineTimer.unref?.();
      }

      let settled = false;
      const settle = (
        jobPatch: Partial<Pick<JobRecord, 'status' | 'dispatch_state' | 'exit_code' | 'signal' | 'stdin_writable' | 'stop_observed'>>,
        opPatch: Partial<Pick<OperationRecord, 'dispatch_state' | 'job_id' | 'error'>>,
      ): void => {
        if (settled) return;
        settled = true;
        if (entry.deadlineTimer) clearTimeout(entry.deadlineTimer);
        this.liveProcesses.delete(job.job_id);
        try {
          try { this.state.store.updateJob(job.job_id, jobPatch); } finally {
            this.state.store.updateOperation(this.state.owner, request.operation_id, opPatch);
          }
        } catch {
          // The persisted dispatch remains recoverable even if settlement cannot be written.
        } finally {
          this.releaseRunSlot();
          resolveDone();
        }
      };

      child.on('error', (err) => {
        if (child.pid) return;
        settle(
          { status: 'failed', dispatch_state: 'failed', stdin_writable: false, stop_observed: true },
          { dispatch_state: 'failed', job_id: job.job_id, error: { code: 'SPAWN_ERROR', message: err.message } },
        );
      });

      child.on('close', (code, signal) => {
        const latest = this.state.store.getJob(this.state.owner, job.job_id);
        const finalStatus = outputFailed ? 'failed' : latest?.cancel_requested
          ? 'cancelled'
          : entry.timedOut
            ? 'timed_out'
            : code === 0
              ? 'completed'
              : 'failed';
        settle(
          {
            status: finalStatus,
            dispatch_state: 'completed',
            exit_code: code,
            signal: signal ?? null,
            stdin_writable: false,
            stop_observed: true,
          },
          outputFailed
            ? { dispatch_state: 'failed', job_id: job.job_id, error: { code: 'OUTPUT_WRITE_FAILED', message: 'The job output could not be retained.' } }
            : { dispatch_state: 'completed', job_id: job.job_id },
        );
      });

      live = entry;
      this.state.store.updateJob(job.job_id, {
        pid: child.pid ?? null, status: 'running', dispatch_state: 'dispatched', stdin_writable: stdinKeepOpen,
      });
    } catch (error) {
      if (slotAcquired && !spawned) {
        this.releaseRunSlot();
      }
      if (!spawned) {
        const err = error instanceof UnionError
          ? { code: error.code, message: error.message, details: error.details }
          : { code: 'INTERNAL_ERROR', message: 'Run operation failed before dispatch.' };
        this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'failed', error: err });
      }
      throw error;
    }

    await raceWithTimeout(live.done, request.yield_time_ms);
    const latest = this.state.store.getJob(this.state.owner, live.jobId)!;
    this.state.store.flushJob(latest.job_id);
    return {
      ...formatJobReceipt(this.state, latest),
      deduplicated: false,
      payload_compared: false,
    };
  }

}
