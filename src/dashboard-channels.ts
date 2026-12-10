import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { getSecretStatus, writeDpapiSecret, type SecretStatus } from './dashboard-secrets.js';
import { type ManagedServiceStatus, type ServiceController } from './dashboard-services.js';
import { absolutePath } from './native.js';
import { type ChannelKind, type ChannelRecord, type TelemetryStore } from './telemetry-store.js';

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const httpsOrigin = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === value;
});

const optionalProvidersSchema = z.object({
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
  name: z.string().trim().min(1).max(80),
  slug: z.string().regex(SLUG_PATTERN).optional(),
  autostart: z.boolean().default(true),
  start_immediately: z.boolean().default(false),
  port: z.number().int().min(1024).max(65535),
  issuer: httpsOrigin.refine(value => /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(new URL(value).host)),
  public_url: httpsOrigin,
  audience: z.string().min(1).max(256),
  allowed_email: z.email().max(320),
  cloudflared_executable: z.string().min(1).max(1024).optional(),
  cloudflared_metrics_port: z.number().int().min(1024).max(65535).optional(),
  cloudflare_tunnel_token: z.string().min(1).max(16384).optional(),
  providers: optionalProvidersSchema,
}).strict();

const createOpenAiChannelSchema = z.object({
  kind: z.literal('stdio_openai_tunnel'),
  name: z.string().trim().min(1).max(80),
  slug: z.string().regex(SLUG_PATTERN).optional(),
  autostart: z.boolean().default(true),
  start_immediately: z.boolean().default(false),
  tunnel_id: z.string().trim().min(1).max(256),
  openai_tunnel_executable: z.string().min(1).max(1024),
  openai_api_key: z.string().min(1).max(16384).optional(),
  providers: optionalProvidersSchema,
}).strict();

const createLocalStdioChannelSchema = z.object({
  kind: z.literal('stdio_local'),
  name: z.string().trim().min(1).max(80),
  slug: z.string().regex(SLUG_PATTERN).optional(),
  providers: optionalProvidersSchema,
}).strict();

export const createChannelSchema = z.union([
  createHttpChannelSchema,
  createOpenAiChannelSchema,
  createLocalStdioChannelSchema,
]);

export const updateChannelSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  autostart: z.boolean().optional(),
  cloudflare_tunnel_token: z.string().min(1).max(16384).optional(),
  openai_api_key: z.string().min(1).max(16384).optional(),
}).strict();

export type CreateChannelInput = z.infer<typeof createChannelSchema>;
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export type AutostartServiceEntry = {
  name: string;
  executable: string;
  arguments: string[];
  identity_arguments: string[];
  working_directory: string;
  stdout: string;
  stderr: string;
  ready_port?: number;
  dpapi_token_file?: string;
  dpapi_env_var?: 'TUNNEL_TOKEN' | 'CONTROL_PLANE_API_KEY';
};

type AutostartConfigFile = {
  codex_daemon?: { home: string; executable: string };
  services: AutostartServiceEntry[];
};

export type DashboardChannelView = ChannelRecord & {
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
  nodeExecutable?: string;
  store: TelemetryStore;
  services: ServiceController;
  secretWriter?: typeof writeDpapiSecret;
};

function psSingleQuote(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

function yamlDoubleQuote(value: string): string {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

function slugifyName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (ascii && SLUG_PATTERN.test(ascii)) return ascii;
  return `ch-${randomBytes(4).toString('hex')}`;
}

function writeAtomicUtf8(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flush: true });
    renameSync(temp, filePath);
  } finally {
    try { unlinkSync(temp); } catch { /* Consumed by rename. */ }
  }
}

function readAutostartFile(filePath: string): AutostartConfigFile {
  if (!existsSync(filePath)) return { services: [] };
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<AutostartConfigFile>;
  return {
    ...(parsed.codex_daemon ? { codex_daemon: parsed.codex_daemon } : {}),
    services: Array.isArray(parsed.services) ? parsed.services : [],
  };
}

