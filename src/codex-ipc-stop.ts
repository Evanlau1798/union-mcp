import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';

const maxFrame = 8 * 1024 * 1024;
const envelope = z.object({
  type: z.literal('response'),
  requestId: z.uuid(),
  resultType: z.string(),
  handledByClientId: z.uuid().optional(),
  result: z.unknown(),
});
const client = z.object({ clientId: z.uuid() });
const interruption = z.object({ ok: z.literal(true), interruptedTurnId: z.string().nullish(), goalPauseError: z.unknown().optional() });

function connectStopPipe(pipe: string, timeoutMs: number) {
  const socket = createConnection(pipe);
  let input = Buffer.alloc(0);
  let stopped: UnionError | undefined;
  type Reply = z.infer<typeof envelope>;
  let pending: { id: string; resolve(value: Reply): void; reject(error: UnionError): void } | undefined;
  const disconnect = () => new UnionError('CODEX_IPC_DISCONNECTED', 'The Codex Desktop control pipe disconnected.');
  function close(error: UnionError) {
    if (stopped) return;
    stopped = error;
    clearTimeout(timer);
    pending?.reject(error);
    pending = undefined;
    socket.destroy();
  }
  function write(value: Record<string, unknown>) {
    const body = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    socket.write(Buffer.concat([header, body]));
  }
  const timer = setTimeout(() => close(new UnionError('CODEX_IPC_TIMEOUT', 'The Codex Desktop control pipe exceeded its deadline.')), timeoutMs);
  socket.on('error', (error: NodeJS.ErrnoException) => close(error.code === 'ENOENT'
    ? new UnionError('CODEX_CAPABILITY_UNAVAILABLE', 'The running Desktop does not expose its native user-stop pipe.')
    : disconnect()));
  socket.on('close', () => close(disconnect()));
  socket.on('data', data => {
    input = Buffer.concat([input, data]);
    try {
      while (input.length >= 4) {
        const size = input.readUInt32LE();
        if (size === 0 || size > maxFrame) throw new Error('Invalid IPC frame size.');
        if (input.length < size + 4) return;
        const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.subarray(4, size + 4)));
        input = input.subarray(size + 4);
        if (raw?.type === 'broadcast') continue;
        if (raw?.type === 'client-discovery-request') {
          write({ type: 'client-discovery-response', requestId: z.uuid().parse(raw.requestId), response: { canHandle: false } });
          continue;
        }
        const response = envelope.parse(raw);
        if (!pending || pending.id !== response.requestId) continue;
        const current = pending;
        pending = undefined;
        if (response.resultType === 'success') current.resolve(response);
        else current.reject(new UnionError('CODEX_IPC_REJECTED', 'The selected Desktop owner did not accept the control request.'));
      }
    } catch {
      close(new UnionError('CODEX_IPC_PROTOCOL_ERROR', 'Codex Desktop returned an invalid control frame.'));
    }
  });
  return {
    request(method: 'initialize' | 'thread-owner-discovery' | 'thread-follower-interrupt-turn',
      params: Record<string, string>, sourceClientId: string, version: number, targetClientId?: string): Promise<Reply> {
      if (stopped) return Promise.reject(stopped);
      const requestId = randomUUID();
      return new Promise((resolve, reject) => {
        pending = { id: requestId, resolve, reject };
        write({ type: 'request', requestId, method, params, sourceClientId, version, targetClientId });
      });
    },
    close: () => close(disconnect()),
  };
}

export async function withDesktopStop<T>(
  options: { ipcPipe?: string; timeoutMs?: number }, threadId: string,
  run: (stop: () => Promise<z.infer<typeof interruption>>) => Promise<T>,
): Promise<T> {
  const pipe = options.ipcPipe ?? '\\\\.\\pipe\\codex-ipc';
  const link = connectStopPipe(pipe, options.timeoutMs ?? 15000);
  try {
    const init = await link.request('initialize', { clientType: 'union-mcp-session-control' }, 'initializing-client', 0);
    const source = client.safeParse(init.result);
    if (!source.success) throw new UnionError('CODEX_IPC_PROTOCOL_ERROR', 'The Desktop control client identity is invalid.');
    const owner = await link.request('thread-owner-discovery', { hostId: 'local', conversationId: threadId }, source.data.clientId, 1);
    if (!owner.handledByClientId) throw new UnionError('CODEX_BACKEND_OWNER_UNCONFIRMED', 'Codex Desktop did not identify the thread owner.');
    return await run(async () => {
      const response = await link.request('thread-follower-interrupt-turn',
        { conversationId: threadId, mode: 'user-stop' }, source.data.clientId, 3, owner.handledByClientId);
      const result = interruption.safeParse(response.result);
      if (response.handledByClientId !== owner.handledByClientId || !result.success) {
        throw new UnionError('CODEX_STOP_UNCONFIRMED', 'The verified Desktop owner did not confirm the interrupt.');
      }
      return result.data;
    });
  } finally {
    link.close();
  }
}
