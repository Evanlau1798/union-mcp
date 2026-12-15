import { unlinkSync } from 'node:fs';
import { UnionError } from './errors.js';
import type { JobRecord } from './store.js';

export class JobIndex {
  readonly active = new Set<JobRecord>();
  private pending = new Map<JobRecord, number>();
  private next = Infinity;

  track(job: JobRecord) {
    if (!Number.isFinite(job.expires_at)) throw new UnionError('STATE_CORRUPTED','Invalid job expiry.');
    if (job.status === 'queued' || job.status === 'running') {
      this.active.add(job);
      this.pending.delete(job);
    } else {
      this.active.delete(job);
      this.pending.set(job, job.expires_at);
      this.next = Math.min(this.next, job.expires_at);
    }
  }

  clean(now: number, forget: (job: JobRecord) => void) {
    if (now < this.next) return;
    this.next = Infinity;
    let budget = 64;
    for (const [job, deadline] of this.pending) {
      if (deadline > now) {
        this.next = Math.min(this.next, deadline);
        continue;
      }
      if (!budget--) { this.next = now; break; }
      let retry = false;
      for (const stream of ['combined','stdout','stderr'] as const) {
        try { unlinkSync(job.spool_files[stream]); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') retry = true; }
      }
      forget(job);
      if (retry) {
        this.pending.set(job, now + 30000);
        this.next = Math.min(this.next, now + 30000);
      } else this.pending.delete(job);
    }
  }
}