function providerEnvLines(providers?: z.infer<typeof optionalProvidersSchema>): string[] {
  if (!providers) return [];
  const pairs: Array<[string, string | undefined]> = [
    ['UNION_ANTIGRAVITY_ROOT', providers.antigravity_root],
    ['UNION_CODEX_CALLER_THREAD_ID', providers.codex_caller_thread_id],
    ['UNION_CODEX_DAEMON_HOME', providers.codex_daemon_home],
    ['UNION_CODEX_DAEMON_EXECUTABLE', providers.codex_daemon_executable],
    ['UNION_EGO_BROWSER_EXECUTABLE', providers.ego_browser_executable],
    ['UNION_AGENT_DESKTOP_EXECUTABLE', providers.agent_desktop_executable],
    ['UNION_AGENT_DESKTOP_SHA256', providers.agent_desktop_sha256],
    ['UNION_CUA_DRIVER_EXECUTABLE', providers.cua_driver_executable],
    ['UNION_CUA_DRIVER_SHA256', providers.cua_driver_sha256],
  ];
  return pairs
    .filter(([, value]) => typeof value === 'string' && value.length > 0)
    .map(([key, value]) => `$env:${key} = ${psSingleQuote(value!)}`);
}

function providerEnvRecord(providers?: z.infer<typeof optionalProvidersSchema>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!providers) return out;
  const pairs: Array<[string, string | undefined]> = [
    ['UNION_ANTIGRAVITY_ROOT', providers.antigravity_root],
    ['UNION_CODEX_CALLER_THREAD_ID', providers.codex_caller_thread_id],
    ['UNION_CODEX_DAEMON_HOME', providers.codex_daemon_home],
    ['UNION_CODEX_DAEMON_EXECUTABLE', providers.codex_daemon_executable],
    ['UNION_EGO_BROWSER_EXECUTABLE', providers.ego_browser_executable],
    ['UNION_AGENT_DESKTOP_EXECUTABLE', providers.agent_desktop_executable],
    ['UNION_AGENT_DESKTOP_SHA256', providers.agent_desktop_sha256],
    ['UNION_CUA_DRIVER_EXECUTABLE', providers.cua_driver_executable],
    ['UNION_CUA_DRIVER_SHA256', providers.cua_driver_sha256],
  ];
  for (const [key, value] of pairs) {
    if (typeof value === 'string' && value.length > 0) out[key] = value;
  }
  return out;
}

export class DashboardChannelManager {
  private readonly repoRoot: string;
  private readonly artifactsRoot: string;
  private readonly autostartPath: string;
  private readonly managedServicesPath: string;
  private readonly dbPath: string;
  private readonly nodeExecutable: string;
  private readonly serverEntry: string;
  private readonly store: TelemetryStore;
  private readonly services: ServiceController;
  private readonly secretWriter: typeof writeDpapiSecret;

  constructor(options: ChannelManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.artifactsRoot = path.resolve(options.artifactsRoot);
    this.autostartPath = path.resolve(options.autostartPath);
    this.managedServicesPath = path.resolve(options.managedServicesPath);
    this.dbPath = path.resolve(options.dbPath);
    this.nodeExecutable = options.nodeExecutable ?? process.execPath;
    this.serverEntry = path.join(this.repoRoot, 'dist', 'server.js');
    this.store = options.store;
    this.services = options.services;
    this.secretWriter = options.secretWriter ?? writeDpapiSecret;
  }

  getServiceNames(channel: ChannelRecord): string[] {
    const list = channel.config.service_names;
    if (Array.isArray(list)) {
      return list.filter((item): item is string => typeof item === 'string' && item.length > 0);
    }
    return channel.service_name ? [channel.service_name] : [];
  }

