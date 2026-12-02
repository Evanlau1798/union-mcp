import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type ContextState, type HostState } from './host-state.js';
import { type OperationRecord } from './store.js';

export type CodexDeliveryRequest = {
  operation_id: string;
  thread_id: string;
  execution_backend: 'desktop' | 'daemon';
  backend_instance_id: string;
  expected_title: string;
  expected_baseline_turn_id: string | null;
};

export type CodexDeliveryTool = 'codex_send' | 'codex_resume' | 'codex_stop';
export type CodexAcknowledgment = {
  native_turn_id: string | null;
  delivery_state: 'accepted' | 'not-active' | 'partial' | 'not-sent';
  stop_confirmed?: boolean;
  error_code?: string;
};

function targetHash(request: CodexDeliveryRequest): string {
  return sha256(JSON.stringify([
    request.thread_id, request.execution_backend, request.backend_instance_id,
    request.expected_title, request.expected_baseline_turn_id,
  ]));
}

function duplicate(state: HostState, context: ContextState, tool: CodexDeliveryTool, request: CodexDeliveryRequest, record: OperationRecord) {
  if (record.tool !== tool || record.payload_sha256 !== targetHash(request)) {
    throw new UnionError('OPERATION_CONFLICT', 'This operation ID is already reserved for a different Codex request.');
  }
  if (typeof record.result?.cwd === 'string') state.checkScope(context, record.result.cwd);
  return state.formatDuplicateOperation(record);
}

export function existingCodexDelivery(state: HostState, context: ContextState, tool: CodexDeliveryTool, request: CodexDeliveryRequest) {
  const record = state.store.getOperation(state.owner, request.operation_id);
  return record ? duplicate(state, context, tool, request, record) : undefined;
}

export async function dispatchCodexDelivery(
  state: HostState, context: ContextState, tool: CodexDeliveryTool, request: CodexDeliveryRequest, cwd: string,
  send: () => Promise<CodexAcknowledgment>,
): Promise<Record<string, unknown>> {
  const { owner, store, backendInstance } = state;
  const operationId = request.operation_id;
  const identity = {
    operation_id: operationId, thread_id: request.thread_id, execution_backend: request.execution_backend,
    backend_instance_id: request.backend_instance_id, cwd, turn_baseline_id: request.expected_baseline_turn_id,
    execution_complete: false, automatic_retry_safe: false, message_content_verified: false,
  };
  const uncertain = { ...identity, delivery_state: 'unknown', native_turn_id: null };
  const { existing } = store.reserveOperation({
    owner, operationId, tool, backendInstance, result: uncertain, payloadHash: targetHash(request),
  });
  if (existing) return duplicate(state, context, tool, request, existing);

  store.updateOperation(owner, operationId, { dispatch_state: 'dispatched' });
  let acknowledged: CodexAcknowledgment;
  try {
    acknowledged = await send();
  } catch (error) {
    const result = { ...uncertain, error_code: error instanceof UnionError ? error.code : 'CODEX_OUTCOME_UNKNOWN' };
    store.updateOperation(owner, operationId, { dispatch_state: 'unknown', result });
    return { ...result, dispatch_state: 'unknown', deduplicated: false };
  }
  const result = { ...identity, ...acknowledged };
  const dispatch_state = acknowledged.delivery_state === 'not-sent' ? 'failed' : 'completed';
  store.updateOperation(owner, operationId, { dispatch_state, result });
  return { ...result, dispatch_state, deduplicated: false };
}
