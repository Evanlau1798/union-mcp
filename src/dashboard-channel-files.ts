import {randomBytes} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,statSync,unlinkSync,writeFileSync,realpathSync} from 'node:fs';
import path from 'node:path';
import * as z from 'zod/v4';
import {absolutePath,canonicalPath,isWithin} from './native.js';
import {writeAtomicUtf8} from './dashboard-atomic-file.js';
import {UnionError} from './errors.js';
import {hashFileStreaming} from './spool.js';
import {writeDpapiSecret} from './dashboard-secrets.js';
import {wakeEndpoint} from './work-wake.js';
import {dashboardWorkEnabled} from './work-enabled.js';
import type {ServiceController} from './dashboard-services.js';
import type {ChannelRecord,TelemetryStore} from './telemetry-store.js';
import {optionalProvidersSchema,SLUG_PATTERN,type AutostartConfigFile,type AutostartServiceEntry,type ChannelManagerOptions,type UpdateChannelInput} from './dashboard-channel-contracts.js';
export function psSingleQuote(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

export function yamlDoubleQuote(value: string): string {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

export function slugifyName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (ascii && SLUG_PATTERN.test(ascii)) return ascii;
  return `ch-${randomBytes(4).toString('hex')}`;
}

export function readAutostartFile(filePath: string): AutostartConfigFile {
  if (!existsSync(filePath)) return { services: [] };
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<AutostartConfigFile>;
  return {
    ...(parsed.codex_daemon ? { codex_daemon: parsed.codex_daemon } : {}),
    services: Array.isArray(parsed.services) ? parsed.services : [],
  };
}

const providerKeys = optionalProvidersSchema.unwrap().keyof().options;

const providerNames = new Map(providerKeys.map(key => ['UNION_' + key.toUpperCase(), key]));

// Read and replace the same literal assignments as scripts/profile.mjs. Leave
// unrecognized environment variables alone, including any sharing a prefix.
function providerAssignment(raw: string) {
  const line = raw.trim();
  if (/^\$env:UNION_ANTIGRAVITY_ENABLED\b/i.test(line)) {
    // Missing is a legacy default. Ambiguous settings must never become missing.
    const value = /^\$env:UNION_ANTIGRAVITY_ENABLED\s*=\s*(['"])([01])\1$/i.exec(line)?.[2];
    return { key: 'antigravity_enabled', value: value ?? null };
  }
  const set = /^\$env:(UNION_[A-Z0-9_]+)\s*=\s*'((?:[^']|'')*)'$/.exec(line);
  if (!set) return;
  const key = providerNames.get(set[1]);
  if (key) return { key, value: set[2].replaceAll("''", "'") };
}

export function providerEnvLines(providers?: z.infer<typeof optionalProvidersSchema>): string[] {
  return Object.entries(providerEnvRecord(providers)).map(([key, value]) => `$env:${key} = ${psSingleQuote(value)}`);
}

export function providerEnvRecord(providers?: z.infer<typeof optionalProvidersSchema>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!providers) return out;
  for (const key of providerKeys) {
    const value = providers[key];
    if (typeof value === 'string' && value.length > 0) out['UNION_' + key.toUpperCase()] = value;
  }
  return out;
}


export class DashboardChannelFiles {
  protected checkHttp(config:Record<string,unknown>,channelId:string){
    const {port,public_url,wake_origin,wake_port,cloudflared_metrics_port}=config;
    const wake=wakeEndpoint(wake_origin,wake_port,String(public_url));
    if(!wake&&(wake_origin!==undefined||wake_port!==undefined))
      throw new UnionError('INVALID_ARGUMENT','Provide a dedicated WSS origin and its local port together.');
    const ports=[port,wake_port,cloudflared_metrics_port].filter(p=>p!==undefined);
    const reserved=new Set<unknown>([this.dashboardPort?.()]);
    const host=(url:unknown)=>new URL(String(url)).hostname.replace(/\.$/,'');
    for(const c of this.store.listChannels()){
      if(c.channel_id===channelId||c.kind!=='http_cloudflare')continue;
      for(const key of ['port','wake_port','cloudflared_metrics_port'])reserved.add(c.config[key]);
      if(c.config.public_url===public_url||
        (c.config.public_url&&host(c.config.public_url)===wake?.host)||
        (c.config.wake_origin&&[host(public_url),wake?.host].includes(host(c.config.wake_origin))))
        throw new UnionError('INVALID_ARGUMENT','This origin belongs to another HTTP channel.');
    }
    if(ports.some(p=>Number(p)>65535))throw new UnionError('INVALID_ARGUMENT','Invalid local port.');
    if(new Set(ports).size!==ports.length||ports.some(p=>reserved.has(p)))
      throw new UnionError('PORT_CONFLICT','Local port is already assigned.');
  }