  buildClientSnippet(channel: ChannelRecord): Record<string, unknown> | null {
    if (channel.kind !== 'stdio_local') return null;
    const providers = channel.config.providers && typeof channel.config.providers === 'object'
      ? channel.config.providers as z.infer<typeof optionalProvidersSchema>
      : undefined;
    const env: Record<string, string> = {
      UNION_MCP_CHANNEL_ID: channel.channel_id,
      UNION_MCP_CHANNEL_NAME: channel.name,
      UNION_MCP_CHANNEL_KIND: 'stdio_local',
      UNION_MCP_DASHBOARD_DB: this.dbPath,
      ...(channel.state_directory ? { UNION_MCP_STATE_DIR: channel.state_directory } : {}),
      ...providerEnvRecord(providers),
    };
    return {
      mcpServers: {
        [`union-mcp-${channel.channel_id}`]: {
          command: this.nodeExecutable,
          args: [this.serverEntry],
          env,
        },
      },
    };
  }

  async listChannelViews(): Promise<{ channels: DashboardChannelView[]; services: ManagedServiceStatus[] }> {
    const statusMap = new Map<string, ManagedServiceStatus>();
    const paths = new Set([this.managedServicesPath, this.autostartPath]);
    for (const filePath of paths) {
      if (!existsSync(filePath)) continue;
      try {
        const statuses = await this.services.listStatuses(filePath);
        for (const item of statuses) statusMap.set(item.name, item);
      } catch { /* Best-effort live status inspection. */ }
    }
    const channels = this.store.listChannels().map((channel): DashboardChannelView => {
      const names = this.getServiceNames(channel);
      const dpapiPath = typeof channel.config.dpapi_token_file === 'string' ? channel.config.dpapi_token_file : null;
      return {
        ...channel,
        service_names: names,
        service_statuses: names.map(name => statusMap.get(name) ?? {
          name,
          running: false,
          pid: null,
          ambiguous: false,
          ready_port: null,
        }),
        secret_status: dpapiPath ? getSecretStatus(dpapiPath) : null,
        client_snippet: this.buildClientSnippet(channel),
      };
    });
    return { channels, services: [...statusMap.values()] };
  }

  importFromAutostart(): { imported: ChannelRecord[]; skipped: string[] } {
    const config = readAutostartFile(this.autostartPath);
    const managed = readAutostartFile(this.managedServicesPath);
    const managedByName = new Map(managed.services.map(item => [item.name, item]));
    const imported: ChannelRecord[] = [];
    const skipped: string[] = [];

    for (const service of config.services) {
      if (service.name === 'union-dashboard' || service.name === 'union-tray') {
        skipped.push(service.name);
        continue;
      }
      managedByName.set(service.name, service);
      const lower = service.name.toLowerCase();
      if (lower === 'cloudflare' || lower.startsWith('cloudflare-tunnel')) {
        skipped.push(service.name);
        continue;
      }
      let kind: ChannelKind = 'stdio_local';
      const serviceNames = [service.name];
      if (lower === 'http' || lower.includes('http')) {
        kind = 'http_cloudflare';
        const suffix = service.name.replace(/^(?:union-)?http/i, '');
        const pairName = `cloudflare-tunnel${suffix}`;
        const pair = config.services.find(item => item.name === pairName)
          ?? (suffix === '' ? config.services.find(item => item.name === 'cloudflare-tunnel' || item.name === 'cloudflare') : undefined);
        if (pair) serviceNames.push(pair.name);
      } else if (lower.includes('openai')) {
        kind = 'stdio_openai_tunnel';
      }
      const existing = this.store.getChannel(service.name);
      const dpapiFile = serviceNames
        .map(name => config.services.find(item => item.name === name)?.dpapi_token_file)
        .find((value): value is string => typeof value === 'string' && value.length > 0) ?? null;
      const saved = this.store.upsertChannel({
        channel_id: service.name,
        name: existing?.name ?? service.name,
        kind,
        managed: true,
        autostart: true,
        paused: existing?.paused ?? false,
        service_name: service.name,
        state_directory: existing?.state_directory ?? null,
        config: {
          ...(existing?.config ?? {}),
          service_names: serviceNames,
          ...(service.ready_port ? { port: service.ready_port } : {}),
          ...(dpapiFile ? { dpapi_token_file: dpapiFile } : {}),
          imported_from_autostart: true,
        },
      });
      imported.push(saved);
    }

    if (managedByName.size > 0) {
      writeAtomicUtf8(this.managedServicesPath, JSON.stringify({
        ...(managed.codex_daemon ? { codex_daemon: managed.codex_daemon } : config.codex_daemon ? { codex_daemon: config.codex_daemon } : {}),
        services: [...managedByName.values()],
      }, null, 2) + '\n');
    }
    return { imported, skipped };
  }

