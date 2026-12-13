import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { pageEnd } from './documents.js';
import { UnionError } from './errors.js';
import { createSpoolFiles, hashFileStreaming, readSpoolRange, removeSpoolFiles } from './spool.js';
import { StateFile } from './state-file.js';

export { readSpoolRange } from './spool.js';

export type DispatchState = 'reserved' | 'dispatched' | 'completed' | 'failed' | 'unknown';
export type JobLifetime = 'oneshot' | 'interactive' | 'service';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'orphaned' | 'unknown';
export type OutputStreamKind = 'combined' | 'stdout' | 'stderr';

export type OperationRecord = {
  operation_id: string;
  owner: string;
  tool: string;
  dispatch_state: DispatchState;
  payload_sha256: string;
  created_at: number;
  updated_at: number;
  expires_at: number;
  backend_instance: string;
  job_id: string | null;
  result?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
};

export type JobRecord = {
  job_id: string;
  operation_id: string;
  owner: string;
  context_id: string;
  backend_instance: string;
  process_generation: string;
  pid: number | null;
  lifetime: JobLifetime;
  stdin_keep_open: boolean;
  stdin_writable: boolean;
  tty: boolean;
  cancel_scope: 'owned_process_tree' | 'ego_wrapper_only';
  cwd: string;
  executable: string;
  status: JobStatus;
  dispatch_state: DispatchState;
  exit_code: number | null;
  signal: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  output_id: string;
  spool_files: Record<OutputStreamKind, string>;
  stream_bytes: Record<OutputStreamKind, number>;
  stream_truncated: Record<OutputStreamKind, boolean>;
  cancel_requested: boolean;
  cancel_acknowledged: boolean;
  stop_observed: boolean;
};

type QueuedJob = {
  jobId: string; contextId: string; processGeneration: string; lifetime: JobLifetime;
  stdinKeepOpen: boolean; tty: boolean; cwd: string; executable: string; outputId: string;
  cancelScope?: JobRecord['cancel_scope'];
};
type JobInput = QueuedJob & { owner: string; operationId: string; backendInstance: string };

type PersistedState = {
  version: 1;
  operations: Record<string, OperationRecord>;
  jobs: Record<string, JobRecord>;
};

export type SpoolPage = {
  output_id: string;
  stream: OutputStreamKind;
  text: string;
  byte_start: number;
  byte_end: number;
  total_bytes: number;
  sha256: string;
  media_type: 'text/plain; charset=utf-8';
  truncated: boolean;
  eof: boolean;
  next_cursor: string | null;
  created_at: number;
  expires_at: number;
};

type CachedHash = { size: number; sha256: string };

export class DurableStore {
  public readonly stateDirectory: string;
  public readonly spoolDirectory: string;
  private readonly stateFile: StateFile;
  private readonly maxSpoolBytes: number;
  private readonly retentionMs: number;
  private readonly now: () => number;
  private readonly operations = new Map<string, OperationRecord>();
  private readonly jobs = new Map<string, JobRecord>();
  private readonly hashCache = new Map<string, CachedHash>();

  constructor(options: {
    stateDirectory: string;
    backendInstance: string;
    maxSpoolBytes?: number;
    retentionMs?: number;
    now?: () => number;
  }) {
    this.stateDirectory = options.stateDirectory;
    this.spoolDirectory = path.join(this.stateDirectory, 'spool');
    this.stateFile = new StateFile(path.join(this.stateDirectory, 'state.json'));
    this.maxSpoolBytes = options.maxSpoolBytes ?? 16 * 1024 * 1024;
    this.retentionMs = options.retentionMs ?? 60 * 60 * 1000;
    this.now = options.now ?? Date.now;
    mkdirSync(this.spoolDirectory, { recursive: true });
    this.loadAndReconcile(options.backendInstance);
  }

  private opKey(owner: string, operationId: string): string {
    return `${owner}\0${operationId}`;
  }

  private streamCacheKey(jobId: string, stream: OutputStreamKind): string {
    return `${jobId}\0${stream}`;
  }

  private getFileSha256(jobId: string, stream: OutputStreamKind, file: string, size: number): string {
    const key = this.streamCacheKey(jobId, stream);
    const cached = this.hashCache.get(key);
    if (cached && cached.size === size) return cached.sha256;
    const digest = hashFileStreaming(file);
    this.hashCache.set(key, { size, sha256: digest });
    return digest;
  }

