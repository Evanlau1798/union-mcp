import type {
  ChannelRecord,
  InstanceRecord,
  ActiveContextRow,
  ActiveJobRow,
  DownstreamConnectionRow,
  RequestRecord,
} from './telemetry-store.js';
import { describeRequest } from './dashboard-request-summary.js';
import { redactStoredPreview } from './telemetry-display-redact.js';
export type ConnectionSnapshot = {
  channels: ChannelRecord[];
  instances: InstanceRecord[];
  active_contexts: ActiveContextRow[];
  active_jobs: ActiveJobRow[];
  downstream_connections: DownstreamConnectionRow[];
  active_requests?: RequestRecord[];
  recent_requests?: RequestRecord[];
};
export type ConnectionTask = {
  key: string;
  source: string;
  name: string;
  tool: string;
  command: string;
  transport: string;
  stage: 'queued' | 'processing' | 'downstream';
  startedAt: number;
  background: boolean;
  cwd?: string;
  output?: { stdout: number; stderr: number };
  request: RequestRecord;
};
export type ConnectionChannel = {
  id: string;
  name: string;
  transport: string;
  status: 'online' | 'paused' | 'draining';
  slots: number;
  queued: number;
  background: number;
};
function taskKey(backend: string, operation: string | null, id: string): string {
  return JSON.stringify([backend, operation ? 'operation' : 'request', operation || id]);
}
type Identity = Pick<RequestRecord, 'backend_instance' | 'operation_id' | 'tool' | 'action' | 'request_id'>;
const toolName = (r: Identity) => r.action ? r.tool + '.' + r.action : r.tool;

// The request can finish while its job is still queued or running. History-only
// timeline rows omit previews, so they can confirm only that the request returned.
export function jobOutcome(r: Pick<RequestRecord, 'tool' | 'action' | 'status'> & { result_preview?: string | null }) {
  if (r.status !== 'completed' || !(r.tool === 'run' || (r.tool === 'browser_use' && r.action === 'run'))) return;
  let state: unknown;
  if (r.result_preview && r.result_preview.length <= 65536) {
    try {
      const receipt = JSON.parse(r.result_preview);
      state = receipt?.status ?? receipt?.round_state;
    } catch { /* Legacy preview without a readable receipt. */ }
  }
  switch (state) {
    case 'queued':
    case 'running': return '已派發 · 結果未回報';
    case 'completed': return '已完成';
    case 'failed': return '失敗';
    case 'timed_out': return '已逾時';
    case 'cancelled': return '已取消';
    case 'orphaned':
    case 'unknown': return '結果不明';
    default: return '請求已回傳';
  }
}

export function sameActivity(a: Identity, b: Identity) {
  return a.backend_instance === b.backend_instance && (a.request_id === b.request_id ||
    (!!a.operation_id && a.operation_id === b.operation_id && toolName(a) === toolName(b)));
}

