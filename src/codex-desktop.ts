import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import * as z from 'zod/v4';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';

const pipeRoot = '\\\\.\\pipe\\';
const appPipe = /^codex-app-tools-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const maxFrame = 8 * 1024 * 1024;
const envelope = { jsonrpc: z.literal('2.0'), id: z.number() };
const rpcResult = z.union([
  z.object({ ...envelope, result: z.unknown(), error: z.never().optional() }),
  z.object({ ...envelope, result: z.never().optional(), error: z.object({ code: z.number(), message: z.string() }) }),
]);
const toolCatalog = z.object({ tools: z.array(z.object({ name: z.string(), namespace: z.string().optional() })) });
const toolReply = z.object({ success: z.literal(true), contentItems: z.array(z.object({ type: z.string(), text: z.string().optional() })) });

export type CodexDesktopOptions = { callerThreadId: string; pipe?: string; ipcPipe?: string; timeoutMs?: number };
type ReadTool = 'list_threads' | 'read_thread';
export type DesktopSession = {
  instanceId: string;
  read(tool: ReadTool, args: Record<string, unknown>): Promise<unknown>;
  canSend: boolean;
  send(threadId: string, prompt: string): Promise<void>;
};

function currentPipe(): string {
  if (process.platform !== 'win32') throw new UnionError('CODEX_DESKTOP_UNAVAILABLE', 'The Codex Desktop pipe requires Windows.');
  const names = readdirSync(pipeRoot).filter(name => appPipe.test(name));
  if (names.length !== 1) {
    throw new UnionError(names.length ? 'CODEX_BACKEND_AMBIGUOUS' : 'CODEX_DESKTOP_UNAVAILABLE',
      'Expected exactly one existing Codex Desktop App Tools pipe.');
  }
  return pipeRoot + names[0];
}

function framedPipe(pipe: string, timeoutMs: number) {
  const socket = createConnection(pipe);
  let sequence = 0;
  let buffered = Buffer.alloc(0);
  let stopped: UnionError | undefined;
  let pending: { id: number; resolve: (value: unknown) => void; reject: (reason: UnionError) => void } | undefined;
  const finish = (error: UnionError) => {
    if (stopped) return;
    stopped = error;
    clearTimeout(timer);
    pending?.reject(error);
    pending = undefined;
    socket.destroy();
  };
  const disconnected = () => new UnionError('CODEX_DISCONNECTED', 'The Codex Desktop pipe disconnected.');
  const timer = setTimeout(() => finish(new UnionError('CODEX_TIMEOUT', 'The Codex Desktop pipe exceeded its deadline.')), timeoutMs);
  socket.on('error', () => finish(disconnected()));
  socket.on('close', () => finish(disconnected()));
  socket.on('data', data => {
    buffered = Buffer.concat([buffered, data]);
    try {
      while (buffered.length >= 4) {
        const length = buffered.readUInt32LE();
        if (length === 0 || length > maxFrame) throw new Error('Invalid length.');
        if (buffered.length < length + 4) return;
        const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffered.subarray(4, length + 4)));
        buffered = buffered.subarray(length + 4);
        const response = rpcResult.parse(body);
        if (!pending || response.id !== pending.id) continue;
        const waiter = pending;
        pending = undefined;
        if (response.error) waiter.reject(new UnionError('CODEX_REQUEST_REJECTED', 'Codex Desktop rejected the request.'));
        else waiter.resolve(response.result);
      }
    } catch {
      finish(new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop returned an invalid frame.'));
    }
  });
  return {
    request(method: 'tools/list' | 'tools/call', params: Record<string, unknown>): Promise<unknown> {
      if (stopped) return Promise.reject(stopped);
      const id = ++sequence;
      const body = Buffer.from(JSON.stringify({ id, jsonrpc: '2.0', method, params }), 'utf8');
      if (body.length > maxFrame) return Promise.reject(new UnionError('LIMIT_EXCEEDED', 'The Codex request exceeds the frame limit.'));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(body.length);
      return new Promise((resolve, reject) => {
        pending = { id, resolve, reject };
        socket.write(Buffer.concat([header, body]));
      });
    },
    close: () => finish(disconnected()),
  };
}

export async function withCodexDesktop<T>(
  options: CodexDesktopOptions | undefined,
  run: (session: DesktopSession) => Promise<T>,
): Promise<T> {
  const caller = z.uuid().safeParse(options?.callerThreadId);
  if (!caller.success) {
    throw new UnionError('CODEX_DESKTOP_UNCONFIGURED', 'Configure the trusted local Codex caller thread before querying Desktop.');
  }
  const pipe = options?.pipe ?? currentPipe();
  const link = framedPipe(pipe, options?.timeoutMs ?? 15000);
  try {
    const catalog = toolCatalog.safeParse(await link.request('tools/list', { threadStartKind: 'all' }));
    if (!catalog.success) throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop returned an invalid tool catalog.');
    const has = (tool: string) => catalog.data.tools.some(entry => entry.namespace === 'codex_app' && entry.name === tool);
    const call = async (tool: ReadTool | 'send_message_to_thread', args: Record<string, unknown>) => {
      if (!has(tool)) throw new UnionError('CODEX_CAPABILITY_UNAVAILABLE', 'The running Desktop does not advertise this operation.');
      const response = toolReply.safeParse(await link.request('tools/call', {
        namespace: 'codex_app', tool, arguments: args, callerSource: 'codex', hostId: 'local',
        threadId: caller.data, turnId: 'union-call-' + randomUUID(), callId: 'union-call-' + randomUUID(),
      }));
      if (!response.success) throw new UnionError('CODEX_REQUEST_REJECTED', 'Codex Desktop did not confirm the request.');
      return response.data.contentItems;
    };
    return await run({
      instanceId: 'desktop:' + sha256(pipe).slice(0, 32),
      canSend: has('send_message_to_thread'),
      async send(threadId, prompt) { await call('send_message_to_thread', { threadId, hostId: 'local', prompt }); },
      async read(tool, args) {
        const text = (await call(tool, args)).find(item => item.type === 'inputText')?.text;
        try { if (text !== undefined) return JSON.parse(text) as unknown; }
        catch { /* Return the same stable protocol error for missing or invalid JSON. */ }
        throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop did not return query JSON.');
      },
    });
  } finally {
    link.close();
  }
}
