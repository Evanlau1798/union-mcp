import { isInputRequiredResult, type InputRequiredResult } from '@modelcontextprotocol/client';
import { downstreamGuides as executionGuides, type DiscoverRequest, type McpRequest } from './contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type ContextState, type HostState } from './host-state.js';
import { ExternalMcpManager, hasInputRequests, type ManagedConnection, type McpRequestOptions } from './mcp-client.js';
import { importMcpConfigFile, toServerPreview, type ImportedServerConfig } from './mcp-config.js';
import { directoryPath } from './native.js';
import { type OperationRecord } from './store.js';

type Invocation = Extract<McpRequest, { action: 'call' | 'read_resource' | 'get_prompt' }>;
type RetainedOutput = { body: Record<string, unknown>; size: number; expiresAt: number };
const mcpGuide = ['guide:mcp'];

function describeConnection(conn: ManagedConnection): Record<string, unknown> {
  const { key: _key, client: _client, transport: _transport, instructions: _instructions, ...summary } = conn;
  return summary;
}

function intermediateError(payload: InputRequiredResult, target: Record<string, unknown>): UnionError {
  return new UnionError('UNSUPPORTED_CAPABILITY', 'The provider requested additional input. This host cannot continue the operation.', {
    ...target, resultType: payload.resultType,
    ...(hasInputRequests(payload) ? { inputRequests: payload.inputRequests } : {}),
    ...('requestState' in payload ? { requestState: payload.requestState } : {}),
  });
}

export class HostMcp {
  private readonly manager = new ExternalMcpManager();
  private readonly imported = new Map<string, ImportedServerConfig>();
  private readonly outputs = new Map<string, RetainedOutput>();
  private outputBytes = 0;

  constructor(private readonly state: HostState, private readonly outputLimit: number) {}

  async shutdown(): Promise<void> {
    await this.manager.closeAll();
    this.outputs.clear();
    this.outputBytes = 0;
  }

  listConnections(): ManagedConnection[] {
    return this.manager.listAllConnections();
  }

  async adminDisconnect(serverId: string, instanceId: string): Promise<boolean> {
    const conn = this.manager.getConnection(serverId, instanceId);
    const closed = await this.manager.close(serverId, instanceId);
    if (conn?.instructions_doc_id) {
      for (const item of this.state.contexts.values()) item.dynamicDocs.delete(conn.instructions_doc_id);
    }
    return closed;
  }

  async disconnectAll(): Promise<number> {
    const connections = this.manager.listAllConnections();
    for (const conn of connections) {
      if (conn.instructions_doc_id) {
        for (const item of this.state.contexts.values()) item.dynamicDocs.delete(conn.instructions_doc_id);
      }
    }
    await this.manager.closeAll();
    return connections.length;
  }

  private registerInstructions(context: ContextState, conn: ManagedConnection): void {
    if (conn.instructions_doc_id && conn.instructions) {
      context.dynamicDocs.set(conn.instructions_doc_id, {
        id: conn.instructions_doc_id,
        path: `mcp://${encodeURIComponent(conn.server_id)}/${encodeURIComponent(conn.instance_id)}/instructions`,
        requires: ['core', ...mcpGuide],
        kind: 'mcp_instructions', staticBody: Buffer.from(conn.instructions, 'utf8'),
      });
    }
  }

  prepareInstructions(contextId: string, docId: string): void {
    const context = this.state.getContext(contextId);
    const conn = this.manager.listAllConnections().find(item => item.instructions_doc_id === docId);
    if (!conn) throw new UnionError('SERVER_NOT_CONNECTED', 'No current connection provides that instructions document.');
    this.checkReady(context, conn.project_root, mcpGuide);
    this.registerInstructions(context, conn);
  }

  private checkReady(context: ContextState, root: string | undefined, extra: string[]): void {
    if (root) this.state.checkScope(context, root);
    const docs = this.state.docs;
    docs.assertReady(context, docs.synchronize(context, root, undefined, extra), extra);
  }

