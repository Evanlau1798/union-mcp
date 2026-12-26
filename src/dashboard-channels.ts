import {checkNewPorts} from './connection-ports.js';
import {openAIProfile} from './connection-diagnostics.js';
import {repairTunnelYaml,tunnelCommand,tunnelYaml} from './tunnel-command.js';
import { findEgo, findTunnel, installTunnel } from './dashboard-tunnels.js';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import {UnionError} from './errors.js';
import {getSecretStatus} from './dashboard-secrets.js';
import {type ManagedServiceStatus} from './dashboard-services.js';
import {type ChannelKind,type ChannelRecord} from './telemetry-store.js';
import {createChannelSchema,updateChannelSchema,type DashboardChannelView,type AutostartServiceEntry} from './dashboard-channel-contracts.js';
import {writeAtomicUtf8} from './dashboard-atomic-file.js';
import {DashboardChannelFiles,readAutostartFile,slugifyName,psSingleQuote,providerEnvLines} from './dashboard-channel-files.js';
export {createChannelSchema,updateChannelSchema,type CreateChannelInput,type UpdateChannelInput,type ChannelManagerOptions,type DashboardChannelView,type AutostartServiceEntry} from './dashboard-channel-contracts.js';


export class DashboardChannelManager extends DashboardChannelFiles {
  tunnelClients() {
    const known = [this.autostartPath,this.managedServicesPath].flatMap(file=>readAutostartFile(file).services.map(entry=>entry.executable));
    return {...findEgo(),cloudflared:findTunnel(this.artifactsRoot,'cloudflared',known),openai:findTunnel(this.artifactsRoot,'openai',known)};
  }

  installTunnel(client:'cloudflared'|'openai') {
    return installTunnel(this.artifactsRoot,client);
  }

