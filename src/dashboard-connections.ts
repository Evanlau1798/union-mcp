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

// Number duplicates across the whole roster so filtering a room never changes the labels.
export function botNames(agents: { id: string; name: string }[]) {
  const names = new Map(agents.map(a => [a.id,a.name]));
  const groups = new Map<string,string[]>();
  for (const [id,name] of names) {
    const ids = groups.get(name);
    if (ids) ids.push(id);
    else groups.set(name,[id]);
  }
  for (const [name,ids] of groups) {
    if (ids.length < 2) continue;
    let n = 1;
    for (const id of ids.sort()) {
      while (groups.has(name+' #'+n)) n++;
      names.set(id,name+' #'+n++);
    }
  }
  return names;
}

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
type Identity = Pick<RequestRecord, 'backend_instance' | 'bot_id' | 'operation_id' | 'tool' | 'action' | 'request_id'>;
const toolName = (r: Identity) => r.action ? r.tool + '.' + r.action : r.tool;
export function taskKey(r: Identity): string {
  return JSON.stringify([r.backend_instance, r.bot_id, toolName(r), r.operation_id || null, r.operation_id ? null : r.request_id]);
}

function matchesJob(r: Identity, job: ActiveJobRow) {
  return r.backend_instance === job.backend_instance && r.bot_id === job.bot_id &&
    r.operation_id === job.operation_id && toolName(r) === job.tool;
}

