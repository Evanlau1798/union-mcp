import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import type { ServerResponse } from 'node:http';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Pickup } from './work-timing.js';

const rpc = channel('union-mcp.bot-rpc');
const methods = new Set(['initialize', 'notifications/initialized', 'notifications/cancelled', 'ping',
  'server/discover', 'tools/list', 'tools/call', 'resources/list', 'resources/read', 'resources/templates/list',
  'prompts/list', 'prompts/get', 'completion/complete', 'logging/setLevel', 'events/list', 'events/subscribe', 'events/unsubscribe']);

type Identity = { actor: string; id: string; generation?: number };
type Observation = { msg: number; path: Pickup['path']; started: number; retrieved: number };
type ToolScope = { identity: Identity; pickups: Observation[]; active: boolean };
const toolScope = new AsyncLocalStorage<ToolScope>();

export type BotRpcTiming = {
  // Epoch milliseconds. Responded means the SDK returned a Response (possibly streaming); finished is HTTP finish.
  arrived: number; access_verified?: number; body_parsed?: number; start?: number; bot_verified?: number;
  dispatched?: number; responded?: number; actor?: string; method?: string; tool?: string;
  identity?: Identity; pickups: Observation[];
};

export const rpcArrival = () => rpc.hasSubscribers ? Date.now() : undefined;

export function beginBotRpc(arrived: number, outgoing: ServerResponse): BotRpcTiming {
  const timing: BotRpcTiming = { arrived, pickups: [] };
  const publish = (aborted: boolean) => {
    if (!rpc.hasSubscribers) return;
    const { identity, pickups, ...phases } = timing;
    const now = Date.now(), status = outgoing.headersSent ? outgoing.statusCode : undefined;
    rpc.publish({ ...phases, ...(aborted ? { closed: now } : { finished: now }),
      ...(timing.start !== undefined ? { ms: now - timing.start } : {}), status,
      pickups: !aborted && status !== undefined && status >= 200 && status < 300 ? pickups.slice() : [] });
  };
  outgoing.once('finish', () => publish(false));
  outgoing.once('close', () => { if (!outgoing.writableFinished) publish(true); });
  return timing;
}

export function describeBotRpc(timing: BotRpcTiming, method: unknown, tool: unknown, catalog: object) {
  // The compatible labels are fixed protocol/catalog values. Unknown input is private.
  if (typeof method === 'string' && methods.has(method)) timing.method = method;
  if (method === 'tools/call' && typeof tool === 'string' && Object.hasOwn(catalog, tool)) timing.tool = tool;
}

function sameIdentity(identity: Identity, actor: string, connection?: string, generation?: number) {
  return identity.actor === actor && identity.id === connection && identity.generation === generation;
}

// Each successful tool has its own async context, even if a transport handles concurrent calls.
export async function observeRpcTool(timing: BotRpcTiming, bot: Identity | undefined, invoke: () => Promise<CallToolResult>) {
  const identity = timing.identity;
  if (!identity || !bot || !sameIdentity(identity, bot.actor, bot.id, bot.generation)) return invoke();
  const scope: ToolScope = { identity, pickups: [], active: true };
  try {
    const result = await toolScope.run(scope, invoke);
    if (scope.pickups.length && !result.isError && result.structuredContent) {
      // Only link deliveries that the successful tool result actually contains.
      const data = result.structuredContent as Record<string, unknown>;
      const ids = new Set<number>();
      for (const page of [data, data.work, data.inbox]) {
        const messages = (page as { messages?: unknown } | undefined)?.messages;
        if (Array.isArray(messages)) for (const item of messages) ids.add(item?.id);
      }
      for (const pickup of scope.pickups) if (ids.has(pickup.msg)) timing.pickups.push(pickup);
    }
    return result;
  } finally { scope.active = false; }
}

// Called only after the existing delivery transaction commits. No extra database access.
export function recordRpcPickup(actor: string, ids: number[], pickup: Pickup, connection?: string, generation?: number) {
  if (!ids.length || !rpc.hasSubscribers) return;
  const scope = toolScope.getStore();
  if (!scope?.active || !sameIdentity(scope.identity, actor, connection, generation)) return;
  const retrieved = Date.now();
  for (const msg of ids) if (Number.isSafeInteger(msg) && msg > 0) scope.pickups.push({ msg, path: pickup.path, started: pickup.started, retrieved });
}
