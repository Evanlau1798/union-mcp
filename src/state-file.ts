import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';

export class StateFile {
  private revision: string | null = null;

  constructor(readonly path: string) {}

  load(): string | null {
    const contents = this.read();
    this.revision = contents === null ? null : sha256(contents);
    return contents;
  }

  write(contents: string): void {
    // OS-managed SQLite locks disappear on process death; the receipt format remains JSON.
    const lock = new DatabaseSync(`${this.path}.lock.sqlite`);
    const temp = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      try { lock.exec('BEGIN EXCLUSIVE'); }
      catch (error) {
        if ([5, 6].includes((error as { errcode?: number }).errcode ?? 0)) {
          throw new UnionError('STATE_CONFLICT', 'The durable state lock is already held.');
        }
        throw error;
      }
      this.clearLegacyLock();
      const current = this.read();
      if ((current === null ? null : sha256(current)) !== this.revision) {
        throw new UnionError('STATE_CONFLICT', 'Durable state changed in another host; reopen this host before starting new work.');
      }
      writeFileSync(temp, contents, { encoding: 'utf8', mode: 0o600, flush: true });
      renameSync(temp, this.path);
      this.revision = sha256(contents);
    } finally {
      try { lock.close(); } catch { /* A cleanup error cannot roll back a state file already replaced. */ }
      try { unlinkSync(temp); } catch { /* The replacement usually consumed the temporary file. */ }
    }
  }

  private clearLegacyLock(): void {
    const file = `${this.path}.lock`;
    let owner: string;
    try { owner = readFileSync(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const pid = /^\d+$/.test(owner) ? Number(owner) : 0;
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') { unlinkSync(file); return; }
      }
    }
    throw new UnionError('STATE_CONFLICT', 'A legacy state lock has a live or unverified owner; stop and verify the old host before recovery.', { lock_file: file });
  }

  private read(): string | null {
    try { return readFileSync(this.path, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}