  private instanceId(serverId: string, instanceId?: string): string {
    if (instanceId === undefined && this.manager.listConnectionsForServer(serverId).length > 1) {
      throw new UnionError('ROUTING_AMBIGUOUS', 'Specify an exact instance_id when multiple instances are connected.');
    }
    return instanceId ?? 'default';
  }

  private resolveConnection(serverId: string, instanceId?: string): ManagedConnection {
    const conn = this.manager.getConnection(serverId, this.instanceId(serverId, instanceId));
    if (!conn) throw new UnionError('SERVER_NOT_CONNECTED', 'The requested MCP instance is not connected.');
    return conn;
  }

  private checkRoute(context: ContextState, request: Invocation, conn: ManagedConnection): void {
    this.state.checkScope(context, conn.project_root);
    if ((request.project_id !== undefined && request.project_id !== conn.project_id)
      || (request.project_root !== undefined && directoryPath(request.project_root) !== conn.project_root)
      || ((conn.project_id || conn.project_identity_uri) && request.project_id === undefined && request.project_root === undefined)) {
      throw new UnionError('PROJECT_MISMATCH', 'Supply a project_id or root that matches the verified connection.', {
        instance_id: conn.instance_id, expected_project_id: conn.project_id, expected_project_root: conn.project_root,
      });
    }
    this.manager.assertCurrent(conn, request.catalog_revision);
  }

  discover(request: DiscoverRequest, query: string): Record<string, unknown> {
    const matches = (id: string) => (!request.id || request.id === id) && id.toLocaleLowerCase().includes(query);
    const imported = [...this.imported.values()];
    const connected = this.manager.listAllConnections();
    if (!imported.length && !connected.length) {
      return { kind: 'servers', status: 'catalog_unavailable', items: [], reason: 'Import an MCP configuration to preview available servers.' };
    }
    return {
      kind: 'servers', status: 'ok',
      imported: imported.filter(item => matches(item.server_id)).map(toServerPreview),
      connected: connected.filter(item => matches(item.server_id)).map(describeConnection),
    };
  }

  private importConfigs(request: Extract<McpRequest, { action: 'import' }>, context: ContextState): Record<string, unknown> {
    this.checkReady(context, undefined, mcpGuide);
    const next = new Map(this.imported);
    const imported: ImportedServerConfig[] = [];
    for (const source of request.sources) {
      const parsed = importMcpConfigFile(source.path, source.format);
      for (const [id, prior] of next) if (prior.source === parsed.source) next.delete(id);
      for (const server of parsed.servers) {
        if (next.has(server.server_id)) {
          throw new UnionError('CONFIG_CONFLICT', 'Two config sources define the same server_id.', { server_id: server.server_id });
        }
        next.set(server.server_id, server);
        imported.push(server);
      }
    }
    this.imported.clear();
    for (const [id, entry] of next) this.imported.set(id, entry);
    return { context_id: context.id, action: 'import', executed_commands: false, connected: false, servers: imported.map(toServerPreview) };
  }

