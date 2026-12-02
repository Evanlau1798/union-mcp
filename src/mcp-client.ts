import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  Client, StreamableHTTPClientTransport, isInputRequiredResult,
  type InputRequiredResult, type JSONRPCResponse, type Tool, type Resource, type Prompt,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type ImportedServerConfig } from './mcp-config.js';
import { canonicalPath, directoryPath } from './native.js';
import { resolveProgramExecution } from './native-ops.js';

export type ProtocolMode = 'legacy' | 'pin_2026_07_28' | 'auto';
export type McpRequestOptions = Pick<NonNullable<Parameters<Client['callTool']>[1]>, 'signal' | 'onprogress'>;
type Transport = StdioClientTransport | StreamableHTTPClientTransport;
const REQUEST_TIMEOUT = 15_000;
const UNITY_PROJECT_URI = 'mcpforunity://project/info';

type Catalog = { tools: Tool[]; resources: Resource[]; prompts: Prompt[] };
export type ManagedConnection = Catalog & {
  key: string;
  connection_id: string;
  server_id: string;
  instance_id: string;
  project_id: string | null;
  project_root: string;
  project_identity_uri: string | null;
  protocol_mode: ProtocolMode;
  protocol_version: string;
  probe_spawns: number;
  instructions: string | null;
  instructions_doc_id: string | null;
  instructions_sha256: string | null;
  catalog_revision: string;
  capabilities: ReturnType<typeof capabilitySummary>;
  client: Client;
  transport: Transport;
  connected_at: number;
};

type ConnectParams = {
  config: ImportedServerConfig;
  instanceId: string;
  protocolMode: ProtocolMode;
  projectId?: string;
  projectRoot: string;
  cwd: string;
  now: number;
};

function capabilitySummary(client: Client) {
  const caps = client.getServerCapabilities() ?? {};
  return {
    tools: Boolean(caps.tools), resources: Boolean(caps.resources), prompts: Boolean(caps.prompts),
    progress: true, cancellation: true, roots: false, sampling: false, elicitation: false,
    input_required_continuation: false,
  };
}

function connectionKey(serverId: string, instanceId: string): string {
  return JSON.stringify([serverId, instanceId]);
}

function catalogRevision(conn: ManagedConnection): string {
  return sha256(JSON.stringify([
    conn.key, conn.connection_id, conn.project_id, conn.project_root, conn.protocol_version, conn.instructions_sha256,
    conn.tools, conn.resources, conn.prompts,
  ]));
}

// SDK 2.4 probes custom stdio transports in place and the base transport on a sibling.
class PinnedStdioTransport extends StdioClientTransport {}

const explicitInputRequests = new WeakSet<object>();

class ExternalClient extends Client {
  protected override _onresponse(response: JSONRPCResponse): void {
    if ('result' in response && isInputRequiredResult(response.result) && response.result.inputRequests) {
      explicitInputRequests.add(response.result.inputRequests);
    }
    super._onresponse(response);
  }
}

export function hasInputRequests(result: InputRequiredResult): boolean {
  // SDK 2.4 represents an omitted inputRequests field with a fresh empty object.
  return result.inputRequests !== undefined && explicitInputRequests.has(result.inputRequests);
}

function connectionTransport(config: ImportedServerConfig, params: ConnectParams): { transport: Transport; identity: string | null } {
  if (config.transport === 'stdio' && config.command) {
    const command = path.basename(path.win32.basename(config.command));
    if (/^npx(?:\.(?:cmd|exe|bat|com))?$/i.test(command)) {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'Implicit npx execution is refused; use a pinned local executable.');
    }
    const execution = resolveProgramExecution(config.command, config.local_args, params.cwd);
    const TransportClass = params.protocolMode === 'pin_2026_07_28' ? PinnedStdioTransport : StdioClientTransport;
    return {
      transport: new TransportClass({
        command: execution.executable, args: execution.args, cwd: params.cwd, env: config.local_env, stderr: 'ignore',
      }),
      identity: config.project_identity_uri,
    };
  }
  if (config.transport === 'http' && config.local_url) {
    let url: URL;
    try { url = new URL(config.local_url); }
    catch { throw new UnionError('INVALID_CONFIG', 'The HTTP endpoint is invalid.'); }
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.hash) {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'This connector supports explicitly configured loopback HTTP endpoints.');
    }
    const unity = /^\/mcp\/instance\/([^/]+)\/?$/.exec(url.pathname);
    if (unity && decodeURIComponent(unity[1]) !== params.instanceId) {
      throw new UnionError('PROJECT_MISMATCH', 'The instance_id does not match the configured bound endpoint.');
    }
    return {
      transport: new StreamableHTTPClientTransport(url, {
        requestInit: { headers: config.local_headers, redirect: 'error' },
        fetch: (input, init) => {
          if (init?.method !== 'DELETE') return fetch(input, init);
          const timeout = AbortSignal.timeout(3000);
          return fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
        },
      }),
      identity: unity ? UNITY_PROJECT_URI : config.project_identity_uri,
    };
  }
  throw new UnionError('UNSUPPORTED_CAPABILITY', 'The configured transport is not supported.');
}