  async createChannel(rawInput: unknown): Promise<{ channel: DashboardChannelView; started?: Record<string, unknown>[] }> {
    const input = createChannelSchema.parse(rawInput);
    const slug = input.slug ?? slugifyName(input.name);
    if (this.store.getChannel(slug)) {
      throw new UnionError('CHANNEL_EXISTS', `Channel "${slug}" already exists.`, { channel_id: slug });
    }

    const channelDir = path.join(this.artifactsRoot, 'channels', slug);
    const stateDir = path.join(channelDir, 'state');
    const logsDir = path.join(channelDir, 'logs');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(logsDir, { recursive: true });

    if (input.kind === 'stdio_local') {
      const saved = this.store.upsertChannel({
        channel_id: slug,
        name: input.name,
        kind: 'stdio_local',
        managed: true,
        autostart: false,
        paused: false,
        service_name: null,
        state_directory: stateDir,
        config: {
          service_names: [],
          ...(input.providers ? { providers: input.providers } : {}),
        },
      });
      return {
        channel: {
          ...saved,
          service_names: [],
          service_statuses: [],
          secret_status: null,
          client_snippet: this.buildClientSnippet(saved),
        },
      };
    }

    const newServices: AutostartServiceEntry[] = [];
    let dpapiPath: string | null = null;
    let extraConfig: Record<string, unknown> = {};

    if (input.kind === 'http_cloudflare') {
      for (const existing of this.store.listChannels()) {
        if (existing.kind === 'http_cloudflare' && existing.config.port === input.port) {
          throw new UnionError('PORT_CONFLICT', `Port ${input.port} is already assigned to channel "${existing.channel_id}".`);
        }
      }
      const httpConfigPath = path.join(channelDir, 'union-http.json');
      const launcherPath = path.join(channelDir, 'start-http.ps1');
      writeAtomicUtf8(httpConfigPath, JSON.stringify({
        issuer: input.issuer,
        audience: input.audience,
        allowed_email: input.allowed_email,
        public_url: input.public_url,
        port: input.port,
        state_directory: stateDir,
      }, null, 2) + '\n');

      const launcherLines = [
        "$ErrorActionPreference = 'Stop'",
        `$env:UNION_MCP_HTTP_CONFIG = ${psSingleQuote(httpConfigPath)}`,
        `$env:UNION_MCP_CHANNEL_ID = ${psSingleQuote(slug)}`,
        `$env:UNION_MCP_CHANNEL_NAME = ${psSingleQuote(input.name)}`,
        "$env:UNION_MCP_CHANNEL_KIND = 'http_cloudflare'",
        `$env:UNION_MCP_DASHBOARD_DB = ${psSingleQuote(this.dbPath)}`,
        ...providerEnvLines(input.providers),
        `& ${psSingleQuote(this.nodeExecutable)} ${psSingleQuote(this.serverEntry)}`,
      ];
      writeAtomicUtf8(launcherPath, launcherLines.join('\r\n') + '\r\n');

      const httpServiceName = `union-http-${slug}`;
      newServices.push({
        name: httpServiceName,
        executable: POWERSHELL,
        arguments: ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', launcherPath],
        identity_arguments: ['-File', launcherPath],
        working_directory: this.repoRoot,
        stdout: path.join(logsDir, 'http.out.log'),
        stderr: path.join(logsDir, 'http.err.log'),
        ready_port: input.port,
      });

      if (input.cloudflare_tunnel_token) {
        dpapiPath = path.join(channelDir, 'cloudflare-tunnel.dpapi');
        await this.secretWriter({
          targetPath: dpapiPath,
          allowedRoot: this.artifactsRoot,
          secret: input.cloudflare_tunnel_token,
        });
      }

      if (input.cloudflared_executable) {
        const cfExe = absolutePath(input.cloudflared_executable);
        const metricsPort = input.cloudflared_metrics_port ?? (input.port + 1);
        const cfServiceName = `cloudflare-tunnel-${slug}`;
        const metricsAddr = `127.0.0.1:${metricsPort}`;
        newServices.push({
          name: cfServiceName,
          executable: cfExe,
          arguments: ['tunnel', '--no-autoupdate', '--metrics', metricsAddr, 'run'],
          identity_arguments: ['--metrics', metricsAddr],
          working_directory: this.repoRoot,
          stdout: path.join(logsDir, 'cloudflared.out.log'),
          stderr: path.join(logsDir, 'cloudflared.err.log'),
          ...(dpapiPath ? { dpapi_token_file: dpapiPath, dpapi_env_var: 'TUNNEL_TOKEN' as const } : {}),
        });
      }

      extraConfig = {
        port: input.port,
        public_url: input.public_url,
        issuer: input.issuer,
        allowed_email: input.allowed_email,
        http_config_path: httpConfigPath,
        launcher_path: launcherPath,
        ...(dpapiPath ? { dpapi_token_file: dpapiPath } : {}),
        ...(input.cloudflared_executable ? { cloudflared_executable: absolutePath(input.cloudflared_executable) } : {}),
      };
    } else {
      const launcherPath = path.join(channelDir, 'start-stdio.ps1');
      const tunnelConfigPath = path.join(channelDir, 'openai-tunnel.yaml');
      const tunnelExe = absolutePath(input.openai_tunnel_executable);

      const launcherLines = [
        "$ErrorActionPreference = 'Stop'",
        'Remove-Item Env:UNION_MCP_HTTP_CONFIG -ErrorAction SilentlyContinue',
        `$env:UNION_MCP_STATE_DIR = ${psSingleQuote(stateDir)}`,
        `$env:UNION_MCP_CHANNEL_ID = ${psSingleQuote(slug)}`,
        `$env:UNION_MCP_CHANNEL_NAME = ${psSingleQuote(input.name)}`,
        "$env:UNION_MCP_CHANNEL_KIND = 'stdio_openai_tunnel'",
        `$env:UNION_MCP_DASHBOARD_DB = ${psSingleQuote(this.dbPath)}`,
        ...providerEnvLines(input.providers),
        `& ${psSingleQuote(this.nodeExecutable)} ${psSingleQuote(this.serverEntry)}`,
      ];
      writeAtomicUtf8(launcherPath, launcherLines.join('\r\n') + '\r\n');

      const commandString = `${POWERSHELL} -NoProfile -ExecutionPolicy RemoteSigned -File ${launcherPath}`;
      const yaml = [
        'control_plane:',
        `  tunnel_id: ${yamlDoubleQuote(input.tunnel_id)}`,
        'mcp:',
        `  command: ${yamlDoubleQuote(commandString)}`,
        '',
      ].join('\r\n');
      writeAtomicUtf8(tunnelConfigPath, yaml);

      if (input.openai_api_key) {
        dpapiPath = path.join(channelDir, 'openai-api-key.dpapi');
        await this.secretWriter({
          targetPath: dpapiPath,
          allowedRoot: this.artifactsRoot,
          secret: input.openai_api_key,
        });
      }

      const tunnelServiceName = `openai-tunnel-${slug}`;
      newServices.push({
        name: tunnelServiceName,
        executable: tunnelExe,
        arguments: ['run', '--config', tunnelConfigPath],
        identity_arguments: ['--config', tunnelConfigPath],
        working_directory: this.repoRoot,
        stdout: path.join(logsDir, 'openai-tunnel.out.log'),
        stderr: path.join(logsDir, 'openai-tunnel.err.log'),
        ...(dpapiPath ? { dpapi_token_file: dpapiPath, dpapi_env_var: 'CONTROL_PLANE_API_KEY' as const } : {}),
      });

      extraConfig = {
        tunnel_id: input.tunnel_id,
        launcher_path: launcherPath,
        tunnel_config_path: tunnelConfigPath,
        openai_tunnel_executable: tunnelExe,
        ...(dpapiPath ? { dpapi_token_file: dpapiPath } : {}),
      };
    }

    const serviceNames = newServices.map(item => item.name);
    this.syncServiceConfigs(newServices, input.autostart);

    const saved = this.store.upsertChannel({
      channel_id: slug,
      name: input.name,
      kind: input.kind,
      managed: true,
      autostart: input.autostart,
      paused: false,
      service_name: serviceNames[0] ?? null,
      state_directory: stateDir,
      config: {
        ...extraConfig,
        service_names: serviceNames,
      },
    });

    const started: Record<string, unknown>[] = [];
    if (input.start_immediately) {
      for (const name of serviceNames) {
        started.push(await this.services.startService(this.managedServicesPath, name));
      }
    }

    const views = await this.listChannelViews();
    const view = views.channels.find(item => item.channel_id === slug) ?? {
      ...saved,
      service_names: serviceNames,
      service_statuses: [],
      secret_status: dpapiPath ? getSecretStatus(dpapiPath) : null,
      client_snippet: null,
    };
    return { channel: view, ...(started.length ? { started } : {}) };
  }

