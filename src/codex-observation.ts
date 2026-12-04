import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { sha256 } from './documents.js';

const threadState = z.object({ type: z.string(), activeFlags: z.array(z.string()).optional() });
const threadRow = z.object({
  id: z.uuid(), title: z.string().nullish(), cwd: z.string().nullish(), hostId: z.string().nullish(),
  kind: z.string().optional(), status: z.union([threadState, z.string()]).optional(),
  updatedAt: z.union([z.string(), z.number()]).optional(),
});
const turnItem = z.object({
  id: z.string().optional(), createdAt: z.union([z.string(), z.number()]).nullish(),
  type: z.string(), phase: z.string().nullish(), text: z.string().optional(), agentThreadId: z.string().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  newThreadId: z.string().nullish(), receiverThreadId: z.string().nullish(), receiverThreadIds: z.array(z.string()).optional(),
  agentsStates: z.record(z.string(), z.unknown()).optional(),
});
const turn = z.object({
  id: z.string(), status: z.string().optional(), startedAt: z.union([z.string(), z.number()]).nullish(),
  completedAt: z.union([z.string(), z.number()]).nullish(), items: z.array(turnItem).optional(),
  nextItemCursor: z.string().max(8192).nullish(),
});
const daemonThread = threadRow.extend({
  name: z.string().nullable(), status: threadState, path: z.string().nullish(),
  model: z.string().nullish(), modelProvider: z.string().nullish(), reasoningEffort: z.string().nullish(),
})
  .transform(({ name, ...row }) => ({ ...row, title: name }));
const cursor = z.string().min(1).max(8192).nullable();
export const daemonList = z.object({ data: z.array(daemonThread), nextCursor: cursor });
export const daemonSnapshot = z.object({ thread: daemonThread });
export const daemonTurnPage = z.object({ data: z.array(turn), nextCursor: cursor });
export const daemonItemPage = z.object({
  data: z.array(z.object({ turnId: z.string(), item: turnItem })), nextCursor: cursor,
});
export const desktopItemPage = z.object({
  threadId: z.uuid(), turnId: z.string(), items: z.array(turnItem), nextItemCursor: z.string().max(8192).nullish(),
});
export const desktopList = z.object({ threads: z.array(z.unknown()), pinnedThreads: z.array(z.unknown()) });
export const desktopHistory = z.object({
  thread: threadRow.extend({ status: threadState }),
  turns: z.array(turn),
  page: z.object({ hasMore: z.boolean().optional(), nextCursor: z.string().max(8192).nullish() }).nullish(),
});
type ThreadRow = z.infer<typeof threadRow>;

function redact(text: string): string {
  return text
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|mfa\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, '[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/(\b(?:[A-Z][A-Z0-9]*_)*(?:API_?KEY|ACCESS_?TOKEN|REFRESH_?TOKEN|BOT_?TOKEN|CLIENT_?SECRET|PASSWORD|TOKEN|SECRET)\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)/gi, '$1[REDACTED]');
}

function clip(text: string, length: number): string {
  const sliced = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(sliced) ? sliced.slice(0, -1) : sliced;
}

export function isLocalCodex(thread: ThreadRow): boolean {
  return (thread.kind === undefined || thread.kind === 'codex') && (thread.hostId === undefined || thread.hostId === 'local');
}

export function publicThread(thread: ThreadRow, preview = false): Record<string, unknown> {
  const { id, title, cwd, status, updatedAt } = thread;
  const shown = typeof title === 'string' ? redact(title) : title;
  return {
    id, cwd, status, updated_at: updatedAt,
    ...(shown !== title ? { title_redacted: true } : {}),
    ...(preview && typeof shown === 'string' && shown.length > 120 ? { title_preview: clip(shown, 120) } : { title: shown }),
  };
}

export function visibleRows(items: unknown[]): ThreadRow[] {
  const rows = new Map<string, ThreadRow>();
  for (const item of items) {
    const parsed = threadRow.safeParse(item);
    if (parsed.success && isLocalCodex(parsed.data) && !rows.has(parsed.data.id)) rows.set(parsed.data.id, parsed.data);
  }
  return [...rows.values()];
}

export function readSnapshot(raw: unknown, id: string) {
  const data = desktopHistory.safeParse(raw);
  if (!data.success) throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop returned an invalid thread snapshot.');
  if (data.data.thread.id !== id || !isLocalCodex(data.data.thread)) {
    throw new UnionError('CODEX_THREAD_MISMATCH', 'The response does not identify the requested local Codex thread.');
  }
  return data.data;
}

export function turnSummary(record: z.infer<typeof turn>) {
  return { id: record.id, status: record.status, started_at: record.startedAt, completed_at: record.completedAt };
}

export function publicTurn(record: z.infer<typeof turn>, maxChars: number, nativeLimit = Infinity, withRevision = false, initialPage = true) {
  const items = record.items ?? [];
  const knownTypes = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'commandExecution', 'fileChange',
    'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'enteredReviewMode', 'exitedReviewMode',
    'contextCompaction', 'subAgentActivity']);
  const ids = new Set<string>();
  for (const item of items) {
    const candidates = item.type === 'subAgentActivity' ? [item.agentThreadId]
      : /^collabAgent.*ToolCall$/.test(item.type)
        ? [item.newThreadId, item.receiverThreadId, ...(item.receiverThreadIds ?? []), ...Object.keys(item.agentsStates ?? {})]
        : [];
    for (const id of candidates) if (typeof id === 'string' && z.uuid().safeParse(id).success) ids.add(id);
  }
  const messages = items.filter(item => item.type === 'userMessage' ||
    (item.type === 'agentMessage' && (!item.phase || ['commentary', 'final', 'final_answer'].includes(item.phase))))
    .map(item => {
      const raw = item.text ?? item.content?.filter(content => content.type === 'text').map(content => content.text).join('\n') ?? '';
      const safe = redact(raw);
      const text = clip(safe, maxChars);
      return {
        role: item.type === 'userMessage' ? 'user' : 'assistant',
        ...(item.id ? { id: item.id } : {}),
        ...(item.createdAt !== undefined ? { source_time: item.createdAt } : {}),
        ...(item.phase ? { phase: item.phase } : {}),
        text,
        ...(withRevision ? { text_revision: sha256(safe) } : {}),
        ...(text.length < safe.length ? { text_truncated: true } : {}),
        ...(raw.length >= nativeLimit ? { native_text_limit_reached: true } : {}),
      };
    });
  return {
    ...turnSummary(record), messages, subagents: [...ids].map(thread_id => ({ thread_id })),
    next_item_cursor: record.nextItemCursor ?? null,
    items_available: record.items !== undefined,
    items_complete: initialPage && record.items !== undefined && record.nextItemCursor === null,
    public_text_supported: record.items !== undefined && items.every(item => (knownTypes.has(item.type) || /^collabAgent.*ToolCall$/.test(item.type)) &&
      (item.type !== 'agentMessage' || ((!item.phase || ['analysis', 'commentary', 'final', 'final_answer'].includes(item.phase)) &&
        (item.phase === 'analysis' || item.text !== undefined || item.content !== undefined)))),
  };
}
