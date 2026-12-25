import * as z from 'zod/v4';
import {normalizeCloudflareTunnelToken,validTunnelCredential} from './tunnel-credential.js';
import type {SecretStatus,writeDpapiSecret} from './dashboard-secrets.js';
import type {ServiceController,ManagedServiceStatus} from './dashboard-services.js';
import type {ChannelRecord,TelemetryStore} from './telemetry-store.js';
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const httpsOrigin = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === value;
});
const credential = z.string().trim().refine(validTunnelCredential, 'Provide the runtime credential only.').optional();
const cloudflareCredential = z.string().trim().transform(normalizeCloudflareTunnelToken)
  .refine(validTunnelCredential, 'Provide the runtime credential only.').optional();
const channelName = z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/);

export const optionalProvidersSchema = z.object({
  antigravity_enabled: z.enum(['0', '1']).optional(),
  antigravity_root: z.string().min(1).max(1024).optional(),
  codex_caller_thread_id: z.string().min(1).max(128).optional(),
  codex_daemon_home: z.string().min(1).max(1024).optional(),
  codex_daemon_executable: z.string().min(1).max(1024).optional(),
  ego_browser_executable: z.string().min(1).max(1024).optional(),
  agent_desktop_executable: z.string().min(1).max(1024).optional(),
  agent_desktop_sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  cua_driver_executable: z.string().min(1).max(1024).optional(),
  cua_driver_sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
}).strict().optional();

const createHttpChannelSchema = z.object({
  kind: z.literal('http_cloudflare'),
  name: channelName,
  slug: z.string().regex(SLUG_PATTERN).optional(),
  autostart: z.boolean().default(true),
  start_immediately: z.boolean().default(false),
  port: z.number().int().min(1024).max(65535),
  issuer: httpsOrigin.refine(value => /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(new URL(value).host)),
  public_url: httpsOrigin,
  wake_origin: z.string().max(259).optional(),
  wake_port: z.number().int().min(1024).max(65535).optional(),
  audience: z.string().min(1).max(256),
  allowed_email: z.email().max(320),
  cloudflared_executable: z.string().min(1).max(1024).optional(),
  cloudflared_metrics_port: z.number().int().min(1024).max(65535).optional(),
  cloudflare_tunnel_token: cloudflareCredential,
  onboarding_platform: z.enum(['chatgpt', 'muse', 'grok', 'gemini', 'other']).optional(),
  cf_mode: z.enum(['auto', 'manual']).optional(),
  cf_account_id: z.string().regex(/^[0-9a-f]{32}$/i).optional(),
  cf_access_app_id: z.string().regex(/^[0-9a-f-]{8,64}$/i).optional(),
  providers: optionalProvidersSchema,
}).strict();

const createOpenAiChannelSchema = z.object({
  kind: z.literal('stdio_openai_tunnel'),
  name: channelName,
  slug: z.string().regex(SLUG_PATTERN).optional(),
  autostart: z.boolean().default(true),
  start_immediately: z.boolean().default(false),
  tunnel_id: z.string().trim().min(1).max(256).regex(/^[a-zA-Z0-9_-]+$/),
  openai_tunnel_executable: z.string().min(1).max(1024),
  openai_api_key: credential,
  providers: optionalProvidersSchema,
}).strict();

const createLocalStdioChannelSchema = z.object({
  kind: z.literal('stdio_local'),
  name: channelName,
  slug: z.string().regex(SLUG_PATTERN).optional(),
  providers: optionalProvidersSchema,
}).strict();

export const createChannelSchema = z.union([
  createHttpChannelSchema,
  createOpenAiChannelSchema,
  createLocalStdioChannelSchema,
]);

export const updateChannelSchema = z.object({
  name: channelName.optional(),
  monitoring:z.object({
    color:z.string().regex(/^#[0-9a-f]{6}$/i).optional(),pinned:z.boolean().optional(),
    slow_ms:z.number().int().min(1).max(3600000).nullable().optional(),images:z.boolean().optional(),
  }).strict().optional(),
  autostart: z.boolean().optional(),
  cloudflare_tunnel_token: cloudflareCredential,
  openai_api_key: credential,
  providers: optionalProvidersSchema,
  port: createHttpChannelSchema.shape.port.optional(),
  public_url: createHttpChannelSchema.shape.public_url.optional(),
  wake_origin: createHttpChannelSchema.shape.wake_origin.nullable(),
  wake_port: createHttpChannelSchema.shape.wake_port.nullable(),
  issuer: createHttpChannelSchema.shape.issuer.optional(),
  audience: createHttpChannelSchema.shape.audience.optional(),
  allowed_email: createHttpChannelSchema.shape.allowed_email.optional(),
  cloudflared_executable: createHttpChannelSchema.shape.cloudflared_executable,
  tunnel_id: createOpenAiChannelSchema.shape.tunnel_id.optional(),
  openai_tunnel_executable: createOpenAiChannelSchema.shape.openai_tunnel_executable.optional(),
}).strict();

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export type AutostartServiceEntry = {
  name: string;
  executable: string;
  executable_sha256?: string;
  arguments: string[];
  identity_arguments: string[];
  working_directory: string;
  stdout: string;
  stderr: string;
  ready_port?: number;
  dpapi_token_file?: string;
  dpapi_env_var?: 'TUNNEL_TOKEN' | 'CONTROL_PLANE_API_KEY';
};

export type AutostartConfigFile = {
  codex_daemon?: { home: string; executable: string };
  services: AutostartServiceEntry[];
};

export type DashboardChannelView = ChannelRecord & {
  setup_checks?: {platform: string; verified_at: number}[];
  service_names: string[];
  service_statuses: ManagedServiceStatus[];
  secret_status: SecretStatus | null;
  client_snippet: Record<string, unknown> | null;
};

export type ChannelManagerOptions = {
  repoRoot: string;
  artifactsRoot: string;
  autostartPath: string;
  managedServicesPath: string;
  dbPath: string;
  dashboardPort?: () => number;
  invalidateWork?: (origin: string, wakeOnly: boolean) => void;
  nodeExecutable?: string;
  store: TelemetryStore;
  services: ServiceController;
  secretWriter?: typeof writeDpapiSecret;
};