async function fetchCatalog(client: Client, signal?: AbortSignal): Promise<Catalog> {
  const caps = client.getServerCapabilities() ?? {};
  const options = { signal, timeout: REQUEST_TIMEOUT, cacheMode: 'refresh' as const };
  const [tools, resources, prompts] = await Promise.all([
    caps.tools ? client.listTools(undefined, options).then(x => x.tools) : [],
    caps.resources ? client.listResources(undefined, options).then(x => x.resources) : [],
    caps.prompts ? client.listPrompts(undefined, options).then(x => x.prompts) : [],
  ]);
  return { tools, resources, prompts };
}

async function verifyProject(client: Client, uri: string, expected: string, signal?: AbortSignal): Promise<void> {
  let actual: string | undefined;
  try {
    const result = await client.readResource({ uri }, { signal, timeout: REQUEST_TIMEOUT, cacheMode: 'bypass' });
    const match = !isInputRequiredResult(result) && result.contents.find(item => item.uri === uri && 'text' in item);
    if (match && 'text' in match && match.text.length <= 65536) {
      const value = JSON.parse(match.text);
      const reported = value?.data?.projectRoot ?? value?.projectRoot;
      if (typeof reported === 'string') actual = directoryPath(reported);
    }
  } catch {
    signal?.throwIfAborted();
  }
  if (actual !== expected) {
    throw new UnionError(actual ? 'PROJECT_MISMATCH' : 'PROJECT_UNVERIFIED', 'The provider did not verify the pinned project root.', {
      expected_project_root: expected, ...(actual ? { observed_project_root: actual } : {}),
    });
  }
}

async function closeTransport(client: Client, transport: Transport): Promise<void> {
  if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
    try { await transport.terminateSession(); } catch { /* Local release still applies. */ }
  }
  try { await client.close(); } finally { await transport.close(); }
}

export class ExternalMcpManager {
  private readonly connections = new Map<string, ManagedConnection>();
  private readonly pending = new Map<string, { controller: AbortController; done: Promise<ManagedConnection>; projectRoot: string }>();
  private stopped = false;

  getConnection(serverId: string, instanceId: string): ManagedConnection | undefined {
    return this.connections.get(connectionKey(serverId, instanceId));
  }

  pendingRoot(serverId: string, instanceId: string): string | undefined {
    return this.pending.get(connectionKey(serverId, instanceId))?.projectRoot;
  }

  listConnectionsForServer(serverId: string): ManagedConnection[] {
    return this.listAllConnections().filter(conn => conn.server_id === serverId);
  }

  listAllConnections(): ManagedConnection[] {
    return [...this.connections.values()];
  }

  async connect(params: ConnectParams, signal?: AbortSignal): Promise<ManagedConnection> {
    const key = connectionKey(params.config.server_id, params.instanceId);
    if (this.stopped) throw new UnionError('CONTEXT_CLOSED', 'The host is shutting down.');
    if (this.pending.has(key)) throw new UnionError('CONNECTION_BUSY', 'A connection is already being established for this instance.');
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const done = this.open(params, key, combined);
    this.pending.set(key, { controller, done, projectRoot: params.projectRoot });
    try { return await done; }
    finally { this.pending.delete(key); }
  }

