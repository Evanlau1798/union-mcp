import * as z from 'zod/v4';
import { type CodexReadRequest, type CodexSnapshotRequest, type CodexStatusRequest } from './codex-contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type ContextState, type HostState } from './host-state.js';
import { isWithin } from './native.js';

const timestamp = z.union([z.string().max(128), z.number()]).nullish();
const summary = z.object({ id: z.string().max(512), status: z.string().optional(), started_at: timestamp, completed_at: timestamp });
const message = z.object({ role: z.string(), text: z.string(), phase: z.string().optional(), id: z.string().optional(),
  source_time: timestamp, text_revision: z.string().optional(), text_truncated: z.boolean().optional(), native_text_limit_reached: z.boolean().optional() });
const observation = z.object({
  execution_backend: z.string(), backend_instance_id: z.string(), source: z.string(), observed_at: z.number(),
  thread: z.object({ id: z.string(), cwd: z.string(), title: z.string().nullish(), title_redacted: z.boolean().optional(),
    status: z.object({ type: z.string(), activeFlags: z.array(z.string()).optional() }), updated_at: timestamp }),
  latest_turn: summary.nullable(),
  turns: z.array(summary.extend({ messages: z.array(message), next_item_cursor: z.string().nullable(),
    items_available: z.boolean(), items_complete: z.boolean(), public_text_supported: z.boolean() })).optional(),
  pagination: z.object({ next_cursor: z.string().nullable(), has_more: z.boolean().nullable() }).optional(),
});
const live = new Set(['active', 'idle', 'systemError']);

function project(raw: unknown, verified: unknown) {
  const a = observation.safeParse(raw), b = observation.safeParse(verified);
  if (!a.success || !b.success) throw new UnionError('CODEX_PROTOCOL_ERROR', 'The bounded observation projection is unavailable.');
  const first = a.data, after = b.data;
  const consistent = first.thread.id === after.thread.id && first.thread.cwd === after.thread.cwd &&
    first.thread.title === after.thread.title && first.backend_instance_id === after.backend_instance_id &&
    JSON.stringify(first.latest_turn) === JSON.stringify(after.latest_turn) &&
    JSON.stringify(first.thread) === JSON.stringify(after.thread);
  const turns = first.turns ?? [], latest = after.latest_turn;
  const current = consistent && latest ? turns.find(turn => turn.id === latest.id) : undefined;
  const publicMessage = (turn: typeof turns[number]) => {
    const value = turn.messages.filter(item => item.role === 'assistant' && item.text.trim().length > 0).at(-1);
    if (!value) return null;
    const { text_revision: _private, ...visible } = value;
    return { ...visible, turn_id: turn.id, source_time: value.source_time ?? null,
      text_truncated: value.text_truncated === true, native_text_limit_reached: value.native_text_limit_reached === true };
  };
  const currentMessage = current ? publicMessage(current) : null;
  const previous = consistent && latest ? turns.filter(turn => turn.id !== latest.id).map(publicMessage).find(value => value !== null) ?? null : null;
  const state = after.thread.status.type;
  const items = !current?.items_available ? 'unavailable' : current.items_complete ? 'complete' : 'partial';
  const supported = current?.public_text_supported === true;
  return {
    private_revisions: turns.map(turn => turn.messages.map(item => item.text_revision ?? null)),
    execution_backend: after.execution_backend, backend_instance_id: after.backend_instance_id,
    thread: after.thread, source: after.source, observed_at: after.observed_at,
    native_state: live.has(state) ? 'live' : state === 'notLoaded' ? 'notLoaded' : 'unknown',
    evidence: live.has(state) ? 'live' : turns.length ? 'history_only' : 'unavailable',
    latest_turn: latest, latest_assistant: currentMessage,
    previous_turn_reference: previous,
    source_times: { thread_updated_at: after.thread.updated_at ?? null, turn_started_at: latest?.started_at ?? null,
      turn_completed_at: latest?.completed_at ?? null, units: 'native_unmodified' },
    public_text_state: currentMessage ? 'available' : !supported ? 'unavailable' : items === 'complete' ? 'none' : items === 'partial' ? 'not_observed' : 'unavailable',
    coverage: { consistent, current_turn_items: items, public_text_supported: supported, latest_message_confirmed: Boolean(currentMessage) && supported,
      history_has_more: first.pagination?.has_more ?? null, atomic: false },
    continuation: {
      tool: 'codex_read', next_cursor: first.pagination?.next_cursor ?? null,
      ...(after.execution_backend === 'daemon' ? { item_order: 'desc' } : {}),
      turns: turns.filter(turn => turn.next_item_cursor).map(turn => ({ turn_id: turn.id, item_cursor: turn.next_item_cursor })),
    },
  };
}