  async call(request: McpRequest, options: McpRequestOptions): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    if (request.action === 'import') return this.importConfigs(request, context);
    if (request.action === 'connect') {
      const config = this.imported.get(request.server_id);
      if (!config) throw new UnionError('SERVER_NOT_FOUND', 'Import the requested MCP server first.');
      const projectRoot = directoryPath(request.project_root ?? config.cwd ?? context.cwd);
      const cwd = directoryPath(config.cwd ?? projectRoot);
      this.checkReady(context, projectRoot, executionGuides);
      if (cwd !== projectRoot) this.checkReady(context, cwd, executionGuides);
      const scopeRevision = context.scopeRevision;
      const conn = await this.manager.connect({
        config, instanceId: request.instance_id,
        protocolMode: request.protocol_mode ?? (config.protocol_era === '2026-07-28' ? 'pin_2026_07_28' : 'legacy'),
        projectId: request.project_id, projectRoot, cwd, now: this.state.now(),
      }, options.signal);
      try {
        const current = this.state.getContext(context.id);
        if (scopeRevision !== current.scopeRevision) throw new UnionError('SCOPE_CHANGED', 'Scope changed while connecting.');
        this.checkReady(current, projectRoot, executionGuides);
        if (cwd !== projectRoot) this.checkReady(current, cwd, executionGuides);
        this.registerInstructions(current, conn);
        this.state.docs.synchronize(current);
        const doc = conn.instructions_doc_id;
        const bundle = request.inline ? this.state.docs.inlineDocuments(current, doc ? [doc] : []) : undefined;
        return {
          context_id: context.id, action: 'connect', ...describeConnection(conn), ...bundle,
          instructions_delivered: doc === null || bundle?.pending_document_ids.length === 0,
        };
      } catch (error) {
        await this.manager.close(conn.server_id, conn.instance_id);
        throw error;
      }
    }
    if (request.action === 'close') {
      const instanceId = this.instanceId(request.server_id, request.instance_id);
      const conn = this.manager.getConnection(request.server_id, instanceId);
      if (conn) this.state.checkScope(context, conn.project_root);
      const pendingRoot = this.manager.pendingRoot(request.server_id, instanceId);
      if (pendingRoot) this.state.checkScope(context, pendingRoot);
      const closed = await this.manager.close(request.server_id, instanceId);
      if (conn?.instructions_doc_id) {
        for (const item of this.state.contexts.values()) item.dynamicDocs.delete(conn.instructions_doc_id);
      }
      return { context_id: context.id, action: 'close', server_id: request.server_id, instance_id: instanceId, closed };
    }
    if (request.action === 'call') {
      const receipt = this.state.store.getOperation(this.state.owner, request.operation_id);
      if (receipt) {
        if (receipt.tool === 'mcp.call' && typeof receipt.result?.project_root === 'string') {
          this.state.checkScope(context, receipt.result.project_root);
        }
        return this.duplicate(receipt);
      }
    }
    const conn = this.resolveConnection(request.server_id, request.instance_id);
    if (request.action === 'refresh') {
      this.checkReady(context, conn.project_root, mcpGuide);
      const refreshed = await this.manager.refresh(conn, options.signal);
      this.registerInstructions(this.state.getContext(context.id), refreshed);
      return { context_id: context.id, action: 'refresh', ...describeConnection(refreshed) };
    }

    this.checkRoute(context, request, conn);
    this.registerInstructions(context, conn);
    const required = [
      ...(request.action === 'call' ? executionGuides : mcpGuide),
      ...(conn.instructions_doc_id ? [conn.instructions_doc_id] : []),
    ];
    this.checkReady(context, conn.project_root, required);
    const scopeRevision = context.scopeRevision;
    const documentRevision = this.state.docs.requiredRevision(context, required);
    const identity = {
      server_id: conn.server_id, instance_id: conn.instance_id, project_id: conn.project_id, project_root: conn.project_root,
      catalog_revision: request.catalog_revision,
    };
    const verify = async () => {
      await this.manager.verify(conn, options.signal);
      options.signal?.throwIfAborted();
      const current = this.state.getContext(context.id);
      if (current.scopeRevision !== scopeRevision) throw new UnionError('SCOPE_CHANGED', 'The context scope changed before dispatch.');
      this.checkRoute(current, request, conn);
      this.checkReady(current, conn.project_root, required);
      if (this.state.docs.requiredRevision(current, required) !== documentRevision) {
        throw new UnionError('DOCUMENT_STALE', 'Required documents changed before dispatch.');
      }
    };

    if (request.action === 'read_resource' || request.action === 'get_prompt') {
      if (request.action === 'read_resource' && !conn.resources.some(item => item.uri === request.uri)
        || request.action === 'get_prompt' && !conn.prompts.some(item => item.name === request.name)) {
        throw new UnionError('INVALID_ARGUMENT', 'The requested resource or prompt is absent from the acquired catalog.');
      }
      await verify();
      const result = request.action === 'read_resource'
        ? await this.manager.readResource(conn, request.uri, options)
        : await this.manager.getPrompt(conn, request.name, request.arguments, options);
      if (isInputRequiredResult(result)) throw intermediateError(result, identity);
      const target = request.action === 'read_resource' ? { uri: request.uri } : { name: request.name };
      return { context_id: context.id, action: request.action, ...identity, ...target, result };
    }