  private async open(params: ConnectParams, key: string, signal: AbortSignal): Promise<ManagedConnection> {
    const { config, instanceId, protocolMode } = params;
    if (!config.enabled) throw new UnionError('SERVER_DISABLED', 'The MCP server is disabled in configuration.');
    if (config.pending_issues.length) {
      throw new UnionError('CONFIG_PENDING_ISSUES', 'The MCP server has unresolved configuration issues.', { pending_issues: config.pending_issues });
    }
    const { transport, identity } = connectionTransport(config, params);
    if ((params.projectId || config.transport === 'http' || params.cwd !== params.projectRoot) && !identity) {
      throw new UnionError('PROJECT_UNVERIFIED', 'This connection requires a provider project identity resource.');
    }
    const mode = protocolMode === 'pin_2026_07_28' ? { pin: '2026-07-28' } : protocolMode;
    const client = new ExternalClient({ name: 'union-mcp-client', version: '0.3.0' }, {
      versionNegotiation: { mode, probe: { timeoutMs: 3000, maxRetries: 0 } },
    });
    let disconnected = false;
    let connection: ManagedConnection | undefined;
    client.onclose = () => {
      disconnected = true;
      if (connection && this.connections.get(key) === connection) this.connections.delete(key);
    };
    try {
      signal.throwIfAborted();
      await client.connect(transport, { signal, timeout: REQUEST_TIMEOUT });
      if (identity) await verifyProject(client, identity, params.projectRoot, signal);
      const catalog = await fetchCatalog(client, signal);
      const instructions = client.getInstructions() || null;
      const instructionsDocId = instructions
        ? `mcp_instructions:${encodeURIComponent(config.server_id)}:${encodeURIComponent(instanceId)}`
        : null;
      const protocolVersion = client.getNegotiatedProtocolVersion();
      signal.throwIfAborted();
      if (disconnected || !protocolVersion) throw new UnionError('SERVER_NOT_CONNECTED', 'The provider disconnected during setup.');
      connection = {
        key, connection_id: randomUUID(), server_id: config.server_id, instance_id: instanceId,
        project_id: params.projectId ?? null, project_root: params.projectRoot, project_identity_uri: identity,
        protocol_mode: protocolMode, protocol_version: protocolVersion,
        probe_spawns: config.transport === 'stdio' && protocolMode === 'auto' ? 1 : 0,
        instructions, instructions_doc_id: instructionsDocId,
        instructions_sha256: instructions ? sha256(instructions) : null, catalog_revision: '',
        capabilities: capabilitySummary(client), ...catalog, client, transport, connected_at: params.now,
      };
      connection.catalog_revision = catalogRevision(connection);
      const previous = this.connections.get(key);
      this.connections.set(key, connection);
      if (previous) await closeTransport(previous.client, previous.transport).catch(() => {});
      return connection;
    } catch (error) {
      await closeTransport(client, transport).catch(() => {});
      if (error instanceof UnionError) throw error;
      throw new UnionError('MCP_CONNECT_FAILED', 'The provider could not complete connection setup.');
    }
  }

  async refresh(conn: ManagedConnection, signal?: AbortSignal): Promise<ManagedConnection> {
    const previousRevision = conn.catalog_revision;
    await this.verify(conn, signal);
    const catalog = await fetchCatalog(conn.client, signal);
    this.assertCurrent(conn, previousRevision);
    const refreshed = { ...conn, ...catalog };
    const revision = catalogRevision(refreshed);
    Object.assign(conn, catalog, { catalog_revision: revision });
    return conn;
  }

  assertCurrent(conn: ManagedConnection, revision: string): void {
    if (this.connections.get(conn.key) !== conn || conn.catalog_revision !== revision) {
      throw new UnionError('CATALOG_STALE', 'The connection or catalog changed before dispatch.');
    }
  }

  async verify(conn: ManagedConnection, signal?: AbortSignal): Promise<void> {
    if (conn.project_identity_uri) await verifyProject(conn.client, conn.project_identity_uri, conn.project_root, signal);
    else if (canonicalPath(conn.project_root) !== conn.project_root) {
      throw new UnionError('PROJECT_MISMATCH', 'The pinned working directory changed.');
    }
  }

  callTool(conn: ManagedConnection, tool: Tool, args: Record<string, unknown>, options: McpRequestOptions) {
    return conn.client.callTool({ name: tool.name, arguments: args },
      { ...options, timeout: REQUEST_TIMEOUT, toolDefinition: tool, allowInputRequired: true });
  }

  readResource(conn: ManagedConnection, uri: string, options: McpRequestOptions) {
    return conn.client.readResource({ uri }, { ...options, timeout: REQUEST_TIMEOUT, cacheMode: 'bypass', allowInputRequired: true });
  }

  getPrompt(conn: ManagedConnection, name: string, args: Record<string, string> | undefined, options: McpRequestOptions) {
    return conn.client.getPrompt({ name, arguments: args }, { ...options, timeout: REQUEST_TIMEOUT, allowInputRequired: true });
  }

  async close(serverId: string, instanceId: string): Promise<boolean> {
    const key = connectionKey(serverId, instanceId);
    const pending = this.pending.get(key);
    pending?.controller.abort();
    await pending?.done.catch(() => {});
    const conn = this.connections.get(key);
    if (!conn) return pending !== undefined;
    this.connections.delete(key);
    await closeTransport(conn.client, conn.transport).catch(() => {});
    return true;
  }

  async closeAll(): Promise<void> {
    this.stopped = true;
    for (const pending of this.pending.values()) pending.controller.abort();
    await Promise.allSettled([...this.pending.values()].map(({ done }) => done));
    await Promise.allSettled(this.listAllConnections().map(conn => this.close(conn.server_id, conn.instance_id)));
  }
}
