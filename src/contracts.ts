import { createRequire } from 'node:module';
import * as z from 'zod/v4';
import { browserGuides, browserTool, imageHandling } from './browser-contracts.js';
import { desktopTool } from './desktop-contracts.js';
import { codexControlTools, codexQueryTools } from './codex-contracts.js';
import { antigravityTools } from './antigravity-contracts.js';
import { workTools } from './work-mcp-contracts.js';
import { workEnabled } from './work-enabled.js';

const id = z.string().min(1).max(512);
const nativePath = z.string().min(1).max(32767);
export const workCatalog = workEnabled();
const catalogSize = 22 + (workCatalog ? Object.keys(workTools).length : 0);
const openContext = z.strictObject({
  action: z.literal('open'), task: z.string().min(1).max(8192), cwd: nativePath, targets: z.array(nativePath).max(32).optional(),
  for_tools: z.array(id).min(1).max(catalogSize).optional().describe('Exact tools planned for this task. Bundle their static guides and required rules.'),
  include_guides: z.array(id).max(16).optional().describe('Bundle full required documents plus these guide IDs. Use [] for rules only or ["guide:browser"] for Ego.'),
});
export const verificationDescription =
  'action="verify" checks a one-time dashboard code and records a successful connection without opening a task. It does not grant access.';
