export type ChannelKind = 'http_cloudflare' | 'stdio_openai_tunnel' | 'stdio_local';
export type TransportKind = 'http' | 'stdio';
export type InstanceStatus = 'online' | 'paused' | 'draining' | 'offline';
export type RequestStatus = 'running' | 'completed' | 'error' | 'blocked_paused' | 'blocked_frozen' | 'aborted';

export type ControlState = {
  global_freeze: boolean;
  freeze_reason: string | null;
  revision: number;
  updated_at: number;
};

export type ManagedServiceStatus = {
  name: string;
  running: boolean;
  pid: number | null;
  ambiguous: boolean;
  ready_port: number | null;
};

export type SecretStatus = {
  configured: boolean;
  updated_at: number | null;
};

export type ChannelView = {
  setup_checks?: {platform: string; verified_at: number}[];
  channel_id: string;
  name: string;
  kind: ChannelKind;
  managed: boolean;
  autostart: boolean;
  paused: boolean;
  service_name: string | null;
  state_directory: string | null;
  config: Record<string, unknown> & {monitoring?: {color?:string;pinned?:boolean;slow_ms?:number|null;images?:boolean}};
  created_at: number;
  updated_at: number;
  service_names: string[];
  service_statuses: ManagedServiceStatus[];
  secret_status: SecretStatus | null;
  client_snippet: Record<string, unknown> | null;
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

export type InstanceView = {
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

export type ActiveContextView = {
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

export type ActiveJobView = {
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

export type DownstreamConnectionView = {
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

export type RequestView = {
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

export type CommandView = {
  command_id: string;
  target_instance: string;
  action: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'acked' | 'failed';
  result: Record<string, unknown> | null;
  created_at: number;
  completed_at: number | null;
};

export type Policy={enabled:boolean;hours:number;capacity_mb:number;slow_ms:number};
export type { Activity } from '../../src/dashboard-connections';
export type OverviewSnapshot = {
  monitoring?:Policy;
  timestamp: number;
  control_state: ControlState;
  summary: {
    total_channels: number;
    online_channels: number;
    online_instances: number;
    active_sessions: number;
    in_flight_tools: number;
    running_jobs: number;
    downstream_connections: number;
    total_requests: number;
  };
  channels: ChannelView[];
  services: ManagedServiceStatus[];
  services_pending?: boolean;
  instances: InstanceView[];
  active_contexts: ActiveContextView[];
  active_jobs: ActiveJobView[];
  active_requests?: RequestView[];
  downstream_connections: DownstreamConnectionView[];
  recent_commands: CommandView[];
  recent_requests?: RequestView[];
};

export type AuthState = {
  boot_id?: string;
  configured: boolean;
  authenticated: boolean;
  lockout_remaining_ms: number;
  project_root?: string;
  init_command?: string;
  username?: string;
  csrf_token?: string;
};