  async updateChannel(channelId: string, rawPatch: unknown): Promise<DashboardChannelView> {
    const patch = updateChannelSchema.parse(rawPatch);
    const existing = this.store.getChannel(channelId);
    if (!existing) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" does not exist.`);

    const nextConfig = { ...existing.config };
    const channelDir = path.join(this.artifactsRoot, 'channels', channelId);

    if (patch.cloudflare_tunnel_token) {
      const target = typeof nextConfig.dpapi_token_file === 'string'
        ? nextConfig.dpapi_token_file
        : path.join(channelDir, 'cloudflare-tunnel.dpapi');
      await this.secretWriter({ targetPath: target, allowedRoot: this.artifactsRoot, secret: patch.cloudflare_tunnel_token });
      nextConfig.dpapi_token_file = target;
      this.attachDpapiToService(existing, target, 'TUNNEL_TOKEN');
    }
    if (patch.openai_api_key) {
      const target = typeof nextConfig.dpapi_token_file === 'string'
        ? nextConfig.dpapi_token_file
        : path.join(channelDir, 'openai-api-key.dpapi');
      await this.secretWriter({ targetPath: target, allowedRoot: this.artifactsRoot, secret: patch.openai_api_key });
      nextConfig.dpapi_token_file = target;
      this.attachDpapiToService(existing, target, 'CONTROL_PLANE_API_KEY');
    }

    const nextAutostart = patch.autostart ?? existing.autostart;
    if (patch.autostart !== undefined) {
      const names = this.getServiceNames(existing);
      const managed = readAutostartFile(this.managedServicesPath);
      const matching = managed.services.filter(item => names.includes(item.name));
      if (matching.length > 0) {
        this.syncServiceConfigs(matching, nextAutostart);
      }
    }

    this.store.upsertChannel({
      channel_id: existing.channel_id,
      name: patch.name ?? existing.name,
      kind: existing.kind,
      managed: existing.managed,
      autostart: nextAutostart,
      paused: existing.paused,
      service_name: existing.service_name,
      state_directory: existing.state_directory,
      config: nextConfig,
    });

    const views = await this.listChannelViews();
    const updated = views.channels.find(item => item.channel_id === channelId);
    if (!updated) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" not found after update.`);
    return updated;
  }