const verifyContext = z.strictObject({
  action:z.literal('verify'), code:z.string().regex(/^[A-Z2-9]{3}-[A-Z2-9]{2}$/).describe('One-time dashboard connection code.'),
});
const contextSchema = z.union([
  openContext,
  openContext.extend({ mode: z.literal('work'), work_token: id.describe('Private Work pairing token.'),
    inbox_wait_ms: z.int().min(1).max(55000).optional().describe('With inbox_after, wait for pending mail. With chat_only instead, wait once for the next new user DM. Stay below the client timeout.'),
    inbox_standby_ms: z.int().min(1).max(600000).optional().describe('Only for explicitly authorized chat_only DM standby with inbox_wait_ms. Total window, never extended. Follow each returned standby with inbox.wait in this context until it stops.'),
    chat_only: z.literal(true).optional().describe('Paired Bot only. Use either inbox_message_id for one addressed message or inbox_wait_ms alone for one new user DM. Text and replies only. No computer tools.'),
    inbox_message_id: z.int().positive().optional().describe('Fetch this pending delivery only. Use the message_id from a Work event.'),
    inbox_after: z.int().nonnegative().optional().describe('Check pending deliveries on open instead of loading conversation history. Start at 0. Returns work.messages and work.cursor without acknowledging deliveries.'),
    work_task_id: id.optional().describe('Assigned task for public tool updates when multiple tasks are active.') }),
  z.object({ action: z.literal('status'), context_id: id }).strict(),
  z.object({ action: z.literal('refresh'), context_id: id, cwd: nativePath.optional(), targets: z.array(nativePath).max(32).optional() }).strict(),
]);
export const botContextSchema=z.union([
  contextSchema.options[1].omit({mode:true,work_token:true}).partial({cwd:true}),
  ...contextSchema.options.slice(2), verifyContext,
  z.strictObject({action:z.literal('claim'),code:z.string().regex(/^UBOT-[A-F0-9]{4}(-[A-F0-9]{4}){2}$/)
    .describe('Short-lived pairing code for this private connector only. Never echo or persist it.')}),
]);
const docSource = z.object({ kind: z.literal('document'), doc_id: id }).strict();
const fileSource = z.object({ kind: z.literal('file'), path: nativePath }).strict();
const pageSize = z.number().int().min(4).max(40960).optional();
const waitMs = z.number().int().min(0).max(30000).default(0);
const readSchema = z.union([
  z.object({ context_id: id, source: z.object({ kind: z.literal('files'), paths: z.array(nativePath).min(1).max(8) }).strict() }).strict(),
  z.object({ context_id: id, source: docSource, cursor: id.optional(), max_bytes: pageSize }).strict(),
  z.object({ context_id: id, source: fileSource, max_bytes: pageSize, cursor: id.optional().describe('Continue the original snapshot using next_cursor; omit offset and limit.'), offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().max(10000).optional() }).strict()
    .refine(v=>!v.cursor || (v.offset===undefined && v.limit===undefined),'File cursor cannot be combined with offset/limit.'),
]);
const searchSchema = z.object({
  context_id: id,
  path: nativePath.optional(),
  mode: z.enum(['files', 'content']).default('content'),
  pattern: z.string().min(1).max(2048),
  is_regex: z.boolean().default(false),
  max_results: z.number().int().positive().max(1000).default(100),
}).strict();
const writeSchema = z.object({
  context_id: id,
  operation_id: id,
  path: nativePath,
  content: z.string(),
  expected_sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  create_only: z.boolean().default(false),
  mkdir_parents: z.boolean().default(false),
}).strict();
const editSchema = z.object({
  context_id: id,
  operation_id: id,
  path: nativePath,
  old_string: z.string().min(1),
  new_string: z.string(),
  replace_all: z.boolean().default(false),
  expected_sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
}).strict();
const runExecutionSchema = z.union([
  z.object({
    kind: z.literal('program'),
    executable: nativePath,
    args: z.array(z.string().max(32767)).max(256).default([]),
    show_window: z.boolean().optional().describe('Explicitly allow a Windows GUI window to appear; can affect foreground. Default requests hidden startup.'),
  }).strict(),
  z.object({
    kind: z.literal('command'),
    shell_id: id,
    command: z.string().min(1).max(65536),
  }).strict(),
]);
const runSchema = z.object({
  context_id: id,
  operation_id: id,
  cwd: nativePath.optional(),
  execution: runExecutionSchema,
  env_overrides: z.record(z.string().min(1).max(256), z.string().max(32767)).optional(),
  lifetime: z.enum(['oneshot', 'interactive', 'service']).default('oneshot'),
  stdin: z.object({
    initial_text: z.string().max(1024 * 1024).optional(),
    keep_open: z.boolean().optional(),
  }).strict().optional(),
  tty: z.boolean().default(false),
  yield_time_ms: z.number().int().min(0).max(60000).default(5000),
  execution_deadline_ms: z.number().int().min(100).max(3600000).optional(),
}).strict();
const jobSchema = z.union([
  z.object({ action: z.literal('image'), job_id: id, index: z.number().int().min(0).max(3).default(0) }).strict(),
  z.object({
    action: z.literal('status'),
    job_id: id.optional(),
    operation_id: id.optional(),
    wait_ms: waitMs,
  }).strict(),
  z.object({
    action: z.literal('read'), wait_ms: waitMs, max_bytes: pageSize,
    job_id: id,
    stream: z.enum(['combined', 'stdout', 'stderr']).default('combined'),
    cursor: id.optional(),
  }).strict(),
  z.object({
    action: z.literal('cancel'),
    job_id: id,
  }).strict(),
  z.object({
    action: z.literal('input'),
    context_id: id,
    operation_id: id,
    job_id: id,
    process_generation: id,
    backend_instance: id,
    text: z.string().max(1024 * 1024),
    close_stdin: z.boolean().default(false),
  }).strict(),
]);
const mcpSchema = z.union([
  z.object({
    action: z.literal('import'),
    context_id: id,
    sources: z.array(z.object({
      path: nativePath,
      format: z.enum(['auto', 'json', 'toml']).default('auto'),
    }).strict()).min(1).max(16),
  }).strict(),
  z.object({
    action: z.literal('connect'), inline: z.boolean().optional(),
    operation_id: id.optional().describe('Required in Work mode. Reuse for the same connection request.'),
    context_id: id,
    server_id: id,
    instance_id: id.default('default'),
    protocol_mode: z.enum(['legacy', 'pin_2026_07_28', 'auto']).optional(),
    project_id: id.optional(),
    project_root: nativePath.optional(),
  }).strict(),
  z.object({
    action: z.literal('refresh'),
    context_id: id,
    server_id: id,
    instance_id: id.optional(),
  }).strict(),
  z.object({
    action: z.literal('call'),
    context_id: id,
    operation_id: id,
    server_id: id,
    instance_id: id.optional(),
    project_id: id.optional(),
    project_root: nativePath.optional(),
    tool_name: id,
    catalog_revision: id,
    arguments: z.record(z.string(), z.unknown()).default({}),
  }).strict(),
  z.object({
    action: z.literal('read_resource'),
    context_id: id,
    server_id: id,
    instance_id: id.optional(),
    project_id: id.optional(),
    project_root: nativePath.optional(),
    uri: z.string().min(1).max(4096),
    catalog_revision: id,
  }).strict(),
  z.object({
    action: z.literal('get_prompt'),
    context_id: id,
    server_id: id,
    instance_id: id.optional(),
    project_id: id.optional(),
    project_root: nativePath.optional(),
    name: id,
    arguments: z.record(z.string(), z.string()).optional(),
    catalog_revision: id,
  }).strict(),
  z.object({
    action: z.literal('close'),
    operation_id: id.optional().describe('Required in Work mode. Reuse for the same disconnect request.'),
    context_id: id,
    server_id: id,
    instance_id: id.optional(),
  }).strict(),
]);

