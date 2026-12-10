import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { absolutePath } from './native.js';
import { extractRequestSummary, redactPreview } from './telemetry-redact.js';
import {
  TelemetryStore,
  type ActiveContextRow,
  type ActiveJobRow,
  type ChannelKind,
  type ControlCommandRecord,
  type DownstreamConnectionRow,
  type InstanceRecord,
  type RequestStatus,
  type TransportKind,
} from './telemetry-store.js';

export type RuntimeSnapshot = {
  backendInstance: string;
  owner: string;
  stateDirectory: string;
  maxConcurrentRuns: number;
  activeRunSlots: number;
  queuedJobs: number;
  codexWatches: number;
  retainedBytes: number;
  providers: Record<string, boolean>;
  updateStatus: Record<string, unknown> | null;
  contexts: Array<{
    context_id: string;
    task: string;
    cwd: string;
    state: 'active' | 'closed' | 'expired';
    docs_required: number;
    docs_complete: number;
    expires_at: number;
  }>;
  jobs: Array<{
    job_id: string;
    context_id: string;
    operation_id: string;
    tool: string;
    executable: string;
    cwd: string;
    lifetime: string;
    status: string;
    pid: number | null;
    stdout_bytes: number;
    stderr_bytes: number;
    started_at: number;
    updated_at: number;
  }>;
  downstream: Array<{
    connection_id: string;
    server_id: string;
    instance_id: string;
    project_root: string;
    protocol_version: string;
    tool_count: number;
    connected_at: number;
  }>;
};

export type ObservableHost = {
  inspectRuntimeSnapshot(): RuntimeSnapshot;
  adminCancelJob(jobId: string): Promise<Record<string, unknown>>;
  adminCloseContext(contextId: string, cancelOwnedJobs?: boolean): Promise<Record<string, unknown>>;
  adminDisconnectMcp(serverId: string, instanceId: string): Promise<boolean>;
  emergencyFreeze(): Promise<Record<string, unknown>>;
};

export type HostObserverOptions = {
  dbPath: string;
  transport: TransportKind;
  channelId?: string;
  channelName?: string;
  channelKind?: ChannelKind;
  managed?: boolean;
  httpPort?: number;
  pollIntervalMs?: number;
  heartbeatEveryTicks?: number;
  now?: () => number;
};

export type CallToken = {
  requestId: string;
  startedAt: number;
  tool: string;
};

const CHANNEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHANNEL_KINDS = new Set<ChannelKind>(['http_cloudflare', 'stdio_openai_tunnel', 'stdio_local']);

export function resolveDefaultDashboardDbPath(moduleFileUrl: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.UNION_MCP_TELEMETRY === 'off') return undefined;
  if (env.UNION_MCP_DASHBOARD_DB) return absolutePath(env.UNION_MCP_DASHBOARD_DB);
  const repoDir = path.resolve(path.dirname(fileURLToPath(moduleFileUrl)), '..');
  // When running from an isolated updater release worktree (<artifacts>/updates/<id>/source),
  // resolve back to the shared <artifacts>/dashboard/telemetry.sqlite so Dashboard still observes it.
  const parent = path.dirname(repoDir);
  const grandParent = path.dirname(parent);
  const artifactsCandidate = path.dirname(grandParent);
  if (
    path.basename(repoDir).toLowerCase() === 'source'
    && path.basename(grandParent).toLowerCase() === 'updates'
    && path.basename(artifactsCandidate).toLowerCase() === '.artifacts'
  ) {
    return path.join(artifactsCandidate, 'dashboard', 'telemetry.sqlite');
  }
  return path.join(repoDir, '.artifacts', 'dashboard', 'telemetry.sqlite');
}

export function defaultDashboardDbPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return resolveDefaultDashboardDbPath(import.meta.url, env);
}

