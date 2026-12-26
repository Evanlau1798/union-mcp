import { existsSync } from 'node:fs';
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

/** Human-facing preview only. Archived stdout/stderr/combined and their hashes never change. */
export function readableJobPreview(text:string, stdout:number, stderr:number, streams?:{out:string;err:string}):string {
  if (!stderr || !text.includes('#< CLIXML') || !text.includes('<Objs')) return text;
  if(stdout){
    // A byte count alone cannot tell us which stream produced an XML example.
    if(!streams?.out||!streams.err)return text;
    const {out,err}=streams;
    if(text===out+err&&text!==err+out&&out.endsWith('\n'))return out+readableJobPreview(err,0,stderr);
    if(text===err+out&&text!==out+err&&err.endsWith('\n'))return readableJobPreview(err,0,stderr)+out;
    return text;
  }
  // Only remove a complete, standalone CLIXML envelope containing exclusively progress records.
  // Keep mixed streams, incomplete/truncated XML, errors, warnings and unfamiliar documents intact.
  const lines=text.match(/[^\r\n]+(?:\r\n|\r|\n|$)|(?:\r\n|\r|\n)/g)??[];
  const progress=(line:string)=>{
    const xml=line.trim(), stack:string[]=[];
    let pos=0,records=0;
    // Accept only the small, balanced subset emitted by PowerShell progress records.
    for(const token of xml.matchAll(/<([^<>]+)>/g)){
      const between=xml.slice(pos,token.index);
      if(between.includes('<')||((stack.length<2||stack.at(-1)==='Obj')&&between.trim()))return false;
      pos=token.index+token[0].length;
      const tag=token[1];
      if(tag.startsWith('/')){
        if(stack.pop()!==tag.slice(1)||(!stack.length&&pos!==xml.length))return false;
      }else if(!stack.length){
        if(!/^Objs(?: Version="[0-9.]+")?(?: xmlns="http:\/\/schemas\.microsoft\.com\/powershell\/2004\/04")?$/.test(tag))return false;
        stack.push('Objs');
      }else if(stack.length===1){
        if(!/^Obj S="progress"(?: RefId="\d+")?$/.test(tag))return false;
        stack.push('Obj');records++;
      }else{
        const part=/^(TN|TNRef|T|MS|S|I64|PR|AV|AI|Nil|PI|PC|SR|SD)(?: (?:N|RefId)="[\w]+")? *(\/?)$/.exec(tag);
        if(!part||stack.length>10)return false;
        if(!part[2])stack.push(part[1]);
      }
    }
    return records>0&&pos===xml.length&&!stack.length;
  };
  const keep:string[]=[];
  for(let i=0;i<lines.length;i++){
    if(lines[i].trim()==='#< CLIXML' && i+1<lines.length && progress(lines[i+1]))i++;
    else keep.push(lines[i]);
  }
  return keep.join('');
}

