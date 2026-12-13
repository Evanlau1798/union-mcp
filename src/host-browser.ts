import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as z from 'zod/v4';
import { browserGuides as guides, imageHandling, type BrowserRequest, type BrowserRunRequest } from './browser-contracts.js';
import { sha256 } from './documents.js';
import { acquireEgoGuide, type EgoBrowserOptions, egoIdentity, egoRoundSource } from './ego-provider.js';
import { UnionError } from './errors.js';
import { formatJobReceipt, type HostRun, type LiveProcess, raceWithTimeout } from './host-run.js';
import { type ContextState, type HostState } from './host-state.js';
import { directoryPath, readBinarySnapshot, readUtf8 } from './native.js';
import { type JobRecord, type OperationRecord } from './store.js';

const tool = 'browser_use.run';
const maxImagesBytes = 12 * 1024 * 1024;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const roundResult = z.object({
  phase: z.enum(['target', 'acquiring', 'bound', 'source', 'completed']), space_id: z.number().int().positive().nullable(),
  space_name: z.string().min(1).max(128).optional(),
  created_by_context: z.boolean(), native_control_owner: z.string().nullish(),
  images: z.array(z.string().regex(/^image-[0-3]\.png$/)).max(4),
  error_code: z.string().regex(/^[A-Za-z0-9_.:-]{1,96}$/).optional().catch(undefined),
  error_name: z.string().regex(/^[A-Za-z0-9_ ]{1,96}$/).optional().catch(undefined),
});
type ImageBlock = { type: 'image'; mimeType: 'image/png'; data: string };
type Acquired = { instanceId: string; docId: string };
type QueuedRound = { contextId: string; done: Promise<void>; cancel(reason: UnionError): void };

function removeRound(directory: string): void {
  try {
    if (directoryPath(directory) === directory) rmSync(directory, { recursive: true, force: true });
  } catch { /* A replaced or locked directory is left for diagnosis. */ }
}

export class HostBrowser {
  private readonly acquired = new Map<string, Acquired>();
  private readonly pending = new Map<string, QueuedRound>();
  private readonly images = new Map<string, { size: number; blocks: ImageBlock[] }>();
  private imageBytes = 0;
  private queue: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(private readonly state: HostState, private readonly runs: HostRun, private readonly options: EgoBrowserOptions | undefined, private readonly maxOutputBytes: number) {}

