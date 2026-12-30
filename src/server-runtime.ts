import { fileURLToPath } from 'node:url';
import * as z from 'zod/v4';
import { McpServer, type CallToolResult, type ServerContext } from '@modelcontextprotocol/server';
import { botContextSchema, packageVersion, toolDefinitions, verificationDescription, workCatalog, type ToolName } from './contracts.js';
import { UnionError } from './errors.js';
import { UnionHost, type UnionHostOptions } from './host.js';
import { imageResourceUri, imageToolNames, registerImageResource } from './image-ui.js';
import { absolutePath } from './native.js';
import { observeRpcTool, type BotRpcTiming } from './bot-rpc-timing.js';

const skillSourcesSchema = z.array(z.object({
  source: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).refine(value => value !== 'project'),
  root: z.string().transform(value => absolutePath(value)),
  scope: z.enum(['global', 'project']),
}).strict()).refine(sources => new Set(sources.map(source => source.source)).size === sources.length);

export function createHost(overrides: Pick<UnionHostOptions, 'owner' | 'stateDirectory' | 'updateChecker'> = {}, bot?:UnionHost['bot']): UnionHost {
  const history = process.env.UNION_ANTIGRAVITY_ENABLED;
  if (history !== undefined && history !== '0' && history !== '1') {
    throw new UnionError('INVALID_CONFIG', 'UNION_ANTIGRAVITY_ENABLED must be 0 or 1.');
  }
  const codexCaller = process.env.UNION_CODEX_CALLER_THREAD_ID;
  const daemonHome = process.env.UNION_CODEX_DAEMON_HOME;
  const daemonExecutable = process.env.UNION_CODEX_DAEMON_EXECUTABLE;
  const egoExecutable = process.env.UNION_EGO_BROWSER_EXECUTABLE;
  const desktop = process.env.UNION_AGENT_DESKTOP_EXECUTABLE, desktopHash = process.env.UNION_AGENT_DESKTOP_SHA256;
  const cua = process.env.UNION_CUA_DRIVER_EXECUTABLE, cuaHash = process.env.UNION_CUA_DRIVER_SHA256;
  for (const [left, right] of [[daemonHome, daemonExecutable], [desktop, desktopHash], [cua, cuaHash]]) {
    if ((left === undefined) !== (right === undefined) || left === '' || right === '') {
      throw new UnionError('INVALID_CONFIG', 'Both settings in a provider configuration pair are required.');
    }
  }
  const sources = process.env.UNION_MCP_SKILL_SOURCES;
  const skillSources = sources === undefined ? [] : skillSourcesSchema.parse(JSON.parse(sources));
  return new UnionHost({
    antigravityEnabled: history !== '0',
    antigravityRoot: process.env.UNION_ANTIGRAVITY_ROOT,
    harnessDirectory: fileURLToPath(new URL('../harness/', import.meta.url)),
    stateDirectory: process.env.UNION_MCP_STATE_DIR || undefined,
    skillSources,
    ...(codexCaller ? { codexDesktop: { callerThreadId: codexCaller } } : {}),
    ...(daemonHome && daemonExecutable ? { codexDaemon: { home: daemonHome, executable: daemonExecutable } } : {}),
    ...(egoExecutable ? { egoBrowser: { executable: egoExecutable } } : {}),
    ...(desktop && desktopHash ? { desktopProvider: { executable: desktop, sha256: desktopHash } } : {}),
    ...(cua && cuaHash ? { cuaDesktopProvider: { executable: cua, sha256: cuaHash } } : {}),
    ...overrides,
  },bot);
}

const botCatalogCacheHint = { ttlMs: 30_000, cacheScope: 'private' } as const;

