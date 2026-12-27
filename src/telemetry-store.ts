import {randomBytes} from 'node:crypto';
import {TelemetryDatabase} from './telemetry-database.js';
import { recoverJobs, settleJobs } from './telemetry-jobs.js';
import type { ObservableHost } from './telemetry-types.js';
export type * from './telemetry-types.js';
import type {ChannelKind,TransportKind,InstanceStatus,ControlCommandAction,ControlStateRecord,ControlStatus,ChannelRecord,ChannelUpsertInput,ControlCommandRecord,InstanceMetrics,InstanceRecord,ActiveContextRow,ActiveJobRow,DownstreamConnectionRow} from './telemetry-types.js';
function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw) as T; }
  catch { return fallback; }
}

export class TelemetryStore extends TelemetryDatabase {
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
    const rows = this.db.prepare("SELECT * FROM channels ORDER BY coalesce(json_extract(config_json,'$.monitoring.pinned'),0) DESC, channel_id").all() as Record<string, unknown>[];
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
      this.abortRequests(backendInstance, 'INSTANCE_OFFLINE', timestamp);
    });
  }

  recoverJobTiming(channel: string, host: ObservableHost): void {
    if (host.inspectJob) recoverJobs(this.db, channel, host.inspectJob.bind(host));
  }

  syncInstanceSnapshot(
    instance: InstanceRecord,
    details: {
      contexts: ActiveContextRow[];
      jobs: ActiveJobRow[];
      downstream: DownstreamConnectionRow[];
    },
    host?: ObservableHost,
  ): void {
    this.withTransaction(() => {
      if (host?.inspectJob) settleJobs(this.db, instance.backend_instance, host.inspectJob.bind(host));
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
          lifetime, status, pid, stdout_bytes, stderr_bytes, started_at, updated_at, bot_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const job of details.jobs) {
        insertJob.run(
          job.job_id, job.backend_instance, job.channel_id, job.context_id, job.operation_id,
          job.tool, job.executable, job.cwd, job.lifetime, job.status, job.pid,
          job.stdout_bytes, job.stderr_bytes, job.started_at, job.updated_at, job.bot_id ?? null,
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

  // Reuse the dashboard's existing snapshot. Do not run retention or take a
  // write lock on every tick when the workers are healthy.
  refreshLiveInstances(immediate = false): InstanceRecord[] {
    const live = this.listInstances(false);
    return this.reconcileWorkers(live, immediate) ? this.listInstances(false) : live;
  }

  listInstances(includeOffline = true): InstanceRecord[] {
    const sql = `SELECT i.*,coalesce(c.name,i.channel_name) channel_label FROM instances i LEFT JOIN channels c USING(channel_id)
      ${includeOffline?'':"WHERE status!='offline'"} ORDER BY coalesce(json_extract(c.config_json,'$.monitoring.pinned'),0) DESC,i.channel_id,i.backend_instance`;
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    return rows.map(row => ({
      backend_instance: String(row.backend_instance),
      channel_id: String(row.channel_id),
      channel_name: String(row.channel_label??row.channel_name),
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
      ...(typeof row.bot_id === 'string' && {bot_id: row.bot_id}),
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

}
