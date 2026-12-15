import { dashboardTarget } from './update-dashboard.mjs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { openSync, closeSync } from 'node:fs';
import { readFile, writeFile, mkdir, lstat, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { maintenanceLease } from '../dist/maintenance.js';
import {latestPublishedRelease} from '../dist/github-release.js';

const exec = promisify(execFile);
const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const controller = fileURLToPath(new URL('./update-services.ps1', import.meta.url));
const starter = fileURLToPath(new URL('./start-services.ps1', import.meta.url));
const canonicalRepo = 'https://github.com/Evanlau1798/union-mcp';
const commitPattern = /^[a-f0-9]{40}$/;
const equalPath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const quote = value => "'" + value.replaceAll("'", "''") + "'";

async function plain(value, file = false, writable = false) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.slice(path.parse(value).root.length).includes(':')) throw new Error('Invalid absolute path.');
  const result = path.resolve(value);
  for (let part = result;; part = path.dirname(part)) {
    try {
      const info = await lstat(part);
      if (info.isSymbolicLink() || (part === result && file && (!info.isFile() || (writable && info.nlink !== 1)))) throw new Error('Unsafe filesystem target.');
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (part === path.dirname(part)) break;
  }
  if (file && !(await lstat(result)).isFile()) throw new Error('File missing.');
  return result;
}

async function smoke(node, entry, state) {
  const env = { ...process.env, UNION_MCP_UPDATE_CHECK: 'off', UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: state };
  delete env.UNION_MCP_HTTP_CONFIG;
  const client = new Client({ name: 'union-update-readiness', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
  let context;
  let timer;
  try {
    await Promise.race([(async () => {
      await client.connect(new StdioClientTransport({ command: node, args: [entry], stderr: 'ignore', env }));
      const tools = (await client.listTools()).tools;
      for (const name of ['context', 'read', 'task_close']) if (!tools.some(tool => tool.name === name)) throw new Error('Required MCP capability missing.');
      const opened = await client.callTool({ name: 'context', arguments: { action: 'open', cwd: path.dirname(path.dirname(entry)), task: 'Updater readiness, no user file access' } });
      if (opened.isError || !opened.structuredContent?.context_id) throw new Error('MCP context failed.');
      context = opened.structuredContent.context_id;
      const closed = await client.callTool({ name: 'task_close', arguments: { context_id: context } });
      if (closed.isError || closed.structuredContent?.closed !== true) throw new Error('MCP cleanup failed.');
      context = undefined;
    })(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('MCP readiness timed out.')), 15000); })]);
  } finally { clearTimeout(timer); await client.close(); }
}