export function resolveChannelIdentity(params: {
  transport: TransportKind;
  stateDirectory: string;
  httpPort?: number;
  env?: NodeJS.ProcessEnv;
  channelId?: string;
  channelName?: string;
  channelKind?: ChannelKind;
  managed?: boolean;
}): { channelId: string; channelName: string; channelKind: ChannelKind; managed: boolean } {
  const env = params.env ?? process.env;
  const rawId = params.channelId ?? env.UNION_MCP_CHANNEL_ID;
  const managed = params.managed ?? Boolean(rawId && CHANNEL_ID_PATTERN.test(rawId));
  const channelId = rawId && CHANNEL_ID_PATTERN.test(rawId)
    ? rawId
    : params.transport === 'http'
      ? `adhoc-http-${params.httpPort ?? 0}`
      : `adhoc-stdio-${sha256(params.stateDirectory).slice(0, 8)}`;
  const rawName = params.channelName ?? env.UNION_MCP_CHANNEL_NAME;
  const channelName = rawName && rawName.trim()
    ? rawName.trim().slice(0, 80)
    : managed
      ? channelId
      : params.transport === 'http'
        ? `HTTP :${params.httpPort ?? '?'}`
        : `Local stdio (${path.basename(params.stateDirectory) || 'default'})`;
  const envKind = env.UNION_MCP_CHANNEL_KIND as ChannelKind | undefined;
  const channelKind: ChannelKind = params.channelKind
    ?? (envKind && CHANNEL_KINDS.has(envKind) ? envKind : params.transport === 'http' ? 'http_cloudflare' : 'stdio_local');
  return { channelId, channelName, channelKind, managed };
}

export class HostObserver {
  public readonly channelId: string;
  public readonly channelName: string;
  public readonly channelKind: ChannelKind;
  public readonly managed: boolean;
  public readonly transport: TransportKind;
  private readonly store: TelemetryStore;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly heartbeatEveryTicks: number;
  private readonly startedAt: number;
  private readonly inFlight = new Map<string, { tool: string; startedAt: number }>();
  private host?: ObservableHost;
  private onShutdown?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private tickCount = 0;
  private ticking = false;
  private closed = false;
  private httpInFlight = 0;
  private httpAuthFailures = 0;
  private lastGlobalFreeze = false;
  private lastChannelPaused = false;
  private lastErrorLogAt = 0;

  constructor(host: ObservableHost, options: HostObserverOptions) {
    this.host = host;
    this.transport = options.transport;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.heartbeatEveryTicks = options.heartbeatEveryTicks ?? 5;
    const snap = host.inspectRuntimeSnapshot();
    const identity = resolveChannelIdentity({
      transport: options.transport,
      stateDirectory: snap.stateDirectory,
      httpPort: options.httpPort,
      channelId: options.channelId,
      channelName: options.channelName,
      channelKind: options.channelKind,
      managed: options.managed,
    });
    this.channelId = identity.channelId;
    this.channelName = identity.channelName;
    this.channelKind = identity.channelKind;
    this.managed = identity.managed;
    this.store = new TelemetryStore({ dbPath: options.dbPath, now: this.now });
  }

  static tryCreate(host: ObservableHost, options: Omit<HostObserverOptions, 'dbPath'> & { dbPath?: string }): HostObserver | undefined {
    const dbPath = options.dbPath ?? defaultDashboardDbPath();
    if (!dbPath) return undefined;
    try {
      return new HostObserver(host, { ...options, dbPath });
    } catch {
      try {
        const fallback = path.join(tmpdir(), 'union-mcp-dashboard', 'telemetry.sqlite');
        if (fallback !== dbPath) return new HostObserver(host, { ...options, dbPath: fallback });
      } catch { /* Fail-open: never block MCP server startup due to telemetry DB errors. */ }
      return undefined;
    }
  }

