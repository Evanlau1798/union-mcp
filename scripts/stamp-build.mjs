import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

const root = fileURLToPath(new URL('../', import.meta.url));
let commit = null;
let dirty = null;
try {
  const checkout = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (realpathSync(checkout).toLocaleLowerCase() !== realpathSync(root).toLocaleLowerCase()) throw new Error('Not this checkout.');
  const value = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (/^[a-f0-9]{40}$/.test(value)) commit = value;
  dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim() !== '';
} catch { commit = null; dirty = null; }
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await writeFile(new URL('../dist/build-info.json', import.meta.url), JSON.stringify({
  repository: 'https://github.com/Evanlau1798/union-mcp', commit, dirty, maintenance_protocol: 1,
}) + '\n');
