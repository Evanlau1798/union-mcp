import {requireIdleWork} from './maintenance.js';
import {promisify} from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, copyFileSync, existsSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as z from 'zod/v4';
import { readJsonBody, sendJson } from './dashboard-http.js';
import { SERVICE_NAME_PATTERN, type ServiceController } from './dashboard-services.js';
import { UnionError } from './errors.js';
import { isWithin } from './native.js';

const PS = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

const uninstallBodySchema = z.object({
  password: z.string().max(256).optional(),
  remove_data: z.boolean().default(false),
}).strict();

function plainExisting(file: string): boolean {
  try { return path.relative(path.resolve(file), realpathSync.native(file)) === ''; }
  catch { return false; }
}

function plainFile(file: string): boolean {
  try { return plainExisting(file) && statSync(file).isFile(); } catch { return false; }
}

function hasSourceAncestor(dir: string): boolean {
  for (let current = path.resolve(dir);;) {
    if (existsSync(path.join(current, '.git')) ||
        (existsSync(path.join(current, 'package.json')) && existsSync(path.join(current, 'src')))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function detectPortableInstall(
  repoRoot: string,
  artifactsRoot: string,
): { portable: boolean; installRoot: string | null } {
  const updatePath = path.join(path.resolve(artifactsRoot), 'union-update.json');
  if (!plainExisting(updatePath)) return { portable: false, installRoot: null };
  try {
    const parsed = JSON.parse(readFileSync(updatePath, 'utf8')) as { portable_root?: unknown; startup_config?: unknown };
    if (typeof parsed.portable_root !== 'string' || !path.isAbsolute(parsed.portable_root)) {
      return { portable: false, installRoot: null };
    }
    const installRoot = path.resolve(parsed.portable_root);
    const resolvedRepo = path.resolve(repoRoot);
    const resolvedData = path.resolve(artifactsRoot);
    const same = (a: string, b: string) => path.relative(a, b) === '';
    const standardData = same(resolvedData, path.join(installRoot, 'data'));
    const legacyData = same(installRoot, path.join(resolvedData, 'updates', 'portable'));
    if ((!standardData && !legacyData) || (legacyData && hasSourceAncestor(resolvedData)) || typeof parsed.startup_config !== 'string' || !path.isAbsolute(parsed.startup_config) ||
        !same(path.resolve(parsed.startup_config), path.join(resolvedData, 'union-autostart.json'))) {
      return { portable: false, installRoot: null };
    }
    if (![installRoot, resolvedData, resolvedRepo, path.join(installRoot, 'Union MCP.exe')].every(plainExisting)) {
      return { portable: false, installRoot: null };
    }
    if (existsSync(path.join(installRoot, '.git')) || existsSync(path.join(installRoot, 'package.json'))) {
      return { portable: false, installRoot: null };
    }
    const relativeRuntime = path.relative(installRoot, resolvedRepo).split(path.sep).join('/');
    if (!isWithin(resolvedRepo, installRoot) || !/^(?:runtime|versions\/[a-f0-9]{40}\/runtime)$/i.test(relativeRuntime) ||
        !plainExisting(path.join(resolvedRepo, 'node.exe'))) return { portable: false, installRoot: null };
    return { portable: true, installRoot };
  } catch {
    return { portable: false, installRoot: null };
  }
}

export type UninstallOptions = {
  repoRoot: string;
  artifactsRoot: string;
  managedServicesPath: string;
  autostartPath: string;
  removeData: boolean;
  services: ServiceController;
  signalTrayShutdown: () => Promise<boolean>;
  waitPid?: number;
  maintenanceId?: string;
  spawnImpl?: typeof spawn;
  inspectData?: (script:string,install:string,artifacts:string)=>Promise<boolean>;
};

async function inspectData(script:string,install:string,artifacts:string){
  const {stdout}=await promisify(execFile)(PS,[
    '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
    '-InstallRoot',install,'-ArtifactsRoot',artifacts,'-InspectData',
  ],{encoding:'utf8',windowsHide:true,timeout:30000});
  return JSON.parse(stdout).known===true;
}

export async function runSystemUninstall(opts: UninstallOptions) {
  if(opts.maintenanceId!==undefined && !/^[a-f0-9]{32}$/.test(opts.maintenanceId))throw new UnionError('INVALID_ARGUMENT','Invalid maintenance receipt.');
  const resolvedRepo = path.resolve(opts.repoRoot);
  const resolvedArtifacts = path.resolve(opts.artifactsRoot);
  const scriptSrc = path.join(resolvedRepo, 'scripts', 'uninstall.ps1');
  if (!existsSync(scriptSrc)) {
    throw new UnionError('INTERNAL_ERROR', 'Uninstall script is missing from this installation.');
  }

  const { portable, installRoot } = detectPortableInstall(resolvedRepo, resolvedArtifacts);
  if (!portable || !installRoot ||
      path.relative(path.join(resolvedArtifacts, 'union-autostart.json'), path.resolve(opts.autostartPath)) !== '' ||
      path.relative(path.join(resolvedArtifacts, 'dashboard', 'managed-services.json'), path.resolve(opts.managedServicesPath)) !== '') {
    throw new UnionError('INVALID_ARGUMENT', 'Cannot verify an installed portable Union MCP and its owned data. Source checkouts cannot be uninstalled.');
  }
  if (![opts.autostartPath, opts.managedServicesPath, scriptSrc].every(file => !existsSync(file) || plainExisting(file)) ||
      !plainFile(opts.autostartPath) || !plainFile(scriptSrc)) {
    throw new UnionError('INVALID_ARGUMENT', 'Uninstall cannot verify the owned service configuration paths.');
  }
  // Parse both owned files completely before disturbing a running installation.
  const plan: { configFile: string; name: string }[] = [];
  const seen = new Map<string,string>();
  const config = z.object({ services: z.array(z.object({
    name: z.string().regex(SERVICE_NAME_PATTERN),
    executable: z.string().refine(value=>value===value.trim() && /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/.test(value) && !value.includes('\0')),
    identity_arguments: z.array(z.string().refine(value=>!!value.trim()&&!value.includes('\0'))).min(1),
  })) });
  for (const configFile of [opts.managedServicesPath, opts.autostartPath]) {
    if (!existsSync(configFile)) continue;
    try {
      const names = new Set<string>();
      const entries = config.parse(JSON.parse(readFileSync(configFile, 'utf8'))).services;
      for (const { name,executable,identity_arguments } of entries) {
        const key=name.toLowerCase();
        if (names.has(key)) throw new Error('ambiguous service name');
        names.add(key);
        const identity=JSON.stringify([path.win32.normalize(executable).toLowerCase(),identity_arguments.map(arg=>/^(?:[A-Za-z]:[\\/]|\\\\)/.test(arg)?path.win32.normalize(arg).toLowerCase():arg)]);
        if (seen.has(key)) {
          if(seen.get(key)!==identity) throw new Error('conflicting service identity');
          continue;
        }
        seen.set(key,identity);
        if(key!=='union-dashboard') plan.push({ configFile, name });
      }
    } catch {
      throw new UnionError('SERVICE_ERROR', 'Managed service configuration could not be verified; nothing was stopped.');
    }
  }
  if(opts.maintenanceId){
    if(!seen.has('union-dashboard'))throw new UnionError('SERVICE_ERROR','Missing dashboard registration.');
    plan.push({configFile:opts.autostartPath,name:'union-dashboard'});
  }
  if ((process.platform==='win32'&&!plainFile(PS)) || (!opts.spawnImpl&&process.platform!=='win32') ||
      (plan.length>0&&['manage-service.ps1','load-service-native.ps1','ServiceIdentity.cs','ServiceNative.cs']
        .some(file=>!plainFile(path.join(resolvedRepo,'scripts',file))))) {
    throw new UnionError('SERVICE_ERROR','PowerShell or a required service-stop helper is missing; nothing was stopped.');
  }
  const tempDir = tmpdir();
  const tempScript = path.join(tempDir, `union-uninstall-${opts.maintenanceId ?? randomBytes(16).toString('hex')}.ps1`);
  try { copyFileSync(scriptSrc, tempScript, constants.COPYFILE_EXCL); }
  catch { throw new UnionError('SERVICE_ERROR','Could not prepare the cleanup script; nothing was stopped.'); }
  const discardTemp=()=>{try { unlinkSync(tempScript); } catch { /* Only our exclusive new file. */ }};
  // Inspect the same private script that will check the data again after shutdown.
  if(opts.removeData){
    const known=await (opts.inspectData??inspectData)(tempScript,installRoot,resolvedArtifacts).catch(()=>false);
    if(!known){
      discardTemp();
      throw new UnionError('INVALID_ARGUMENT','Unrecognized or shared data. Keep the data and check the folder.');
    }
  }
  try{requireIdleWork(resolvedArtifacts)}
  catch{
    discardTemp();
    throw new UnionError('UPDATE_BUSY','Work or maintenance is active or cannot be verified. Nothing was stopped.');
  }
  const traySignaled = await opts.signalTrayShutdown().catch(() => false);
  const stoppedServices: string[] = [];
  const failure = (reason: string, unconfirmed: string[], remaining: string[]) =>
    new UnionError('SERVICE_ERROR', reason + ' Tray signaled: ' + traySignaled + '; confirmed stopped: ' + (stoppedServices.join(', ') || 'none') + '; unconfirmed: ' + (unconfirmed.join(', ') || 'none') + '; not attempted: ' + (remaining.join(', ') || 'none') + '. Uninstall was not launched. Confirm service status, then restart stopped services and the tray from the existing installation.', {
      tray_signaled: traySignaled, stopped_services: stoppedServices, unconfirmed_services: unconfirmed, not_attempted_services: remaining,
    });
  for (const [i, { configFile, name }] of plan.entries()) {
    try {
      if ((await opts.services.stopService(configFile, name)).stopped !== true) throw new Error('unconfirmed');
      stoppedServices.push(name);
    } catch {
      discardTemp();
      throw failure('Unable to confirm a service stop.', [name], plan.slice(i + 1).map(e => e.name));
    }
  }

  // The foreground PowerShell caller waits for node.exe to exit, then
  // runs this private copy synchronously and validates its receipt.
  if(opts.maintenanceId)return {state:'prepared' as const,uninstalling:false,remove_data:opts.removeData,
    portable,tray_signaled:traySignaled,stopped_services:stoppedServices};
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-WindowStyle', 'Hidden',
    '-ExecutionPolicy', 'Bypass',
    '-File', tempScript,
    '-ArtifactsRoot', resolvedArtifacts,
    '-WaitPid', String(opts.waitPid ?? process.pid),
    '-SelfDelete',
  ];
  if (opts.autostartPath) args.push('-AutostartPath', path.resolve(opts.autostartPath));
  args.push('-InstallRoot', installRoot);
  if (opts.removeData) args.push('-RemoveData');

  const spawner = opts.spawnImpl ?? spawn;
  try {
    const child = spawner(PS, args, {
      cwd: tempDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
  } catch {
    discardTemp();
    throw failure('The uninstall process could not be started.', [], []);
  }

  return {
    uninstalling: true,
    state: 'accepted',
    remove_data: opts.removeData,
    portable,
    tray_signaled: traySignaled,
    stopped_services: stoppedServices,
  };
}

export function uninstallGuard(){
  let busy=false;
  return {
    busy:()=>busy,
    async run(canStart:()=>boolean,options:UninstallOptions){
      if(busy||!canStart())throw new UnionError('CHANNEL_BUSY','控制台正在處理其他操作。');
      busy=true;
      try{return await runSystemUninstall(options);}
      catch(error){busy=false;throw error;}
    }
  };
}

export async function serveSystemUninstall(
  req: IncomingMessage,
  res: ServerResponse,
  opts: {
    remote: boolean;
    busy: () => boolean;
    confirmPassword: (body: unknown) => boolean;
    markLifecycleBusy: () => void;
    clearLifecycleBusy: () => void;
    uninstall?: (removeData: boolean) => Promise<Record<string, unknown>>;
    shutdown: () => void;
  },
) {
  if (opts.remote) {
    sendJson(res, 403, { code: 'LOCAL_ONLY', message: '請在主機上解除安裝 Union MCP。' });
    return;
  }
  const body = uninstallBodySchema.parse(await readJsonBody(req));
  if (!opts.confirmPassword(body)) return;
  if (opts.busy()) {
    throw new UnionError('CHANNEL_BUSY', '控制台正在處理其他操作。');
  }
  if (!opts.uninstall) {
    throw new UnionError('INTERNAL_ERROR', '此控制台未設定解除安裝處理程序。');
  }
  opts.markLifecycleBusy();
  let result;
  try {
    result = await opts.uninstall(body.remove_data);
  } catch (err) {
    opts.clearLifecycleBusy();
    throw err;
  }
  const timer = setTimeout(() => { opts.shutdown(); }, 250);
  timer.unref?.();
  sendJson(res, 202, result);
}
