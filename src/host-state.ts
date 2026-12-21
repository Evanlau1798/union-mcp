import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AntigravityReader } from './antigravity-reader.js';
import { startupGuides, type ToolName, type ContextRequest } from './contracts.js';
import { type DesktopProviderOptions } from './desktop-provider.js';
import { type CodexDaemonOptions } from './codex-daemon.js';
import { type CodexDesktopOptions } from './codex-desktop.js';
import { type EgoBrowserOptions } from './ego-provider.js';
import { sha256, type LoadedDocument } from './documents.js';
import { UnionError } from './errors.js';
import { HostDocuments } from './host-documents.js';
import { formatJobReceipt } from './host-run.js';
import { canonicalPath, directoryPath, isWithin } from './native.js';
import { type SkillCatalog, type SkillSourceConfig } from './skills.js';
import { DurableStore, type OperationRecord } from './store.js';
import { type UpdateSource } from './updates.js';
import type { WorkBinding } from './work-mcp.js';

export type DocumentState = LoadedDocument & { snapshotId: string; delivered: number; complete: boolean };
export type DynamicDocEntry = {
  id: string;
  path: string;
  requires: string[];
  kind: 'skill' | 'skillref' | 'mcp_instructions' | 'provider_guide';
  skillScope?: SkillSourceConfig['scope'];
  staticBody?: Buffer;
};
export type Target = { logical: string; canonical: string; file: boolean; logicalParent: string };
export type ContextState = {
  work?: WorkBinding;
  id: string; owner: string; task: string; cwd: string; logicalCwd: string; targets: Target[];
  ruleTargets: Set<string>; documents: Map<string, DocumentState>; dynamicDocs: Map<string, DynamicDocEntry>;
  skillCatalog?: SkillCatalog; manifestRevision: string;
  state: 'active' | 'closed' | 'expired'; expiresAt: number; scopeRevision: number;
};
export type FileSnapshot = {
  id: string; contextId: string; owner: string; path: string; body: Buffer; sha256: string;
  requestedPath: string; logicalPath: string; logicalParent: string;
  start: number; end: number; expiresAt: number;
};
export type Cursor = {
  token: string; key: string; contextId: string; owner: string; kind: 'document' | 'file';
  snapshotId: string; source: string; position: number; end: number; expiresAt: number;
};

export type UnionHostOptions = {
  updateChecker?: UpdateSource;
  antigravityEnabled?: boolean;
  antigravityRoot?: string;
  codexDesktop?: CodexDesktopOptions;
  codexDaemon?: CodexDaemonOptions;
  egoBrowser?: EgoBrowserOptions;
  desktopProvider?: DesktopProviderOptions;
  cuaDesktopProvider?: DesktopProviderOptions;
  harnessDirectory: string;
  stateDirectory?: string;
  skillSources?: SkillSourceConfig[];
  owner?: string;
  pageBytes?: number;
  ttlMs?: number;
  maxBytes?: number;
  maxContexts?: number;
  maxSpoolBytes?: number;
  retentionMs?: number;
  maxConcurrentRuns?: number;
  now?: () => number;
  beforeStart?: () => Promise<void>;
};

export class HostState {
  readonly docs = new HostDocuments(this);
  public readonly backendInstance: string;
  public readonly stats = {
    protectedFileReads: 0,
    protectedSearches: 0,
    protectedWrites: 0,
    protectedEdits: 0,
    protectedSpawns: 0,
    protectedInputs: 0,
    protectedMcpCalls: 0,
  };
  readonly harnessDirectory: string;
  readonly antigravity?: AntigravityReader;
  readonly skillSources: SkillSourceConfig[];
  readonly owner: string;
  readonly pageBytes: number;
  readonly documentPageBytes: number;
  readonly ttlMs: number;
  readonly maxBytes: number;
  readonly maxContexts: number;
  readonly maxCursors: number;
  readonly maxConcurrentRuns: number;
  readonly now: () => number;
  readonly beforeStart?: () => Promise<void>;
  readonly store: DurableStore;
  readonly contexts = new Map<string, ContextState>();
  readonly snapshots = new Map<string, FileSnapshot>();
  readonly cursors = new Map<string, Cursor>();
  readonly cursorKeys = new Map<string, string>();