export function queryCoverage(context: ContextState, backend: string, rows: { cwd?: unknown }[], window: Record<string, unknown>, state = 'queried', pageRows = rows) {
  const scopes = [{ path: context.cwd, kind: 'directory' }, ...context.targets.map(target => ({ path: target.canonical, kind: target.file ? 'file' : 'directory' }))];
  return {
    full_machine_scan: false,
    scopes: scopes.map(scope => {
      const matches = (row: { cwd?: unknown }) => typeof row.cwd === 'string' && (scope.kind === 'file' ? row.cwd === scope.path : isWithin(row.cwd, scope.path));
      const candidate_count = rows.filter(matches).length, returned = pageRows.filter(matches).length;
      return { ...scope, candidate_count, returned, state: state !== 'queried' ? 'backend_unavailable' : candidate_count ? 'visible_candidates' : 'not_observed_in_candidate_window' };
    }),
    candidate_window: window,
    backends: ['desktop', 'daemon'].map(execution_backend => ({ execution_backend, state: execution_backend === backend ? state : 'not_queried' })),
  };
}

type Baseline = { binding: string; hashes: string[]; expires: number };
export class CodexSnapshots {
  private readonly revisions = new Map<string, Baseline>();
  constructor(private readonly state: HostState,
    private readonly observe: (request: CodexStatusRequest, history?: CodexReadRequest, recent?: boolean) => Promise<unknown>) {}

  async read(request: CodexSnapshotRequest, context: ContextState, recheck: () => ContextState): Promise<Record<string, unknown>> {
    for (const [key, value] of this.revisions) if (value.expires <= this.state.now() || this.state.contexts.get(value.binding.split('|')[0]!)?.state !== 'active') this.revisions.delete(key);
    const results: Record<string, unknown>[] = [], hashes: string[] = [];
    for (const target of request.targets) {
      try {
        const input = { context_id: context.id, ...target };
        let raw: unknown, readError: string | undefined;
        try {
          raw = await this.observe(input, { ...input, turn_limit: 2, item_limit: request.item_limit,
            message_limit: request.item_limit, max_chars: request.max_chars }, true);
        } catch (error) {
          if (!(error instanceof UnionError)) throw error;
          raw = await this.observe(input);
          readError = error.code;
        }
        const checked = await this.observe(input);
        const { private_revisions, ...projection } = project(raw, checked);
        const snapshot = { ...projection, ...(readError ? { read_error: { code: readError } } : {}) };
        const { observed_at: _time, ...stable } = snapshot;
        hashes.push(readError || !snapshot.coverage.consistent ? '' : sha256(JSON.stringify([stable, private_revisions])));
        results.push({ ...target, observation_state: 'observed', snapshot });
      } catch (error) {
        if (!(error instanceof UnionError)) throw error;
        hashes.push('');
        results.push({ ...target, observation_state: ['SCOPE_CHANGED', 'CODEX_SCOPE_UNCONFIRMED'].includes(error.code) ? 'not_visible' : 'unavailable', error: { code: error.code } });
      }
    }
    const current = recheck();
    const binding = [context.id, this.state.backendInstance, this.state.owner, current.scopeRevision, current.manifestRevision,
      JSON.stringify(request.targets), request.item_limit, request.max_chars].join('|');
    const before = request.observation_revision ? this.revisions.get(request.observation_revision) : undefined;
    const valid = before?.binding === binding && before.expires > this.state.now();
    const observation_revision = this.state.id('codex_observation');
    while (this.revisions.size >= 128) this.revisions.delete(this.revisions.keys().next().value!);
    this.revisions.set(observation_revision, { binding, hashes, expires: Math.min(current.expiresAt, this.state.now() + 15 * 60 * 1000) });
    return {
      context_id: current.id, observed_at: this.state.now(), observation_revision,
      query_scope: { cwd: current.cwd, targets: current.targets.map(target => ({ path: target.canonical, kind: target.file ? 'file' : 'directory' })) },
      scope_revision: current.scopeRevision, document_revision: current.manifestRevision,
      revision_state: !request.observation_revision ? 'initial' : valid ? 'valid' : 'invalidated',
      requery_performed: true, rules_reuse: 'not_supported', product_acceptance: 'not_evaluated',
      results: results.map((row, i) => valid && hashes[i] && hashes[i] === before.hashes[i]
        ? { ...request.targets[i], observation_state: 'observed', change: 'unchanged' }
        : { ...row, change: 'changed' }),
    };
  }
}