  private loadAndReconcile(currentBackendInstance: string): void {
    const bytes = this.stateFile.load();
    if (bytes === null) return;
    let parsed: PersistedState;
    try {
      parsed = JSON.parse(bytes) as PersistedState;
    } catch {
      throw new UnionError(
        'STATE_CORRUPTED',
        'Durable host state file is corrupted; refusing to overwrite or replay operations.',
        { state_file: this.stateFile.path },
      );
    }
    if (!parsed || parsed.version !== 1 || !parsed.operations || typeof parsed.operations !== 'object' || Array.isArray(parsed.operations)
      || !parsed.jobs || typeof parsed.jobs !== 'object' || Array.isArray(parsed.jobs)) {
      throw new UnionError(
        'STATE_CORRUPTED',
        'Durable host state file has an invalid schema; refusing to overwrite or replay operations.',
        { state_file: this.stateFile.path },
      );
    }
    let dirty = false;
    const timestamp = this.now();
    for (const [key, op] of Object.entries(parsed.operations)) {
      // Migrate receipts written by the initial Gate 3 implementation.
      if (op.tool === 'mcp.call') {
        for (const [record, fields] of [
          [op.result, ['content', 'structuredContent']],
          [op.error?.details, ['inputRequests', 'requestState']],
        ] as const) {
          for (const field of fields) if (record && Object.hasOwn(record, field)) {
            delete record[field];
            dirty = true;
          }
        }
      }
      if (
        op.backend_instance !== currentBackendInstance
        && (op.dispatch_state === 'reserved' || op.dispatch_state === 'dispatched')
      ) {
        op.dispatch_state = 'unknown';
        op.updated_at = timestamp;
        dirty = true;
      }
      this.operations.set(key, op);
    }
    for (const [jobId, job] of Object.entries(parsed.jobs)) {
      if (
        job.backend_instance !== currentBackendInstance
        && (job.status === 'running' || job.status === 'queued')
      ) {
        job.status = 'orphaned';
        job.stdin_writable = false;
        if (job.dispatch_state === 'reserved' || job.dispatch_state === 'dispatched') {
          job.dispatch_state = 'unknown';
        }
        job.updated_at = timestamp;
        dirty = true;
      }
      // Reconcile persisted stream_bytes with actual spool file sizes on disk after crash/restart.
      for (const stream of ['combined', 'stdout', 'stderr'] as const) {
        const file = job.spool_files?.[stream];
        if (file && existsSync(file)) {
          const actualSize = statSync(file).size;
          if (job.stream_bytes[stream] !== actualSize) {
            job.stream_bytes[stream] = actualSize;
            dirty = true;
          }
        }
      }
      this.jobs.set(jobId, job);
    }
    if (dirty) this.persist();
  }

  private persist(): void {
    const payload: PersistedState = {
      version: 1,
      operations: Object.fromEntries(this.operations.entries()),
      jobs: Object.fromEntries(this.jobs.entries()),
    };
    this.stateFile.write(JSON.stringify(payload, null, 2));
  }

  getOperation(owner: string, operationId: string): OperationRecord | undefined {
    return this.operations.get(this.opKey(owner, operationId));
  }

  listOperations(owner: string, tool: string): OperationRecord[] {
    return [...this.operations.values()].filter(record => record.owner === owner && record.tool === tool);
  }

  isOperationExpired(record: OperationRecord): boolean {
    const job = (record.tool === 'run' || record.tool === 'browser_use.run') && record.job_id ? this.jobs.get(record.job_id) : undefined;
    if (job) return this.isJobOutputExpired(job);
    return this.now() >= record.expires_at;
  }

  isJobOutputExpired(job: JobRecord): boolean {
    return job.status !== 'running' && job.status !== 'queued' && this.now() >= job.expires_at;
  }