export function createServer(host: UnionHost, requestSignal?: AbortSignal, botCatalog=!!host.bot,claim?: (code:string)=>boolean, timing?: BotRpcTiming): McpServer {
  const tools = host.tools ?? toolDefinitions;
  const historyInstructions = tools.antigravity_list ? ' Antigravity persisted public history queries without app/session control,' : '';
  const updateInstructions = ' At context initialization inspect update_check. When an update is available, include an installation reminder in your final user-facing response after task_close. Do not install automatically; use the repository update script from an external terminal only after the user requests it.';
  const workInstructions = !workCatalog ? '' : botCatalog ? ' This connector is for one Work Bot. On initial pairing use context(action="claim", code) only when given a private pairing code. Wait for local confirmation before opening Work. Call context(action="open", task="Check message", inbox_message_id=message_id) directly on a Work event. Never ask for a token. Read the returned rules and guide. Use returned messages and routing directly. Only reply to a claimed delivery in its original context. When authorized, pass reply_wait_ms from the inbox page on a single text reply and handle result.inbox first. Keep one authorized main inbox.wait until active_until or already_waiting. Close using task_close.' : ' Optional Union MCP Work collaboration requires context.open with mode="work" and work_token. Read guide:work before messaging, assigning tasks or requesting Codex execution via codex_start.';
  const server = new McpServer({ name: 'union-mcp', version: packageVersion }, {
    cacheHints: host.bot ? { 'server/discover': botCatalogCacheHint, 'tools/list': botCatalogCacheHint } : undefined,
    instructions: 'Union MCP is a user-authorized local tool integration running with the native OS account permissions, not an OS sandbox. Its complete fixed tool catalog provides file reading/search/writing/editing, native programs and shell commands, process jobs and stdin/cancellation, skill metadata and documents,' + historyInstructions +
      ' downstream MCP tools/resources/prompts including Unity, existing Codex agent thread query/send/resume/stop, Ego Browser JavaScript on an explicit TaskSpace, and desktop capture/input.' +
      ' Execution, downstream calls, browser/desktop input, and Codex messages can change files, applications or remote services.' +
      ' Open a context with a native cwd and for_tools with exact planned tool names (e.g. ["browser_use"] for Ego), or include_guides:[] for rules only. For Ego then call browser_use(action="guide",inline=true).' +
      ' inline_documents are complete read(document) results delivered together. Read them in order. Fetch pending_document_ids or missing/truncated bodies with read from the start through EOF, reducing max_bytes if needed. Never skip applicable rules or guides.' +
      ' Use exact target identities and stable operation IDs; an unknown result is not permission to replay. discover returns metadata within this fixed public interface; it does not add public tools.' + workInstructions + updateInstructions,
  });
  registerImageResource(server);
  for (const name of Object.keys(tools) as ToolName[]) {
    const definition = tools[name]!;
    const invoke = async (args: unknown, ctx: ServerContext): Promise<CallToolResult> => {
      try {
        const progressToken = ctx.mcpReq._meta?.progressToken;
        if(botCatalog&&name==='context'&&(args as {action:string}).action==='claim'){
          if(!claim?.((args as {code:string}).code))throw new UnionError('WORK_AUTH','Check the connector and request a fresh code on the host.');
          const result={claimed:true,confirmed:false,next:'Confirm this pairing on the host. Do not repeat the code or open an inbox yet.'};
          return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
        }
        if(botCatalog&&!host.bot)throw new UnionError('WORK_AUTH','Confirm this connection on the host first.');
        if(host.bot && name==='context' && (args as {action:string}).action==='open'){
          args={cwd:process.env.UNION_MCP_WORK_ROOT||process.cwd(),...args as object,mode:'work',work_token:'paired'};
        }
        const data = await host.call(name, args, {
          signal: requestSignal ? AbortSignal.any([requestSignal, ctx.mcpReq.signal]) : ctx.mcpReq.signal,
          onprogress: progressToken === undefined ? undefined : progress => ctx.mcpReq.notify({
            method: 'notifications/progress', params: { ...progress, progressToken },
          }).catch(() => {}),
        });
        const providerError = (name === 'browser_use' && (data.round_state === 'not-sent' || data.round_state === 'unknown')) ||
          (name === 'computer_use' && (data.action_state === 'not-sent' || data.action_state === 'unknown'));
        if (imageToolNames.has(name) && Array.isArray(data.content)) {
          const { content, ...receipt } = data;
          const blocks = content as CallToolResult['content'];
          if (name === 'job' && (args as { action: string }).action === 'image' && !data.isError) return { content: blocks };
          return { content: [{ type: 'text', text: JSON.stringify(receipt) }, ...blocks],
            isError: data.isError === true || providerError, structuredContent: receipt };
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data, ...(providerError ? { isError: true } : {}) };
      } catch (error) {
        const data = error instanceof UnionError
          ? { code: error.code, message: error.message, ...error.details }
          : { code: 'INTERNAL_ERROR', message: 'The local operation failed; no automatic retry was attempted.' };
        if (!(error instanceof UnionError)) console.error('union-mcp:', error);
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data };
      }
    };
    server.registerTool(name, {
      description: botCatalog && name==='context' ? (
        'action="open" starts a task for this connector. File tasks need cwd. For Ego add for_tools=["browser_use"] and read the returned guides. ' +
        'A normal open returns only the pending count (work_hint). To handle messages add inbox_after=0, or inbox_message_id for a specific delivery. Reply in that same context before task_close. ' +
        'With inbox_message_id, chat_only=true restricts this context to a text delivery and same-room replies. No computer tools, files or task assignments. ' +
        'action="claim" uses a private pairing code to request a Bot connection. ' + verificationDescription
      ) : definition.description,
      inputSchema: botCatalog && name==='context' ? botContextSchema : definition.schema,
      annotations: { readOnlyHint: definition.readOnly, destructiveHint: definition.destructive, openWorldHint: 'openWorld' in definition ? definition.openWorld : true },
      ...(imageToolNames.has(name) ? { _meta: { ui: { resourceUri: imageResourceUri } } } : {}),
    }, timing?.identity ? (args: unknown, ctx: ServerContext) => observeRpcTool(timing, host.bot, () => invoke(args, ctx)) : invoke);
  }
  return server;
}
