import type { DatabaseSync } from 'node:sqlite';
import type { ObservableHost } from './telemetry-types.js';

type Lookup = NonNullable<ObservableHost['inspectJob']>;
type Job = NonNullable<ReturnType<Lookup>>;

export function dispatchedJob(data: Record<string, unknown>): string | undefined {
  if (data.deduplicated !== false || (data.status !== 'running' && data.status !== 'queued')) return;
  return typeof data.job_id === 'string' ? data.job_id : undefined;
}

export function migrateJobTiming(db: DatabaseSync) {
  const columns = db.prepare('PRAGMA table_info(requests)').all();
  for (const [name, type] of [['job_id', 'TEXT'], ['first_response_ms', 'INTEGER'], ['job_status', 'TEXT']]) {
    if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE requests ADD COLUMN ${name} ${type}`);
  }
}

type Row = Record<string, unknown>;
function settle(db: DatabaseSync, row: Row, job: Job | undefined) {
  if (!job || job.backend_instance !== row.backend_instance || job.context_id !== row.context_id ||
      job.operation_id !== row.operation_id || job.job_id !== row.job_id) return;
  const start = Number(row.started_at);
  const first = Number(row.first_response_ms ?? row.duration_ms);
  if (job.created_at < start || job.created_at > start + first || job.updated_at < job.created_at) return;
  if (job.status === 'running' || job.status === 'queued' || job.status === 'orphaned') return;
  const status = job.status === 'completed' ? 'completed' : job.status === 'cancelled' ? 'aborted' : 'error';
  const end = Math.max(start + first, job.updated_at);
  db.prepare(`
    UPDATE requests SET status=?, error_code=?, finished_at=?, duration_ms=?,
      first_response_ms=?, job_status=?, job_id=?
    WHERE request_id=? AND job_status IS NULL
  `).run(status, status === 'completed' ? null : 'JOB_' + job.status.toUpperCase(),
    end, end - start, first, job.status, job.job_id, String(row.request_id));
}

// Run in the same transaction that replaces active_jobs. No intermediate
// snapshot can lose the job and fall back to its short dispatch receipt.
export function settleJobs(db: DatabaseSync, backend: string, lookup: Lookup) {
  const pending = db.prepare(`
    SELECT request_id, backend_instance, context_id, operation_id, job_id, started_at, first_response_ms
    FROM requests WHERE status='running' AND backend_instance=? AND job_id IS NOT NULL
  `).all(backend);
  for (const row of pending) settle(db, row, lookup(String(row.job_id)));
}

// Only original, verifiable submissions can be repaired after an upgrade.
// A truncated preview or an orphaned job has no authoritative end time.
export function recoverJobs(db: DatabaseSync, channel: string, lookup: Lookup) {
  const candidates = db.prepare(`
    SELECT request_id, backend_instance, context_id, operation_id, job_id, started_at,
      duration_ms, first_response_ms, result_preview
    FROM requests WHERE channel_id=? AND job_status IS NULL
      AND (tool='run' OR (tool='browser_use' AND action='run'))
      AND (job_id IS NOT NULL OR (status='completed' AND result_preview IS NOT NULL))
  `);
  for (const row of candidates.iterate(channel)) {
    if (!row.job_id) {
      let data;
      try { data = JSON.parse(String(row.result_preview)); } catch { continue; }
      if (!data || typeof data !== 'object') continue;
      row.job_id = dispatchedJob(data) ?? null;
    }
    if (row.job_id) settle(db, row, lookup(String(row.job_id)));
  }
}
