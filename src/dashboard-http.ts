import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {UnionError} from './errors.js';
const execFileAsync=promisify(execFile);
const POWERSHELL='C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const MAX_BODY_BYTES=256*1024;
export async function signalTrayShutdown(customEventName?: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const eventExpr = customEventName
    ? `'${customEventName.replaceAll("'", "''")}'`
    : "'Local\\UnionMcp.Tray.Shutdown.' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value";
  const command = `$name = ${eventExpr}; try { $ev = [Threading.EventWaitHandle]::OpenExisting($name); [void]$ev.Set(); $ev.Dispose(); 'signaled' } catch { 'not_running' }`;
  try {
    const { stdout } = await execFileAsync(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 8000 },
    );
    return stdout.trim() === 'signaled';
  } catch {
    return false;
  }
}

export function baseSecurityHeaders(isHtml = false): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...(isHtml
      ? {
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'",
      }
      : {}),
  };
}

export function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...baseSecurityHeaders(false),
    ...extraHeaders,
  });
  res.end(body);
}

export async function readJsonBody(req: IncomingMessage,limit=MAX_BODY_BYTES): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) {
      throw new UnionError('PAYLOAD_TOO_LARGE', 'Request body exceeds the allowed limit.');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new UnionError('INVALID_ARGUMENT', 'Request body must be valid JSON.');
  }
}