  reserveOperation(params: {
    owner: string;
    operationId: string;
    tool: string;
    payloadHash: string;
    backendInstance: string;
    result?: Record<string, unknown>;
  }, queuedJob?: QueuedJob): { existing?: OperationRecord; record: OperationRecord; job?: JobRecord } {
    const key = this.opKey(params.owner, params.operationId);
    const existing = this.operations.get(key);
    if (existing) {
      return { existing, record: existing };
    }
    const timestamp = this.now();
    const record: OperationRecord = {
      operation_id: params.operationId,
      owner: params.owner,
      tool: params.tool,
      dispatch_state: 'reserved',
      payload_sha256: params.payloadHash,
      created_at: timestamp,
      updated_at: timestamp,
      expires_at: timestamp + this.retentionMs,
      backend_instance: params.backendInstance,
      job_id: queuedJob?.jobId ?? null,
      ...(params.result ? { result: params.result } : {}),
    };
    const job = queuedJob ? this.prepareJob({
      ...queuedJob, owner: params.owner, operationId: params.operationId, backendInstance: params.backendInstance,
    }) : undefined;
    this.operations.set(key, record);
    if (job) this.jobs.set(job.job_id, job);
    try { this.persist(); }
    catch (error) {
      this.operations.delete(key);
      if (job) {
        this.jobs.delete(job.job_id);
        removeSpoolFiles(Object.values(job.spool_files));
      }
      throw error;
    }
    return { record, job };
  }

  updateOperation(
    owner: string,
    operationId: string,
    patch: Partial<Pick<OperationRecord, 'dispatch_state' | 'job_id' | 'result' | 'error'>>,
  ): OperationRecord {
    const key = this.opKey(owner, operationId);
    const record = this.operations.get(key);
    if (!record) throw new UnionError('INTERNAL_ERROR', 'Operation record missing during update.');
    Object.assign(record, patch, { updated_at: this.now() });
    this.persist();
    return record;
  }

  createJob(params: JobInput): JobRecord {
    const job = this.prepareJob(params);
    this.jobs.set(job.job_id, job);
    try { this.persist(); }
    catch (error) {
      this.jobs.delete(job.job_id);
      removeSpoolFiles(Object.values(job.spool_files));
      throw error;
    }
    return job;
  }

  private prepareJob(params: JobInput): JobRecord {
    const timestamp = this.now();
    return {
      job_id: params.jobId,
      operation_id: params.operationId,
      owner: params.owner,
      context_id: params.contextId,
      backend_instance: params.backendInstance,
      process_generation: params.processGeneration,
      pid: null,
      lifetime: params.lifetime,
      stdin_keep_open: params.stdinKeepOpen,
      stdin_writable: false,
      tty: params.tty,
      cancel_scope: params.cancelScope ?? 'owned_process_tree',
      cwd: params.cwd,
      executable: params.executable,
      status: 'queued',
      dispatch_state: 'reserved',
      exit_code: null,
      signal: null,
      created_at: timestamp,
      updated_at: timestamp,
      expires_at: timestamp + this.retentionMs,
      output_id: params.outputId,
      spool_files: createSpoolFiles(this.spoolDirectory, params.outputId),
      stream_bytes: { combined: 0, stdout: 0, stderr: 0 },
      stream_truncated: { combined: false, stdout: false, stderr: false },
      cancel_requested: false,
      cancel_acknowledged: false,
      stop_observed: false,
    };
  }

  updateJob(
    jobId: string,
    patch: Partial<Pick<JobRecord,
      'pid' | 'status' | 'dispatch_state' | 'exit_code' | 'signal' | 'stdin_writable'
      | 'cancel_requested' | 'cancel_acknowledged' | 'stop_observed' | 'expires_at'
    >>,
    operationResult?: Record<string, unknown>,
  ): JobRecord {
    const job = this.jobs.get(jobId);
    if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job record does not exist.');
    const wasActive = job.status === 'running' || job.status === 'queued';
    Object.assign(job, patch, { updated_at: this.now() });
    if (wasActive && job.status !== 'running' && job.status !== 'queued') {
      job.expires_at = job.updated_at + this.retentionMs;
    }
    if (operationResult) this.updateOperation(job.owner, job.operation_id, { dispatch_state: job.dispatch_state, result: operationResult });
    else this.persist();
    return job;
  }
  getJob(owner: string, jobId: string): JobRecord | undefined {
    const job = this.jobs.get(jobId);
    if (!job || job.owner !== owner) return undefined;
    return job;
  }

  listContextJobs(owner: string, contextId: string): JobRecord[] {
    return [...this.jobs.values()].filter(job => job.owner === owner && job.context_id === contextId);
  }

  listActiveJobs(owner: string): JobRecord[] {
    return [...this.jobs.values()].filter(
      job => job.owner === owner && (job.status === 'running' || job.status === 'queued'),
    );
  }

