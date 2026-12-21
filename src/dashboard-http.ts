import {createReadStream, statSync} from 'node:fs';
import {pipeline} from 'node:stream';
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

// Safari probes the first two bytes before it will play an inline tutorial.
export function streamTutorial(file: string, res: ServerResponse): void {
  const { size } = statSync(file);
  const headers:Record<string,string> = {
    ...baseSecurityHeaders(), 'Content-Type':'video/mp4', 'Accept-Ranges':'bytes',
    'Cache-Control':'public, max-age=31536000, immutable',
  };
  let start=0, end=size-1;
  const range=res.req.method==='GET' && /^bytes=(\d*)-(\d*)$/.exec(res.req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    if (!range[1]) start=Math.max(0,size-Number(range[2]));
    else {
      start=Number(range[1]);
      if (range[2]) end=Math.min(end,Number(range[2]));
    }
    if (start>end) {
      res.writeHead(416,{...headers,'Content-Range':'bytes */'+size}).end();
      return;
    }
    headers['Content-Range']='bytes '+start+'-'+end+'/'+size;
  }
  res.writeHead(headers['Content-Range'] ? 206 : 200,{...headers,'Content-Length':end-start+1});
  if (res.req.method==='HEAD'||!size) { res.end(); return; }
  pipeline(createReadStream(file,{start,end}),res,err=>{ if (err) res.destroy(); });
}