  constructor(options: UnionHostOptions) {
    if (options.antigravityEnabled !== false) this.antigravity = new AntigravityReader(options.antigravityRoot);
    this.harnessDirectory = directoryPath(options.harnessDirectory);
    this.skillSources = options.skillSources ?? [];
    this.owner = options.owner ?? 'local-stdio';
    this.pageBytes = options.pageBytes ?? 4096;
    this.documentPageBytes = options.pageBytes ?? 40 * 1024;
    this.ttlMs = options.ttlMs ?? 15 * 60 * 1000;
    this.maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
    this.maxContexts = options.maxContexts ?? 64;
    this.maxConcurrentRuns = options.maxConcurrentRuns ?? 4;
    this.now = options.now ?? Date.now;
    this.beforeStart = options.beforeStart;
    for (const [name, value] of Object.entries({
      pageBytes: this.pageBytes,
      ttlMs: this.ttlMs,
      maxBytes: this.maxBytes,
      maxContexts: this.maxContexts,
      maxConcurrentRuns: this.maxConcurrentRuns,
    })) {
      if (!Number.isSafeInteger(value) || value < 1) throw new UnionError('INVALID_ARGUMENT', `${name} must be a positive safe integer.`);
    }
    if (!this.owner) throw new UnionError('INVALID_ARGUMENT', 'A trusted local owner is required.');
    this.maxCursors = Math.max(32, Math.min(65536, Math.ceil(this.maxBytes / this.pageBytes) * 2));
    this.backendInstance = this.id('backend');
    const stateDirectory = options.stateDirectory
      ?? path.join(tmpdir(), 'union-mcp-state', sha256(`${this.harnessDirectory}|${this.owner}`).slice(0, 16));
    this.store = new DurableStore({
      stateDirectory,
      backendInstance: this.backendInstance,
      maxSpoolBytes: options.maxSpoolBytes ?? 16 * 1024 * 1024,
      retentionMs: options.retentionMs ?? 60 * 60 * 1000,
      now: this.now,
    });
  }

  id(prefix: string): string { return `${prefix}_${randomBytes(24).toString('hex')}`; }

  sweep(): void {
    const now = this.now();
    for (const context of this.contexts.values()) {
      if (context.state !== 'expired' && now >= context.expiresAt) {
        this.release(context);
        context.state = 'expired';
      }
    }
    for (const [id, snapshot] of this.snapshots) if (now >= snapshot.expiresAt) this.snapshots.delete(id);
    this.store.cleanupExpiredSpools();
  }

  getContext(id: string, allowClosed = false): ContextState {
    this.sweep();
    const context = this.contexts.get(id);
    if (!context || context.owner !== this.owner) throw new UnionError('CONTEXT_REQUIRED', 'Open a context owned by this local host.');
    if (context.state === 'expired') throw new UnionError('CONTEXT_EXPIRED', 'This context expired; open a new context.');
    if (context.state === 'closed' && !allowClosed) throw new UnionError('CONTEXT_CLOSED', 'This context is closed.');
    if (context.state === 'active') context.expiresAt = this.now() + this.ttlMs;
    return context;
  }

  release(context: ContextState): void {
    if (context.work) context.work.token = '';
    context.documents.clear();
    context.dynamicDocs.clear();
    context.ruleTargets.clear();
    this.clearFileSnapshots(context.id);
    for (const [token, cursor] of this.cursors) {
      if (cursor.contextId === context.id) {
        this.cursors.delete(token);
        if (this.cursorKeys.get(cursor.key) === token) this.cursorKeys.delete(cursor.key);
      }
    }
  }

  clearFileSnapshots(contextId: string): void {
    for (const [id, snapshot] of this.snapshots) if (snapshot.contextId === contextId) this.snapshots.delete(id);
  }

  retainedBytes(excludingDocumentsFor?: string): number {
    let bytes = 0;
    for (const context of this.contexts.values()) {
      if (context.id !== excludingDocumentsFor) for (const document of context.documents.values()) bytes += document.body.length;
    }
    for (const snapshot of this.snapshots.values()) bytes += snapshot.body.length;
    return bytes;
  }