export const packageVersion: string = createRequire(import.meta.url)('../package.json').version;

export const toolDefinitions = {
  ...(workCatalog ? workTools : {}),
  ...antigravityTools,
  ...codexQueryTools,
  ...codexControlTools,
  browser_use: browserTool,
  computer_use: desktopTool,
  context: {
    description: 'Open, inspect, or refresh a task on the native host. An open request includes task and cwd. The optional for_tools list bundles guides for the named tools, such as browser_use. An empty include_guides list requests rules alone. ' +
      verificationDescription +
      (workCatalog ? ' For optional Work collaboration use mode="work" and work_token to receive guide:work and a private snapshot. To check new messages in one call add inbox_after:0.' : '') +
      ' Read inline_documents fully and fetch pending_document_ids with read before protected operations. Does not launch providers or version probes.',
    schema: workCatalog ? z.union([...contextSchema.options,verifyContext]) : z.union([openContext, contextSchema.options[2], contextSchema.options[3],verifyContext]),
    readOnly: false,
    destructive: false,
  },
  read: {
    description: 'Read a manifest document to EOF using its returned cursor (max_bytes can reduce the default 40 KiB page), or read a native UTF-8 file after all applicable rules were delivered. Use kind=files with paths for up to 8 first pages (check each item), or max_bytes up to 40960 for a single file. Line offsets are 1-based; 0 aliases the first line. File cursors cannot be combined with offset/limit. Continuation must return the same snapshot_id and byte_start equal to the previous byte_end; if not, stop rather than repeating content.',
    schema: readSchema,
    readOnly: true,
    destructive: false,
  },
  search: {
    description: 'Search names or UTF-8 contents in a directory or a single file. Omit path to search the declared cwd. Stay within scope and read all applicable rules first.',
    schema: searchSchema,
    readOnly: true,
    destructive: false,
  },
  write: {
    description: 'Atomically write a UTF-8 file within declared scope using a stable operation_id for durable deduplication and optional expected_sha256 conflict protection.',
    schema: writeSchema,
    readOnly: false,
    destructive: true,
  },
  edit: {
    description: 'Apply an exact UTF-8 text replacement to an existing file within declared scope using a stable operation_id and optional expected_sha256 check.',
    schema: editSchema,
    readOnly: false,
    destructive: true,
  },
  run: {
    description: 'Execute a user-authorized native program (exact executable + argv) or discovered shell command (shell_id), with native OS permissions and possible filesystem, process and network effects. Supports oneshot, interactive and service lifetimes. Read core, project rules and guide:native-exec first. Set yield_time_ms to wait for a short command. If output.preview_complete, reuse the combined preview. Requires a stable operation_id; query the original receipt after an unknown outcome instead of resending.',
    schema: runSchema,
    readOnly: false,
    destructive: true,
  },
  job: {
    description: 'Inspect a durable job receipt, read immutable spooled output, cancel owned work, or send gated stdin input to an interactive process. Status/read accept wait_ms up to 30000. Read returns status and up to max_bytes (4–40960). Use image with the original Ego job_id and zero-based index for a retained PNG alone, without rerunning a browser action. Status/read/image are observational; cancel can terminate an owned process tree, and input can trigger arbitrary actions in that program. Canceling a watch only ends observation. Use the original job_id or operation_id after an unknown result. ' + imageHandling,
    schema: jobSchema,
    readOnly: false,
    destructive: true,
  },
  discover: {
    description: 'Inspect local tool metadata, schemas (use ids to select several tools), skill metadata catalog, or imported/connected MCP server previews without launching providers or executing commands.',
    schema: z.object({
      context_id: id,
      kind: z.enum(['tools', 'schema', 'skills', 'servers']),
      query: z.string().max(1024).optional(),
      id: id.optional(),
      ids: z.array(id).min(1).max(catalogSize).optional(),
      refresh: z.boolean().default(false),
    }).strict(),
    readOnly: true,
    destructive: false,
  },
  mcp: {
    description: 'Preview MCP configuration without execution; connect, refresh or close configured downstream MCP servers; call their tools, read resources or get prompts. Use inline=true on connect to receive server instructions. Connections can start configured server processes. Downstream tool calls can modify local files, Unity projects, applications or remote services and follow the acquired downstream schema. Requires exact server_id, instance_id, project and catalog_revision binding plus the applicable guides and server instructions.',
    schema: mcpSchema,
    readOnly: false,
    destructive: true,
  },
  task_close: {
    description: 'Close this context and release its in-memory snapshots and observations. owned_jobs=retain preserves owned jobs; owned_jobs=cancel requests cancellation of owned work and can terminate owned process trees. Does not delete user files. Inspect each returned disposition; cancel_requested does not mean termination was observed.',
    schema: z.object({ context_id: id, owned_jobs: z.enum(['retain', 'cancel']).default('retain') }).strict(),
    readOnly: false,
    destructive: true,
  },
} as const;

