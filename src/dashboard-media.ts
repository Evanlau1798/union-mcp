import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';

export const policySchema = z
  .object({
    enabled: z.boolean(),
    hours: z.number().int().min(1).max(24),
    capacity_mb: z.number().int().min(16).max(2048),
    slow_ms: z.number().int().min(1).max(3600000),
  })
  .strict();
export type MediaPolicy = z.infer<typeof policySchema>;
export type ImageBlock = { data: string; mimeType: string };
const maxBytes = 16 * 1024 * 1024;
const maxPending = 64 * 1024 * 1024;

// Only the wrapped key crosses process boundaries. Neither key is passed in argv.
export function dpapi(input: Buffer, operation: 'Protect' | 'Unprotect'): Promise<Buffer> {
  const script =
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' +
    operation +
    '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  return new Promise((resolve, reject) => {
    const child = execFile(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000, maxBuffer: 8192 },
      (err, output) => (err ? reject(Error('DPAPI failed')) : resolve(Buffer.from(output.trim(), 'base64'))),
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(input.toString('base64'));
  });
}

export function validImage(b: Buffer, type: string, maxSide=Infinity) {
  if (b.length < 24 || b.length > maxBytes) return false;
  const size = (w: number, h: number) => w > 0 && h > 0 && w <= maxSide && h <= maxSide && w * h <= 40000000;
  if (type === 'image/png')
    return (
      b.toString('hex', 0, 8) === '89504e470d0a1a0a' && b.toString('ascii', 12, 16) === 'IHDR' && size(b.readUInt32BE(16), b.readUInt32BE(20))
    );
  if (type === 'image/webp' && b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    switch (b.toString('ascii', 12, 16)) {
      case 'VP8X':
        return !(b[20] & 2) && size(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
      case 'VP8 ':
        return size(b.readUInt16LE(26) & 16383, b.readUInt16LE(28) & 16383);
      case 'VP8L':
        return size(1 + (b.readUInt16LE(21) & 16383), 1 + ((b.readUInt32LE(21) >>> 14) & 16383));
    }
  }
  if (type === 'image/jpeg' && b.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < b.length && b[i] === 255;) {
      if ([192, 193, 194].includes(b[i + 1])) return size(b.readUInt16BE(i + 5), b.readUInt16BE(i + 7));
      const length = b.readUInt16BE(i + 2);
      if (length < 2) break;
      i += length + 2;
    }
  }
  return false;
}

