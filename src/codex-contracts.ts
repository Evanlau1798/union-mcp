import * as z from 'zod/v4';

const context_id = z.string().min(1).max(512);
const cursor = z.string().min(1).max(8192).optional();
const execution_backend = z.enum(['desktop', 'daemon']).optional();
const target = { context_id, execution_backend, thread_id: z.uuid(), backend_instance_id: z.string().min(1).max(512).optional() };
const statusSchema = z.object(target).strict();
const snapshotSchema = z.object({
  context_id,
  targets: z.array(z.object({
    thread_id: z.uuid(), execution_backend: z.enum(['desktop', 'daemon']),
    backend_instance_id: target.backend_instance_id,
  }).strict()).min(1).max(8).refine(rows => new Set(rows.map(row => `${row.execution_backend}:${row.thread_id}`)).size === rows.length),
  observation_revision: z.string().min(1).max(512).optional(),
  max_chars: z.number().int().min(1).max(2000).default(1000),
  item_limit: z.number().int().min(1).max(20).default(16),
}).strict();

export const codexQueryTools = {
  codex_list: {
    description: 'List bounded candidates from the existing Codex backend. Use offsets for Desktop or the native cursor for the daemon.',
    schema: z.object({
      context_id, execution_backend, cursor,
      limit: z.number().int().min(1).max(100).default(10), offset: z.number().int().min(0).max(99).optional(),
    }).strict().refine(value => value.execution_backend === 'daemon' ? value.offset === undefined : value.cursor === undefined),
    readOnly: true, destructive: false,
  },
  codex_status: {
    description: 'Read one exact native thread, or pass up to eight explicit backend/thread targets for bounded public-text snapshots. Optional observation_revision returns changed/unchanged or invalidated baselines. Never loads or wakes threads; native completion is not product acceptance.',
    schema: z.union([statusSchema, snapshotSchema]),
    readOnly: true, destructive: false,
  },
  codex_read: {
    description: 'Read public messages and subagent IDs from the exact local thread with native history cursors. Reuse the included thread status and latest turn.',
    schema: z.object({
      ...target, cursor, turn_limit: z.number().int().min(1).max(10).default(2),
      item_cursor: cursor, turn_id: z.string().min(1).max(512).optional(),
      item_limit: z.number().int().min(1).max(32).default(16),
      message_limit: z.number().int().min(1).max(20).default(12), max_chars: z.number().int().min(1).max(2000).default(1000),
      item_order: z.enum(['asc', 'desc']).optional(),
    }).strict().refine(value => Boolean(value.item_cursor) === Boolean(value.turn_id) && !(value.item_cursor && value.cursor)),
    readOnly: true, destructive: false,
  },
} as const;

export type CodexQueryTool = keyof typeof codexQueryTools;
export type CodexListRequest = z.infer<typeof codexQueryTools.codex_list.schema>;
export type CodexStatusRequest = z.infer<typeof statusSchema>;
export type CodexSnapshotRequest = z.infer<typeof snapshotSchema>;
export type CodexStatusInput = z.infer<typeof codexQueryTools.codex_status.schema>;
export type CodexReadRequest = z.infer<typeof codexQueryTools.codex_read.schema>;

const controlTarget = {
  ...target,
  execution_backend: z.enum(['desktop', 'daemon']),
  backend_instance_id: z.string().min(1).max(512),
  expected_title: z.string().min(1).max(8192),
  expected_baseline_turn_id: z.string().min(1).max(512).nullable(),
  operation_id: z.string().min(1).max(480),
};
const message = z.string().min(1).max(65536).refine(value => value.trim().length > 0 && Buffer.byteLength(value) <= 65536);
const delivery = z.object({ ...controlTarget, message }).strict();

export const codexControlTools = {
  codex_send: {
    description: 'Send a user-authorized message to one verified existing Codex agent thread and return its durable delivery receipt. The message can start or steer agent work with filesystem, process or external-service effects under that thread permissions. An accepted receipt is not completion; preserve the original operation ID when checking an unknown outcome.',
    schema: delivery, readOnly: false, destructive: true,
  },
  codex_resume: {
    description: 'Resume one verified existing Codex agent thread with a user-authorized message and a stable operation ID. This can continue autonomous agent work with filesystem, process or external-service effects under that thread permissions. Uses the original thread and delivery receipt; does not create a replacement conversation.',
    schema: delivery, readOnly: false, destructive: true,
  },
  codex_stop: {
    description: 'Request native user-stop for one verified Codex thread. Requires the current exact target and user authorization.',
    schema: z.object(controlTarget).strict(), readOnly: false, destructive: true,
  },
  codex_watch: {
    description: 'Start an owned observation job for one exact native Codex turn. Use job status with wait_ms for the result. Canceling the watch only stops observing.',
    schema: z.object({
      ...controlTarget, native_turn_id: z.string().min(1).max(512), timeout_ms: z.number().int().min(1000).max(3600000).default(60000),
    }).strict(), readOnly: false, destructive: false,
  },
} as const;

export type CodexSendRequest = z.infer<typeof delivery>;
export type CodexStopRequest = z.infer<typeof codexControlTools.codex_stop.schema>;
export type CodexWatchRequest = z.infer<typeof codexControlTools.codex_watch.schema>;