  appendOutput(jobId: string, stream: 'stdout' | 'stderr', chunk: Buffer): void {
    const job = this.jobs.get(jobId);
    if (!job || chunk.length === 0) return;
    for (const target of [stream, 'combined'] as const) {
      const remaining = this.maxSpoolBytes - job.stream_bytes[target];
      if (remaining <= 0) {
        job.stream_truncated[target] = true;
        continue;
      }
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      if (slice.length < chunk.length) job.stream_truncated[target] = true;
      appendFileSync(job.spool_files[target], slice);
      job.stream_bytes[target] += slice.length;
      this.hashCache.delete(this.streamCacheKey(jobId, target));
    }
    job.updated_at = this.now();
  }

  flushJob(jobId: string): void {
    if (this.jobs.has(jobId)) this.persist();
  }

  readOutputPage(
    owner: string,
    jobId: string,
    stream: OutputStreamKind,
    byteStart: number,
    pageBytes: number,
    encodeCursor: (jobId: string, stream: OutputStreamKind, nextByte: number, expiresAt: number) => string,
  ): SpoolPage {
    const job = this.getJob(owner, jobId);
    if (!job) throw new UnionError('JOB_NOT_FOUND', 'The requested job does not exist for this owner.');
    if (this.isJobOutputExpired(job)) {
      throw new UnionError('OUTPUT_EXPIRED', 'The retained output for this job has expired.', {
        job_id: job.job_id,
        output_id: job.output_id,
        expires_at: job.expires_at,
      });
    }
    const file = job.spool_files[stream];
    if (!existsSync(file)) {
      throw new UnionError('OUTPUT_EXPIRED', 'The retained spool file is no longer available.', {
        job_id: job.job_id,
        output_id: job.output_id,
      });
    }
    const totalBytes = statSync(file).size;
    if (byteStart < 0 || byteStart > totalBytes) {
      throw new UnionError('INVALID_CURSOR', 'The output cursor offset is out of range.');
    }
    const digest = this.getFileSha256(job.job_id, stream, file, totalBytes);
    const windowLength = Math.min(pageBytes + 4, totalBytes - byteStart);
    const slice = readSpoolRange(file, byteStart, windowLength);
    const localEnd = pageEnd(slice, 0, slice.length, pageBytes);
    const byteEnd = byteStart + localEnd;
    const eof = byteEnd === totalBytes;
    const nextCursor = eof ? null : encodeCursor(job.job_id, stream, byteEnd, job.expires_at);
    return {
      output_id: job.output_id,
      stream,
      text: slice.toString('utf8', 0, localEnd),
      byte_start: byteStart,
      byte_end: byteEnd,
      total_bytes: totalBytes,
      sha256: digest,
      media_type: 'text/plain; charset=utf-8',
      truncated: job.stream_truncated[stream],
      eof,
      next_cursor: nextCursor,
      created_at: job.created_at,
      expires_at: job.expires_at,
    };
  }

  readPreview(job: JobRecord, stream: OutputStreamKind, previewBytes: number): {
    text: string;
    total_bytes: number;
    truncated: boolean;
    sha256: string;
  } {
    const file = job.spool_files[stream];
    if (!existsSync(file)) {
      return {
        text: '',
        total_bytes: 0,
        truncated: job.stream_truncated[stream],
        sha256: createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
      };
    }
    const totalBytes = statSync(file).size;
    const digest = this.getFileSha256(job.job_id, stream, file, totalBytes);
    const windowLength = Math.min(previewBytes + 4, totalBytes);
    const slice = readSpoolRange(file, 0, windowLength);
    const localEnd = pageEnd(slice, 0, slice.length, previewBytes);
    return {
      text: slice.toString('utf8', 0, localEnd),
      total_bytes: totalBytes,
      truncated: localEnd < totalBytes || job.stream_truncated[stream],
      sha256: digest,
    };
  }

  cleanupExpiredSpools(): void {
    for (const job of this.jobs.values()) {
      if (this.isJobOutputExpired(job)) {
        for (const stream of ['combined', 'stdout', 'stderr'] as const) {
          const file = job.spool_files[stream];
          if (existsSync(file)) {
            try { unlinkSync(file); } catch { /* Best-effort cleanup of expired spool files. */ }
          }
          this.hashCache.delete(this.streamCacheKey(job.job_id, stream));
        }
      }
    }
  }
}
