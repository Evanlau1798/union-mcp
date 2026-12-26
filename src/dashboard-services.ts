import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionError } from './errors.js';
import { absolutePath } from './native.js';

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const STARTER_SCRIPT = fileURLToPath(new URL('../scripts/start-services.ps1', import.meta.url));
const MANAGER_SCRIPT = fileURLToPath(new URL('../scripts/manage-service.ps1', import.meta.url));
export const SERVICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export type ManagedServiceStatus = {
  name: string;
  running: boolean;
  pid: number | null;
  ambiguous: boolean;
  ready_port: number | null;
};

export interface ServiceController {
  listStatuses(autostartConfigPath: string): Promise<ManagedServiceStatus[]>;
  startService(autostartConfigPath: string, serviceName: string): Promise<Record<string, unknown>>;
  stopService(autostartConfigPath: string, serviceName: string): Promise<Record<string, unknown>>;
  restartService(autostartConfigPath: string, serviceName: string, starting?: () => void): Promise<Record<string, unknown>>;
}

async function runPowerShellJson(scriptPath: string, args: string[], timeoutMs = 45_000): Promise<Record<string, unknown>> {
  if (process.platform !== 'win32') {
    throw new UnionError('UNSUPPORTED_CAPABILITY', 'Windows service management requires Windows.');
  }
  const env = {
    ...process.env,
    PSModulePath: path.join(path.dirname(POWERSHELL), 'Modules'),
  };
  const prefix = path.join(tmpdir(), `union-svc-${randomBytes(8).toString('hex')}`);
  const stdoutFile = `${prefix}.stdout`;
  const stderrFile = `${prefix}.stderr`;
  const outFd = openSync(stdoutFile, 'wx');
  const errFd = openSync(stderrFile, 'wx');
  let exitCode: number | null = null;
  try {
    exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        POWERSHELL,
        ['-NoProfile', '-NonInteractive', '-File', scriptPath, ...args],
        { env, windowsHide: true, stdio: ['ignore', outFd, errFd] },
      );
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new UnionError('SERVICE_TIMEOUT', 'Service operation timed out.'));
      }, timeoutMs);
      timer.unref?.();

      child.once('error', err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new UnionError('SERVICE_ERROR', err.message));
      });
      child.once('exit', code => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(code);
      });
    });
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }

  let stdout = '';
  let stderr = '';
  try { stdout = readFileSync(stdoutFile, 'utf8').trim(); } catch { /* Missing stdout. */ }
  try { stderr = readFileSync(stderrFile, 'utf8').trim(); } catch { /* Missing stderr. */ }
  try { unlinkSync(stdoutFile); } catch { /* Best-effort cleanup. */ }
  try { unlinkSync(stderrFile); } catch { /* Best-effort cleanup. */ }

  if (exitCode !== 0) {
    throw new UnionError('SERVICE_ERROR', stderr || stdout || 'Service operation failed.');
  }
  try {
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    throw new UnionError('SERVICE_ERROR', 'Service controller returned invalid JSON.');
  }
}

function assertServiceName(serviceName: string): void {
  if (!SERVICE_NAME_PATTERN.test(serviceName)) {
    throw new UnionError('INVALID_ARGUMENT', 'Invalid service name.');
  }
}

export class WindowsServiceController implements ServiceController {
  async listStatuses(autostartConfigPath: string): Promise<ManagedServiceStatus[]> {
    const resolved = absolutePath(autostartConfigPath);
    if (!existsSync(resolved)) return [];
    const output = await runPowerShellJson(
      MANAGER_SCRIPT,
      ['-Mode', 'Status', '-ConfigPath', resolved, '-CallerPid', String(process.pid)],
      20_000,
    );
    return Array.isArray(output.services) ? output.services as ManagedServiceStatus[] : [];
  }

  async startService(autostartConfigPath: string, serviceName: string): Promise<Record<string, unknown>> {
    assertServiceName(serviceName);
    const resolved = absolutePath(autostartConfigPath);
    const result = await runPowerShellJson(STARTER_SCRIPT, ['-ConfigPath', resolved, '-ServiceName', serviceName]);
    if (result.status === 'already_starting') {
      throw new UnionError('SERVICE_BUSY', 'Another service startup is currently in progress; retry shortly.');
    }
    return { name: serviceName, started: true, result };
  }

  async stopService(autostartConfigPath: string, serviceName: string): Promise<Record<string, unknown>> {
    assertServiceName(serviceName);
    const resolved = absolutePath(autostartConfigPath);
    return runPowerShellJson(
      MANAGER_SCRIPT,
      ['-Mode', 'Stop', '-ConfigPath', resolved, '-ServiceName', serviceName, '-CallerPid', String(process.pid)],
    );
  }

  async restartService(autostartConfigPath: string, serviceName: string, starting?: () => void): Promise<Record<string, unknown>> {
    await this.stopService(autostartConfigPath, serviceName);
    starting?.();
    return this.startService(autostartConfigPath, serviceName);
  }
}
