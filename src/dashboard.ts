import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WindowsServiceController } from './dashboard-services.js';
import type { DashboardLauncher } from './dashboard-restart.js';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import * as z from 'zod/v4';
import { writeAuthFile } from './dashboard-auth.js';
import { serveDashboard } from './dashboard-server.js';
import { absolutePath } from './native.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultArtifacts = path.join(repoRoot, '.artifacts');
const defaultDashboardDir = path.join(defaultArtifacts, 'dashboard');
const defaultConfigPath = path.join(defaultDashboardDir, 'config.json');

const dashboardConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(28330),
  db_path: z.string().min(1).optional(),
  auth_path: z.string().min(1).optional(),
  autostart_path: z.string().min(1).optional(),
  managed_services_path: z.string().min(1).optional(),
  artifacts_root: z.string().min(1).optional(),
}).strict();

function loadConfig() {
  const configFile = process.env.UNION_MCP_DASHBOARD_CONFIG
    ? absolutePath(process.env.UNION_MCP_DASHBOARD_CONFIG)
    : defaultConfigPath;
  const raw = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
  const parsed = dashboardConfigSchema.parse(raw);
  const artifactsRoot = parsed.artifacts_root ? absolutePath(parsed.artifacts_root) : defaultArtifacts;
  const dashDir = path.join(artifactsRoot, 'dashboard');
  return {
    port: process.env.UNION_MCP_DASHBOARD_PORT ? Number(process.env.UNION_MCP_DASHBOARD_PORT) : parsed.port,
    artifactsRoot,
    dbPath: process.env.UNION_MCP_DASHBOARD_DB
      ? absolutePath(process.env.UNION_MCP_DASHBOARD_DB)
      : parsed.db_path ? absolutePath(parsed.db_path) : path.join(dashDir, 'telemetry.sqlite'),
    authPath: parsed.auth_path ? absolutePath(parsed.auth_path) : path.join(dashDir, 'auth.json'),
    autostartPath: parsed.autostart_path ? absolutePath(parsed.autostart_path) : path.join(artifactsRoot, 'union-autostart.json'),
    managedServicesPath: parsed.managed_services_path ? absolutePath(parsed.managed_services_path) : path.join(dashDir, 'managed-services.json'),
    staticDir: path.join(repoRoot, 'dist', 'dashboard-public'),
  };
}

function promptLine(question: string): Promise<string> {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, answer => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return new Promise(resolve => {
      let buf = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', chunk => { buf += String(chunk); });
      process.stdin.on('end', () => resolve(buf.replace(/\r?\n$/, '')));
    });
  }
  return new Promise(resolve => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.removeListener('data', onData);
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(Boolean(wasRaw));
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function runInitAuth(args: string[]): Promise<void> {
  const cfg = loadConfig();
  const target = args.indexOf('--auth-path');
  if (target>=0) cfg.authPath=absolutePath(args[target+1] ?? '');
  let username = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--username' && args[i + 1]) {
      username = args[i + 1]!;
      i++;
    }
  }
  if (!username) {
    username = await promptLine('Dashboard username (2-64 chars, letters/digits/._-): ');
  }
  const password = await promptHidden('Dashboard password (min 8 chars): ');
  if (process.stdin.isTTY) {
    const confirm = await promptHidden('Confirm password: ');
    if (password !== confirm) {
      console.error('Passwords do not match.');
      process.exitCode = 1;
      return;
    }
  }
  const record = writeAuthFile(cfg.authPath, username, password, Date.now(), args.includes('--create-only'));
  console.log(JSON.stringify({ configured: true, username: record.username, auth_path: cfg.authPath }));
}

// Load the replacement process before releasing the current listener. A managed
// launch must go through the same PowerShell wrapper used by the tray.
async function prepareRestart(launcher?: DashboardLauncher) {
  const child = fork(fileURLToPath(import.meta.url), ['resume-dashboard'], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
  });
  try {
    const [message] = await once(child, 'message', {signal: AbortSignal.timeout(15000)});
    if (message !== 'ready') throw Error('Unexpected dashboard startup response');
    await new Promise<void>((resolve, reject) => child.send({ launcher }, err => err ? reject(err) : resolve()));
    child.unref();
  } catch (err) {
    child.kill();
    throw err;
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'init-auth') {
    await runInitAuth(rest);
    return;
  }
  const cfg = loadConfig();
  if (command === 'resume-dashboard' && process.send) {
    const message = once(process, 'message');
    const closed = once(process, 'disconnect');
    process.send('ready');
    const [{ launcher }] = await message as [{ launcher?: DashboardLauncher }];
    await closed;
    if (launcher) {
      // Wait for the old wrapper to finish, so duplicate detection cannot
      // mistake it for a newly started dashboard.
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        try { process.kill(launcher.pid, 0); } catch { break; }
        await delay(150);
      }
      try {
        await new WindowsServiceController().startService(launcher.file, 'union-dashboard');
        return;
      } catch {
        // If the launcher fails, the already-loaded process can still serve
        // the original configuration. The loopback bind excludes duplicates.
      }
    }
  }
  let closing: Promise<void> | undefined;
  let handleRef: Awaited<ReturnType<typeof serveDashboard>> | undefined;
  const shutdown = () => {
    if (!handleRef) { process.exit(0); return; }
    closing ??= handleRef.close().finally(() => process.exit(0));
  };
  const recovery=process.env.UNION_DASHBOARD_RECOVERY==='1';
  delete process.env.UNION_DASHBOARD_RECOVERY;
  const handle = await serveDashboard({
    port: cfg.port,
    repoRoot,
    artifactsRoot: cfg.artifactsRoot,
    dbPath: cfg.dbPath,
    authPath: cfg.authPath,
    autostartPath: cfg.autostartPath,
    managedServicesPath: cfg.managedServicesPath,
    staticDir: cfg.staticDir,
    autoStartChannels: !recovery,
    localRecovery: recovery,
    onSystemRestart: prepareRestart,
    onSystemShutdown: shutdown,
  });
  handleRef = handle;
  console.log(`union-mcp dashboard listening on ${handle.url}`);
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch(error => {
  console.error('union-mcp dashboard failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