  async listChannelViews(inspectServices=true): Promise<{ channels: DashboardChannelView[]; services: ManagedServiceStatus[] }> {
    const statusMap = new Map<string, ManagedServiceStatus>();
    const paths = new Set([this.managedServicesPath, this.autostartPath]);
    for (const filePath of inspectServices?paths:[]) {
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
        service_statuses: inspectServices?names.map(name => statusMap.get(name) ?? {
          name,
          running: false,
          pid: null,
          ambiguous: false,
          ready_port: null,
        }):[],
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
    const ownedHttp=new Set(this.store.listChannels()
      .filter(c=>c.managed&&c.kind==='http_cloudflare'&&c.config.http_config_path).map(c=>c.service_name));
    const imported: ChannelRecord[] = [];
    const skipped: string[] = [];

    for (const service of config.services) {
      if (service.name === 'union-dashboard' || service.name === 'union-tray') {
        skipped.push(service.name);
        continue;
      }
      managedByName.set(service.name, service);
      const lower = service.name.toLowerCase();
      if (ownedHttp.has(service.name)||lower === 'cloudflare' || lower.startsWith('cloudflare-tunnel')) {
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

  private stdioCommand(profile:string) {
    return tunnelCommand([this.nodeExecutable,path.join(this.repoRoot,'scripts/profile.mjs'),profile,this.serverEntry]);
  }

  checkProfile(channel:ChannelRecord) {
    return openAIProfile(channel,file=>this.ownedFile(file,channel.channel_id),file=>this.stdioCommand(file));
  }

  private repairOpenAI(channel:ChannelRecord) {
    if(!channel.managed||channel.kind!=='stdio_openai_tunnel')return;
    const {tunnel_id,launcher_path,tunnel_config_path}=channel.config;
    if(typeof tunnel_id!=='string'||typeof launcher_path!=='string'||typeof tunnel_config_path!=='string')return;
    const file=this.ownedFile(tunnel_config_path,channel.channel_id);
    const profile=this.ownedFile(launcher_path,channel.channel_id);
    const text=readFileSync(file,'utf8');
    const repaired=repairTunnelYaml(text,tunnel_id,profile,this.stdioCommand(profile));
    if(repaired)writeAtomicUtf8(file,repaired);
  }

  private checkTunnelBinding(id: string, current?: string) {
    // All dashboard-managed OpenAI launchers currently publish the same channel, "main".
    if (this.store.listChannels().some(c => c.managed && c.kind === 'stdio_openai_tunnel'
        && c.channel_id !== current && c.config.tunnel_id === id)) {
      throw new UnionError('TUNNEL_IN_USE', 'Another managed channel already uses this Tunnel ID.');
    }
  }

  private writes = Promise.resolve();
  private writeConfiguration<T>(write: () => Promise<T>): Promise<T> {
    const result = this.writes.then(write);
    this.writes = result.then(() => {}, () => {});
    return result;
  }

  createChannel(rawInput: unknown, receipt?:{acceptedRedirectUris:readonly string[]}) {
    return this.writeConfiguration(() => this.create(rawInput, receipt));
  }

  private async create(rawInput: unknown, receipt?:{acceptedRedirectUris:readonly string[]}): Promise<{ channel: DashboardChannelView; started?: Record<string, unknown>[] }> {
    const input = createChannelSchema.parse(rawInput);
    if (input.kind === 'stdio_openai_tunnel') {
      input.providers = { ...input.providers, antigravity_enabled: input.providers?.antigravity_enabled ?? '0' };
    }
    const slug = input.slug ?? slugifyName(input.name);
    if (this.store.getChannel(slug)) {
      throw new UnionError('CHANNEL_EXISTS', `Channel "${slug}" already exists.`, { channel_id: slug });
    }
    if (input.kind === 'stdio_openai_tunnel') this.checkTunnelBinding(input.tunnel_id);
    const cloudflaredIdentity = input.kind === 'http_cloudflare' && input.cloudflared_executable
      ? this.pinLocalExecutable(input.cloudflared_executable) : undefined;
    const openaiTunnelIdentity = input.kind === 'stdio_openai_tunnel'
      ? this.pinLocalExecutable(input.openai_tunnel_executable) : undefined;

    if (input.kind === 'http_cloudflare') await checkNewPorts(input);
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
      const metricsPort=cloudflaredIdentity?(input.cloudflared_metrics_port??input.port+1):undefined;
      this.checkHttp({...input,cloudflared_metrics_port:metricsPort},slug);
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
        ...this.workEnv(input),
        ...providerEnvLines(input.providers),
        `& ${psSingleQuote(this.nodeExecutable)} ${psSingleQuote(this.serverEntry)}`,
      ];
      writeAtomicUtf8(launcherPath, launcherLines.join('\r\n') + '\r\n');

      const httpServiceName = `union-http-${slug}`;
      newServices.push({
        name: httpServiceName,
        executable: this.nodeExecutable,
        arguments: [path.join(this.repoRoot,'scripts/profile.mjs'), launcherPath, this.serverEntry],
        identity_arguments: [launcherPath, this.serverEntry],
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

      if (cloudflaredIdentity) {
        const cfServiceName = `cloudflare-tunnel-${slug}`;
        const metricsAddr = `127.0.0.1:${metricsPort}`;
        newServices.push({
          name: cfServiceName,
          executable: cloudflaredIdentity.executable,
          executable_sha256: cloudflaredIdentity.sha256,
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
        wake_port:input.wake_port,
        wake_origin:input.wake_origin,
        cloudflared_metrics_port:metricsPort,
        public_url: input.public_url,
        issuer: input.issuer,
        allowed_email: input.allowed_email,
        http_config_path: httpConfigPath,
        ...(receipt ? {cf_initial_redirect_uris:[...receipt.acceptedRedirectUris]} : {}),
        launcher_path: launcherPath,
        ...(input.onboarding_platform?{onboarding_platform:input.onboarding_platform}:{}),...(input.cf_mode?{cf_mode:input.cf_mode}:{}),...(input.cf_account_id?{cf_account_id:input.cf_account_id}:{}),...(input.cf_access_app_id?{cf_access_app_id:input.cf_access_app_id}:{}),
        ...(dpapiPath ? { dpapi_token_file: dpapiPath } : {}),
        ...(cloudflaredIdentity ? {
          cloudflared_executable: cloudflaredIdentity.executable,
          cloudflared_sha256: cloudflaredIdentity.sha256,
        } : {}),
      };
    } else {
      const launcherPath = path.join(channelDir, 'start-stdio.ps1');
      const tunnelConfigPath = path.join(channelDir, 'openai-tunnel.yaml');
      const tunnelIdentity = openaiTunnelIdentity!;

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

      writeAtomicUtf8(tunnelConfigPath, tunnelYaml(input.tunnel_id, this.stdioCommand(launcherPath)));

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
        executable: tunnelIdentity.executable,
        executable_sha256: tunnelIdentity.sha256,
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
        openai_tunnel_executable: tunnelIdentity.executable,
        openai_tunnel_sha256: tunnelIdentity.sha256,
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
        providers: input.providers ?? {},
        service_names: serviceNames,
      },
    });

    const started: Record<string, unknown>[] = [];
    if (input.start_immediately) {
      for (const name of serviceNames) {
        started.push(await this.services.startService(this.managedServicesPath, name));
      }
    }

    const views = await this.listChannelViews(false);
    const view = views.channels.find(item => item.channel_id === slug) ?? {
      ...saved,
      service_names: serviceNames,
      service_statuses: [],
      secret_status: dpapiPath ? getSecretStatus(dpapiPath) : null,
      client_snippet: null,
    };
    return { channel: view, ...(started.length ? { started } : {}) };
  }

  updateChannel(channelId: string, rawPatch: unknown) {
    return this.writeConfiguration(() => this.update(channelId, rawPatch));
  }

  private async update(channelId: string, rawPatch: unknown): Promise<DashboardChannelView> {
    const patch = updateChannelSchema.parse(rawPatch);
    const existing = this.store.getChannel(channelId);
    if (!existing) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" does not exist.`);

    return this.configurationTransaction(existing,async()=>{
    if (existing.kind === 'stdio_openai_tunnel' && patch.tunnel_id && patch.tunnel_id !== existing.config.tunnel_id)
      this.checkTunnelBinding(patch.tunnel_id, channelId);
    const oldAudience=patch.audience!==undefined&&existing.kind==='http_cloudflare'
      ?this.getConfiguration(channelId).audience:undefined;
    const nextConfig = await this.patchConfiguration(existing,patch);
    if(patch.tunnel_id)this.repairOpenAI({...existing,config:nextConfig});
    const channelDir = path.join(this.artifactsRoot, 'channels', channelId);

    if (patch.cloudflare_tunnel_token) {
      const target = typeof nextConfig.dpapi_token_file === 'string'
        ? nextConfig.dpapi_token_file
        : path.join(channelDir, 'cloudflare-tunnel.dpapi');
      await this.secretWriter({ targetPath: target, allowedRoot: this.artifactsRoot, secret: patch.cloudflare_tunnel_token });
      nextConfig.dpapi_token_file = target;
      nextConfig.requires_restart=true;
      this.attachDpapiToService(existing, target, 'TUNNEL_TOKEN');
    }
    if (patch.openai_api_key) {
      const target = typeof nextConfig.dpapi_token_file === 'string'
        ? nextConfig.dpapi_token_file
        : path.join(channelDir, 'openai-api-key.dpapi');
      await this.secretWriter({ targetPath: target, allowedRoot: this.artifactsRoot, secret: patch.openai_api_key });
      nextConfig.dpapi_token_file = target;
      nextConfig.requires_restart=true;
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
      paused: this.store.getChannel(channelId)?.paused??existing.paused,
      service_name: existing.service_name,
      state_directory: existing.state_directory,
      config: nextConfig,
    });

    const views = await this.listChannelViews(false);
    const updated = views.channels.find(item => item.channel_id === channelId);
    if (!updated) throw new UnionError('CHANNEL_NOT_FOUND', `Channel "${channelId}" not found after update.`);
    if(existing.kind==='http_cloudflare'&&typeof existing.config.public_url==='string'){
      const rebind=['public_url','issuer','allowed_email'].some(key=>existing.config[key]!==nextConfig[key])
        ||patch.audience!==oldAudience;
      if(rebind||existing.config.wake_origin!==nextConfig.wake_origin||existing.config.wake_port!==nextConfig.wake_port)
        this.invalidateWork?.(existing.config.public_url,!rebind);
    }
    return updated;
    });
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
    if(existing.kind==='http_cloudflare'&&typeof existing.config.public_url==='string')
      this.invalidateWork?.(existing.config.public_url,false);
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
    if(action!=='stop')this.repairOpenAI(existing);
    if(action==='restart'&&existing.config.work_restart_required)this.prepareWorkRestart(existing);
    const results: Record<string, unknown>[] = [];
    for (const name of ordered) {
      if (action === 'start') results.push(await this.services.startService(configFile, name));
      else if (action === 'stop') results.push(await this.services.stopService(configFile, name));
      else results.push(await this.services.restartService(configFile, name));
    }
    if(action==='restart'&&existing.config.requires_restart)this.store.upsertChannel({...existing,config:{...existing.config,requires_restart:false,work_restart_required:false}});
    return results;
  }

}