  nativeTargets(inputs: string[], cwd: string): Target[] {
    return inputs.map(input => {
      const logical = path.resolve(cwd, input), canonical = canonicalPath(input, cwd);
      let file: boolean;
      try { file = statSync(canonical).isFile(); }
      catch { throw new UnionError('INVALID_PATH', 'A declared target changed during scope creation.'); }
      return { logical, canonical, file, logicalParent: directoryPath(path.dirname(logical)) };
    });
  }

  fileRuleParents(logical: string, canonical: string, logicalParent: string): string[] {
    const parents = new Map([[path.dirname(logical), logicalParent], [path.dirname(canonical), path.dirname(canonical)]]);
    for (const [parent, expected] of parents) {
      let current: string;
      try { current = directoryPath(parent); }
      catch { throw new UnionError('SCOPE_CHANGED', 'A captured file parent is unavailable; its scope and rules cannot be revalidated.'); }
      if (current !== expected) throw new UnionError('SCOPE_CHANGED', 'A captured file parent now resolves to a different scope.');
    }
    for (const file of new Set([logical, canonical])) {
      try {
        if (canonicalPath(file) !== canonical) throw new UnionError('SCOPE_CHANGED', 'The captured file path now resolves to a different target.');
      } catch (error) {
        if (!(error instanceof UnionError && error.code === 'INVALID_PATH' && error.details.fs_code === 'ENOENT')) throw error;
      }
    }
    return [...parents.keys()];
  }

  context(request: ContextRequest, work?: WorkBinding): Record<string, unknown> {
    if (request.action === 'open') {
      if (this.contexts.size >= this.maxContexts) {
        for (const [id, context] of this.contexts) {
          if (context.state !== 'active') this.contexts.delete(id);
          if (this.contexts.size < this.maxContexts) break;
        }
      }
      if (this.contexts.size >= this.maxContexts) throw new UnionError('LIMIT_EXCEEDED', 'The active context limit was reached.', { max_contexts: this.maxContexts });
      const cwd = directoryPath(request.cwd);
      const context: ContextState = {
        id: this.id('context'), owner: this.owner, task: request.task, cwd, logicalCwd: path.resolve(request.cwd), work,
        targets: this.nativeTargets(request.targets ?? [], cwd), ruleTargets: new Set(), documents: new Map(), dynamicDocs: new Map(),
        manifestRevision: '', state: 'active', expiresAt: this.now() + this.ttlMs, scopeRevision: 0,
      };
      if (work?.receiver?.chat) {
        // No filesystem operation is allowed in this context. Never return a project manifest
        // or mark any computer tool prerequisites as read.
        this.contexts.set(context.id,context);
        return {context_id:context.id,chat_only:true,expires_at:context.expiresAt};
      }
      this.docs.synchronize(context);
      const guides = request.for_tools?.flatMap(name => {
        if (!Object.hasOwn(startupGuides, name)) throw new UnionError('INVALID_ARGUMENT', 'Unknown tool name.', { name });
        const ids = startupGuides[name as ToolName];
        return !work && ids.includes('guide:work') ? [] : ids;
      });
      const bundle = (work || guides || request.include_guides) &&
        this.docs.startupDocuments(context, [...(guides ?? []), ...(request.include_guides ?? [])]);
      const response = { ...this.docs.describe(context), ...bundle };
      this.contexts.set(context.id, context);
      return response;
    }
    const context = this.getContext(request.context_id);
    if (request.action === 'refresh') {
      const logicalCwd = request.cwd === undefined ? context.logicalCwd : path.resolve(request.cwd);
      const cwd = request.cwd === undefined ? directoryPath(context.logicalCwd) : directoryPath(request.cwd);
      const targets = request.targets === undefined
        ? this.nativeTargets(context.targets.map(target => target.logical), cwd)
        : this.nativeTargets(request.targets, cwd);
      const candidate: ContextState = {
        ...context,
        cwd,
        logicalCwd,
        targets,
        ruleTargets: new Set(),
        documents: new Map(context.documents),
        dynamicDocs: new Map(context.dynamicDocs),
        skillCatalog: undefined,
        scopeRevision: context.scopeRevision + 1,
      };
      if (cwd !== context.cwd) {
        for (const [id, entry] of candidate.dynamicDocs) {
          if (entry.kind === 'mcp_instructions' || entry.skillScope === 'project') {
            candidate.dynamicDocs.delete(id);
            candidate.documents.delete(id);
          }
        }
      }
      this.docs.synchronize(candidate);
      this.clearFileSnapshots(context.id);
      this.contexts.set(context.id, candidate);
      return this.docs.describe(candidate);
    }
    this.docs.synchronize(context);
    return this.docs.describe(context);
  }

