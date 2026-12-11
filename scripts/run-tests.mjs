import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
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

function runNodeTest(files, concurrency) {
  if (files.length === 0) return 0;
  const args = ['--test', `--test-concurrency=${concurrency}`, ...files.map(file => path.join('test', file))];
  const env = { UNION_MCP_TELEMETRY: 'off', ...process.env };
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env });
  return result.status ?? 1;
}

const mode = process.argv[2] ?? 'fast';
const allFiles = discoverTestFiles();
const fastFiles = allFiles.filter(file => !OPS_SET.has(file));
const opsFiles = OPS_SUITES.filter(file => allFiles.includes(file));

if (mode === 'fast') {
  process.exit(runNodeTest(fastFiles, 4));
}
if (mode === 'ops') {
  process.exit(runNodeTest(opsFiles, 1));
}
if (mode === 'all') {
  const fastStatus = runNodeTest(fastFiles, 4);
  if (fastStatus !== 0) process.exit(fastStatus);
  process.exit(runNodeTest(opsFiles, 1));
}

console.error(`Unknown test mode "${mode}". Use "fast", "ops", or "all".`);
process.exit(2);
