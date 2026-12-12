import * as z from 'zod/v4';

const context_id = z.string().min(1).max(512);
export const conversationId = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const source = z.enum(['app', 'ide', 'cli']).default('app');
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const limit = z.number().int().min(1).max(50).default(20);
const list = z.object({ context_id, source, query: z.string().max(200).default(''), offset: integer.default(0), limit }).strict();
const status = z.object({ context_id, source, conversation_id: conversationId }).strict();
const read = z.object({
  context_id, source, conversation_id: conversationId, before_step: integer.optional(), limit,
  max_chars: z.number().int().min(1).max(16000).default(6000), text_offset: integer.optional(),
  text_cursor: z.string().regex(/^[0-9a-z]+\.[0-9a-f]{64}$/).max(512).optional(),
}).strict().refine(value => (value.text_offset === undefined || value.before_step !== undefined)
  && (value.text_cursor === undefined || value.text_offset !== undefined), {
  message: 'Text continuation requires before_step and text_offset.',
});

export const antigravityTools = {
  antigravity_list: {
    description: 'Search and page the local Antigravity app/ide/cli history index after reading guide:antigravity. Reads persisted SQLite snapshots only; does not contact, start, resume or stop Antigravity. Sources remain separate; returned state is not live execution status.',
    schema: list, readOnly: true, destructive: false, openWorld: false,
  },
  antigravity_status: {
    description: 'Read persisted Antigravity metadata for an exact conversation_id and source after reading guide:antigravity. is_live=false and state=unknown; saved run status never proves current execution or termination. Does not wake an app, session or model.',
    schema: status, readOnly: true, destructive: false, openWorld: false,
  },
  antigravity_read: {
    description: 'Read only persisted public user/assistant text from one exact Antigravity conversation and source after reading guide:antigravity. Reuse included conversation metadata. Page newest steps with before_step; complete a long message using its next_action before moving to older steps. Excludes thinking, configurations and raw tool output. No session control or app/RPC connection.',
    schema: read, readOnly: true, destructive: false, openWorld: false,
  },
} as const;
export type AntigravityTool = keyof typeof antigravityTools;
export type AntigravityList = z.infer<typeof list>;
export type AntigravityStatus = z.infer<typeof status>;
export type AntigravityRead = z.infer<typeof read>;
export type AntigravityRequest = AntigravityList | AntigravityStatus | AntigravityRead;