  nextCursor(context: ContextState, kind: Cursor['kind'], snapshotId: string, source: string, position: number, end: number, expiresAt: number): string {
    const key = JSON.stringify([context.id, kind, snapshotId, source, position, end]);
    const existing = this.cursorKeys.get(key);
    if (existing) {
      const cursor = this.cursors.get(existing);
      if (cursor && cursor.expiresAt > this.now()) return existing;
    }
    if (this.cursors.size >= this.maxCursors) throw new UnionError('LIMIT_EXCEEDED', 'The bounded cursor limit was reached; close unused contexts or let their leases expire.');
    const token = this.id('cursor');
    this.cursors.set(token, { token, key, contextId: context.id, owner: this.owner, kind, snapshotId, source, position, end, expiresAt });
    this.cursorKeys.set(key, token);
    return token;
  }

  cursor(context: ContextState, token: string, kind: Cursor['kind'], source: string): Cursor {
    const cursor = this.cursors.get(token);
    if (!cursor || cursor.owner !== this.owner || cursor.contextId !== context.id || cursor.kind !== kind || cursor.source !== source) {
      throw new UnionError('INVALID_CURSOR', 'The cursor does not belong to this context and source.');
    }
    if (this.now() >= cursor.expiresAt) throw new UnionError('OUTPUT_EXPIRED', 'The cursor snapshot expired; start a new read.');
    return cursor;
  }

  formatDuplicateOperation(existing: OperationRecord): Record<string, unknown> {
    if (this.store.isOperationExpired(existing)) {
      throw new UnionError('OUTPUT_EXPIRED', 'The operation receipt has expired; do not resend automatically.', {
        operation_id: existing.operation_id,
        expires_at: existing.expires_at,
        deduplicated: true,
        payload_compared: false,
      });
    }
    if (existing.dispatch_state === 'failed' && existing.error) {
      throw new UnionError(existing.error.code, existing.error.message, {
        ...(existing.error.details ?? {}),
        operation_id: existing.operation_id,
        dispatch_state: 'failed',
        deduplicated: true,
        payload_compared: false,
      });
    }
    if (existing.tool === 'run' && existing.job_id) {
      const job = this.store.getJob(this.owner, existing.job_id);
      if (job) {
        const isLive = job.status === 'running' || job.status === 'queued';
        if (!isLive && this.now() >= job.expires_at) {
          throw new UnionError('OUTPUT_EXPIRED', 'The retained job receipt has expired; do not resend automatically.', {
            operation_id: existing.operation_id,
            job_id: job.job_id,
            expires_at: job.expires_at,
            deduplicated: true,
            payload_compared: false,
          });
        }
        return {
          ...formatJobReceipt(this, job),
          deduplicated: true,
          payload_compared: false,
        };
      }
    }
    if (existing.result) {
      return {
        ...existing.result,
        operation_id: existing.operation_id,
        dispatch_state: existing.dispatch_state,
        deduplicated: true,
        payload_compared: false,
      };
    }
    return {
      operation_id: existing.operation_id,
      tool: existing.tool,
      dispatch_state: existing.dispatch_state,
      job_id: existing.job_id,
      error: existing.error ?? null,
      deduplicated: true,
      payload_compared: false,
      note: 'Original operation record retrieved without re-dispatching; request payload was not compared.',
    };
  }

  isInScope(context: ContextState, target: string): boolean {
    return isWithin(target, context.cwd)
      || context.targets.some(candidate => candidate.file ? target === candidate.canonical : isWithin(target, candidate.canonical));
  }

  checkScope(context: ContextState, target: string): void {
    if (!this.isInScope(context, target)) {
      throw new UnionError('SCOPE_CHANGED', 'The actual target is outside this context\'s declared scope; refresh the context first.');
    }
  }

}