// The request can finish while its job is still queued or running. History-only
// timeline rows omit previews, so they can confirm only that the request returned.
export function jobOutcome(r: Pick<RequestRecord, 'tool' | 'action' | 'status' | 'job_status'> & { result_preview?: string | null }) {
  if (!(r.tool === 'run' || (r.tool === 'browser_use' && r.action === 'run'))) return;
  let state: unknown = r.job_status;
  if (!state && r.status !== 'completed') return;
  if (!state && r.result_preview && r.result_preview.length <= 65536) {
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
  return a.backend_instance === b.backend_instance && a.bot_id === b.bot_id && (a.request_id === b.request_id ||
    (!!a.operation_id && a.operation_id === b.operation_id && toolName(a) === toolName(b)));
}

function commandDetails(request: RequestRecord, job: ActiveJobRow | undefined, contexts: ActiveContextRow[]) {
  const requestedCwd = activityCwd(request);
  const context = request.context_id && contexts.find(c => c.backend_instance === request.backend_instance &&
    c.context_id === request.context_id && c.state === 'active');
  const cwd = job?.cwd || requestedCwd || (context && context.cwd);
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
      ? jobs.find((j) => matchesJob(request, j))
      : undefined;
    const downstream = job
      ? job.status !== 'queued'
      : ['mcp', 'browser_use', 'computer_use'].includes(request.tool) || request.tool.startsWith('codex_');
    const stage = job?.status === 'queued' ? 'queued' : downstream ? 'downstream' : 'processing';
    const name = toolName(request);
    const key = taskKey(request);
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
    if (job.operation_id && running.some((r) => matchesJob(r, job))) continue;
    const instance = backends.get(job.backend_instance)!;
    const prior = job.operation_id
      ? snapshot.recent_requests?.find((r) => matchesJob(r, job))
      : undefined;
    const request: RequestRecord = {
      seq: 0,
      request_id: job.job_id,
      bot_id: job.bot_id,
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
    const key = taskKey(request);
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
type TimelineGroup<T> = { key: string; left: number; width: number; lane: number; events: T[] };

export function timelineGroups<T extends { request_id: string; started_at: number; finished_at: number | null }>(
  events: T[],
  from: number,
  to: number,
  pixels: number,
  previous: readonly TimelineGroup<T>[] = [],
) {
  type Group = TimelineGroup<T>;
  const groups: Group[] = [],
    ends = [0, 0, 0];
  // Reuse assignments, never old payloads or coordinates. Otherwise removing
  // one event on the left can change the packing of the entire visible strip.
  const prior = new Map<string, { group: Group; order: number }>();
  for (const group of previous) for (const row of group.events) {
    prior.set(row.request_id, { group, order: prior.size });
  }
  const tails: (Group | undefined)[] = [];
  // A group can outlive its first request. Reserve its key even if that
  // request returns separately, and allow only one successor on a split.
  const reserved = new Set(previous.map(group => group.key));
  const inherited = new Set<Group>();
  pixels = Math.max(12, pixels);
  const position = (time: number) => Math.min(pixels, ((time - from) / (to - from)) * pixels);
  const fits = (end: number, start: number) => end <= Math.max(0, start) + 1e-7;
  // Queries return the newest sequence first on ties. Place surviving
  // requests in their previous order before adding same-millisecond arrivals.
  const order = (event: T) => prior.get(event.request_id)?.order ?? prior.size;
  for (const event of [...events].sort((a, b) => a.started_at - b.started_at || order(a) - order(b))) {
    // Clip a carry *after* applying its minimum width. Forcing it to start
    // at zero reserves extra space on every tick and dislodges its neighbour.
    const start = Math.min(pixels - 12, position(event.started_at));
    const right = Math.max(start + 12, position(event.finished_at ?? to));
    const left = Math.min(Math.max(0, start), right - 12);
    const old = prior.get(event.request_id)?.group;
    const tail = old && tails[old.lane];
    const same = tail && prior.get(tail.events[0].request_id)?.group === old;
    const lane = old && fits(ends[old.lane], left) ? old.lane : ends.findIndex(end => fits(end, left));
    if (same || lane === -1) {
      const group = same ? tail : groups[groups.length - 1];
      group.events.push(event);
      group.width = Math.max(group.width, right - group.left);
      ends[group.lane] = group.left + group.width;
    } else {
      let key = event.request_id;
      if (old && !inherited.has(old)) {
        key = old.key;
        inherited.add(old);
      } else {
        while (reserved.has(key)) key = '#' + key;
        reserved.add(key);
      }
      const group = { key, left, width: right - left, lane, events: [event] };
      groups.push(group);
      tails[lane] = group;
      ends[lane] = right;
    }
  }
  return groups;
}

export function activityDuration(value: number) {
  const ms = Math.max(0, Math.floor(value));
  if (ms < 1000) return ms + 'ms';
  if (ms < 60000) return ms / 1000 + 's';
  return Math.floor(ms / 60000) + '分 ' + Math.floor(ms / 1000) % 60 + '秒';
}

export function activityCwd(request: Pick<RequestRecord, 'args_preview' | 'result_preview'>) {
  for (const [preview, key] of [[request.result_preview, 'resolved_cwd'], [request.args_preview, 'cwd']] as const) {
    if (!preview || preview.length > 65536) continue;
    try {
      const value = JSON.parse(preview)?.[key];
      if (typeof value === 'string' && value) return redactStoredPreview(value) ?? undefined;
    } catch { /* Incomplete legacy preview. */ }
  }
}

export type Activity = Omit<RequestRecord, 'args_preview' | 'result_preview' | 'target_summary' | 'context_id'> & {
  command_summary?: string;
  command_labels?: [number, number][];
  cwd?: string | null;
  job_started_at?: number;
};

export function mergeActivities(history: Activity[], recent: RequestRecord[], tasks: ConnectionTask[]) {
  const rows = new Map(history.map(r => [r.request_id, r]));
  for (const r of recent) {
    if (r.status !== 'running' || rows.get(r.request_id)?.finished_at == null) rows.set(r.request_id, r);
  }
  // History can observe completion before the next SSE snapshot. Background
  // jobs still own their own lifecycle after the dispatch request returns.
  tasks = tasks.filter(t => t.background || rows.get(t.request.request_id)?.finished_at == null);
  const active = new Map(tasks.map(t => [t.request.request_id, t]));
  const operations = new Map(tasks.filter(t => t.request.operation_id).map(t => [t.key, t]));
  for (const [id, r] of rows) {
    if (!r.operation_id || !operations.size) continue;
    const task = operations.get(taskKey(r));
    if (task && sameActivity(task.request, r)) rows.delete(id);
  }
  for (const task of tasks) rows.set(task.request.request_id, task.request);
  const rank = (r: Activity) => {
    const task = active.get(r.request_id);
    return task ? (task.stage === 'queued' ? 1 : 0) : 2;
  };
  return [...rows.values()].sort((a, b) => rank(a) - rank(b) || b.started_at - a.started_at || b.seq - a.seq);
}