function commandDetails(request: RequestRecord, job: ActiveJobRow | undefined, contexts: ActiveContextRow[]) {
  let requestedCwd: unknown;
  if (!job?.cwd && request.args_preview.length <= 65536) {
    try { requestedCwd = JSON.parse(request.args_preview)?.cwd; } catch { /* Incomplete preview. */ }
  }
  const context = request.context_id && contexts.find(c => c.backend_instance === request.backend_instance &&
    c.context_id === request.context_id && c.state === 'active');
  const cwd = job?.cwd || (typeof requestedCwd === 'string' && requestedCwd) || (context && context.cwd);
  return {
    command: describeRequest(request).command,
    cwd: cwd ? redactStoredPreview(cwd) ?? undefined : undefined,
    output: job?.status === 'running' ? { stdout: job.stdout_bytes, stderr: job.stderr_bytes } : undefined,
  };
}
export function buildConnectionView(
  snapshot: ConnectionSnapshot,
  now = Date.now(),
): { channels: ConnectionChannel[]; tasks: ConnectionTask[] } {
  const live = snapshot.instances.filter((i) => i.status !== 'offline');
  const backends = new Map(live.map((i) => [i.backend_instance, i]));
  const channelNames = new Map(snapshot.channels.map((c) => [c.channel_id, c.name]));
  const pinned = new Set(snapshot.channels.filter((c) => (c.config?.monitoring as { pinned?: boolean })?.pinned).map((c) => c.channel_id));
  const channels = [...new Set(live.map((i) => i.channel_id))]
    .sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)) || (a < b ? -1 : a > b ? 1 : 0))
    .map((id) => {
      const members = live.filter((i) => i.channel_id === id);
      const status: ConnectionChannel['status'] =
        snapshot.channels.find((c) => c.channel_id === id)?.paused || members.some((i) => i.status === 'paused')
          ? 'paused'
          : members.some((i) => i.status === 'draining')
            ? 'draining'
            : 'online';
      return {
        id,
        name: channelNames.get(id) ?? members[0]!.channel_name,
        status,
        transport: [...new Set(members.map((i) => i.transport.toUpperCase()))].sort().join(' / '),
        slots: members.reduce((n, i) => n + i.metrics.active_run_slots, 0),
        queued: members.reduce((n, i) => n + i.metrics.queued_jobs, 0),
        background: members.reduce((n, i) => n + i.metrics.live_jobs, 0),
      };
    });
  const jobs = snapshot.active_jobs.filter((j) => backends.has(j.backend_instance) && ['running', 'queued'].includes(j.status));
  const running = (snapshot.active_requests ?? snapshot.recent_requests ?? []).filter(
    (r) => backends.has(r.backend_instance) && r.status === 'running' && !(r.tool === 'job' && r.action === 'status'),
  );
  const tasksByKey = new Map<string, ConnectionTask>();
  for (const request of running) {
    const job = request.operation_id
      ? jobs.find((j) => j.backend_instance === request.backend_instance && j.operation_id === request.operation_id)
      : undefined;
    const downstream = job
      ? job.status !== 'queued'
      : ['mcp', 'browser_use', 'computer_use'].includes(request.tool) || request.tool.startsWith('codex_');
    const stage = job?.status === 'queued' ? 'queued' : downstream ? 'downstream' : 'processing';
    const name = toolName(request);
    const key = taskKey(request.backend_instance, request.operation_id, request.request_id);
    if (!tasksByKey.has(key))
      tasksByKey.set(key, {
        key,
        source: channelNames.get(request.channel_id) ?? request.channel_name,
        name,
        tool: request.tool,
        ...commandDetails(request, job, snapshot.active_contexts),
        startedAt: Math.min(request.started_at, job?.started_at ?? request.started_at),
        background: false,
        transport: backends.get(request.backend_instance)!.transport.toUpperCase(),
        stage,
        request,
      });
  }
  for (const job of jobs) {
    if (job.operation_id && running.some((r) => r.backend_instance === job.backend_instance && r.operation_id === job.operation_id)) continue;
    const instance = backends.get(job.backend_instance)!;
    const prior = job.operation_id
      ? snapshot.recent_requests?.find(
          (r) => r.backend_instance === job.backend_instance && r.operation_id === job.operation_id && toolName(r) === job.tool,
        )
      : undefined;
    const request: RequestRecord = {
      seq: 0,
      request_id: job.job_id,
      backend_instance: job.backend_instance,
      channel_id: job.channel_id,
      channel_name: channelNames.get(job.channel_id) ?? instance.channel_name,
      transport: instance.transport,
      tool: job.tool,
      action: null,
      context_id: job.context_id,
      operation_id: job.operation_id,
      target_summary: prior?.target_summary ?? job.executable,
      status: 'running',
      error_code: null,
      started_at: job.started_at,
      finished_at: null,
      duration_ms: Math.max(0, now - job.started_at),
      args_preview: prior?.args_preview ?? JSON.stringify({ executable: job.executable, cwd: job.cwd }),
      result_preview: JSON.stringify({ status: job.status, message: job.status === 'queued' ? '排隊中' : '執行中' }),
      response_bytes: 0,
      has_images: false,
    };
    const key = taskKey(job.backend_instance, job.operation_id, job.job_id);
    tasksByKey.set(key, {
      key,
      source: request.channel_name,
      name: job.tool,
      tool: job.tool,
      ...commandDetails(request, job, snapshot.active_contexts),
      startedAt: Math.min(prior?.started_at ?? job.started_at, job.started_at),
      background: true,
      transport: instance.transport.toUpperCase(),
      stage: job.status === 'queued' ? 'queued' : 'downstream',
      request,
    });
  }
  const tasks = [...tasksByKey.values()];
  tasks.sort((a, b) => a.startedAt - b.startedAt || a.key.localeCompare(b.key));
  return { channels, tasks };
}
export function timelineGroups<T extends { started_at: number; finished_at: number | null }>(
  events: T[],
  from: number,
  to: number,
  pixels: number,
) {
  type Group = { left: number; width: number; lane: number; events: T[] };
  const groups: Group[] = [],
    ends = [0, 0, 0];
  pixels = Math.max(12, pixels);
  const position = (time: number) => Math.min(pixels, Math.max(0, ((time - from) / (to - from)) * pixels));
  for (const event of [...events].sort((a, b) => a.started_at - b.started_at)) {
    const left = Math.min(pixels - 12, position(event.started_at)),
      right = Math.max(left + 12, position(event.finished_at ?? to));
    const lane = ends.findIndex((end) => end <= left);
    if (lane === -1) {
      const group = groups[groups.length - 1];
      group.events.push(event);
      group.width = Math.max(group.width, right - group.left);
      ends[group.lane] = group.left + group.width;
    } else {
      groups.push({ left, width: right - left, lane, events: [event] });
      ends[lane] = right;
    }
  }
  return groups;
}