    const tool = conn.tools.find(item => item.name === request.tool_name);
    if (!tool) throw new UnionError('INVALID_ARGUMENT', 'The requested tool is absent from the acquired catalog.');
    const { store, owner, backendInstance } = this.state;
    const operationId = request.operation_id;
    const delivery = { ...identity, context_id: context.id, operation_id: operationId, tool_name: tool.name };
    const { existing, record } = store.reserveOperation({
      owner, operationId, tool: 'mcp.call', backendInstance, result: delivery,
      payloadHash: sha256(JSON.stringify([identity, request.tool_name, request.arguments])),
    });
    if (existing) return this.duplicate(existing);
    try {
      if (this.state.beforeStart) await this.state.beforeStart();
      await verify();
      store.updateOperation(owner, operationId, { dispatch_state: 'dispatched' });
    } catch (cause) {
      const error = cause instanceof UnionError ? cause : new UnionError('MCP_NOT_DISPATCHED', 'The external request stopped before dispatch.');
      store.updateOperation(owner, operationId, { dispatch_state: 'failed', error: { code: error.code, message: error.message } });
      throw error;
    }

    this.state.stats.protectedMcpCalls++;
    let response;
    try {
      response = await this.manager.callTool(conn, tool, request.arguments, options);
    } catch {
      const error = new UnionError('DOWNSTREAM_OUTCOME_UNKNOWN', 'The request was dispatched, but no conclusive provider result was received.', {
        ...delivery, dispatch_state: 'unknown',
      });
      store.updateOperation(owner, operationId, { dispatch_state: 'unknown', result: delivery, error: { code: error.code, message: error.message } });
      throw error;
    }
    if (isInputRequiredResult(response)) {
      const error = intermediateError(response, delivery);
      store.updateOperation(owner, operationId, { dispatch_state: 'failed', error: { code: error.code, message: error.message, details: delivery } });
      this.retain(record, error.details);
      throw error;
    }

    const receipt = { ...delivery, dispatch_state: 'completed', isError: response.isError === true };
    store.updateOperation(owner, operationId, { dispatch_state: 'completed', result: receipt });
    const output = { content: response.content, structuredContent: response.structuredContent ?? null };
    this.retain(record, output);
    return { ...receipt, ...output, deduplicated: false, payload_compared: false };
  }

  private reclaim(): void {
    for (const [id, output] of this.outputs) {
      if (output.expiresAt <= this.state.now()) {
        this.outputs.delete(id);
        this.outputBytes -= output.size;
      }
    }
  }

  private retain(record: OperationRecord, body: Record<string, unknown>): void {
    this.reclaim();
    const size = Buffer.byteLength(JSON.stringify(body));
    if (size > this.outputLimit || this.state.store.isOperationExpired(record)) return;
    while (this.outputBytes + size > this.outputLimit) {
      const [id, output] = this.outputs.entries().next().value!;
      this.outputs.delete(id);
      this.outputBytes -= output.size;
    }
    this.outputs.set(record.operation_id, { body, size, expiresAt: record.expires_at });
    this.outputBytes += size;
  }

  private duplicate(receipt: OperationRecord): Record<string, unknown> {
    this.reclaim();
    if (receipt.tool !== 'mcp.call' || this.state.store.isOperationExpired(receipt)) {
      return this.state.formatDuplicateOperation(receipt);
    }
    const retained = this.outputs.get(receipt.operation_id);
    if (receipt.dispatch_state === 'failed' && retained && receipt.error) {
      throw new UnionError(receipt.error.code, receipt.error.message, { ...retained.body, deduplicated: true, payload_compared: false });
    }
    const details = this.state.formatDuplicateOperation(receipt);
    if (receipt.dispatch_state === 'completed' && !retained) {
      throw new UnionError('OUTPUT_UNAVAILABLE', 'The retained response is unavailable. The operation was already dispatched.', details);
    }
    return { ...details, ...retained?.body };
  }
}