export async function updateInstallation(configFile, localCommit, expectedReleaseCommit, migrate=false) {
  let stage = 'configuration', release, lock, lockPath, changed = false, configuration, previous, candidate;
  let nativeCounter = 0;
  const originals = [];
  const leases = [];
  let published;
  let runDirectory, startupConfig, dashboard;
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', PSModulePath: path.join(path.dirname(ps), 'Modules') };
  const command = (file, args, cwd) => {
    const buildEnv={...env};
    // cmd.exe drops PATH beyond 8191 characters after npm adds its bin directories.
    if (file===configuration.node_executable) {
      const key=Object.keys(buildEnv).find(name=>name.toUpperCase()==='PATH') ?? 'Path';
      buildEnv[key]=[path.dirname(file),path.dirname(configuration.git_executable),'C:/Windows/System32','C:/Windows',path.dirname(ps)].join(path.delimiter);
    }
    return exec(file,args,{cwd,env:buildEnv,windowsHide:true,timeout:180000,maxBuffer:8*1024*1024});
  };
  async function powershell(file, args, timeoutMs = 45000) {
    const output = path.join(runDirectory, `native-${++nativeCounter}.stdout`), error = output + '.stderr';
    const out = openSync(output, 'wx'), err = openSync(error, 'wx');let code;
    try {
      const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-File', file, ...args], { env, windowsHide: true, stdio: ['ignore', out, err] });
      code = await new Promise((resolve, reject) => {
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true;child.kill(); }, timeoutMs);
        child.once('error', e => { clearTimeout(timer); reject(e); });
        child.once('exit', value => { clearTimeout(timer);if (timedOut) reject(new Error('Native controller timed out.'));else resolve(value); });
      });
    } finally { closeSync(out); closeSync(err); }
    if (code !== 0) throw new Error('Native operation failed.');
    return JSON.parse((await readFile(output, 'utf8')).trim());
  }
  const control = (mode, extra = []) => powershell(controller, ['-Mode', mode, '-ConfigPath', configFile, '-UpdaterPid', String(process.pid), ...extra]);
  async function idle() {
    for (const target of configuration.targets) {
      let state;
      try { state = JSON.parse(await readFile(path.join(target.state_directory, 'state.json'), 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (!state || state.version !== 1 || !state.jobs || !state.operations || typeof state.jobs !== 'object' || typeof state.operations !== 'object' || Array.isArray(state.jobs) || Array.isArray(state.operations)) throw new Error('Invalid durable state.');
      if (Object.values(state.jobs).some(job => ['running', 'queued'].includes(job.status)) ||
          Object.values(state.operations).some(op => ['reserved', 'dispatched'].includes(op.dispatch_state))) throw new Error('Active work prevents updates.');
    }
  }
  async function drain() {
    const directories = [...new Set(configuration.targets.map(target => target.state_directory.toLowerCase()))];
    const deadline = Date.now() + 30000;
    for (;;) {
      try {
        for (const directory of directories) {
          await plain(path.join(directory, 'maintenance.sqlite'));
          leases.push(maintenanceLease(directory, true));
        }
        return;
      } catch (error) {
        for (const lease of leases.splice(0)) lease.close();
        if (error.code !== 'UPDATE_IN_PROGRESS' || Date.now() >= deadline) throw error;
        await delay(100);
      }
    }
  }
  async function replace(target, bytes) {
    const temp = target + '.update-' + randomBytes(8).toString('hex');
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    try { await control('Replace', ['-LauncherPath', target, '-ReplacementPath', temp]); }
    finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  async function healthy(entry) {
    const deadline = Date.now() + (configuration.ready_timeout_ms ?? 45000);
    let stable = 0, result;
    do {
      try { result = await control('Verify', ['-ExpectedEntry', entry]); stable++; } catch { stable = 0; }
      if (stable === 2) return result.services;
      await delay(500);
    } while (Date.now() < deadline);
    throw new Error('Runtime readiness failed.');
  }
  const start = () => powershell(starter, ['-ConfigPath', startupConfig], 45000 + configuration.targets.length * 25000);
  const progress = value => { stage=value; console.error('stage='+value); };
  const report = async result => {
    if (release) await writeFile(path.join(release, 'result.json'), JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2), { mode: 0o600 });
    return result;
  };
  try {
    if (process.platform !== 'win32') throw new Error('Windows is required.');
    if (localCommit !== undefined && (typeof localCommit !== 'string' || !commitPattern.test(localCommit))) throw new Error('A full local commit SHA is required.');
    if(expectedReleaseCommit!==undefined&&(!commitPattern.test(expectedReleaseCommit)||localCommit!==undefined))throw Error('Invalid release commit selection.');
    configFile = await plain(configFile, true);
    configuration = JSON.parse(await readFile(configFile, 'utf8'));
    if (migrate || (expectedReleaseCommit && process.send)) {
      const {portableUpdate}=await import('./portable-update.mjs');
      return await portableUpdate({
        configFile,configuration,expectedReleaseCommit,migrate,plain,smoke,powershell,progress,
        prepare:dir=>{runDirectory=dir;},idle,drain,leases,
      });
    }
    for (const field of ['repository', 'node_executable', 'git_executable', 'startup_config']) configuration[field] = await plain(configuration[field], field !== 'repository');
    if (!Array.isArray(configuration.targets) || !configuration.targets.length || configuration.targets.length > 8 ||
        (configuration.ready_timeout_ms !== undefined && (!Number.isInteger(configuration.ready_timeout_ms) || configuration.ready_timeout_ms < 1000 || configuration.ready_timeout_ms > 120000))) throw new Error('Invalid updater configuration.');
    const names = new Set(), launchers = new Set();
    for (const target of configuration.targets) {
      if (typeof target.service !== 'string' || names.has(target.service)) throw new Error('Duplicate update service.');
      names.add(target.service);target.launcher = await plain(target.launcher, true, true);target.state_directory = await plain(target.state_directory);
      const key = target.launcher.toLowerCase();if (launchers.has(key)) throw new Error('Duplicate launcher.');launchers.add(key);
      if (target.health_url_file) await plain(target.health_url_file, true);
      const bytes = await readFile(target.launcher), text = bytes.toString('utf8');
      const matches = [...text.matchAll(/^& '((?:[^']|'')+)' '((?:[^']|'')+)'\r?$/gm)];
      if (matches.length !== 1 || !equalPath(matches[0][1].replaceAll("''", "'"), configuration.node_executable)) throw new Error('Launcher must have one explicit Node entry.');
      const entry = await plain(matches[0][2].replaceAll("''", "'"), true);
      if (path.basename(entry) !== 'server.js' || path.basename(path.dirname(entry)) !== 'dist' || (previous && !equalPath(previous, entry))) throw new Error('Launchers must select one Union runtime.');
      previous = entry;originals.push({ path: target.launcher, bytes, text, invocation: matches[0][0] });
    }
    lockPath = configuration.startup_config + '.update.lock';
    lock = await open(lockPath, 'wx', 0o600);await lock.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const updates = await plain(path.join(configuration.repository, '.artifacts', 'updates'));await mkdir(updates, { recursive: true });
    release = path.join(updates, randomBytes(12).toString('hex'));await mkdir(release);
    runDirectory = release;await control('Private', ['-DirectoryPath', release]);
    const startup = JSON.parse(await readFile(configuration.startup_config, 'utf8'));
    if (names.has('union-dashboard') || names.has('union-tray')) throw Error('Invalid runtime target.');
    dashboard = await dashboardTarget({startup, configuration, plain, powershell, starter});
    if (dashboard) originals.push(dashboard.original);
    const selectedServices = startup.services.filter(service => names.has(service.name));
    if (selectedServices.length !== names.size || new Set(selectedServices.map(service => service.name)).size !== names.size) throw new Error('Update targets must match unique startup services.');
    startupConfig = path.join(release, 'startup-targets.json');
    await writeFile(startupConfig, JSON.stringify({ ...startup, services: selectedServices }), { flag: 'wx', mode: 0o600 });
    const git = (...args) => command(configuration.git_executable, ['-C', configuration.repository, ...args]);
    progress('preflight');await idle();await control('Verify', ['-ExpectedEntry', previous]);
    // The candidate is built from a pinned, isolated checkout. Never touch the developer checkout.
    const info = JSON.parse(await readFile(path.join(path.dirname(previous), 'build-info.json'), 'utf8'));
    if (info.repository !== canonicalRepo || !commitPattern.test(info.commit) || info.dirty !== false || info.maintenance_protocol !== 1) throw new Error('Installed revision must be stamped, clean and support maintenance.');
    progress(localCommit ? 'local_commit' : 'release');
    const updateRef='refs/union-mcp/update-'+path.basename(release);
    if(!localCommit){
      published=await latestPublishedRelease();
      if(expectedReleaseCommit&&published.commit!==expectedReleaseCommit)throw Error('Release changed; check again before installing.');
      await git('check-ref-format','refs/tags/'+published.tag);
      await git('fetch','--no-tags',canonicalRepo,`refs/tags/${published.tag}:${updateRef}`);
    }
    const latest = (await git('rev-parse', localCommit ? `${localCommit}^{commit}` : `${updateRef}^{commit}`)).stdout.trim();
    if (localCommit && latest !== localCommit) throw new Error('Local commit resolution mismatch.');
    if (!commitPattern.test(latest)) throw new Error('Invalid remote revision.');
    if(published&&latest!==published.commit)throw Error('Fetched release tag identity changed.');
    if (latest === info.commit && (!dashboard || latest === dashboard.commit)) return report({ status: 'current', commit: latest, release_tag:published?.tag });
    await git('merge-base', '--is-ancestor', info.commit, latest);
    if (dashboard) await git('merge-base', '--is-ancestor', dashboard.commit, latest);
    progress('prepare');console.error('union-mcp update: preparing isolated candidate');
    const source = path.join(release, 'source');
    await git('clone','--local','--no-hardlinks','--no-checkout', configuration.repository, source);
    await command(configuration.git_executable, ['-C', source, 'checkout', '--detach', latest], source);
    const npm = await plain(path.join(path.dirname(configuration.node_executable), 'node_modules', 'npm', 'bin', 'npm-cli.js'), true);
    await command(configuration.node_executable, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], source);
    await command(configuration.node_executable, [npm, 'run', 'build'], source);
    const dashboardEntry = path.join(source, 'dist', 'dashboard.js');
    if (dashboard) {
      progress('dashboard_build');
      await command(configuration.node_executable, [npm, '--prefix', 'dashboard-ui', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], source);
      await command(configuration.node_executable, [npm, 'run', 'dashboard:build'], source);
      await plain(dashboardEntry,true);
      await plain(path.join(source, 'dist/dashboard-public/index.html'),true);
      const version = async dir => JSON.parse(await readFile(path.join(source,dir,'package.json'),'utf8')).version;
      if (await version('') !== await version('dashboard-ui')) throw Error('Mismatched dashboard and server versions.');
    }
    candidate = path.join(source, 'dist', 'server.js');await plain(candidate, true);
    const built = JSON.parse(await readFile(path.join(source, 'dist', 'build-info.json'), 'utf8'));
    if (built.commit !== latest || built.repository !== canonicalRepo || built.dirty !== false || built.maintenance_protocol !== 1) throw new Error('Candidate build revision mismatch.');
    await smoke(configuration.node_executable, candidate, path.join(release, 'smoke-state'));
    for (const original of originals) {
      const text = original.text.replace(original.invocation, `& ${quote(configuration.node_executable)} ${quote(original === dashboard?.original ? dashboardEntry : candidate)}`);
      original.next = Buffer.from(text.startsWith('\ufeff') ? text : '\ufeff' + text);
    }
    progress('drain');await drain();await idle();
    progress('switch');await control('Snapshot', ['-ExpectedEntry', previous]);
    for (const [index, original] of originals.entries()) {
      if (!(await readFile(original.path)).equals(original.bytes)) throw new Error('Launcher changed during preparation.');
      await writeFile(path.join(release, `launcher-${index}.before`), original.bytes, { flag: 'wx', mode: 0o600 });
    }
    await writeFile(path.join(release, 'transaction.json'), JSON.stringify({ previous, candidate, commit: latest, release_tag:published?.tag, launchers: originals.map(o => o.path) }, null, 2));
    changed = true;
    for (const original of originals) {
      if (!(await readFile(original.path)).equals(original.bytes)) throw new Error('Launcher changed before replacement.');
      await replace(original.path, original.next);
    }
    progress('startup');console.error('union-mcp update: switching managed services');
    await control('Stop');await start();progress('health');const services = await healthy(candidate);
    if (dashboard) {
      progress('dashboard_switch');
      await dashboard.shutdown();
      await dashboard.start(dashboardEntry);
    }
    return report({ status: 'updated', commit: latest, release_tag:published?.tag, previous_commit: info.commit, entry: candidate, services });
  } catch (error) {
    const reason = error.message==='Active work prevents updates.'?'active_work':
      error.message?.startsWith('Release changed')?'release_changed':
      error.message?.startsWith('Installed revision')?'invalid_build':
      error.message==='Invalid durable state.'?'invalid_state':
      error.code==='EEXIST'&&error.path===lockPath?'update_locked':undefined;
    if (!changed) return report({ status: 'failed', stage, reason, message: 'This invocation stopped before switching services.' });
    try {
      console.error('stage=rollback');
      await idle();
      for (const original of originals) {
        const current = await readFile(original.path);
        if (!current.equals(original.bytes) && !current.equals(original.next)) throw new Error('External launcher changes prevent automatic recovery.');
      }
      await dashboard?.stopCandidate();
      await control('Stop');
      for (const original of originals) {
        const live=await readFile(original.path);
        if (live.equals(original.bytes)) continue;
        if (!live.equals(original.next)) throw Error('Launcher changed during rollback.');
        await replace(original.path, original.bytes);
      }
      await start();const services = await healthy(previous);
      await dashboard?.recover();
      return report({ status: 'rolled_back', stage, entry: previous, services, message: 'The update failed; original launchers and runtime are running again.' });
    } catch {
      return report({ status: 'rollback_failed', stage, entry: previous, recovery_directory: release,
        message: 'Automatic recovery could not be confirmed. Preserve the transaction and launcher backups for manual recovery.' });
    }
  } finally {
    for (const lease of leases) lease.close();
    if (lock) { await lock.close();await unlink(lockPath); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const migrate = args.length===2 && args[1]==='--migrate' && !process.send;
  const valid = migrate || args.length === 1 || (args.length === 3 && ['--commit','--release-commit'].includes(args[1]));
  const result = valid ? await updateInstallation(args[0],args[1]==='--commit'?args[2]:undefined,args[1]==='--release-commit'?args[2]:undefined,migrate)
    : { status: 'failed', stage: 'configuration', message: 'Use update.mjs config.json [--migrate | --commit FULL_LOCAL_SHA | --release-commit EXPECTED_RELEASE_SHA].' };
  console.log(JSON.stringify(result));
  if (!['updated', 'current'].includes(result.status)) process.exitCode = 1;
}
