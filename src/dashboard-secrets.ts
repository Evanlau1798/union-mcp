import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionError } from './errors.js';
import { absolutePath, isWithin } from './native.js';

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const WRITER_SCRIPT = fileURLToPath(new URL('../scripts/write-dpapi-secret.ps1', import.meta.url));

export type SecretStatus = {
  configured: boolean;
  updated_at: number | null;
};

export function getSecretStatus(targetPath: string): SecretStatus {
  if (!existsSync(targetPath)) return { configured: false, updated_at: null };
  try {
    const st = statSync(targetPath);
    return st.isFile() ? { configured: true, updated_at: Math.trunc(st.mtimeMs) } : { configured: false, updated_at: null };
  } catch {
    return { configured: false, updated_at: null };
  }
}

export async function writeDpapiSecret(params: {
  targetPath: string;
  allowedRoot: string;
  secret: string;
  timeoutMs?: number;
}): Promise<{ written: true; updated_at: number }> {
  if (process.platform !== 'win32') {
    throw new UnionError('UNSUPPORTED_CAPABILITY', 'Windows DPAPI secret storage requires Windows.');
  }
  const secret = params.secret.trim();
  if (!secret || secret.length > 16384) {
    throw new UnionError('INVALID_ARGUMENT', 'Secret value must be non-empty and within 16 KB.');
  }
  const resolvedRoot = path.resolve(absolutePath(params.allowedRoot));
  const resolvedTarget = path.resolve(absolutePath(params.targetPath));
  if (!isWithin(resolvedTarget, resolvedRoot) || !resolvedTarget.toLowerCase().endsWith('.dpapi')) {
    throw new UnionError('INVALID_PATH', 'Secret file path must be a .dpapi file inside the configured artifacts root.');
  }

  const timeoutMs = params.timeoutMs ?? 20_000;
  const env = {
    ...process.env,
    PSModulePath: path.join(path.dirname(POWERSHELL), 'Modules'),
  };

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-File', WRITER_SCRIPT, '-TargetPath', resolvedTarget],
      { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new UnionError('SECRET_WRITE_FAILED', 'Timed out while encrypting secret with Windows DPAPI.'));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new UnionError('SECRET_WRITE_FAILED', err.message));
    });
    child.on('exit', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new UnionError('SECRET_WRITE_FAILED', stderr.trim() || 'Windows DPAPI encryption failed.'));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as { written?: boolean };
        if (!parsed.written) throw new Error('Missing receipt.');
        resolve();
      } catch {
        reject(new UnionError('SECRET_WRITE_FAILED', 'Unexpected receipt from DPAPI writer.'));
      }
    });

    child.stdin.on('error', () => { /* Ignore EPIPE if process exits early. */ });
    child.stdin.end(secret, 'utf8');
  });

  const status = getSecretStatus(resolvedTarget);
  return { written: true, updated_at: status.updated_at ?? Date.now() };
}