export function formatJobReceipt(state: HostState, job: JobRecord): Record<string, unknown> {
  const preview = state.store.readPreview(job, 'combined', state.pageBytes);
  let display=preview.text;
  const {stdout,stderr}=job.stream_bytes;
  if(stderr&&!preview.truncated&&display.includes('#< CLIXML')&&/^(?:powershell|pwsh)(?:\.exe)?$/i.test(path.basename(job.executable))){
    if(!stdout)display=readableJobPreview(display,0,stderr);
    else {
      // Use spool sizes, since decoding Windows code pages may change the byte length.
      const out=state.store.readPreview(job,'stdout',state.pageBytes);
      const err=state.store.readPreview(job,'stderr',state.pageBytes);
      if(!out.truncated&&!err.truncated&&out.total_bytes===stdout&&err.total_bytes===stderr)
        display=readableJobPreview(display,stdout,stderr,{out:out.text,err:err.text});
    }
  }
  const error = state.store.getOperation(state.owner, job.operation_id)?.error;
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
    ...(error ? { error } : {}),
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
      preview: display,
      preview_filtered: display!==preview.text,
      preview_stream: job.stream_bytes.stdout ? (job.stream_bytes.stderr ? 'combined':'stdout') : job.stream_bytes.stderr ? 'stderr':'empty',
      ...(display!==preview.text?{raw_output:'Use job.read on stdout, stderr, or combined for unfiltered bytes.'}:{}),
      preview_complete: ['completed', 'failed', 'timed_out', 'cancelled'].includes(job.status)
        && job.dispatch_state === 'completed' && !preview.truncated
        && preview.total_bytes === job.stream_bytes.combined && existsSync(job.spool_files.combined),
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
  private readonly pending = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private activeRunSlots = 0;
  private readonly runQueueWaiters: Array<() => void> = [];

  get activeRunSlotCount(): number { return this.activeRunSlots; }
  get queuedJobCount(): number { return this.pending.size; }
  listQueuedJobIds(): string[] { return [...this.pending.keys()]; }

  private async acquireRunSlot(signal: AbortSignal): Promise<void> {
    while (this.activeRunSlots >= this.state.maxConcurrentRuns) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          const idx = this.runQueueWaiters.indexOf(wake);
          if (idx >= 0) this.runQueueWaiters.splice(idx, 1);
          signal.removeEventListener('abort', abort);
          reject(signal.reason);
        };
        this.runQueueWaiters.push(wake);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    signal.throwIfAborted();
    this.activeRunSlots++;
  }

  private releaseRunSlot(): void {
    this.activeRunSlots = Math.max(0, this.activeRunSlots - 1);
    const next = this.runQueueWaiters.shift();
    if (next) next();
  }

  waitQueued(jobId: string, waitMs: number): Promise<void> | undefined {
    const pending = this.pending.get(jobId);
    return pending && raceWithTimeout(pending.done, waitMs);
  }

  async cancelQueued(jobId: string): Promise<boolean> {
    const pending = this.pending.get(jobId);
    if (!pending || this.liveProcesses.has(jobId)) return false;
    pending.controller.abort(new UnionError('RUN_QUEUE_CANCELLED', 'The queued run was cancelled; nothing was dispatched.'));
    await pending.done;
    return true;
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
    if (this.pending.size >= this.state.maxConcurrentRuns + 32) {
      throw new UnionError('LIMIT_EXCEEDED', 'The bounded native run queue is full.');
    }
    const { existing, job: reservedJob } = this.state.store.reserveOperation({
      owner: this.state.owner,
      operationId: request.operation_id,
      tool: 'run',
      payloadHash,
      backendInstance: this.state.backendInstance,
    }, {
      jobId: this.state.id('job'), contextId: context.id, processGeneration: this.state.id('gen'),
      lifetime: request.lifetime, stdinKeepOpen, tty: false, cwd: resolvedCwd,
      executable: resolvedExec.executable, outputId: this.state.id('output'),
    });
    if (existing) return this.state.formatDuplicateOperation(existing);
    const job = reservedJob!;
    const controller = new AbortController();
    const signal = controller.signal;
    let queueTimer: ReturnType<typeof setTimeout> | undefined;
    if (deadlineAt !== undefined) {
      queueTimer = setTimeout(() => controller.abort(new UnionError('DEADLINE_EXCEEDED', 'The execution deadline expired before dispatch; nothing was dispatched.')), Math.max(1, deadlineAt - this.state.now()));
      queueTimer.unref?.();
    }
    const start = async () => {
      let live: LiveProcess;
      let slotAcquired = false;
      let spawned = false;
      try {
        await this.acquireRunSlot(signal);
        slotAcquired = true;
        if (this.state.beforeStart) {
          let abort!: () => void;
          try {
            await Promise.race([this.state.beforeStart(), new Promise<never>((_, reject) => {
              abort = () => reject(signal.reason);
              signal.addEventListener('abort', abort, { once: true });
              if (signal.aborted) abort();
            })]);
          } finally { signal.removeEventListener('abort', abort); }
        }
        signal.throwIfAborted();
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

        if (queueTimer) clearTimeout(queueTimer);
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
          generation: job.process_generation,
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
            job.stream_truncated = { combined: true, stdout: true, stderr: true };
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
          const cancelled = signal.aborted && err.code === 'RUN_QUEUE_CANCELLED';
          this.state.store.updateJob(job.job_id, {
            status: cancelled ? 'cancelled' : err.code === 'DEADLINE_EXCEEDED' ? 'timed_out' : 'failed',
            dispatch_state: cancelled ? 'completed' : 'failed', stop_observed: true,
            cancel_requested: cancelled, cancel_acknowledged: cancelled,
          });
          this.state.store.updateOperation(this.state.owner, request.operation_id, cancelled
            ? { dispatch_state: 'completed' } : { dispatch_state: 'failed', error: err });
          if (cancelled) return;
        }
        throw error;
      }

      await live.done;
    };
    let failure: unknown;
    const done = Promise.resolve().then(start).catch(error => { failure = error; }).finally(() => {
      if (queueTimer) clearTimeout(queueTimer);
      this.pending.delete(job.job_id);
    });
    this.pending.set(job.job_id, { controller, done });
    await raceWithTimeout(done, request.yield_time_ms);
    if (failure) throw failure;
    const latest = this.state.store.getJob(this.state.owner, job.job_id)!;
    this.state.store.flushJob(latest.job_id);
    return {
      ...formatJobReceipt(this.state, latest),
      deduplicated: false,
      payload_compared: false,
    };
  }

}
