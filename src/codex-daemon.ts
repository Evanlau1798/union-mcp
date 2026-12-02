import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { type Duplex, type Readable, type Writable } from 'node:stream';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import * as z from 'zod/v4';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { canonicalPath, directoryPath, readUtf8 } from './native.js';

const fileIdentity = z.object({ pid: z.number().int().positive(), processStartTime: z.string().regex(/^\d{16,20}$/) });
const processIdentity = z.object({ time: z.string(), executable: z.string() });
const envelope = { jsonrpc: z.literal('2.0').optional(), id: z.number() };
const rpcResult = z.union([
  z.object({ ...envelope, result: z.unknown(), error: z.never().optional() }),
  z.object({ ...envelope, result: z.never().optional(), error: z.object({ code: z.number(), message: z.string() }) }),
]);
const MAX_MESSAGE = 8 * 1024 * 1024;
const run = promisify(execFile);

export type CodexDaemonOptions = { home: string; executable: string; timeoutMs?: number };
type DaemonMethod = 'thread/list' | 'thread/loaded/list' | 'thread/read' | 'thread/turns/list' | 'thread/items/list';
type DaemonControl = 'thread/resume' | 'turn/start' | 'turn/steer' | 'turn/interrupt' | 'thread/goal/get' |
  'thread/goal/set' | 'thread/backgroundTerminals/clean';
export type DaemonSession = {
  instanceId: string;
  home: string;
  read(method: DaemonMethod, params: Record<string, unknown>): Promise<unknown>;
  control(method: DaemonControl, params: Record<string, unknown>): Promise<unknown>;
  holdUntil(finished: Promise<void>): void;
};

function marker(home: string) {
  const file = path.join(home, 'app-server-daemon', 'daemon.pid');
  return fileIdentity.parse(JSON.parse(readUtf8(file, 4096, file).toString('utf8')));
}

async function pinnedDaemon(options: CodexDaemonOptions) {
  if (process.platform !== 'win32') {
    throw new UnionError('CODEX_DAEMON_UNAVAILABLE', 'This daemon route uses the Windows process identity.');
  }
  try {
    const home = directoryPath(options.home);
    const executable = canonicalPath(options.executable);
    const manifest = marker(home);
    const shell = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await run(shell, [
      '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $p=Get-Process -Id ([int]$env:UNION_CODEX_DAEMON_PID) -ErrorAction Stop; [pscustomobject]@{time=$p.StartTime.ToFileTimeUtc().ToString();executable=$p.Path}|ConvertTo-Json -Compress',
    ], {
      timeout: 4000, windowsHide: true, maxBuffer: 16384, encoding: 'utf8',
      env: { ...process.env, UNION_CODEX_DAEMON_PID: String(manifest.pid) },
    });
    const actual = processIdentity.parse(JSON.parse(stdout));
    if (actual.time !== manifest.processStartTime || canonicalPath(actual.executable) !== executable) throw new Error('Identity mismatch.');
    return {
      home, executable, marker: manifest, socketPath: path.join(home, 'app-server-control', 'app-server-control.sock'),
      instanceId: 'daemon:' + sha256(JSON.stringify([home, executable, manifest])).slice(0, 32),
    };
  } catch {
    throw new UnionError('CODEX_DAEMON_IDENTITY_UNCONFIRMED', 'The existing Codex daemon identity could not be verified.');
  }
}

function assertMarker(target: Awaited<ReturnType<typeof pinnedDaemon>>): void {
  try {
    const current = marker(target.home);
    if (current.pid === target.marker.pid && current.processStartTime === target.marker.processStartTime) return;
  } catch { /* An unavailable marker cannot confirm the connected daemon. */ }
  throw new UnionError('CODEX_BACKEND_CHANGED', 'The Codex daemon identity changed during the request.');
}

