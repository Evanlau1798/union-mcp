import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readAutostartFile } from './dashboard-channel-files.js';
import type { DashboardChannelManager } from './dashboard-channels.js';
import type { DashboardServerOptions } from './dashboard-server.js';
import type { ServiceController } from './dashboard-services.js';
import { UnionError } from './errors.js';
import { maintenanceLease } from './maintenance.js';
import type { TelemetryStore } from './telemetry-store.js';

type Target = { file: string; name: string; state: string | null };
export type DashboardLauncher = { file: string; pid: number };
const busy = (message: string) => new UnionError('CHANNEL_BUSY', message);
const invalid = () => busy('無法核對服務設定，請檢查通道與啟動設定。');

function assertIdle(directory: string) {
  const file = path.join(directory, 'state.json');
  if (!existsSync(file)) return;
  const state = JSON.parse(readFileSync(file, 'utf8'));
  const records = (map: unknown) => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw invalid();
    return Object.values(map);
  };
  if (state.version !== 1) throw invalid();
  if (records(state.jobs).some(job => ['running', 'queued'].includes(job.status)) ||
      records(state.operations).some(op => ['reserved', 'dispatched'].includes(op.dispatch_state))) {
    throw busy('仍有工作執行中或排隊中，請稍後再試。');
  }
}

export async function restartDashboardStack(
  options: DashboardServerOptions, store: TelemetryStore, channels: DashboardChannelManager, services: ServiceController,
) {
  if (!options.onSystemRestart) throw busy('此控制台未設定重新啟動方式。');
  const targets = new Map<string, Target>();
  const configs = new Map<string, ReturnType<typeof readAutostartFile>>();
  function entries(file: string) {
    if (!configs.has(file)) configs.set(file, readAutostartFile(file));
    return configs.get(file)!.services;
  }
  function add(file: string, name: string, state: string | null) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(name) ||
        /^(union-dashboard|union-tray|cloudflare)$/i.test(name)) throw invalid();
    const matches = entries(file).filter(entry => entry.name.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1 || !matches[0].identity_arguments?.length) throw invalid();
    if (state && !path.isAbsolute(state)) throw invalid();
    const previous = targets.get(name.toLowerCase());
    if (previous) {
      if (state && previous.state?.toLowerCase() !== state.toLowerCase()) throw invalid();
      return;
    }
    targets.set(name.toLowerCase(), { file, name, state });
  }

  // The installed HTTP and OpenAI hosts may report as external telemetry
  // channels. Only explicit service bindings grant ownership of their processes.
  const updateFile = path.join(options.artifactsRoot, 'union-update.json');
  let startup = options.autostartPath;
  if (existsSync(updateFile)) {
    const config = JSON.parse(readFileSync(updateFile, 'utf8'));
    if (!Array.isArray(config.targets) || !path.isAbsolute(config.startup_config)) throw invalid();
    startup = config.startup_config;
    for (const target of config.targets) {
      if (!target.state_directory) throw invalid();
      add(startup, target.service, target.state_directory);
    }
  }
  for (const channel of store.listChannels()) {
    if (!channel.managed || channel.kind === 'stdio_local') continue;
    for (const name of channels.getServiceNames(channel)) {
      if (name === 'cloudflare' || (channel.config.imported_from_autostart && name.startsWith('cloudflare-tunnel'))) continue;
      const file = entries(options.managedServicesPath).some(entry => entry.name === name)
        ? options.managedServicesPath : options.autostartPath;
      add(file, name, channel.state_directory);
    }
  }
  const dashFile = [options.managedServicesPath, options.autostartPath].find(file =>
    entries(file).some(entry => entry.name === 'union-dashboard'));
  const lockPath = startup + '.update.lock';
  let lock: number | undefined;
  const leases: ReturnType<typeof maintenanceLease>[] = [];
  try {
    try { lock = openSync(lockPath, 'wx', 0o600); }
    catch { throw busy('無法取得維護鎖，請先確認其他更新或重啟已結束。'); }
    writeFileSync(lock, JSON.stringify({pid:process.pid, at:new Date().toISOString()}));
    let launcher: DashboardLauncher | undefined;
    const active: Target[] = [];
    const files = new Set([...targets.values()].map(target => target.file));
    if (dashFile) files.add(dashFile);
    for (const file of files) {
      const rows = await services.listStatuses(file).catch(() => { throw invalid(); });
      const status = (name: string) => {
        const found = rows.filter(row => row.name === name);
        if (found.length !== 1 || found[0].ambiguous || (found[0].running && !found[0].pid)) throw invalid();
        return found[0];
      };
      if (file === dashFile) {
        const dash = status('union-dashboard');
        if (dash.running) {
          if (dash.pid !== process.ppid && dash.pid !== process.pid) throw invalid();
          launcher = { file, pid: dash.pid! };
        }
      }
      for (const target of targets.values()) {
        if (target.file === file && status(target.name).running) active.push(target);
      }
    }

    const directories = new Set<string>();
    for (const target of active) {
      if (!target.state) throw invalid();
      const key = target.state.toLowerCase();
      if (directories.has(key)) continue;
      directories.add(key);
      try { leases.push(maintenanceLease(target.state, true)); }
      catch { throw busy('通道仍在執行請求或無法取得維護鎖，請稍後再試。'); }
      assertIdle(target.state);
    }
    for (const target of active) {
      try {
        const result = await services.restartService(target.file, target.name);
        if (result.started !== true) throw invalid();
      } catch {
        throw new UnionError('SERVICE_ERROR', '無法確認「' + target.name + '」已重新啟動，請檢查服務紀錄。控制台仍在運作。');
      }
    }
    await options.onSystemRestart(launcher);
    return active.length;
  } finally {
    for (const lease of leases) lease.close();
    if (lock !== undefined) { closeSync(lock); unlinkSync(lockPath); }
  }
}
