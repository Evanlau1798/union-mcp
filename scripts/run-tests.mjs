import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDir = path.join(root, 'test');

// Heavy Windows OS service/mutex/updater suites that share Global\UnionMcp.Autostart.<SID>
// plus real PowerShell, DPAPI/UIA fixtures must run serialized instead of competing for cold native startup.
const OPS_SUITES = [
  'autostart.test.mjs',
  'daemon-startup.test.mjs',
  'dashboard-dpapi.test.mjs',
  'dashboard-api.test.mjs',
  'desktop-range.test.mjs',
  'run-gui.test.mjs',
  'gate2.test.mjs',
  'gate4-daemon.test.mjs',
  'tray.test.mjs',
  'updater.test.mjs',
];
const OPS_SET = new Set(OPS_SUITES);

function discoverTestFiles() {
  return readdirSync(testDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => entry.name)
    .sort();
}

function fastConcurrency() {
  const override = process.env.UNION_TEST_CONCURRENCY;
  if (override !== undefined && override !== '') {
    if (/^\d+$/.test(override)) {
      const parsed = Number.parseInt(override, 10);
      if (parsed >= 1 && parsed <= 16) return parsed;
    }
  }
  const cores = typeof availableParallelism === 'function' ? availableParallelism() : 4;
  return Math.min(8, Math.max(4, Math.floor(cores / 2)));
}

function parseShard(argv) {
  const flags = argv.filter(arg => arg.startsWith('--shard='));
  if (flags.length === 0) return null;
  if (flags.length > 1) return { invalid: flags.join(' ') };
  const flag = flags[0];
  const match = /^--shard=(\d+)\/(\d+)$/.exec(flag);
  if (!match) return { invalid: flag };
  const index = Number.parseInt(match[1], 10);
  const total = Number.parseInt(match[2], 10);
  if (index < 1 || total < 1 || index > total) return { invalid: flag };
  return { index, total };
}

function sliceShard(files, shard) {
  if (!shard) return files;
  return files.filter((_, idx) => idx % shard.total === shard.index - 1);
}

function runNodeTest(files, concurrency) {
  if (files.length === 0) return 0;
  const args = ['--test', `--test-concurrency=${concurrency}`, ...files.map(file => path.join('test', file))];
  const env = { UNION_MCP_TELEMETRY: 'off', ...process.env };
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env });
  return result.status ?? 1;
}

const mode = process.argv[2] ?? 'fast';
const extraArgs = process.argv.slice(3);
const shard = parseShard(extraArgs);
if (shard && 'invalid' in shard) {
  console.error(`Invalid shard "${shard.invalid}". Use --shard=<i>/<n> with 1 <= i <= n.`);
  process.exit(2);
}
if (extraArgs.some(arg => !arg.startsWith('--shard='))) {
  console.error(`Unknown argument in "${extraArgs.join(' ')}".`);
  process.exit(2);
}
if (shard && mode !== 'fast') {
  console.error('--shard is only supported with the "fast" test mode.');
  process.exit(2);
}

const allFiles = discoverTestFiles();
const fastFiles = allFiles.filter(file => !OPS_SET.has(file));
const opsFiles = OPS_SUITES.filter(file => allFiles.includes(file));
const opsCoreFiles = opsFiles.filter(file => file !== 'updater.test.mjs');
const opsUpdaterFiles = opsFiles.filter(file => file === 'updater.test.mjs');

if (mode === 'fast') {
  process.exit(runNodeTest(sliceShard(fastFiles, shard), fastConcurrency()));
}
if (mode === 'ops') {
  process.exit(runNodeTest(opsFiles, 1));
}
if (mode === 'ops-core') {
  process.exit(runNodeTest(opsCoreFiles, 1));
}
if (mode === 'ops-updater') {
  process.exit(runNodeTest(opsUpdaterFiles, 1));
}
if (mode === 'all') {
  const fastStatus = runNodeTest(fastFiles, fastConcurrency());
  if (fastStatus !== 0) process.exit(fastStatus);
  process.exit(runNodeTest(opsFiles, 1));
}

console.error(`Unknown test mode "${mode}". Use "fast", "ops", "ops-core", "ops-updater", or "all".`);
process.exit(2);