  async deleteChannel(channelId: string): Promise<{ deleted: boolean; stopped: Record<string, unknown>[] }> {
    const existing = this.store.getChannel(channelId);
    if (!existing) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" does not exist.`);
    const names = this.getServiceNames(existing);
    const stopped: Record<string, unknown>[] = [];
    for (const name of [...names].reverse()) {
      if (existsSync(this.managedServicesPath)) {
        try { stopped.push(await this.services.stopService(this.managedServicesPath, name)); }
        catch { /* Best-effort stop before removing config entry. */ }
      }
    }
    if (names.length > 0) {
      this.removeServicesFromFiles(names);
    }
    const deleted = this.store.deleteChannel(channelId);
    return { deleted, stopped };
  }

  async controlChannelServices(channelId: string, action: 'start' | 'stop' | 'restart'): Promise<Record<string, unknown>[]> {
    const existing = this.store.getChannel(channelId);
    if (!existing) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" does not exist.`);
    const names = this.getServiceNames(existing);
    if (names.length === 0) {
      throw new UnionError('UNSUPPORTED_CAPABILITY', 'This channel is not backed by a managed Windows service (local stdio clients are launched by the client app).');
    }
    const configFile = existsSync(this.managedServicesPath) ? this.managedServicesPath : this.autostartPath;
    if (!existsSync(configFile)) {
      throw new UnionError('INVALID_CONFIG', 'No managed service configuration file is available.');
    }
    const ordered = action === 'stop' ? [...names].reverse() : names;
    const results: Record<string, unknown>[] = [];
    for (const name of ordered) {
      if (action === 'start') results.push(await this.services.startService(configFile, name));
      else if (action === 'stop') results.push(await this.services.stopService(configFile, name));
      else results.push(await this.services.restartService(configFile, name));
    }
    return results;
  }

