export type ChannelKind = 'http_cloudflare' | 'stdio_openai_tunnel' | 'stdio_local';
export type TransportKind = 'http' | 'stdio';
export type InstanceStatus = 'online' | 'paused' | 'draining' | 'offline';
export type RequestStatus = 'running' | 'completed' | 'error' | 'blocked_paused' | 'blocked_frozen' | 'aborted';
export type ControlCommandAction =
  | 'cancel_job'
  | 'close_context'
  | 'disconnect_mcp'
  | 'cancel_all_jobs'
  | 'shutdown_instance';

export type ControlStateRecord = {
  global_freeze: boolean;
  freeze_reason: string | null;
  revision: number;
  updated_at: number;
};

export type ControlStatus = ControlStateRecord & {
  channel_paused: boolean;
};

export type ChannelRecord = {
  channel_id: string;
  name: string;
  kind: ChannelKind;
  managed: boolean;
  autostart: boolean;
  paused: boolean;
  service_name: string | null;
  state_directory: string | null;
  config: Record<string, unknown>;
  created_at: number;
  updated_at: number;
};

export type ChannelUpsertInput = {
  channel_id: string;
  name: string;
  kind: ChannelKind;
  managed: boolean;
  autostart?: boolean;
  paused?: boolean;
  service_name?: string | null;
  state_directory?: string | null;
  config?: Record<string, unknown>;
};

export type ControlCommandRecord = {
  command_id: string;
  target_instance: string;
  action: ControlCommandAction;
  payload: Record<string, unknown>;
  status: 'pending' | 'acked' | 'failed';
  result: Record<string, unknown> | null;
  created_at: number;
  completed_at: number | null;
};

export type InstanceMetrics = {
  active_contexts: number;
  live_jobs: number;
  queued_jobs: number;
  active_run_slots: number;
  max_concurrent_runs: number;
  downstream_mcp: number;
  codex_watches: number;
  retained_bytes: number;
  in_flight_tools: number;
};

export type InstanceRecord = {
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  owner_hash: string;
  pid: number;
  started_at: number;
  last_heartbeat_at: number;
  status: InstanceStatus;
  http_in_flight: number;
  http_auth_failures: number;
  providers: Record<string, boolean>;
  update_status: Record<string, unknown> | null;
  metrics: InstanceMetrics;
};

export type ActiveContextRow = {
  context_id: string;
  backend_instance: string;
  channel_id: string;
  task: string;
  cwd: string;
  state: 'active' | 'closed' | 'expired';
  docs_required: number;
  docs_complete: number;
  expires_at: number;
  updated_at: number;
};

export type ActiveJobRow = {
  bot_id?: string;
  job_id: string;
  backend_instance: string;
  channel_id: string;
  context_id: string;
  operation_id: string;
  tool: string;
  executable: string;
  cwd: string;
  lifetime: string;
  status: string;
  pid: number | null;
  stdout_bytes: number;
  stderr_bytes: number;
  started_at: number;
  updated_at: number;
};

export type DownstreamConnectionRow = {
  connection_id: string;
  backend_instance: string;
  channel_id: string;
  server_id: string;
  instance_id: string;
  project_root: string;
  protocol_version: string;
  tool_count: number;
  connected_at: number;
};

export type RequestRecord = {
  bot_id?: string;
  seq: number;
  request_id: string;
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  tool: string;
  action: string | null;
  context_id: string | null;
  operation_id: string | null;
  target_summary: string | null;
  status: RequestStatus;
  error_code: string | null;
  started_at: number;
  finished_at: number | null;
  first_response_ms?: number | null;
  job_status?: string | null;
  duration_ms: number | null;
  args_preview: string;
  result_preview: string | null;
  response_bytes: number;
  has_images: boolean;
};

export type RequestStartInput = {
  bot_id?: string;
  request_id: string;
  backend_instance: string;
  channel_id: string;
  channel_name: string;
  transport: TransportKind;
  tool: string;
  action: string | null;
  context_id: string | null;
  operation_id: string | null;
  target_summary: string | null;
  status?: RequestStatus;
  error_code?: string | null;
  started_at: number;
  finished_at?: number | null;
  duration_ms?: number | null;
  args_preview: string;
  result_preview?: string | null;
  response_bytes?: number;
  has_images?: boolean;
};

export type RequestFinishInput = {
  bot_id?: string;
  pendingJobId?: string;
  request_id: string;
  status: RequestStatus;
  error_code: string | null;
  finished_at: number;
  duration_ms: number;
  result_preview: string | null;
  response_bytes: number;
  has_images: boolean;
};

export type RequestFilter = {
  bots?: boolean;
  slow?:boolean;
  images?:boolean;
  since?:number;
  timeline?:boolean;
  activity?:boolean;
  channelId?: string;
  status?: RequestStatus | 'errors';
  tool?: string;
  search?: string;
  limit?: number;
  beforeSeq?: number;
  afterSeq?: number;
};

export type TelemetryStoreOptions = {
  dbPath: string;
  now?: () => number;
  maxRequests?: number;
  retentionMs?: number;
};

export type RuntimeSnapshot = {
  backendInstance: string;
  owner: string;
  stateDirectory: string;
  maxConcurrentRuns: number;
  activeRunSlots: number;
  queuedJobs: number;
  codexWatches: number;
  retainedBytes: number;
  providers: Record<string, boolean>;
  updateStatus: Record<string, unknown> | null;
  contexts: Array<{
    context_id: string;
    task: string;
    cwd: string;
    state: 'active' | 'closed' | 'expired';
    docs_required: number;
    docs_complete: number;
    expires_at: number;
  }>;
  jobs: Array<{
    bot_id?: string;
    job_id: string;
    context_id: string;
    operation_id: string;
    tool: string;
    executable: string;
    cwd: string;
    lifetime: string;
    status: string;
    pid: number | null;
    stdout_bytes: number;
    stderr_bytes: number;
    started_at: number;
    updated_at: number;
  }>;
  downstream: Array<{
    connection_id: string;
    server_id: string;
    instance_id: string;
    project_root: string;
    protocol_version: string;
    tool_count: number;
    connected_at: number;
  }>;
};

export type ObservableHost = {
  inspectJob?(jobId: string): Readonly<import('./store.js').JobRecord> | undefined;
  inspectRuntimeSnapshot(): RuntimeSnapshot;
  adminCancelJob(jobId: string): Promise<Record<string, unknown>>;
  adminCloseContext(contextId: string, cancelOwnedJobs?: boolean): Promise<Record<string, unknown>>;
  adminDisconnectMcp(serverId: string, instanceId: string): Promise<boolean>;
  emergencyFreeze(): Promise<Record<string, unknown>>;
};

export type HostObserverOptions = {
  dbPath: string;
  transport: TransportKind;
  channelId?: string;
  channelName?: string;
  channelKind?: ChannelKind;
  managed?: boolean;
  httpPort?: number;
  pollIntervalMs?: number;
  heartbeatEveryTicks?: number;
  now?: () => number;
};

export type CallToken = {
  requestId: string;
  startedAt: number;
  tool: string;
};