  start(onShutdown?: () => void): void {
    this.onShutdown = onShutdown;
    this.safe(() => {
      this.store.ensureChannel({
        channel_id: this.channelId,
        name: this.channelName,
        kind: this.channelKind,
        managed: this.managed,
        state_directory: this.host?.inspectRuntimeSnapshot().stateDirectory ?? null,
      });
      const control = this.store.getControlStatus(this.channelId);
      this.lastGlobalFreeze = control.global_freeze;
      this.lastChannelPaused = control.channel_paused;
    });
    this.syncSnapshot();
    if (this.pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.pollTick();
      }, this.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  setHttpInFlight(count: number): void {
    this.httpInFlight = Math.max(0, count);
    this.syncSnapshot();
  }

  recordHttpAuthFailure(): void {
    this.httpAuthFailures++;
    this.syncSnapshot();
  }

  assertAllowed(tool: string, args: unknown): void {
    let globalFreeze = this.lastGlobalFreeze;
    let channelPaused = this.lastChannelPaused;
    let freezeReason: string | null = null;
    try {
      const status = this.store.getControlStatus(this.channelId);
      globalFreeze = status.global_freeze;
      channelPaused = status.channel_paused;
      freezeReason = status.freeze_reason;
      this.lastGlobalFreeze = globalFreeze;
      this.lastChannelPaused = channelPaused;
    } catch (error) {
      this.logError(error);
    }
    if (!globalFreeze && !channelPaused) return;

    const now = this.now();
    const summary = extractRequestSummary(tool, args);
    const argsRedacted = redactPreview(args);
    const blockedStatus: RequestStatus = globalFreeze ? 'blocked_frozen' : 'blocked_paused';
    const errorCode = globalFreeze ? 'HOST_FROZEN' : 'CHANNEL_PAUSED';
    const message = globalFreeze
      ? 'All Union MCP channels are currently frozen by the local dashboard emergency stop.'
      : 'This Union MCP channel is currently paused by the local dashboard.';
    const snap = this.host?.inspectRuntimeSnapshot();
    if (snap) {
      this.safe(() => {
        this.store.recordRequestStart({
          request_id: `req_${randomBytes(12).toString('hex')}`,
          backend_instance: snap.backendInstance,
          channel_id: this.channelId,
          channel_name: this.channelName,
          transport: this.transport,
          tool,
          action: summary.action,
          context_id: summary.contextId,
          operation_id: summary.operationId,
          target_summary: summary.targetSummary,
          status: blockedStatus,
          error_code: errorCode,
          started_at: now,
          finished_at: now,
          duration_ms: 0,
          args_preview: argsRedacted.preview,
          result_preview: JSON.stringify({ code: errorCode, message, reason: freezeReason }),
          response_bytes: 0,
          has_images: false,
        });
      });
    }
    throw new UnionError(errorCode, message, {
      channel_id: this.channelId,
      ...(freezeReason ? { reason: freezeReason } : {}),
    });
  }

  beginCall(tool: string, args: unknown): CallToken {
    const requestId = `req_${randomBytes(12).toString('hex')}`;
    const startedAt = this.now();
    this.inFlight.set(requestId, { tool, startedAt });
    const snap = this.host?.inspectRuntimeSnapshot();
    if (snap) {
      const summary = extractRequestSummary(tool, args);
      const argsRedacted = redactPreview(args);
      this.safe(() => {
        this.store.recordRequestStart({
          request_id: requestId,
          backend_instance: snap.backendInstance,
          channel_id: this.channelId,
          channel_name: this.channelName,
          transport: this.transport,
          tool,
          action: summary.action,
          context_id: summary.contextId,
          operation_id: summary.operationId,
          target_summary: summary.targetSummary,
          status: 'running',
          started_at: startedAt,
          args_preview: argsRedacted.preview,
        });
      });
      this.syncSnapshot();
    }
    return { requestId, startedAt, tool };
  }

  endCall(token: CallToken, outcome: { ok: true; data: Record<string, unknown> } | { ok: false; error: unknown; aborted?: boolean }): void {
    this.inFlight.delete(token.requestId);
    const finishedAt = this.now();
    const durationMs = Math.max(0, finishedAt - token.startedAt);
    let status: RequestStatus = 'completed';
    let errorCode: string | null = null;
    let payloadToRedact: unknown;

    if (outcome.ok) {
      payloadToRedact = outcome.data;
      const data = outcome.data;
      const providerErr = (token.tool === 'browser_use' && (data.round_state === 'not-sent' || data.round_state === 'unknown'))
        || (token.tool === 'computer_use' && (data.action_state === 'not-sent' || data.action_state === 'unknown'));
      if (data.isError === true || providerErr) {
        status = 'error';
        errorCode = typeof data.error_code === 'string'
          ? data.error_code
          : typeof data.round_state === 'string'
            ? `BROWSER_${data.round_state.toUpperCase()}`
            : typeof data.action_state === 'string'
              ? `DESKTOP_${data.action_state.toUpperCase()}`
              : 'TOOL_ERROR';
      }
    } else {
      const err = outcome.error;
      if (outcome.aborted || (err instanceof Error && err.name === 'AbortError')) {
        status = 'aborted';
        errorCode = 'ABORTED';
      } else if (err instanceof UnionError) {
        status = err.code === 'HOST_FROZEN'
          ? 'blocked_frozen'
          : err.code === 'CHANNEL_PAUSED'
            ? 'blocked_paused'
            : 'error';
        errorCode = err.code;
      } else {
        status = 'error';
        errorCode = 'INTERNAL_ERROR';
      }
      payloadToRedact = err instanceof UnionError
        ? { code: err.code, message: err.message, ...err.details }
        : { code: errorCode, message: err instanceof Error ? err.message : 'Internal error' };
    }

    const resultRedacted = redactPreview(payloadToRedact);
    this.safe(() => {
      this.store.recordRequestFinish({
        request_id: token.requestId,
        status,
        error_code: errorCode,
        finished_at: finishedAt,
        duration_ms: durationMs,
        result_preview: resultRedacted.preview,
        response_bytes: resultRedacted.originalBytes,
        has_images: resultRedacted.hasImages,
      });
    });
    this.syncSnapshot();
  }

  syncSnapshot(): void {
    if (this.closed || !this.host) return;
    const snap = this.host.inspectRuntimeSnapshot();
    const timestamp = this.now();
    const instance: InstanceRecord = {
      backend_instance: snap.backendInstance,
      channel_id: this.channelId,
      channel_name: this.channelName,
      transport: this.transport,
      owner_hash: sha256(snap.owner).slice(0, 16),
      pid: process.pid,
      started_at: this.startedAt,
      last_heartbeat_at: timestamp,
      status: this.lastGlobalFreeze || this.lastChannelPaused ? 'paused' : 'online',
      http_in_flight: this.httpInFlight,
      http_auth_failures: this.httpAuthFailures,
      providers: snap.providers,
      update_status: snap.updateStatus,
      metrics: {
        active_contexts: snap.contexts.filter(item => item.state === 'active').length,
        live_jobs: snap.jobs.filter(item => item.status === 'running').length,
        queued_jobs: snap.queuedJobs,
        active_run_slots: snap.activeRunSlots,
        max_concurrent_runs: snap.maxConcurrentRuns,
        downstream_mcp: snap.downstream.length,
        codex_watches: snap.codexWatches,
        retained_bytes: snap.retainedBytes,
        in_flight_tools: this.inFlight.size,
      },
    };
    const contexts: ActiveContextRow[] = snap.contexts.map(ctx => ({
      ...ctx,
      backend_instance: snap.backendInstance,
      channel_id: this.channelId,
      updated_at: timestamp,
    }));
    const jobs: ActiveJobRow[] = snap.jobs.map(job => ({
      ...job,
      backend_instance: snap.backendInstance,
      channel_id: this.channelId,
    }));
    const downstream: DownstreamConnectionRow[] = snap.downstream.map(conn => ({
      ...conn,
      backend_instance: snap.backendInstance,
      channel_id: this.channelId,
    }));
    this.safe(() => {
      this.store.syncInstanceSnapshot(instance, { contexts, jobs, downstream });
    });
  }

  async pollTick(): Promise<void> {
    if (this.closed || this.ticking || !this.host) return;
    this.ticking = true;
    try {
      const snap = this.host.inspectRuntimeSnapshot();
      let shouldSync = false;

      let status;
      try {
        status = this.store.getControlStatus(this.channelId);
      } catch (error) {
        this.logError(error);
      }
      if (status) {
        const newlyBlocked = (!this.lastGlobalFreeze && status.global_freeze)
          || (!this.lastChannelPaused && status.channel_paused);
        const stateFlipped = this.lastGlobalFreeze !== status.global_freeze
          || this.lastChannelPaused !== status.channel_paused;
        this.lastGlobalFreeze = status.global_freeze;
        this.lastChannelPaused = status.channel_paused;
        if (newlyBlocked) {
          await this.host.emergencyFreeze();
          shouldSync = true;
        } else if (stateFlipped) {
          shouldSync = true;
        }
      }

      let commands: ControlCommandRecord[] = [];
      try {
        commands = this.store.listPendingCommands(snap.backendInstance);
      } catch (error) {
        this.logError(error);
      }
      for (const cmd of commands) {
        await this.executeCommand(cmd);
        shouldSync = true;
      }

      this.tickCount++;
      if (shouldSync || this.tickCount % this.heartbeatEveryTicks === 0) {
        this.syncSnapshot();
      }
    } finally {
      this.ticking = false;
    }
  }

  private async executeCommand(cmd: ControlCommandRecord): Promise<void> {
    if (!this.host) return;
    try {
      let result: Record<string, unknown> = { ok: true };
      switch (cmd.action) {
        case 'cancel_job': {
          const jobId = typeof cmd.payload.job_id === 'string' ? cmd.payload.job_id : '';
          if (!jobId) throw new UnionError('INVALID_ARGUMENT', 'job_id is required.');
          result = await this.host.adminCancelJob(jobId);
          break;
        }
        case 'close_context': {
          const contextId = typeof cmd.payload.context_id === 'string' ? cmd.payload.context_id : '';
          if (!contextId) throw new UnionError('INVALID_ARGUMENT', 'context_id is required.');
          const cancelJobs = cmd.payload.cancel_jobs !== false;
          result = await this.host.adminCloseContext(contextId, cancelJobs);
          break;
        }
        case 'disconnect_mcp': {
          const serverId = typeof cmd.payload.server_id === 'string' ? cmd.payload.server_id : '';
          const instanceId = typeof cmd.payload.instance_id === 'string' ? cmd.payload.instance_id : 'default';
          if (!serverId) throw new UnionError('INVALID_ARGUMENT', 'server_id is required.');
          const disconnected = await this.host.adminDisconnectMcp(serverId, instanceId);
          result = { server_id: serverId, instance_id: instanceId, disconnected };
          break;
        }
        case 'cancel_all_jobs': {
          result = await this.host.emergencyFreeze();
          break;
        }
        case 'shutdown_instance': {
          this.safe(() => this.store.completeCommand(cmd.command_id, 'acked', { shutting_down: true }));
          this.onShutdown?.();
          return;
        }
      }
      this.safe(() => this.store.completeCommand(cmd.command_id, 'acked', result));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Command failed.';
      this.safe(() => this.store.completeCommand(cmd.command_id, 'failed', { error: message }));
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    const snap = this.host?.inspectRuntimeSnapshot();
    if (snap) {
      this.safe(() => this.store.markInstanceOffline(snap.backendInstance));
    }
    this.store.close();
  }

  private safe(fn: () => void): void {
    try { fn(); }
    catch (error) { this.logError(error); }
  }

  private logError(error: unknown): void {
    const now = this.now();
    if (now - this.lastErrorLogAt < 60_000) return;
    this.lastErrorLogAt = now;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`union-mcp telemetry warning: ${message}`);
  }
}
