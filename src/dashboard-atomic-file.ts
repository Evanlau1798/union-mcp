import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function writeAtomicUtf8(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flush: true });
    renameSync(temp, filePath);
  } finally {
    try { unlinkSync(temp); } catch { /* Consumed by rename. */ }
  }
}
