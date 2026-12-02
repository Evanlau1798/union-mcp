import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function removeSpoolFiles(files: Iterable<string>): void {
  for (const file of files) {
    try { unlinkSync(file); } catch { /* Empty or expired spools are cleaned up on a best-effort basis. */ }
  }
}

export function createSpoolFiles(directory: string, outputId: string) {
  const files = {
    combined: path.join(directory, `${outputId}.combined.log`),
    stdout: path.join(directory, `${outputId}.stdout.log`),
    stderr: path.join(directory, `${outputId}.stderr.log`),
  };
  const created: string[] = [];
  try {
    for (const file of Object.values(files)) {
      writeFileSync(file, '', { flag: 'wx' });
      created.push(file);
    }
    return files;
  } catch (error) {
    removeSpoolFiles(created);
    throw error;
  }
}

export function hashFileStreaming(file: string): string {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(64 * 1024);
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      hash.update(chunk.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

export function readSpoolRange(file: string, start: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const count = readSync(fd, buffer, offset, length - offset, start + offset);
      if (count === 0) break;
      offset += count;
    }
    return buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}