export type ToolName = keyof typeof toolDefinitions;

export const desktopGuides = ['guide:desktop', 'guide:native-exec', 'guide:mcp'];
export const downstreamGuides = ['guide:mcp', 'guide:native-exec'];
const codex = ['guide:codex'], antigravity = ['guide:antigravity'], work = ['guide:work'];
export const startupGuides: Record<ToolName, string[]> = {
  read_chat:work, work, inbox: work, message: work, agent: work, steer: work, codex_start: work, schedule: work,
  context: [], read: [], search: [], write: [], edit: [], discover: [], task_close: [],
  run: ['guide:native-exec'], job: [], mcp: downstreamGuides,
  browser_use: browserGuides, computer_use: desktopGuides,
  codex_list: codex, codex_read: codex, codex_status: codex, codex_send: codex,
  codex_resume: codex, codex_stop: codex, codex_watch: codex,
  antigravity_list: antigravity, antigravity_read: antigravity, antigravity_status: antigravity,
};
export type ContextRequest = z.infer<typeof contextSchema>;
export type ReadRequest = z.infer<typeof readSchema>;
export type SearchRequest = z.infer<typeof searchSchema>;
export type WriteRequest = z.infer<typeof writeSchema>;
export type EditRequest = z.infer<typeof editSchema>;
export type RunRequest = z.infer<typeof runSchema>;
export type JobRequest = z.infer<typeof jobSchema>;
export type DiscoverRequest = z.infer<typeof toolDefinitions.discover.schema>;
export type McpRequest = z.infer<typeof mcpSchema>;
export type TaskCloseRequest = z.infer<typeof toolDefinitions.task_close.schema>;