function transport(target: Awaited<ReturnType<typeof pinnedDaemon>>, timeoutMs: number) {
  const nonce = '/' + randomUUID();
  const relay = createServer({ maxHeaderSize: 8192, headersTimeout: 3000 }, (_request, response) => response.writeHead(404).end());
  relay.maxConnections = 4;
  let socket: Duplex | undefined;
  let proxy: ChildProcessByStdio<Writable, Readable, null> | undefined;
  let client: WebSocket | undefined;
  let stopReason: UnionError | undefined;
  let leased = false;
  let sequence = 0;
  let rejectOpen: ((error: UnionError) => void) | undefined;
  let pending: { id: number; resolve: (value: unknown) => void; reject: (error: UnionError) => void } | undefined;
  const disconnected = () => new UnionError('CODEX_DAEMON_DISCONNECTED', 'The existing Codex daemon disconnected.');
  const invalidReply = () => new UnionError('CODEX_DAEMON_PROTOCOL_ERROR', 'The existing Codex daemon returned an invalid response.');
  const close = (error: UnionError) => {
    if (stopReason) return;
    stopReason = error;
    clearTimeout(timer);
    rejectOpen?.(error);
    pending?.reject(error);
    pending = undefined;
    client?.terminate();
    socket?.destroy();
    relay.closeAllConnections();
    relay.close();
    if (proxy?.exitCode === null && proxy.signalCode === null) proxy.kill();
  };
  const timeout = () => close(new UnionError('CODEX_DAEMON_TIMEOUT', 'The existing Codex daemon exceeded its deadline.'));
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(timeout, timeoutMs);
  relay.on('error', () => close(disconnected()));
  relay.on('upgrade', (request, peer, head) => {
    if (stopReason || socket || request.url !== nonce || request.method !== 'GET' ||
      request.headers.upgrade?.toLowerCase() !== 'websocket') {
      peer.destroy();
      return;
    }
    socket = peer;
    relay.close();
    try {
      proxy = spawn(target.executable, ['app-server', 'proxy', '--sock', target.socketPath], {
        cwd: target.home, env: { ...process.env, CODEX_HOME: target.home },
        windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      close(disconnected());
      return;
    }
    proxy.on('error', () => close(disconnected()));
    proxy.on('close', () => close(disconnected()));
    proxy.stdin.on('error', () => close(disconnected()));
    proxy.stdout.on('error', () => close(disconnected()));
    peer.on('error', () => close(disconnected()));
    peer.on('close', () => close(disconnected()));
    const lines = ['GET / HTTP/1.1'];
    for (let i = 0; i < request.rawHeaders.length; i += 2) lines.push(request.rawHeaders[i] + ': ' + request.rawHeaders[i + 1]);
    proxy.stdin.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) proxy.stdin.write(head);
    peer.pipe(proxy.stdin);
    proxy.stdout.pipe(peer);
  });

  function send(value: Record<string, unknown>): void {
    if (stopReason) throw stopReason;
    if (client?.readyState !== WebSocket.OPEN) throw disconnected();
    client.send(JSON.stringify({ jsonrpc: '2.0', ...value }));
  }

  return {
    async open(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        relay.once('error', reject);
        relay.listen(0, '127.0.0.1', resolve);
      });
      const address = relay.address();
      if (stopReason || !address || typeof address === 'string') throw stopReason ?? disconnected();
      const ws = new WebSocket('ws://127.0.0.1:' + address.port + nonce, { maxPayload: MAX_MESSAGE, perMessageDeflate: false, agent: false });
      client = ws;
      await new Promise<void>((resolve, reject) => {
        rejectOpen = reject;
        ws.once('open', () => { rejectOpen = undefined; resolve(); });
        ws.on('error', error => close((error as NodeJS.ErrnoException).code?.startsWith('WS_') ? invalidReply() : disconnected()));
        ws.once('close', () => close(disconnected()));
        ws.on('message', (data, binary) => {
          try {
            if (binary || !Buffer.isBuffer(data)) throw new Error('Invalid frame.');
            const raw = JSON.parse(data.toString('utf8'));
            if (typeof raw?.method === 'string' && raw.id === undefined && (raw.jsonrpc === undefined || raw.jsonrpc === '2.0')) return;
            const response = rpcResult.parse(raw);
            if (!pending || response.id !== pending.id) return;
            const waiter = pending;
            pending = undefined;
            if (leased) clearTimeout(timer);
            if (response.error) waiter.reject(new UnionError('CODEX_DAEMON_REQUEST_REJECTED', 'The existing Codex daemon rejected the request.'));
            else waiter.resolve(response.result);
          } catch {
            close(invalidReply());
          }
        });
      });
    },
    request(method: 'initialize' | DaemonMethod | DaemonControl, params: Record<string, unknown>): Promise<unknown> {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending = { id, resolve, reject };
        if (leased) timer = setTimeout(timeout, timeoutMs);
        try { send({ id, method, params }); }
        catch (error) { pending = undefined; if (leased) clearTimeout(timer); reject(error); }
      });
    },
    extend: () => {
      clearTimeout(timer);
      leased = true;
    },
    notifyInitialized: () => send({ method: 'initialized' }),
    close: () => close(disconnected()),
  };
}

export async function withCodexDaemon<T>(options: CodexDaemonOptions | undefined, runQuery: (session: DaemonSession) => Promise<T>): Promise<T> {
  if (!options) throw new UnionError('CODEX_DAEMON_UNCONFIGURED', 'Configure the exact executable and home of the existing Codex daemon.');
  const target = await pinnedDaemon(options);
  const relayed = transport(target, options.timeoutMs ?? 15000);
  let keepUntil: Promise<void> | undefined;
  let transferred = false;
  try {
    await relayed.open();
    await relayed.request('initialize', { clientInfo: { name: 'union-mcp', version: '0.4.0' }, capabilities: { experimentalApi: true } });
    relayed.notifyInitialized();
    assertMarker(target);
    const result = await runQuery({
      instanceId: target.instanceId,
      home: target.home,
      read: (method, params) => {
        assertMarker(target);
        return relayed.request(method, params);
      },
      control: (method, params) => {
        assertMarker(target);
        return relayed.request(method, params);
      },
      holdUntil: finished => { keepUntil = finished; },
    });
    assertMarker(target);
    if (keepUntil) {
      relayed.extend();
      transferred = true;
      void keepUntil.then(relayed.close, relayed.close);
    }
    return result;
  } catch (error) {
    if (error instanceof UnionError) throw error;
    throw new UnionError('CODEX_DAEMON_DISCONNECTED', 'The existing Codex daemon could not be queried.');
  } finally {
    if (!transferred) relayed.close();
  }
}