  private attachDpapiToService(channel: ChannelRecord, dpapiPath: string, envVar: 'TUNNEL_TOKEN' | 'CONTROL_PLANE_API_KEY'): void {
    const names = this.getServiceNames(channel);
    const targetName = envVar === 'TUNNEL_TOKEN'
      ? names.find(name => name.includes('cloudflare')) ?? names[names.length - 1]
      : names[0];
    if (!targetName) return;
    for (const filePath of [this.managedServicesPath, this.autostartPath]) {
      if (!existsSync(filePath)) continue;
      const cfg = readAutostartFile(filePath);
      let changed = false;
      for (const svc of cfg.services) {
        if (svc.name === targetName) {
          svc.dpapi_token_file = dpapiPath;
          svc.dpapi_env_var = envVar;
          changed = true;
        }
      }
      if (changed) writeAtomicUtf8(filePath, JSON.stringify(cfg, null, 2) + '\n');
    }
  }

  private syncServiceConfigs(entries: AutostartServiceEntry[], enableAutostart: boolean): void {
    const managed = readAutostartFile(this.managedServicesPath);
    const managedMap = new Map(managed.services.map(item => [item.name, item]));
    for (const entry of entries) managedMap.set(entry.name, entry);
    writeAtomicUtf8(this.managedServicesPath, JSON.stringify({
      ...(managed.codex_daemon ? { codex_daemon: managed.codex_daemon } : {}),
      services: [...managedMap.values()],
    }, null, 2) + '\n');

    const autostart = readAutostartFile(this.autostartPath);
    const autostartMap = new Map(autostart.services.map(item => [item.name, item]));
    for (const entry of entries) {
      if (enableAutostart) autostartMap.set(entry.name, entry);
      else autostartMap.delete(entry.name);
    }
    if (autostartMap.size > 0 || existsSync(this.autostartPath)) {
      writeAtomicUtf8(this.autostartPath, JSON.stringify({
        ...(autostart.codex_daemon ? { codex_daemon: autostart.codex_daemon } : {}),
        services: [...autostartMap.values()],
      }, null, 2) + '\n');
    }
  }

  private removeServicesFromFiles(names: string[]): void {
    const removeSet = new Set(names);
    for (const filePath of [this.managedServicesPath, this.autostartPath]) {
      if (!existsSync(filePath)) continue;
      const cfg = readAutostartFile(filePath);
      const next = cfg.services.filter(item => !removeSet.has(item.name));
      if (next.length !== cfg.services.length) {
        writeAtomicUtf8(filePath, JSON.stringify({
          ...(cfg.codex_daemon ? { codex_daemon: cfg.codex_daemon } : {}),
          services: next,
        }, null, 2) + '\n');
      }
    }
  }
}
