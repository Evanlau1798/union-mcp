import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ChannelKind = 'http_cloudflare' | 'stdio_openai_tunnel' | 'stdio_local';
export type TransportKind = 'http' | 'stdio';
export type InstanceStatus = 'online' | 'paused' | 'draining' | 'offline';
export type RequestStatus = 'running' | 'completed' | 'error' | 'blocked_paused' | 'blocked_frozen' | 'aborted';
export type ControlCommandAction =
  | 'cancel_job'
  | 'close_context'
  | 'disconnect_mcp'
  | 'cancel_all_jobs'
  | 'shutdown_instance';

export type ControlStateRecord = {
  global_freeze: boolean;
  freeze_reason: string | null;
  revision: number;
  updated_at: number;
};

export type ControlStatus = ControlStateRecord & {
  channel_paused: boolean;
};

export type ChannelRecord = {
  channel_id: string;
  name: string;
  kind: ChannelKind;
  managed: boolean;
  autostart: boolean;
  paused: boolean;
  service_name: string | null;
  state_directory: string | null;
  config: Record<string, unknown>;
  created_at: number;
  updated_at: number;
};

export type ChannelUpsertInput = {
  channel_id: string;
  name: string;
  kind: ChannelKind;
  managed: boolean;
  autostart?: boolean;
  paused?: boolean;
  service_name?: string | null;
  state_directory?: string | null;
  config?: Record<string, unknown>;
};

export type ControlCommandRecord = {
  command_id: string;
  target_instance: string;
  action: ControlCommandAction;
  payload: Record<string, unknown>;
  status: 'pending' | 'acked' | 'failed';
  result: Record<string, unknown> | null;
  created_at: number;
  completed_at: number | null;
};

export type InstanceMetrics = {
  active_contexts: number;
  live_jobs: number;
  queued_jobs: number;
  active_run_slots: number;
  max_concurrent_runs: number;
  downstream_mcp: number;
  codex_watches: number;
  retained_bytes: number;
  in_flight_tools: number;
};

export type InstanceRecord = {
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  owner_hash: string;
  pid: number;
  started_at: number;
  last_heartbeat_at: number;
  status: InstanceStatus;
  http_in_flight: number;
  http_auth_failures: number;
  providers: Record<string, boolean>;
  update_status: Record<string, unknown> | null;
  metrics: InstanceMetrics;
};

export type ActiveContextRow = {
  context_id: string;
  backend_instance: string;
  channel_id: string;
  task: string;
  cwd: string;
  state: 'active' | 'closed' | 'expired';
  docs_required: number;
  docs_complete: number;
  expires_at: number;
  updated_at: number;
};

export type ActiveJobRow = {
  job_id: string;
  backend_instance: string;
  channel_id: string;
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
};

export type DownstreamConnectionRow = {
  connection_id: string;
  backend_instance: string;
  channel_id: string;
  server_id: string;
  instance_id: string;
  project_root: string;
  protocol_version: string;
  tool_count: number;
  connected_at: number;
};

export type RequestRecord = {
  seq: number;
  request_id: string;
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  tool: string;
  action: string | null;
  context_id: string | null;
  operation_id: string | null;
  target_summary: string | null;
  status: RequestStatus;
  error_code: string | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  args_preview: string;
  result_preview: string | null;
  response_bytes: number;
  has_images: boolean;
};

export type RequestStartInput = {
  request_id: string;
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  tool: string;
  action: string | null;
  context_id: string | null;
  operation_id: string | null;
  target_summary: string | null;
  status?: RequestStatus;
  error_code?: string | null;
  started_at: number;
  finished_at?: number | null;
  duration_ms?: number | null;
  args_preview: string;
  result_preview?: string | null;
  response_bytes?: number;
  has_images?: boolean;
};

export type RequestFinishInput = {
  request_id: string;
  status: RequestStatus;
  error_code: string | null;
  finished_at: number;
  duration_ms: number;
  result_preview: string | null;
  response_bytes: number;
  has_images: boolean;
};

