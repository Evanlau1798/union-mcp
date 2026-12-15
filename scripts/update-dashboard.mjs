import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installedBuild } from '../dist/updates.js';

const manager = fileURLToPath(new URL('./manage-service.ps1', import.meta.url));
const name = 'union-dashboard';
const same = (a,b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export async function verify(service, entry) {
  const base = 'http://127.0.0.1:' + service.ready_port;
  const get = async route => {
    const response = await fetch(base + route, { redirect:'error', signal:AbortSignal.timeout(5000) });
    if (!response.ok) throw Error('Dashboard readiness check failed.');
    return response;
  };
  const auth = await (await get('/api/auth/me')).json();
  const root = path.dirname(path.dirname(entry));
  if (!same(auth.project_root, root) || typeof auth.configured !== 'boolean') throw Error('Unexpected dashboard root.');
  const index = await readFile(path.join(root, 'dist/dashboard-public/index.html'), 'utf8');
  if ((await (await get('/')).text()) !== index) throw Error('Dashboard assets differ.');
}

export async function dashboardTarget({startup, configuration, plain, powershell, starter}) {
  const rows = startup.services.filter(s => s.name === name);
  if (!rows.length && !process.send) return; // Server-only CLI installation.
  const service = rows[0];
  if (rows.length !== 1 || !Number.isInteger(service.ready_port) || service.identity_arguments?.length !== 2 ||
      service.identity_arguments[0] !== '-File' || !service.arguments?.includes(service.identity_arguments[1]))
    throw Error('Invalid dashboard registration.');
  const launcher = await plain(service.identity_arguments[1], true, true);
  if (path.basename(launcher) !== 'start-dashboard.ps1') throw Error('Unexpected dashboard launcher.');
  const bytes = await readFile(launcher), text = bytes.toString('utf8');
  const lines = [...text.matchAll(/^& '((?:[^']|'')+)' '((?:[^']|'')+)'\r?$/gm)];
  if (lines.length !== 1 || !same(lines[0][1].replaceAll("''","'"), configuration.node_executable))
    throw Error('Cannot verify dashboard command.');
  const previous = await plain(lines[0][2].replaceAll("''","'"), true);
  if (path.basename(previous) !== 'dashboard.js' || path.basename(path.dirname(previous)) !== 'dist')
    throw Error('Invalid dashboard entry.');
  const stamp = installedBuild(new URL('build-info.json', pathToFileURL(previous)));
  if (!stamp.commit) throw Error('Installed dashboard must be a clean build.');
  const args = ['-ConfigPath', configuration.startup_config, '-ServiceName', name];
  const status = async () => {
    const {services} = await powershell(manager, ['-Mode','Status',...args]);
    if (services?.length !== 1 || services[0].ambiguous) throw Error('Ambiguous dashboard registration.');
    return services[0];
  };
  const initial = await status();
  if (!initial.running || !initial.pid) throw Error('Managed dashboard is not running.');
  await verify(service, previous);
  if (process.send && !same(previous, fileURLToPath(new URL('../dist/dashboard.js', import.meta.url))))
    throw Error('Updater launched by another dashboard.');
  const stop = () => powershell(manager, ['-Mode','Stop',...args,'-CallerPid',String(process.pid)]);
  let switching = false;
  return {
    original: {path:launcher,bytes,text,invocation:lines[0][0]},
    previous, commit:stamp.commit,
    async shutdown() {
      if ((await status()).pid !== initial.pid) throw Error('Dashboard process changed.');
      if (process.send) {
        // A child cannot stop its own process tree. Ask the authenticated
        // parent to close cleanly and wait for its wrapper to release the port.
        const disconnected = once(process,'disconnect',{signal:AbortSignal.timeout(15000)});
        process.send('shutdown-dashboard');
        await disconnected;
        switching = true;
        const deadline = Date.now() + 15000;
        while (true) {
          try { process.kill(initial.pid,0); } catch { break; }
          if (Date.now() >= deadline) throw Error('Dashboard wrapper did not exit.');
          await delay(150);
        }
      } else {
        switching = true;
        await stop();
      }
    },
    async start(entry) {
      const result = await powershell(starter, args, 90000);
      if (result.services?.[0]?.name !== name) throw Error('Cannot start dashboard.');
      await verify(service, entry);
    },
    async stopCandidate() { if (switching) await stop(); },
    async recover() { if (switching) await this.start(previous); },
  };
}
