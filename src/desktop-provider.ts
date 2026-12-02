import { statSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import * as z from 'zod/v4';
import { type DesktopDelivery, type DesktopProvider } from './desktop-contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { canonicalPath } from './native.js';
import { hashFileStreaming } from './spool.js';

export type DesktopProviderOptions = { executable: string; sha256: string };
export const providerVersions = { 'agent-desktop': '1.3.1', 'cua-driver': '0.70.7' };

export async function withPhysicalDesktop<T>(action: () => Promise<T>): Promise<T> {
  const lock = createServer(socket => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      lock.once('error', reject);
      lock.listen({ path: '\\\\.\\pipe\\union-mcp-desktop-physical-v1', exclusive: true }, resolve);
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new UnionError(code === 'EADDRINUSE' ? 'DESKTOP_FOREGROUND_BUSY' : 'DESKTOP_FOREGROUND_UNAVAILABLE',
      'The Windows desktop foreground delivery lane could not be acquired.');
  }
  try { return await action(); }
  finally { await new Promise<void>(resolve => lock.close(() => resolve())); }
}

export function identifyDesktop(options: DesktopProviderOptions | undefined, provider: DesktopProvider = 'agent-desktop') {
  if (!options || process.platform !== 'win32') {
    throw new UnionError('DESKTOP_UNCONFIGURED', 'Configure the requested pinned Windows desktop executable.');
  }
  try {
    const executable = canonicalPath(options.executable);
    const before = statSync(executable, { bigint: true });
    if (!before.isFile() || path.basename(executable).toLowerCase() !== provider + '.exe') throw new Error('Wrong native executable.');
    const digest = hashFileStreaming(executable);
    const after = statSync(executable, { bigint: true });
    if (digest !== options.sha256.toLowerCase() || before.size !== after.size || before.ino !== after.ino || before.mtimeNs !== after.mtimeNs) {
      throw new Error('Desktop executable digest changed.');
    }
    return { executable, id: provider + ':' + sha256(JSON.stringify([executable, digest])).slice(0, 40) };
  } catch {
    throw new UnionError('DESKTOP_IDENTITY_UNCONFIRMED', 'The pinned desktop executable could not be verified.');
  }
}

const nativeReply = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string().max(128), message: z.string().max(4096).optional(), disposition: z.object({
    delivery: z.string().max(128), retry: z.string().max(128).optional(),
  }).optional() }).optional(),
});
const versionReply = z.object({ version: z.literal(providerVersions['agent-desktop']), os: z.literal('windows') });
const image = z.object({ type: z.literal('image'), mimeType: z.literal('image/png'), data: z.string().min(1).max(12 * 1024 * 1024) });
const installedGuide = z.object({ skill: z.string(), full: z.literal(true), content: z.string().min(1).max(1024 * 1024) });

export class DesktopConnection {
  private readonly client: Client;
  private readonly transport: StdioClientTransport;
  private readonly tools = new Set<string>();
  private disconnected = false;

  constructor(executable: string, namespace: string, delivery: DesktopDelivery, readonly provider: DesktopProvider = 'agent-desktop') {
    this.client = new Client({ name: 'union-desktop', version: '0.6.0' }, { versionNegotiation: { mode: 'legacy' } });
    this.transport = new StdioClientTransport({
      command: executable, args: provider === 'agent-desktop'
        ? ['mcp', '--session', namespace, ...(delivery === 'foreground' ? ['--headed'] : [])]
        : ['mcp', '--direct', '--embedded'],
      cwd: path.dirname(executable), stderr: 'ignore',
      ...(provider === 'cua-driver' ? { env: { CUA_DRIVER_RS_TELEMETRY_ENABLED: '0' } } : {}),
    });
    this.client.onclose = () => { this.disconnected = true; };
  }

  async open(signal?: AbortSignal): Promise<void> {
    try {
      await this.client.connect(this.transport, { timeout: 10000, signal });
      const server = this.client.getServerVersion();
      if (server?.name !== this.provider || server.version !== providerVersions[this.provider]) {
        throw new UnionError('DESKTOP_IDENTITY_UNCONFIRMED', 'The native MCP server did not confirm the pinned desktop provider version.');
      }
      let cursor: string | undefined;
      for (let page = 0; page < 4; page++) {
        const list = await this.client.listTools(cursor ? { cursor } : undefined, { timeout: 10000, signal });
        for (const entry of list.tools) this.tools.add(entry.name);
        cursor = list.nextCursor;
        if (!cursor) break;
      }
      if (this.provider === 'agent-desktop') {
        const version = versionReply.safeParse((await this.call('desktop_version', {}, signal)).data);
        if (!version.success) throw new UnionError('DESKTOP_IDENTITY_UNCONFIRMED', 'The native desktop metadata did not confirm Windows and the pinned version.');
      }
    } catch (error) {
      await this.close();
      if (error instanceof UnionError) throw error;
      throw new UnionError('DESKTOP_UNAVAILABLE', 'The pinned native desktop MCP could not connect.');
    }
  }

  async close(): Promise<void> {
    this.disconnected = true;
    await this.client.close().catch(() => {});
  }

  has(name: string): boolean { return this.tools.has(name); }

  isConnected(): boolean { return !this.disconnected; }

  guide(): string | undefined { return this.client.getInstructions(); }

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    if (this.disconnected) throw new UnionError('DESKTOP_DISCONNECTED', 'The original native desktop MCP connection closed.');
    if (!this.has(name)) throw new UnionError('UNSUPPORTED_CAPABILITY', 'The pinned desktop provider does not advertise this action.');
    let reply;
    try { reply = await this.client.callTool({ name, arguments: args }, { timeout: 20000, signal }); }
    catch {
      throw new UnionError('DESKTOP_OUTCOME_UNKNOWN', 'The desktop provider did not confirm the original request.');
    }
    const images = (reply.content ?? []).flatMap(item => {
      const parsed = image.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
    if (this.provider === 'cua-driver') {
      if (reply.isError) {
        const parsed = z.object({ delivery: z.string().optional(), error_code: z.string().optional() }).safeParse(reply.structuredContent);
        const native = parsed.success ? parsed.data : undefined;
        throw new UnionError('DESKTOP_NATIVE_ERROR', 'The supplemental native desktop provider refused or could not complete the request.', {
          native_delivery: native?.delivery ?? 'unknown', native_error: native?.error_code ?? null,
        });
      }
      return { data: reply.structuredContent, images };
    }
    let result: z.infer<typeof nativeReply>;
    try {
      const text = reply.content?.find(item => item.type === 'text')?.text;
      result = nativeReply.parse(text ? JSON.parse(text) : reply.structuredContent);
    } catch {
      throw new UnionError('DESKTOP_PROTOCOL_ERROR', 'The native desktop provider returned an invalid receipt.');
    }
    if (!result.ok || reply.isError) {
      const delivery = result.error?.disposition?.delivery;
      throw new UnionError(result.error?.code ?? 'DESKTOP_NATIVE_ERROR', result.error?.message ?? 'Native desktop action failed.', {
        native_delivery: delivery ?? 'unknown', native_retry: result.error?.disposition?.retry ?? null,
      });
    }
    return { data: result.data, images };
  }

  async getGuide(name: 'agent-desktop' | 'agent-desktop-windows'): Promise<string> {
    const { data } = await this.call('desktop_skills_get', { name, full: true });
    const parsed = installedGuide.safeParse(data);
    if (!parsed.success || parsed.data.skill !== name) throw new UnionError('DESKTOP_GUIDE_INCOMPLETE', 'The pinned provider did not return its complete installed guide.');
    return parsed.data.content;
  }
}
