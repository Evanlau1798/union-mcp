import { ConnectionChecks } from './connection-checks.js';
import type {InstanceRecord,TransportKind,RequestStatus,RequestRecord,RequestStartInput,RequestFinishInput,RequestFilter,TelemetryStoreOptions} from './telemetry-types.js';
import {activityCwd} from './dashboard-connections.js';
import {timelineSummary} from './dashboard-request-summary.js';
import {DashboardMedia} from './dashboard-media.js';
import {redactStoredPreview} from './telemetry-display-redact.js';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateJobTiming } from './telemetry-jobs.js';

const DEFAULT_MAX_REQUESTS = 10_000;
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_STALE_HEARTBEAT_MS = 15_000;
const DEFAULT_FORCE_OFFLINE_MS = 60_000;

function defaultPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Only ESRCH establishes that a worker is gone. Keep access errors inconclusive.
    return code !== 'ESRCH';
  }
}

export class TelemetryDatabase {
  readonly checks:ConnectionChecks;
  readonly media:DashboardMedia;
  public readonly dbPath: string;
  protected readonly db: DatabaseSync;
  protected readonly now: () => number;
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
    this.withTransaction(() => {
      migrateJobTiming(this.db);
      for (const table of ['requests','active_jobs']) {
        if (!this.db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'bot_id'))
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN bot_id TEXT`);
      }
    });
    this.db.function('display_redacted',value=>redactStoredPreview(String(value))??'');
    this.checks=new ConnectionChecks(this.db,this.now);
    this.media=new DashboardMedia(this.db,this.now);
  }

  private initialize(): void {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA secure_delete = ON;');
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
      CREATE INDEX IF NOT EXISTS idx_requests_finished ON requests(finished_at);
      CREATE INDEX IF NOT EXISTS idx_requests_op ON requests(operation_id) WHERE operation_id IS NOT NULL;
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

  protected withTransaction<T>(fn: () => T): T {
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

  recordRequestStart(input: RequestStartInput): void {
    this.db.prepare(`
      INSERT INTO requests (
        request_id, backend_instance, channel_id, channel_name, transport, bot_id,
        tool, action, context_id, operation_id, target_summary, status, error_code,
        started_at, finished_at, duration_ms, args_preview, result_preview, response_bytes, has_images
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.request_id,
      input.backend_instance,
      input.channel_id,
      input.channel_name,
      input.transport,
      input.bot_id ?? null,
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
        bot_id = coalesce(bot_id, ?),
        job_id = ?,
        first_response_ms = ?,
        status = ?,
        error_code = ?,
        finished_at = ?,
        duration_ms = ?,
        result_preview = ?,
        response_bytes = ?,
        has_images = max(has_images,?)
      WHERE request_id = ?
    `).run(
      input.bot_id ?? null,
      input.pendingJobId ?? null,
      input.pendingJobId ? input.duration_ms : null,
      input.pendingJobId ? 'running' : input.status,
      input.error_code,
      input.pendingJobId ? null : input.finished_at,
      input.pendingJobId ? null : input.duration_ms,
      input.result_preview,
      input.response_bytes,
      input.has_images ? 1 : 0,
      input.request_id,
    );
  }

  private requestWhere(filter:RequestFilter) {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    // The dispatch request may have returned while the same operation is still
    // executing. Keep the raw request status intact for history and diagnostics.
    const background = `(requests.status='completed' AND requests.operation_id <> '' AND EXISTS (
      SELECT 1 FROM active_jobs j JOIN instances i ON i.backend_instance=j.backend_instance
      WHERE j.backend_instance=requests.backend_instance AND j.operation_id=requests.operation_id
      AND j.bot_id IS requests.bot_id
      AND j.tool=requests.tool||coalesce('.'||requests.action,'')
      AND j.status IN ('running','queued') AND i.status <> 'offline'))`;
    if (filter.bots) clauses.push('bot_id IS NOT NULL');
    if (filter.channelId) {
      clauses.push('channel_id = ?');
      params.push(filter.channelId);
    }
    if (filter.status === 'errors') {
      clauses.push("status IN ('error', 'blocked_paused', 'blocked_frozen', 'aborted')");
    } else if (filter.activity && filter.status === 'running') {
      clauses.push(`(status='running' OR ${background})`);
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
    if(filter.images)clauses.push('has_images=1');
    if(filter.since!==undefined){
      clauses.push(filter.timeline?'(finished_at>=? OR status=\'running\')':'started_at>=?');
      params.push(filter.since);
    }
    if(filter.slow){
      const active = filter.activity ? `status='running' OR ${background}` : "status='running'";
      const elapsed = `CASE WHEN ${active} THEN ?-started_at ELSE duration_ms END`;
      clauses.push(`${elapsed}>=coalesce((SELECT json_extract(config_json,'$.monitoring.slow_ms') FROM channels c WHERE c.channel_id=requests.channel_id),?)`);
      params.push(this.now(),this.media.policy().slow_ms);
    }
    if(filter.search){
      const fields=["tool||coalesce('.'||action,'')","target_summary","context_id","error_code","channel_name",
        "(SELECT name FROM channels c WHERE c.channel_id=requests.channel_id)","display_redacted(args_preview)","display_redacted(result_preview)"];
      clauses.push('('+fields.map(field=>"instr(lower("+field+"),lower(?))>0").join(' OR ')+')');
      params.push(...fields.map(()=>filter.search!));
    }
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    return {where,params};
  }

  listRequests(filter: RequestFilter = {}): RequestRecord[] {
    const {where,params}=this.requestWhere(filter);
    const limit = Math.max(1, Math.min(filter.timeline?2000:500,Math.floor(filter.limit ?? 100)));
    const order = filter.afterSeq !== undefined ? 'ORDER BY seq ASC' : 'ORDER BY seq DESC';
    const rows = this.db.prepare(`SELECT ${filter.timeline?'seq,request_id,channel_id,channel_name,backend_instance,transport,bot_id,operation_id,tool,action,started_at,finished_at,duration_ms,status,job_status,error_code,has_images':'*'} FROM requests ${where} ${order} LIMIT ?`).all(...params, limit) as Record<string, unknown>[];
    return rows.map(row => this.mapRequest(row));
  }

  // Cache only the short, redacted projection. Fetch missing previews in one query.
  private readonly summaries = new Map<string, ReturnType<typeof timelineSummary> & {cwd:string|null}>();

  timelineRows(items: RequestRecord[]) {
    const key = (r: RequestRecord) => JSON.stringify([r.seq, r.request_id, r.status, r.finished_at]);
    const missing = items.filter(r => !this.summaries.has(key(r))).map(r => r.seq);
    if (missing.length) {
      const rows = this.db.prepare('SELECT * FROM requests WHERE seq IN (SELECT value FROM json_each(?))')
        .iterate(JSON.stringify(missing));
      for (const row of rows) {
        const r = this.mapRequest(row);
        this.summaries.set(key(r), {
          ...timelineSummary(r),
          cwd: activityCwd(r)?.slice(0, 1024) ?? null,
        });
      }
    }
    const result = items.map(({args_preview,result_preview,target_summary,context_id,...event},i) =>
      ({...event, ...this.summaries.get(key(items[i]!))}));
    while (this.summaries.size > 4000) this.summaries.delete(this.summaries.keys().next().value!);
    return result;
  }

  getRequest(requestId: string): RequestRecord | undefined {
    const row = this.db.prepare('SELECT * FROM requests WHERE request_id = ?').get(requestId) as Record<string, unknown> | undefined;
    return row ? this.mapRequest(row) : undefined;
  }

  countRequests(filter:RequestFilter={}): number {
    const {where,params}=this.requestWhere(filter);
    const row = this.db.prepare('SELECT count(*) AS total FROM requests '+where).get(...params) as Record<string, unknown> | undefined;
    return Number(row?.total ?? 0);
  }

  private mapRequest(row: Record<string, unknown>): RequestRecord {
    return {
      seq: Number(row.seq),
      ...(typeof row.bot_id === 'string' && {bot_id: row.bot_id}),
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
      first_response_ms: typeof row.first_response_ms === 'number' ? row.first_response_ms : null,
      job_status: typeof row.job_status === 'string' ? row.job_status : null,
      args_preview: String(row.args_preview ?? '{}'),
      result_preview: typeof row.result_preview === 'string' ? row.result_preview : null,
      response_bytes: Number(row.response_bytes ?? 0),
      has_images: Boolean(row.has_images),
    };
  }

  protected abortRequests(backend: string, code: string, timestamp: number): void {
    this.db.prepare(`
      UPDATE requests SET status='aborted', error_code=COALESCE(error_code, ?), finished_at=?,
        duration_ms=CASE WHEN job_id IS NULL THEN MAX(0, ? - started_at) END
      WHERE backend_instance=? AND status='running'
    `).run(code, timestamp, timestamp, backend);
  }

  private retireLostInstance(id: string, timestamp: number): void {
    this.db.prepare("UPDATE instances SET status = 'offline', http_in_flight = 0 WHERE backend_instance = ?").run(id);
    this.db.prepare('DELETE FROM active_contexts WHERE backend_instance = ?').run(id);
    this.db.prepare('DELETE FROM active_jobs WHERE backend_instance = ?').run(id);
    this.db.prepare('DELETE FROM downstream_connections WHERE backend_instance = ?').run(id);
    this.abortRequests(id, 'INSTANCE_LOST', timestamp);
  }

  protected reconcileWorkers(instances: InstanceRecord[], immediate: boolean): boolean {
    const timestamp = this.now();
    const lost = instances.filter(i =>
      (immediate || timestamp - i.last_heartbeat_at >= DEFAULT_STALE_HEARTBEAT_MS) && !defaultPidAlive(i.pid));
    if (!lost.length) return false;
    // A replacement or a new heartbeat may have been written since the snapshot.
    this.withTransaction(() => {
      const unchanged = this.db.prepare(`SELECT 1 FROM instances WHERE backend_instance = ?
        AND pid = ? AND last_heartbeat_at = ? AND status != 'offline'`);
      for (const i of lost) {
        if (unchanged.get(i.backend_instance, i.pid, i.last_heartbeat_at)) this.retireLostInstance(i.backend_instance, timestamp);
      }
    });
    return true;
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
          this.retireLostInstance(String(row.backend_instance), timestamp);
          markedOffline++;
        }
      }

      this.media.prune();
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

    this.media.checkpoint();
    return { markedOffline, prunedRequests, prunedInstances, prunedCommands };
  }
}