  protected workEnv(config:Record<string,unknown>){
    if(!dashboardWorkEnabled())return [];
    const lines=[
      "$env:UNION_MCP_WORK_MANAGED = '1'",
      '$env:UNION_MCP_WORK_DB = '+psSingleQuote(this.workDbPath),
      '$env:UNION_MCP_WORK_ORIGIN = '+psSingleQuote(String(config.public_url)),
    ];
    for(const key of ['wake_origin','wake_port']){
      const name='UNION_MCP_WORK_'+key.toUpperCase();
      lines.push(config[key]===undefined?'Remove-Item Env:'+name+' -ErrorAction SilentlyContinue'
        :'$env:'+name+' = '+psSingleQuote(String(config[key])));
    }
    return lines;
  }

  // Updating a launcher alone cannot change an already running HTTP process.
  flagLegacyWorkProfiles(){
    // The maintenance terminal can have a different environment from the running dashboard.
    const dir=path.dirname(this.dbPath);
    const marker=path.join(dir,'custom-work.path');
    if(path.resolve(this.workDbPath)!==path.join(dir,'work.sqlite') || existsSync(marker)){
      if(existsSync(marker)){
        const old=!lstatSync(marker).isSymbolicLink()&&JSON.parse(readFileSync(marker,'utf8'));
        if(typeof old?.unionWork!=='string'||Object.keys(old).length!==1)throw Error('Invalid Work database marker.');
      }
      if(path.resolve(this.workDbPath)===path.join(dir,'work.sqlite'))unlinkSync(marker);
      else writeAtomicUtf8(marker,JSON.stringify({unionWork:path.resolve(this.workDbPath)}));
    }
    for(const channel of this.store.listChannels()){
      const config=channel.config;
      if(!channel.managed||channel.kind!=='http_cloudflare'||!config.http_config_path||
        typeof config.launcher_path!=='string'||config.work_restart_required)continue;
      try{
        const script=readFileSync(this.ownedFile(config.launcher_path,channel.channel_id),'utf8');
        if(this.hasWorkEnv(script,config))continue;
      }catch{/* Keep pairing disabled when the managed launcher cannot be checked. */}
      this.store.upsertChannel({...channel,config:{...config,requires_restart:true,work_restart_required:true}});
    }
  }

  protected prepareWorkRestart(channel:ChannelRecord){
    const file=this.ownedFile(String(channel.config.launcher_path),channel.channel_id);
    const script=readFileSync(file,'utf8');
    if(!this.hasWorkEnv(script,channel.config))writeAtomicUtf8(file,this.withWorkEnv(script,channel.config));
  }

  private withWorkEnv(content:string,config:Record<string,unknown>){
    content=content.replace(/^(?:\$env:|Remove-Item Env:)UNION_MCP_WORK_(?:MANAGED|DB|ORIGIN|WAKE_PORT|WAKE_ORIGIN)\b[^\r\n]*\r?\n/gm,'');
    content=content.replace(/^& /m,()=>this.workEnv(config).join('\r\n')+'\r\n& ');
    if(!this.hasWorkEnv(content,config))throw new UnionError('INVALID_CONFIG','Invalid managed HTTP launcher.');
    return content;
  }

  private hasWorkEnv(script:string,config:Record<string,unknown>){
    const actual=script.split(/\r?\n/).filter(line=>/^(?:\$env:|Remove-Item Env:)UNION_MCP_WORK_(?:MANAGED|DB|ORIGIN|WAKE_PORT|WAKE_ORIGIN)\b/.test(line));
    return actual.join('\n')===this.workEnv(config).join('\n');
  }