export type RequestFilter = {
  channelId?: string;
  status?: RequestStatus | 'errors';
  tool?: string;
  search?: string;
  limit?: number;
  beforeSeq?: number;
  afterSeq?: number;
};

export type TelemetryStoreOptions = {
  dbPath: string;
  now?: () => number;
  maxRequests?: number;
  retentionMs?: number;
};

const DEFAULT_MAX_REQUESTS = 10_000;
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_STALE_HEARTBEAT_MS = 15_000;
const DEFAULT_FORCE_OFFLINE_MS = 60_000;

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

function defaultPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export class TelemetryStore {
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly maxRequests: number;
  private readonly retentionMs: number;
  private closed = false;

  constructor(options: TelemetryStoreOptions) {
    this.dbPath = options.dbPath;
    this.now = options.now ?? Date.now;
    this.maxRequests = options.maxRequests ?? DEFAULT_MAX_REQUESTS;
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.initialize();
  }

  private initialize(): void {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 2000;');
    this.db.exec('PRAGMA foreign_keys = OFF;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS control_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        global_freeze INTEGER NOT NULL DEFAULT 0,
        freeze_reason TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channels (
        channel_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        managed INTEGER NOT NULL DEFAULT 0,
        autostart INTEGER NOT NULL DEFAULT 0,
        paused INTEGER NOT NULL DEFAULT 0,
        service_name TEXT,
        state_directory TEXT,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS control_commands (
        command_id TEXT PRIMARY KEY,
        target_instance TEXT NOT NULL,
        action TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending',
        result_json TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS instances (
        backend_instance TEXT PRIMARY KEY,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        transport TEXT NOT NULL,
        owner_hash TEXT NOT NULL,
        pid INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        last_heartbeat_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        http_in_flight INTEGER NOT NULL DEFAULT 0,
        http_auth_failures INTEGER NOT NULL DEFAULT 0,
        providers_json TEXT NOT NULL DEFAULT '{}',
        update_status_json TEXT,
        metrics_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS active_contexts (
        context_id TEXT PRIMARY KEY,
        backend_instance TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        task TEXT NOT NULL,
        cwd TEXT NOT NULL,
        state TEXT NOT NULL,
        docs_required INTEGER NOT NULL DEFAULT 0,
        docs_complete INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS active_jobs (
        job_id TEXT PRIMARY KEY,
        backend_instance TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        context_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        executable TEXT NOT NULL,
        cwd TEXT NOT NULL,
        lifetime TEXT NOT NULL,
        status TEXT NOT NULL,
        pid INTEGER,
        stdout_bytes INTEGER NOT NULL DEFAULT 0,
        stderr_bytes INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS downstream_connections (
        connection_id TEXT PRIMARY KEY,
        backend_instance TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        server_id TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        project_root TEXT NOT NULL,
        protocol_version TEXT NOT NULL,
        tool_count INTEGER NOT NULL DEFAULT 0,
        connected_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS requests (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL UNIQUE,
        backend_instance TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        transport TEXT NOT NULL,
        tool TEXT NOT NULL,
        action TEXT,
        context_id TEXT,
        operation_id TEXT,
        target_summary TEXT,
        status TEXT NOT NULL,
        error_code TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        duration_ms INTEGER,
        args_preview TEXT NOT NULL DEFAULT '{}',
        result_preview TEXT,
        response_bytes INTEGER NOT NULL DEFAULT 0,
        has_images INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_requests_started ON requests(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_requests_channel_seq ON requests(channel_id, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
      CREATE INDEX IF NOT EXISTS idx_commands_target_status ON control_commands(target_instance, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_instances_heartbeat ON instances(status, last_heartbeat_at);
      CREATE INDEX IF NOT EXISTS idx_contexts_instance ON active_contexts(backend_instance);
      CREATE INDEX IF NOT EXISTS idx_jobs_instance ON active_jobs(backend_instance);
      CREATE INDEX IF NOT EXISTS idx_downstream_instance ON downstream_connections(backend_instance);
    `);
    this.db.prepare(
      'INSERT OR IGNORE INTO control_state (id, global_freeze, freeze_reason, revision, updated_at) VALUES (1, 0, NULL, 1, ?)',
    ).run(this.now());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch { /* Best-effort close. */ }
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* Ignore rollback error. */ }
      throw error;
    }
  }

  getControlState(): ControlStateRecord {
    const row = this.db.prepare(
      'SELECT global_freeze, freeze_reason, revision, updated_at FROM control_state WHERE id = 1',
    ).get() as Record<string, unknown> | undefined;
    return {
      global_freeze: Boolean(row?.global_freeze),
      freeze_reason: typeof row?.freeze_reason === 'string' ? row.freeze_reason : null,
      revision: Number(row?.revision ?? 1),
      updated_at: Number(row?.updated_at ?? 0),
    };
  }

  getControlStatus(channelId?: string): ControlStatus {
    const state = this.getControlState();
    let channelPaused = false;
    if (channelId) {
      const row = this.db.prepare('SELECT paused FROM channels WHERE channel_id = ?').get(channelId) as Record<string, unknown> | undefined;
      channelPaused = Boolean(row?.paused);
    }
    return { ...state, channel_paused: channelPaused };
  }

  setGlobalFreeze(frozen: boolean, reason?: string | null): ControlStateRecord {
    const timestamp = this.now();
    this.db.prepare(
      'UPDATE control_state SET global_freeze = ?, freeze_reason = ?, revision = revision + 1, updated_at = ? WHERE id = 1',
    ).run(frozen ? 1 : 0, frozen ? (reason ?? 'Emergency freeze activated') : null, timestamp);
    return this.getControlState();
  }

  setChannelPaused(channelId: string, paused: boolean, fallback?: { name: string; kind: ChannelKind }): ChannelRecord {
    const timestamp = this.now();
    return this.withTransaction(() => {
      const existing = this.getChannel(channelId);
      if (!existing) {
        this.db.prepare(`
          INSERT INTO channels (channel_id, name, kind, managed, autostart, paused, service_name, state_directory, config_json, created_at, updated_at)
          VALUES (?, ?, ?, 0, 0, ?, NULL, NULL, '{}', ?, ?)
        `).run(channelId, fallback?.name ?? channelId, fallback?.kind ?? 'stdio_local', paused ? 1 : 0, timestamp, timestamp);
      } else {
        this.db.prepare('UPDATE channels SET paused = ?, updated_at = ? WHERE channel_id = ?')
          .run(paused ? 1 : 0, timestamp, channelId);
      }
      this.db.prepare('UPDATE control_state SET revision = revision + 1, updated_at = ? WHERE id = 1').run(timestamp);
      return this.getChannel(channelId)!;
    });
  }

  ensureChannel(input: ChannelUpsertInput): ChannelRecord {
    const existing = this.getChannel(input.channel_id);
    if (existing) return existing;
    return this.upsertChannel(input);
  }

  upsertChannel(input: ChannelUpsertInput): ChannelRecord {
    const timestamp = this.now();
    const existing = this.getChannel(input.channel_id);
    const paused = input.paused ?? existing?.paused ?? false;
    const autostart = input.autostart ?? existing?.autostart ?? false;
    const serviceName = input.service_name !== undefined ? input.service_name : (existing?.service_name ?? null);
    const stateDir = input.state_directory !== undefined ? input.state_directory : (existing?.state_directory ?? null);
    const configJson = JSON.stringify(input.config ?? existing?.config ?? {});
    this.db.prepare(`
      INSERT INTO channels (channel_id, name, kind, managed, autostart, paused, service_name, state_directory, config_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id) DO UPDATE SET
        name = excluded.name,
        kind = excluded.kind,
        managed = excluded.managed,
        autostart = excluded.autostart,
        paused = excluded.paused,
        service_name = excluded.service_name,
        state_directory = excluded.state_directory,
        config_json = excluded.config_json,
        updated_at = excluded.updated_at
    `).run(
      input.channel_id,
      input.name,
      input.kind,
      input.managed ? 1 : 0,
      autostart ? 1 : 0,
      paused ? 1 : 0,
      serviceName,
      stateDir,
      configJson,
      existing?.created_at ?? timestamp,
      timestamp,
    );
    return this.getChannel(input.channel_id)!;
  }

  getChannel(channelId: string): ChannelRecord | undefined {
    const row = this.db.prepare('SELECT * FROM channels WHERE channel_id = ?').get(channelId) as Record<string, unknown> | undefined;
    return row ? this.mapChannel(row) : undefined;
  }

  listChannels(): ChannelRecord[] {
    const rows = this.db.prepare('SELECT * FROM channels ORDER BY managed DESC, name ASC').all() as Record<string, unknown>[];
    return rows.map(row => this.mapChannel(row));
  }

  deleteChannel(channelId: string): boolean {
    const result = this.db.prepare('DELETE FROM channels WHERE channel_id = ?').run(channelId);
    return Number(result.changes) > 0;
  }

  private mapChannel(row: Record<string, unknown>): ChannelRecord {
    return {
      channel_id: String(row.channel_id),
      name: String(row.name),
      kind: String(row.kind) as ChannelKind,
      managed: Boolean(row.managed),
      autostart: Boolean(row.autostart),
      paused: Boolean(row.paused),
      service_name: typeof row.service_name === 'string' ? row.service_name : null,
      state_directory: typeof row.state_directory === 'string' ? row.state_directory : null,
      config: parseJson<Record<string, unknown>>(row.config_json, {}),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    };
  }

  enqueueCommand(
    targetInstance: string,
    action: ControlCommandAction,
    payload: Record<string, unknown> = {},
  ): ControlCommandRecord {
    const timestamp = this.now();
    const commandId = `cmd_${randomBytes(12).toString('hex')}`;
    this.db.prepare(`
      INSERT INTO control_commands (command_id, target_instance, action, payload_json, status, result_json, created_at, completed_at)
      VALUES (?, ?, ?, ?, 'pending', NULL, ?, NULL)
    `).run(commandId, targetInstance, action, JSON.stringify(payload), timestamp);
    return {
      command_id: commandId,
      target_instance: targetInstance,
      action,
      payload,
      status: 'pending',
      result: null,
      created_at: timestamp,
      completed_at: null,
    };
  }

  listPendingCommands(backendInstance: string): ControlCommandRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM control_commands WHERE target_instance = ? AND status = 'pending' ORDER BY created_at ASC LIMIT 32",
    ).all(backendInstance) as Record<string, unknown>[];
    return rows.map(row => this.mapCommand(row));
  }

  completeCommand(commandId: string, status: 'acked' | 'failed', result?: Record<string, unknown>): void {
    this.db.prepare(
      'UPDATE control_commands SET status = ?, result_json = ?, completed_at = ? WHERE command_id = ?',
    ).run(status, result ? JSON.stringify(result) : null, this.now(), commandId);
  }

  listRecentCommands(limit = 50): ControlCommandRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM control_commands ORDER BY created_at DESC LIMIT ?',
    ).all(Math.max(1, Math.min(200, limit))) as Record<string, unknown>[];
    return rows.map(row => this.mapCommand(row));
  }

  private mapCommand(row: Record<string, unknown>): ControlCommandRecord {
    return {
      command_id: String(row.command_id),
      target_instance: String(row.target_instance),
      action: String(row.action) as ControlCommandAction,
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
      status: String(row.status) as ControlCommandRecord['status'],
      result: typeof row.result_json === 'string' ? parseJson<Record<string, unknown> | null>(row.result_json, null) : null,
      created_at: Number(row.created_at),
      completed_at: typeof row.completed_at === 'number' ? row.completed_at : null,
    };
  }

  upsertInstance(instance: InstanceRecord): void {
    this.db.prepare(`
      INSERT INTO instances (
        backend_instance, channel_id, channel_name, transport, owner_hash, pid,
        started_at, last_heartbeat_at, status, http_in_flight, http_auth_failures,
        providers_json, update_status_json, metrics_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(backend_instance) DO UPDATE SET
        channel_id = excluded.channel_id,
        channel_name = excluded.channel_name,
        transport = excluded.transport,
        owner_hash = excluded.owner_hash,
        pid = excluded.pid,
        last_heartbeat_at = excluded.last_heartbeat_at,
        status = excluded.status,
        http_in_flight = excluded.http_in_flight,
        http_auth_failures = excluded.http_auth_failures,
        providers_json = excluded.providers_json,
        update_status_json = excluded.update_status_json,
        metrics_json = excluded.metrics_json
    `).run(
      instance.backend_instance,
      instance.channel_id,
      instance.channel_name,
      instance.transport,
      instance.owner_hash,
      instance.pid,
      instance.started_at,
      instance.last_heartbeat_at,
      instance.status,
      instance.http_in_flight,
      instance.http_auth_failures,
      JSON.stringify(instance.providers),
      instance.update_status ? JSON.stringify(instance.update_status) : null,
      JSON.stringify(instance.metrics),
    );
  }

  markInstanceOffline(backendInstance: string): void {
    const timestamp = this.now();
    this.withTransaction(() => {
      this.db.prepare("UPDATE instances SET status = 'offline', last_heartbeat_at = ?, http_in_flight = 0 WHERE backend_instance = ?")
        .run(timestamp, backendInstance);
      this.db.prepare('DELETE FROM active_contexts WHERE backend_instance = ?').run(backendInstance);
      this.db.prepare('DELETE FROM active_jobs WHERE backend_instance = ?').run(backendInstance);
      this.db.prepare('DELETE FROM downstream_connections WHERE backend_instance = ?').run(backendInstance);
      this.db.prepare("UPDATE requests SET status = 'aborted', error_code = COALESCE(error_code, 'INSTANCE_OFFLINE'), finished_at = ?, duration_ms = MAX(0, ? - started_at) WHERE backend_instance = ? AND status = 'running'")
        .run(timestamp, timestamp, backendInstance);
    });
  }

  syncInstanceSnapshot(
    instance: InstanceRecord,
    details: {
      contexts: ActiveContextRow[];
      jobs: ActiveJobRow[];
      downstream: DownstreamConnectionRow[];
    },
  ): void {
    this.withTransaction(() => {
      this.upsertInstance(instance);
      this.db.prepare('DELETE FROM active_contexts WHERE backend_instance = ?').run(instance.backend_instance);
      const insertCtx = this.db.prepare(`
        INSERT OR REPLACE INTO active_contexts (
          context_id, backend_instance, channel_id, task, cwd, state, docs_required, docs_complete, expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const ctx of details.contexts) {
        insertCtx.run(
          ctx.context_id, ctx.backend_instance, ctx.channel_id, ctx.task, ctx.cwd,
          ctx.state, ctx.docs_required, ctx.docs_complete, ctx.expires_at, ctx.updated_at,
        );
      }

      this.db.prepare('DELETE FROM active_jobs WHERE backend_instance = ?').run(instance.backend_instance);
      const insertJob = this.db.prepare(`
        INSERT OR REPLACE INTO active_jobs (
          job_id, backend_instance, channel_id, context_id, operation_id, tool, executable, cwd,
          lifetime, status, pid, stdout_bytes, stderr_bytes, started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const job of details.jobs) {
        insertJob.run(
          job.job_id, job.backend_instance, job.channel_id, job.context_id, job.operation_id,
          job.tool, job.executable, job.cwd, job.lifetime, job.status, job.pid,
          job.stdout_bytes, job.stderr_bytes, job.started_at, job.updated_at,
        );
      }

      this.db.prepare('DELETE FROM downstream_connections WHERE backend_instance = ?').run(instance.backend_instance);
      const insertDownstream = this.db.prepare(`
        INSERT OR REPLACE INTO downstream_connections (
          connection_id, backend_instance, channel_id, server_id, instance_id,
          project_root, protocol_version, tool_count, connected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const conn of details.downstream) {
        insertDownstream.run(
          conn.connection_id, conn.backend_instance, conn.channel_id, conn.server_id,
          conn.instance_id, conn.project_root, conn.protocol_version, conn.tool_count, conn.connected_at,
        );
      }
    });
  }

  listInstances(includeOffline = true): InstanceRecord[] {
    const sql = includeOffline
      ? 'SELECT * FROM instances ORDER BY CASE status WHEN \'online\' THEN 0 WHEN \'paused\' THEN 1 WHEN \'draining\' THEN 2 ELSE 3 END, last_heartbeat_at DESC'
      : "SELECT * FROM instances WHERE status != 'offline' ORDER BY last_heartbeat_at DESC";
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    return rows.map(row => ({
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      channel_name: String(row.channel_name),
      transport: String(row.transport) as TransportKind,
      owner_hash: String(row.owner_hash),
      pid: Number(row.pid),
      started_at: Number(row.started_at),
      last_heartbeat_at: Number(row.last_heartbeat_at),
      status: String(row.status) as InstanceStatus,
      http_in_flight: Number(row.http_in_flight ?? 0),
      http_auth_failures: Number(row.http_auth_failures ?? 0),
      providers: parseJson<Record<string, boolean>>(row.providers_json, {}),
      update_status: typeof row.update_status_json === 'string'
        ? parseJson<Record<string, unknown> | null>(row.update_status_json, null)
        : null,
      metrics: parseJson<InstanceMetrics>(row.metrics_json, {
        active_contexts: 0, live_jobs: 0, queued_jobs: 0, active_run_slots: 0,
        max_concurrent_runs: 4, downstream_mcp: 0, codex_watches: 0, retained_bytes: 0, in_flight_tools: 0,
      }),
    }));
  }

  listActiveContexts(channelId?: string): ActiveContextRow[] {
    const rows = (channelId
      ? this.db.prepare('SELECT * FROM active_contexts WHERE channel_id = ? ORDER BY updated_at DESC').all(channelId)
      : this.db.prepare('SELECT * FROM active_contexts ORDER BY updated_at DESC').all()
    ) as Record<string, unknown>[];
    return rows.map(row => ({
      context_id: String(row.context_id),
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      task: String(row.task),
      cwd: String(row.cwd),
      state: String(row.state) as ActiveContextRow['state'],
      docs_required: Number(row.docs_required ?? 0),
      docs_complete: Number(row.docs_complete ?? 0),
      expires_at: Number(row.expires_at),
      updated_at: Number(row.updated_at),
    }));
  }

  listActiveJobs(channelId?: string): ActiveJobRow[] {
    const rows = (channelId
      ? this.db.prepare('SELECT * FROM active_jobs WHERE channel_id = ? ORDER BY started_at DESC').all(channelId)
      : this.db.prepare('SELECT * FROM active_jobs ORDER BY started_at DESC').all()
    ) as Record<string, unknown>[];
    return rows.map(row => ({
      job_id: String(row.job_id),
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      context_id: String(row.context_id),
      operation_id: String(row.operation_id),
      tool: String(row.tool),
      executable: String(row.executable),
      cwd: String(row.cwd),
      lifetime: String(row.lifetime),
      status: String(row.status),
      pid: typeof row.pid === 'number' ? row.pid : null,
      stdout_bytes: Number(row.stdout_bytes ?? 0),
      stderr_bytes: Number(row.stderr_bytes ?? 0),
      started_at: Number(row.started_at),
      updated_at: Number(row.updated_at),
    }));
  }

  listDownstreamConnections(channelId?: string): DownstreamConnectionRow[] {
    const rows = (channelId
      ? this.db.prepare('SELECT * FROM downstream_connections WHERE channel_id = ? ORDER BY connected_at DESC').all(channelId)
      : this.db.prepare('SELECT * FROM downstream_connections ORDER BY connected_at DESC').all()
    ) as Record<string, unknown>[];
    return rows.map(row => ({
      connection_id: String(row.connection_id),
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      server_id: String(row.server_id),
      instance_id: String(row.instance_id),
      project_root: String(row.project_root),
      protocol_version: String(row.protocol_version),
      tool_count: Number(row.tool_count ?? 0),
      connected_at: Number(row.connected_at),
    }));
  }

  recordRequestStart(input: RequestStartInput): void {
    this.db.prepare(`
      INSERT INTO requests (
        request_id, backend_instance, channel_id, channel_name, transport,
        tool, action, context_id, operation_id, target_summary, status, error_code,
        started_at, finished_at, duration_ms, args_preview, result_preview, response_bytes, has_images
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.request_id,
      input.backend_instance,
      input.channel_id,
      input.channel_name,
      input.transport,
      input.tool,
      input.action,
      input.context_id,
      input.operation_id,
      input.target_summary,
      input.status ?? 'running',
      input.error_code ?? null,
      input.started_at,
      input.finished_at ?? null,
      input.duration_ms ?? null,
      input.args_preview,
      input.result_preview ?? null,
      input.response_bytes ?? 0,
      input.has_images ? 1 : 0,
    );
  }

  recordRequestFinish(input: RequestFinishInput): void {
    this.db.prepare(`
      UPDATE requests SET
        status = ?,
        error_code = ?,
        finished_at = ?,
        duration_ms = ?,
        result_preview = ?,
        response_bytes = ?,
        has_images = ?
      WHERE request_id = ?
    `).run(
      input.status,
      input.error_code,
      input.finished_at,
      input.duration_ms,
      input.result_preview,
      input.response_bytes,
      input.has_images ? 1 : 0,
      input.request_id,
    );
  }

  listRequests(filter: RequestFilter = {}): RequestRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.channelId) {
      clauses.push('channel_id = ?');
      params.push(filter.channelId);
    }
    if (filter.status === 'errors') {
      clauses.push("status IN ('error', 'blocked_paused', 'blocked_frozen', 'aborted')");
    } else if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.tool) {
      clauses.push('tool = ?');
      params.push(filter.tool);
    }
    if (filter.beforeSeq !== undefined) {
      clauses.push('seq < ?');
      params.push(filter.beforeSeq);
    }
    if (filter.afterSeq !== undefined) {
      clauses.push('seq > ?');
      params.push(filter.afterSeq);
    }
    if (filter.search) {
      const pattern = `%${filter.search}%`;
      clauses.push('(tool LIKE ? OR action LIKE ? OR target_summary LIKE ? OR context_id LIKE ? OR error_code LIKE ? OR channel_name LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
    const order = filter.afterSeq !== undefined ? 'ORDER BY seq ASC' : 'ORDER BY seq DESC';
    const rows = this.db.prepare(`SELECT * FROM requests ${where} ${order} LIMIT ?`).all(...params, limit) as Record<string, unknown>[];
    return rows.map(row => this.mapRequest(row));
  }

  getRequest(requestId: string): RequestRecord | undefined {
    const row = this.db.prepare('SELECT * FROM requests WHERE request_id = ?').get(requestId) as Record<string, unknown> | undefined;
    return row ? this.mapRequest(row) : undefined;
  }

  countRequests(): number {
    const row = this.db.prepare('SELECT count(*) AS total FROM requests').get() as Record<string, unknown> | undefined;
    return Number(row?.total ?? 0);
  }

  private mapRequest(row: Record<string, unknown>): RequestRecord {
    return {
      seq: Number(row.seq),
      request_id: String(row.request_id),
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      channel_name: String(row.channel_name),
      transport: String(row.transport) as TransportKind,
      tool: String(row.tool),
      action: typeof row.action === 'string' ? row.action : null,
      context_id: typeof row.context_id === 'string' ? row.context_id : null,
      operation_id: typeof row.operation_id === 'string' ? row.operation_id : null,
      target_summary: typeof row.target_summary === 'string' ? row.target_summary : null,
      status: String(row.status) as RequestStatus,
      error_code: typeof row.error_code === 'string' ? row.error_code : null,
      started_at: Number(row.started_at),
      finished_at: typeof row.finished_at === 'number' ? row.finished_at : null,
      duration_ms: typeof row.duration_ms === 'number' ? row.duration_ms : null,
      args_preview: String(row.args_preview ?? '{}'),
      result_preview: typeof row.result_preview === 'string' ? row.result_preview : null,
      response_bytes: Number(row.response_bytes ?? 0),
      has_images: Boolean(row.has_images),
    };
  }

  prune(options: {
    staleHeartbeatMs?: number;
    forceOfflineMs?: number;
    offlineRetentionMs?: number;
    isPidAlive?: (pid: number) => boolean;
  } = {}): { markedOffline: number; prunedRequests: number; prunedInstances: number; prunedCommands: number } {
    const timestamp = this.now();
    const staleMs = options.staleHeartbeatMs ?? DEFAULT_STALE_HEARTBEAT_MS;
    const forceMs = options.forceOfflineMs ?? DEFAULT_FORCE_OFFLINE_MS;
    const offlineRetainMs = options.offlineRetentionMs ?? 24 * 60 * 60 * 1000;
    const isPidAlive = options.isPidAlive ?? defaultPidAlive;
    let markedOffline = 0;
    let prunedRequests = 0;
    let prunedInstances = 0;
    let prunedCommands = 0;

    this.withTransaction(() => {
      const liveRows = this.db.prepare(
        "SELECT backend_instance, pid, last_heartbeat_at FROM instances WHERE status != 'offline'",
      ).all() as Record<string, unknown>[];
      for (const row of liveRows) {
        const age = timestamp - Number(row.last_heartbeat_at);
        const pid = Number(row.pid);
        if (age >= forceMs || (age >= staleMs && !isPidAlive(pid))) {
          const id = String(row.backend_instance);
          this.db.prepare("UPDATE instances SET status = 'offline', http_in_flight = 0 WHERE backend_instance = ?").run(id);
          this.db.prepare('DELETE FROM active_contexts WHERE backend_instance = ?').run(id);
          this.db.prepare('DELETE FROM active_jobs WHERE backend_instance = ?').run(id);
          this.db.prepare('DELETE FROM downstream_connections WHERE backend_instance = ?').run(id);
          this.db.prepare("UPDATE requests SET status = 'aborted', error_code = COALESCE(error_code, 'INSTANCE_LOST'), finished_at = ?, duration_ms = MAX(0, ? - started_at) WHERE backend_instance = ? AND status = 'running'")
            .run(timestamp, timestamp, id);
          markedOffline++;
        }
      }

      const cutoff = timestamp - this.retentionMs;
      prunedRequests += Number(this.db.prepare(
        "DELETE FROM requests WHERE status != 'running' AND started_at < ?",
      ).run(cutoff).changes);

      const countRow = this.db.prepare('SELECT count(*) AS total FROM requests').get() as Record<string, unknown> | undefined;
      const total = Number(countRow?.total ?? 0);
      if (total > this.maxRequests) {
        const overflow = total - this.maxRequests;
        prunedRequests += Number(this.db.prepare(`
          DELETE FROM requests WHERE seq IN (
            SELECT seq FROM requests WHERE status != 'running' ORDER BY seq ASC LIMIT ?
          )
        `).run(overflow).changes);
      }

      prunedInstances = Number(this.db.prepare(
        "DELETE FROM instances WHERE status = 'offline' AND last_heartbeat_at < ?",
      ).run(timestamp - offlineRetainMs).changes);

      prunedCommands = Number(this.db.prepare(
        "DELETE FROM control_commands WHERE status != 'pending' AND created_at < ?",
      ).run(timestamp - offlineRetainMs).changes);
    });

    return { markedOffline, prunedRequests, prunedInstances, prunedCommands };
  }
}