  private ready(context: ContextState, extraDocs = guides) {
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, undefined, undefined, extraDocs), extraDocs);
  }

  private recheck(contextId: string, scope: number, extraDocs: string[]): ContextState {
    const context = this.state.getContext(contextId);
    if (context.scopeRevision !== scope) throw new UnionError('SCOPE_CHANGED', 'The context scope changed before starting Ego.');
    this.ready(context, extraDocs);
    return context;
  }

  async call(request: BrowserRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    this.ready(context);
    const scope = context.scopeRevision;
    if (request.action === 'guide') {
      if (this.state.beforeStart) await this.state.beforeStart();
      this.recheck(context.id, scope, guides);
      const provider = egoIdentity(this.options);
      const guide = await acquireEgoGuide(provider, this.state.maxBytes);
      const current = this.recheck(context.id, scope, guides);
      if (egoIdentity(this.options).instanceId !== provider.instanceId) throw new UnionError('EGO_PROVIDER_CHANGED', 'Ego changed while acquiring its guide.');
      const docId = 'guide:ego-installed:' + guide.revision;
      const old = this.acquired.get(current.id);
      if (old && old.docId !== docId) current.dynamicDocs.delete(old.docId);
      current.dynamicDocs.set(docId, {
        id: docId, path: provider.executable, requires: guides, kind: 'provider_guide', staticBody: guide.body,
      });
      this.state.docs.synchronize(current);
      this.acquired.set(current.id, { instanceId: provider.instanceId, docId });
      return {
        context_id: current.id, doc_id: docId, provider_instance_id: provider.instanceId,
        next_operation_id: this.state.id('ego'), guide_version: guide.version, revision: guide.revision, bytes: guide.body.length,
        ...(request.inline && this.state.docs.inlineDocuments(current, [docId])),
      };
    }
    return this.run(context, request, scope, signal);
  }

  private binding(context: ContextState, request: BrowserRunRequest): { created: boolean; name?: string } {
    const target = request.target;
    if (target.kind === 'new') return { created: true, name: target.name };
    const { store, owner } = this.state;
    const latest = store.listOperations(owner, tool).reverse().find(({ result }) =>
      result?.provider_instance_id === request.provider_instance_id && result.space_id === target.space_id &&
      ['acquiring', 'bound', 'source', 'completed'].includes(String(result.phase)));
    const body = latest?.result;
    const released = body?.phase === 'completed' && (body.native_control_owner === null || body.native_control_owner === 'user');
    const held = released ? undefined : body;
    const name = typeof held?.space_name === 'string' ? held.space_name : undefined;
    if (held?.context_id === context.id) return { created: held.created_by_context === true, name };
    if (!held && target.access === 'claim' && !target.origin_operation_id) return { created: false };

    const origin = target.origin_operation_id ? store.getOperation(owner, target.origin_operation_id) : undefined;
    const meta = origin?.result;
    if (origin?.tool === tool && meta?.provider_instance_id === request.provider_instance_id &&
      !store.isOperationExpired(origin) && typeof meta.context_id === 'string' &&
      this.state.contexts.get(meta.context_id)?.state !== 'active' &&
      (!held || held.context_id === meta.context_id) && !released) {
      const originName = typeof meta.space_name === 'string' ? meta.space_name : undefined;
      if (originName && (meta.space_id === target.space_id || (meta.space_id === null && origin.dispatch_state === 'unknown'))) {
        return { created: meta.created_by_context === true, name: originName };
      }
    }
    throw new UnionError('EGO_SPACE_CONTEXT_MISMATCH', 'The exact TaskSpace requires its owning context or its durable origin receipt.');
  }

  private async run(context: ContextState, request: BrowserRunRequest, scope: number, signal?: AbortSignal) {
    const { owner, store, backendInstance } = this.state;
    const operationId = request.operation_id;
    const identity = [request.provider_instance_id, request.target];
    const payloadHash = sha256(JSON.stringify(identity));
    const previous = store.getOperation(owner, operationId);
    if (previous) {
      if (previous.tool !== tool || previous.payload_sha256 !== payloadHash || previous.result?.context_id !== context.id) {
        throw new UnionError('OPERATION_CONFLICT', 'The operation ID is already bound to a different Ego target or task.');
      }
      if (store.isOperationExpired(previous)) throw new UnionError('OUTPUT_EXPIRED', 'The original Ego receipt has expired.');
      return { ...this.receipt(previous), deduplicated: true, payload_compared: false };
    }
    const acquired = this.acquired.get(context.id);
    if (!acquired) throw new UnionError('EGO_GUIDE_REQUIRED', 'Acquire the installed Ego guide before starting a browser round.');
    const provider = egoIdentity(this.options);
    if (acquired.instanceId !== request.provider_instance_id || provider.instanceId !== acquired.instanceId) {
      throw new UnionError('EGO_PROVIDER_CHANGED', 'The installed Ego instance changed. Acquire and read its guide again.');
    }
    const requirements = [...guides, acquired.docId];
    this.ready(context, requirements);
    this.binding(context, request);
    const guideRevision = this.state.docs.requiredRevision(context, requirements);
    if (this.queued >= 32) throw new UnionError('LIMIT_EXCEEDED', 'The bounded Ego native queue is full.');
    const target = request.target;
    const metadata = {
      context_id: context.id, operation_id: operationId, provider_instance_id: acquired.instanceId, target,
      cancel_scope: 'ego_wrapper_only', space_id: target.kind === 'existing' ? target.space_id : null,
      ...(target.kind === 'new' ? { space_name: target.name, created_by_context: true } : {}),
      round_state: 'queued', automatic_retry_safe: false,
    };
    const { record, job } = store.reserveOperation({ owner, operationId, tool, payloadHash, backendInstance, result: metadata }, {
      jobId: this.state.id('ego_job'), contextId: context.id,
      processGeneration: this.state.id('gen'), lifetime: 'oneshot', stdinKeepOpen: false, tty: false,
      cwd: context.cwd, executable: provider.executable, outputId: this.state.id('output'), cancelScope: 'ego_wrapper_only',
    });
    if (!job) return { ...this.receipt(record), deduplicated: true, payload_compared: false };
    const deadline = performance.now() + request.timeout_ms;
    const prior = this.queue;
    const waitForPrior = this.queued > 0;
    let unlock!: () => void;
    const gate = new Promise<void>(resolve => { unlock = resolve; });
    this.queue = prior.then(() => gate);
    this.queued++;
    const release = () => { this.queued--; unlock(); };
    let cancel!: QueuedRound['cancel'];
    let notifyDone!: () => void;
    const done = new Promise<void>(resolve => { notifyDone = resolve; });
    const aborted = new Promise<never>((_resolve, reject) => { cancel = reject; });
    void aborted.catch(() => {});
    this.pending.set(job.job_id, { contextId: context.id, done, cancel });
    const cancelled = () => new UnionError('EGO_QUEUE_CANCELLED', 'The queued Ego round was cancelled before dispatch.');
    const timedOut = () => new UnionError('EGO_QUEUE_TIMEOUT', 'The Ego round expired before dispatch.');
    const onAbort = () => cancel(cancelled());
    const timer = setTimeout(() => cancel(timedOut()), Math.max(1, deadline - performance.now()));
    signal?.addEventListener('abort', onAbort, { once: true });
    const retireQueue = () => {
      this.pending.delete(job.job_id);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const worker = async () => {
      let running = false;
      try {
        if (waitForPrior) await Promise.race([prior, aborted]);
        if (this.state.beforeStart) await Promise.race([this.state.beforeStart(), aborted]);
        const current = this.recheck(context.id, scope, requirements);
        if (this.acquired.get(current.id) !== acquired || this.state.docs.requiredRevision(current, requirements) !== guideRevision) {
          throw new UnionError('DOCUMENT_STALE', 'The acquired Ego guide changed before start.');
        }
        if (egoIdentity(this.options).instanceId !== request.provider_instance_id) throw new UnionError('EGO_PROVIDER_CHANGED', 'The configured Ego executable changed before start.');
        if (signal?.aborted) throw cancelled();
        if (performance.now() >= deadline) throw timedOut();
        const binding = this.binding(current, request);
        retireQueue();
        const completion = this.launch(current, request, job, record, binding, deadline, release);
        running = true;
        await completion;
      } catch (error) {
        const refusal = error instanceof UnionError ? error : new UnionError('EGO_NOT_SENT', 'The Ego round did not start.');
        const didCancel = refusal.code === 'EGO_QUEUE_CANCELLED';
        store.updateJob(job.job_id, {
          status: didCancel ? 'cancelled' : refusal.code === 'EGO_QUEUE_TIMEOUT' ? 'timed_out' : 'failed',
          dispatch_state: 'failed', cancel_requested: didCancel, cancel_acknowledged: didCancel,
        }, { ...metadata, round_state: 'not-sent', error_code: refusal.code });
      } finally {
        if (!running) { retireQueue(); release(); }
        notifyDone();
      }
    };
    void worker().catch(() => { /* Recovery retains any reservation whose settlement could not be written. */ });
    await raceWithTimeout(done, request.yield_time_ms);
    return { ...this.receipt(record), deduplicated: false, payload_compared: false };
  }

  private launch(
    context: ContextState, request: BrowserRunRequest, job: JobRecord, record: OperationRecord,
    binding: { created: boolean; name?: string }, deadline: number, release: () => void,
  ): Promise<void> {
    const { store, owner } = this.state;
    const operationId = record.operation_id;
    const executable = job.executable;
    const directory = mkdtempSync(path.join(directoryPath(tmpdir()), 'union-ego-round-'));
    const fileScope = {
      cwd: context.cwd,
      roots: [context.cwd, ...context.targets.filter(target => !target.file).map(target => target.canonical)],
      files: context.targets.filter(target => target.file).map(target => target.canonical),
    };
    let child;
    let source;
    let outputFile: number | undefined;
    try {
      outputFile = openSync(path.join(directory, 'stdout.log'), 'wx+');
      source = egoRoundSource(request, directory, binding.created, fileScope, binding.name, this.maxOutputBytes);
      store.updateOperation(owner, operationId, { dispatch_state: 'dispatched', result: { ...record.result, round_state: 'running' } });
      child = spawn(executable, ['nodejs'], { cwd: path.dirname(executable), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      if (outputFile !== undefined) closeSync(outputFile);
      removeRound(directory);
      throw error;
    }
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const live: LiveProcess = {
      child, jobId: job.job_id, generation: job.process_generation, done, timedOut: false, stdinClosed: true,
    };
    this.runs.liveProcesses.set(job.job_id, live);
    let failedOutput = false;
    const append = (stream: 'stdout' | 'stderr', value: Buffer) => {
      if (failedOutput) return;
      try { store.appendOutput(job.job_id, stream, value); }
      catch { failedOutput = true; child.kill(); }
    };
    const buffer = Buffer.alloc(65536);
    let offset = 0;
    const drainOutput = () => {
      try {
        while (!failedOutput) {
          const count = readSync(outputFile!, buffer, 0, buffer.length, offset);
          if (!count) break;
          offset += count;
          append('stdout', buffer.subarray(0, count));
        }
      } catch { failedOutput = true; child.kill(); }
    };
    const outputTimer = setInterval(drainOutput, 100);
    outputTimer.unref();
    child.stdout.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.stdin.on('error', () => {});
    child.on('error', () => { /* close settles the process and drains the output streams. */ });
    child.once('close', (code, signal) => {
      clearInterval(outputTimer);
      drainOutput();
      closeSync(outputFile!);
      this.runs.liveProcesses.delete(job.job_id);
      clearTimeout(live.deadlineTimer);
      try {
        const value = this.readRound(directory);
        const round = !child.pid || value?.result.phase === 'target' ? 'not-sent'
          : code === 0 && value?.result.phase === 'completed' && !job.cancel_requested && !live.timedOut && !failedOutput ? 'completed' : 'unknown';
        const blocks = value && round === 'completed' ? value.images : [];
        const imageMetadata = blocks.map(block => {
          const bytes = Buffer.from(block.data, 'base64');
          return { mime_type: block.mimeType, bytes: bytes.length, sha256: sha256(bytes) };
        });
        if (blocks.length) this.retainImages(job.job_id, blocks);
        const dispatch_state = round === 'completed' ? 'completed' : round === 'not-sent' ? 'failed' : 'unknown';
        store.updateJob(job.job_id, {
          status: job.cancel_requested ? 'cancelled' : live.timedOut ? 'timed_out' : round === 'completed' ? 'completed' : round === 'not-sent' ? 'failed' : 'unknown',
          dispatch_state, stop_observed: job.cancel_requested && child.pid !== undefined, exit_code: code, signal,
        }, {
          ...record.result, round_state: round, ...value?.result, images: imageMetadata,
          ...(round === 'completed' ? { next_operation_id: this.state.id('ego') } : {}),
          ...(value?.missing ? { attachments_missing: value.missing } : {}),
          ...(!child.pid ? { error_code: 'EGO_WRAPPER_NOT_STARTED' } : {}),
        });
      } catch (error) {
        // Retry only the snapshot, never the native round. Keep both halves together in memory.
        if (['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          try { store.flushJob(job.job_id); } catch { /* A status lookup can flush the same receipt later. */ }
        }
      } finally {
        removeRound(directory);
        release();
        finish();
      }
    });
    live.deadlineTimer = setTimeout(() => { live.timedOut = true; child.kill(); }, Math.max(1, deadline - performance.now()));
    live.deadlineTimer.unref?.();
    try { store.updateJob(job.job_id, { pid: child.pid ?? null, status: 'running', dispatch_state: 'dispatched' }); }
    catch { live.timedOut = true; child.kill(); }
    child.stdin.end(source, 'utf8');
    return done;
  }

  private readRound(directory: string) {
    const receipt = path.join(directory, 'receipt.json');
    try {
      const parsed = roundResult.parse(JSON.parse(readUtf8(receipt, 8192, receipt).toString('utf8')));
      const images: ImageBlock[] = [];
      for (const name of parsed.images) {
        const file = path.join(directory, name);
        try {
          const raw = readBinarySnapshot(file, 4 * 1024 * 1024, file);
          if (raw.subarray(0, png.length).equals(png)) images.push({ type: 'image', mimeType: 'image/png', data: raw.toString('base64') });
        } catch { /* The round outcome and text remain available when an attachment cannot be opened. */ }
      }
      const { images: files, ...result } = parsed;
      return { result, images, missing: files.length - images.length };
    } catch {
      return null;
    }
  }

  private retainImages(jobId: string, blocks: ImageBlock[]): void {
    const size = blocks.reduce((total, block) => total + block.data.length, 0);
    if (size > maxImagesBytes) return;
    while (this.imageBytes + size > maxImagesBytes) {
      const [key, value] = this.images.entries().next().value!;
      this.images.delete(key);
      this.imageBytes -= value.size;
    }
    this.images.set(jobId, { size, blocks });
    this.imageBytes += size;
  }

  image(jobId: string, index: number): Record<string, unknown> {
    const { store, owner } = this.state;
    const job = store.getJob(owner, jobId);
    if (!job) throw new UnionError('JOB_NOT_FOUND', 'No matching job exists for this owner.');
    if (store.isJobOutputExpired(job)) throw new UnionError('OUTPUT_EXPIRED', 'This screenshot has expired.');
    const block = this.images.get(jobId)?.blocks[index];
    if (!block) throw new UnionError('IMAGE_UNAVAILABLE', 'No retained PNG at this index. Check the original job status without repeating the operation.');
    return { content: [block] };
  }

  receipt(record: OperationRecord): Record<string, unknown> {
    const job = record.job_id ? this.state.store.getJob(this.state.owner, record.job_id) : undefined;
    const blocks = job ? this.images.get(job.job_id)?.blocks ?? [] : [];
    const metadata = record.result ?? {};
    const count = Array.isArray(metadata.images) ? metadata.images.length : 0;
    return {
      ...(job ? formatJobReceipt(this.state, job) : {}), ...metadata, dispatch_state: record.dispatch_state,
      ...(record.dispatch_state === 'unknown' ? { round_state: 'unknown' } : {}),
      ...(count ? { attachments_available: blocks.length === count } : {}),
      ...(blocks.length ? { content: blocks, image_hint: imageHandling } : {}),
    };
  }

  waitQueued(jobId: string, waitMs: number): Promise<void> | undefined {
    const queued = this.pending.get(jobId);
    return queued && raceWithTimeout(queued.done, waitMs);
  }

  async cancelQueued(jobId: string): Promise<Record<string, unknown> | undefined> {
    const queued = this.pending.get(jobId);
    if (!queued) return undefined;
    queued.cancel(new UnionError('EGO_QUEUE_CANCELLED', 'The queued Ego round was cancelled before dispatch.'));
    await queued.done;
    const job = this.state.store.getJob(this.state.owner, jobId)!;
    return { ...formatJobReceipt(this.state, job), acknowledged: job.cancel_acknowledged, stop_observed: false,
      round_state: 'not-sent', automatic_retry_safe: false };
  }

  async cancelContextQueue(contextId: string): Promise<Record<string, unknown>[]> {
    const results = await Promise.all([...this.pending].filter(([, item]) => item.contextId === contextId).map(([id]) => this.cancelQueued(id)));
    return results.filter((result): result is Record<string, unknown> => Boolean(result));
  }

  async cancelAllQueued(): Promise<number> {
    const ids = [...this.pending.keys()];
    await Promise.all(ids.map(id => this.cancelQueued(id)));
    return ids.length;
  }
}