export class DashboardMedia {
  private pending = 0;
  private key?: { generation: number; value: Promise<Buffer> };
  constructor(
    private db: DatabaseSync,
    private now: () => number,
    private work = false,
  ) {
    db.exec(
      'CREATE TABLE IF NOT EXISTS media_policy(id INTEGER PRIMARY KEY,settings TEXT,wrapped BLOB,generation INTEGER DEFAULT 0);' +
        "INSERT OR IGNORE INTO media_policy(id,settings) VALUES(1,'" +
        JSON.stringify({ enabled: true, hours: 24, capacity_mb: 512, slow_ms: 2000 }) +
        "');" +
        'CREATE TABLE IF NOT EXISTS request_images(id INTEGER PRIMARY KEY AUTOINCREMENT,request_id TEXT,ordinal INTEGER,direction TEXT,mime TEXT,created INTEGER,bytes INTEGER,payload BLOB,UNIQUE(request_id,ordinal));' +
        'CREATE INDEX IF NOT EXISTS images_time ON request_images(created);' +
        'CREATE TABLE IF NOT EXISTS media_cleanup(id INTEGER PRIMARY KEY,token BLOB NOT NULL);' +
        'CREATE TRIGGER IF NOT EXISTS track_image_deletion AFTER DELETE ON request_images BEGIN REPLACE INTO media_cleanup VALUES(1,randomblob(16)); END;' +
        (work ? 'CREATE TRIGGER IF NOT EXISTS discard_work_images AFTER DELETE ON messages BEGIN DELETE FROM request_images WHERE request_id=old.image_id; END;'
          : 'CREATE TRIGGER IF NOT EXISTS discard_images AFTER DELETE ON requests BEGIN DELETE FROM request_images WHERE request_id=old.request_id; END;'),
    );
  }
  private async loadKey(generation: number) {
    const read = () =>
      this.db.prepare('SELECT wrapped FROM media_policy WHERE id=1 AND generation=?').get(generation)?.wrapped as Uint8Array | null;
    let wrapped = read();
    if (!wrapped) {
      const key = randomBytes(32);
      const encrypted = await dpapi(key, 'Protect');
      if (
        this.db.prepare('UPDATE media_policy SET wrapped=? WHERE id=1 AND wrapped IS NULL AND generation=?').run(encrypted, generation).changes
      )
        return key;
      key.fill(0);
      wrapped = read();
    }
    if (!wrapped) throw Error('Image policy changed');
    return dpapi(Buffer.from(wrapped), 'Unprotect');
  }
  private forgetKey() {
    void this.key?.value.then(
      (key) => key.fill(0),
      () => {},
    );
    this.key = undefined;
  }
  private getKey(generation: number) {
    if (this.key?.generation !== generation) {
      this.forgetKey();
      const value = this.loadKey(generation).catch((err) => {
        if (this.key?.value === value) this.key = undefined;
        throw err;
      });
      this.key = { generation, value };
    }
    return this.key.value;
  }
  policy(): MediaPolicy {
    return JSON.parse(String(this.db.prepare('SELECT settings FROM media_policy WHERE id=1').get()!.settings));
  }
  usage() {
    return Number(this.db.prepare('SELECT sum(bytes) AS used FROM request_images').get()?.used ?? 0);
  }
  update(policy: MediaPolicy) {
    this.db.prepare('UPDATE media_policy SET settings=?,generation=generation+1 WHERE id=1').run(JSON.stringify(policySchema.parse(policy)));
    this.prune();
    this.checkpoint();
  }
  clear() {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(
        'UPDATE media_policy SET generation=generation+1,wrapped=NULL; DELETE FROM request_images;' +
          'REPLACE INTO media_cleanup VALUES(1,randomblob(16)); COMMIT',
      );
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.forgetKey();
    return this.checkpoint();
  }
  // The deletion and its retry token commit together. Never acknowledge a newer deletion from a concurrent writer.
  checkpoint() {
    const pending = this.db.prepare('SELECT token FROM media_cleanup WHERE id=1').get();
    if (!pending) return true;
    if (this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy !== 0) return false;
    this.db.prepare('DELETE FROM media_cleanup WHERE id=1 AND token=?').run(pending.token);
    return true;
  }
  prune() {
    const policy = this.policy();
    this.db.prepare('DELETE FROM request_images WHERE created<=?').run(this.now() - policy.hours * 3600000);
    const limit = policy.capacity_mb * 1048576;
    if (this.usage() > limit) {
      this.db
        .prepare(
          'DELETE FROM request_images WHERE id IN (SELECT id FROM (SELECT id,sum(bytes) OVER (ORDER BY created DESC,id DESC) total FROM request_images) WHERE total>?)',
        )
        .run(limit);
    }
  }
  private allowed(id: string) {
    if (this.work) return this.db.prepare("SELECT generation FROM media_policy JOIN messages ON image_id=? WHERE json_extract(settings,'$.enabled')").get(id)?.generation;
    return this.db
      .prepare(
        "SELECT generation FROM media_policy JOIN requests r ON r.request_id=? LEFT JOIN channels c ON c.channel_id=r.channel_id WHERE json_extract(settings,'$.enabled') AND coalesce(json_extract(c.config_json,'$.monitoring.images'),1)",
      )
      .get(id)?.generation;
  }
  async save(id: string, direction: 'input' | 'output', images: ImageBlock[]) {
    if (!images.length) return;
    const generation = this.allowed(id);
    if (generation === undefined) return;
    const created = this.now();
    const cost = images.reduce((sum, image) => sum + image.data.length, 0);
    if (cost + this.pending > maxPending) return;
    this.pending += cost;
    try {
      const key = await this.getKey(Number(generation));
      for (const { data, mimeType } of images) {
        if (data.length > Math.ceil(maxBytes / 3) * 4) continue;
        const b = Buffer.from(data, 'base64');
        if (!validImage(b, mimeType)) continue;
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        this.db.exec('BEGIN IMMEDIATE');
        try {
          if (this.allowed(id) === generation) {
            const ordinal = Number(this.db.prepare('SELECT coalesce(max(ordinal),-1)+1 n FROM request_images WHERE request_id=?').get(id)!.n);
            cipher.setAAD(Buffer.from(JSON.stringify([id, ordinal, direction, mimeType, created])));
            const encrypted = Buffer.concat([iv, cipher.update(b), cipher.final(), cipher.getAuthTag()]);
            this.db
              .prepare('INSERT INTO request_images(request_id,ordinal,direction,mime,created,bytes,payload) VALUES(?,?,?,?,?,?,?)')
              .run(id, ordinal, direction, mimeType, created, encrypted.length, encrypted);
            this.prune();
          }
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
      }
      this.checkpoint();
    } finally {
      this.pending -= cost;
    }
  }
  list(id: string) {
    return this.db
      .prepare(
        'SELECT ordinal,direction,mime,bytes-28 AS bytes FROM request_images WHERE request_id=? AND created>? ORDER BY direction,ordinal',
      )
      .all(id, this.now() - this.policy().hours * 3600000);
  }
  async get(id: string, ordinal: number) {
    const generation = this.db.prepare('SELECT generation FROM media_policy WHERE wrapped IS NOT NULL').get()?.generation;
    if (generation === undefined) return;
    const key = await this.getKey(Number(generation));
    const row = this.db
      .prepare('SELECT * FROM request_images WHERE request_id=? AND ordinal=? AND created>? AND (SELECT generation FROM media_policy)=?')
      .get(id, ordinal, this.now() - this.policy().hours * 3600000, generation);
    if (!row) return;
    const b = Buffer.from(row.payload as Uint8Array);
    const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([id, ordinal, row.direction, row.mime, row.created])));
    decipher.setAuthTag(b.subarray(-16));
    const data = Buffer.concat([decipher.update(b.subarray(12, -16)), decipher.final()]);
    return { mime: String(row.mime), data };
  }
}