  protected pinLocalExecutable(input:string):{executable:string;sha256:string}{
    const logical=absolutePath(input);
    const remote=(value:string):boolean=>process.platform==='win32'&&/^[\\/]{2}/.test(value);
    if(remote(logical))throw new UnionError('INVALID_PATH','Managed service executables must use a local drive path.');
    let executable:string;
    try{
      for(let current=logical;;current=path.dirname(current)){
        if(lstatSync(current).isSymbolicLink())throw new Error('reparse');
        const parent=path.dirname(current);if(parent===current)break;
      }
      executable=canonicalPath(logical);
      if(remote(executable))throw new Error('remote');
      const before=statSync(executable,{bigint:true});
      if(!before.isFile())throw new Error('not-file');
      const sha256=hashFileStreaming(executable);
      const after=statSync(executable,{bigint:true});
      if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)throw new Error('changed');
      return {executable,sha256};
    }catch(error){
      if(error instanceof UnionError)throw error;
      throw new UnionError('INVALID_PATH','Managed service executables must be stable local files without reparse points.');
    }
  }

  protected async configurationTransaction<T>(channel:ChannelRecord,work:()=>Promise<T>):Promise<T>{
    const directory=path.join(this.artifactsRoot,'channels',channel.channel_id);
    const candidates=[this.managedServicesPath,this.autostartPath,
      ...['http_config_path','launcher_path','tunnel_config_path','dpapi_token_file'].map(key=>channel.config[key]).filter((file):file is string=>typeof file==='string'&&isWithin(path.resolve(file),this.artifactsRoot)),
      path.join(directory,'cloudflare-tunnel.dpapi'),path.join(directory,'openai-api-key.dpapi')];
    const before=new Map([...new Set(candidates)].map(file=>[file,existsSync(file)?readFileSync(file):null]));
    try{return await work();}catch(error){
      try{
        for(const [file,bytes] of before){if(bytes){if(!existsSync(file)||!readFileSync(file).equals(bytes))writeFileSync(file,bytes);}else if(existsSync(file))unlinkSync(file);}
        const current=this.store.getChannel(channel.channel_id);
        if(current&&JSON.stringify(current)!==JSON.stringify({...channel,paused:current.paused,updated_at:current.updated_at}))this.store.upsertChannel({...channel,paused:current.paused});
      }catch{throw new UnionError('CONFIG_ROLLBACK_FAILED','Configuration restoration needs manual inspection.');}
      throw error;
    }
  }
  getConfiguration(channelId:string):Record<string,unknown>{
    const channel=this.store.getChannel(channelId);if(!channel)throw new UnionError('CHANNEL_NOT_FOUND','Channel not found.');
    const out={...channel.config};
    if(channel.managed&&typeof out.launcher_path==='string'){
      const script=readFileSync(this.ownedFile(out.launcher_path,channelId),'utf8');
      const providers:Record<string,string>={};
      for (const line of script.split(/\r?\n/)) {
        const assignment = providerAssignment(line);
        if (!assignment) continue;
        const {key, value} = assignment;
        if (value === null || (key === 'antigravity_enabled' && key in providers)) {
          out.history_choice_required = true;
        } else {
          providers[key] = value;
        }
      }
      if (out.history_choice_required) delete providers.antigravity_enabled;
      out.providers=providers;
    }
    if(channel.managed&&channel.kind==='http_cloudflare'&&typeof out.http_config_path==='string'){
      const file=this.ownedFile(out.http_config_path,channelId);
      const cfg=JSON.parse(readFileSync(file,'utf8'));for(const key of ['port','issuer','audience','public_url','allowed_email'])out[key]=cfg[key];
    }
    delete out.dpapi_token_file;return out;
  }
  protected ownedFile(file:string,channelId:string):string{
    const allowed=path.join(this.artifactsRoot,'channels',channelId);
    if(!isWithin(path.resolve(file),allowed)||!isWithin(realpathSync(file),realpathSync(allowed)))throw new UnionError('INVALID_PATH','Channel configuration is outside its owned directory.');
    return file;
  }
  protected async patchConfiguration(existing:ChannelRecord,patch:UpdateChannelInput):Promise<Record<string,unknown>>{
    const config={...existing.config};
    const runtimeKeys=['providers','port','public_url','wake_origin','wake_port','issuer','audience','allowed_email','cloudflared_executable','tunnel_id','openai_tunnel_executable'] as const;
    const changing=runtimeKeys.some(key=>patch[key]!==undefined);
    if(!existing.managed&&Object.keys(patch).some(key=>key!=='name'&&key!=='monitoring'))throw new UnionError('INVALID_ARGUMENT','External channel settings are managed by their launcher.');
    if(patch.monitoring)config.monitoring={...(config.monitoring as object),...patch.monitoring};
    const clientOnly=existing.kind==='stdio_local'&&this.getServiceNames(existing).length===0;
    if(patch.providers!==undefined&&!clientOnly&&typeof config.launcher_path!=='string')throw new UnionError('INVALID_ARGUMENT','Provider settings are managed by the original launcher.');
    if((patch.cloudflare_tunnel_token&&existing.kind!=='http_cloudflare')||(patch.openai_api_key&&existing.kind!=='stdio_openai_tunnel'))throw new UnionError('INVALID_ARGUMENT','Credential does not apply to this channel type.');
    const http=['port','public_url','issuer','audience','allowed_email','cloudflared_executable','wake_origin','wake_port'];
    const openai=['tunnel_id','openai_tunnel_executable'];
    if(Object.keys(patch).some(key=>(existing.kind!=='http_cloudflare'&&http.includes(key))||(existing.kind!=='stdio_openai_tunnel'&&openai.includes(key))))throw new UnionError('INVALID_ARGUMENT','Setting does not apply to this channel type.');
    for(const [key,value] of Object.entries(patch.providers??{}))if(/_(root|home|executable)$/.test(key)&&typeof value==='string')absolutePath(value);
    if (patch.providers && patch.providers.antigravity_enabled === undefined) {
      // A provider replacement must not silently re-enable history. Legacy profiles may have no switch.
      const saved = this.getConfiguration(existing.channel_id);
      const value = (saved.providers as Record<string, unknown> | undefined)?.antigravity_enabled;
      if (saved.history_choice_required || (value !== undefined && value !== '0' && value !== '1'))
        throw new UnionError('INVALID_CONFIG','Select an explicit Antigravity history setting.');
      if (value !== undefined) patch.providers.antigravity_enabled = value;
    }
    if(!changing&&patch.name===undefined)return config;
    for(const key of runtimeKeys){
      if(patch[key]===null)delete config[key];
      else if(patch[key]!==undefined)config[key]=patch[key];
    }
    if(changing&&existing.kind!=='stdio_local')config.requires_restart=true;
    const writes=new Map<string,string>();
    const serviceFiles=[this.managedServicesPath,this.autostartPath].filter(existsSync);
    const configs=serviceFiles.map(file=>({file,cfg:readAutostartFile(file)}));
    const tunnel=this.cloudflareService(existing);
    if(patch.cloudflared_executable&&(!tunnel||!configs.some(({cfg})=>cfg.services.some(entry=>entry.name===tunnel))))throw new UnionError('INVALID_ARGUMENT','This channel has no managed Cloudflare service; its executable is managed externally.');
    const cloudflared=patch.cloudflared_executable?this.pinLocalExecutable(patch.cloudflared_executable):undefined;
    const openaiTunnel=patch.openai_tunnel_executable?this.pinLocalExecutable(patch.openai_tunnel_executable):undefined;
    if(cloudflared){config.cloudflared_executable=cloudflared.executable;config.cloudflared_sha256=cloudflared.sha256;}
    if(openaiTunnel){config.openai_tunnel_executable=openaiTunnel.executable;config.openai_tunnel_sha256=openaiTunnel.sha256;}
    if(changing&&existing.kind==='http_cloudflare'&&typeof config.http_config_path!=='string')throw new UnionError('INVALID_ARGUMENT','Imported runtime settings are managed by their original launcher.');
    if(existing.managed&&existing.kind==='http_cloudflare'&&typeof config.http_config_path==='string'){
      const file=this.ownedFile(String(config.http_config_path),existing.channel_id);
      const cfg=JSON.parse(readFileSync(file,'utf8'));
      if((['public_url','issuer','audience'] as const).some(key=>patch[key]!==undefined&&patch[key]!==cfg[key])){
        delete config.cf_account_id;delete config.cf_access_app_id;delete config.cf_initial_redirect_uris;
      }
      for(const key of ['port','public_url','issuer','audience','allowed_email'] as const)if(patch[key]!==undefined)cfg[key]=patch[key];
      config.public_url=cfg.public_url;
      this.checkHttp(config,existing.channel_id);
      writes.set(file,JSON.stringify(cfg,null,2)+'\n');
      for(const entry of configs.flatMap(c=>c.cfg.services)){
        if(entry.name===existing.service_name&&patch.port!==undefined)entry.ready_port=patch.port;
        if(cloudflared&&entry.name===tunnel){entry.executable=cloudflared.executable;entry.executable_sha256=cloudflared.sha256;}
      }
    }
    if(existing.managed&&existing.kind==='stdio_openai_tunnel'&&patch.tunnel_id){
      const file=this.ownedFile(String(config.tunnel_config_path),existing.channel_id);
      const content=readFileSync(file,'utf8').replace(/^(\s*tunnel_id:)\s*.*$/m,(_,prefix)=>`${prefix} ${yamlDoubleQuote(patch.tunnel_id!)}`);writes.set(file,content);
    }
    if(openaiTunnel)for(const entry of configs.flatMap(c=>c.cfg.services))if(this.getServiceNames(existing).includes(entry.name)){entry.executable=openaiTunnel.executable;entry.executable_sha256=openaiTunnel.sha256;}
    if(existing.managed&&typeof config.launcher_path==='string'){
      const file=this.ownedFile(config.launcher_path,existing.channel_id);
      let content=readFileSync(file,'utf8');
      if(dashboardWorkEnabled()&&existing.kind==='http_cloudflare'&&config.http_config_path){
        if(!this.hasWorkEnv(content,existing.config))config.work_restart_required=config.requires_restart=true;
        content=this.withWorkEnv(content,config);
      }
      if(patch.name!==undefined)content=content.replace(/^\$env:UNION_MCP_CHANNEL_NAME\s*=.*$/m,()=>`$env:UNION_MCP_CHANNEL_NAME = ${psSingleQuote(patch.name!)}`);
      if(patch.providers!==undefined){
        const entry=/^[ \t]*&[ \t]+/gm;
        if (content.match(entry)?.length !== 1) throw new UnionError('INVALID_CONFIG','Expected a single managed launcher command.');
        content=content.replace(/^[^\r\n]+(?:\r?\n|$)/gm, line => providerAssignment(line) ? '' : line);
        content=content.replace(entry,()=>providerEnvLines(patch.providers).join('\r\n')+'\r\n& ');
      }
      writes.set(file,content);
    }
    if(changing)for(const {file,cfg} of configs)writes.set(file,JSON.stringify(cfg,null,2)+'\n');
    const originals=new Map([...writes].map(([file])=>[file,readFileSync(file,'utf8')]));
    try{for(const [file,content] of writes)writeAtomicUtf8(file,content);}catch(error){for(const [file,content] of originals)writeAtomicUtf8(file,content);throw error;}
    return config;
  }
  protected readonly repoRoot: string;
  protected readonly artifactsRoot: string;
  protected readonly autostartPath: string;
  protected readonly managedServicesPath: string;
  protected readonly dbPath: string;
  readonly workDbPath: string;
  private readonly dashboardPort:ChannelManagerOptions['dashboardPort'];
  protected readonly invalidateWork:ChannelManagerOptions['invalidateWork'];
  protected readonly nodeExecutable: string;
  protected readonly serverEntry: string;
  protected readonly store: TelemetryStore;
  protected readonly services: ServiceController;
  protected readonly secretWriter: typeof writeDpapiSecret;

  constructor(options: ChannelManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.artifactsRoot = path.resolve(options.artifactsRoot);
    this.autostartPath = path.resolve(options.autostartPath);
    this.managedServicesPath = path.resolve(options.managedServicesPath);
    this.dbPath = path.resolve(options.dbPath);
    this.workDbPath=process.env.UNION_MCP_WORK_DB||path.join(path.dirname(this.dbPath),'work.sqlite');
    this.dashboardPort=options.dashboardPort;
    this.invalidateWork=options.invalidateWork;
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


  private cloudflareService(channel: ChannelRecord) {
    return this.getServiceNames(channel).find(name => name !== channel.service_name &&
      (name === 'cloudflare' || name.startsWith('cloudflare-tunnel')));
  }

  protected attachDpapiToService(channel: ChannelRecord, dpapiPath: string, envVar: 'TUNNEL_TOKEN' | 'CONTROL_PLANE_API_KEY'): void {
    const targetName = envVar === 'TUNNEL_TOKEN'
      ? this.cloudflareService(channel)
      : this.getServiceNames(channel)[0];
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

  protected syncServiceConfigs(entries: AutostartServiceEntry[], enableAutostart: boolean): void {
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

  protected removeServicesFromFiles(names: string[]): void {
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
