import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = ['UnionTray.cs', 'TrayActions.cs', 'TrayHost.cs'].map(name => path.join(root, 'src', 'tray', name));
const mark = path.join(root, 'dashboard-ui', 'public', 'union.svg');
const renderer = path.join(root, 'scripts', 'build-tray-icon.ps1');
const outDir = path.join(root, 'dist');
const output = path.join(outDir, 'union-tray.exe');
const hashFile = path.join(outDir, 'union-tray.sha256');
const force = process.argv.includes('--force');

if (process.platform !== 'win32') {
  console.log('union-tray: non-Windows platform; skipping native WinExe build.');
  process.exit(0);
}

const hash = createHash('sha256');
for (const input of [...sources, mark, renderer, fileURLToPath(import.meta.url)]) hash.update(readFileSync(input));
const sourceHash = hash.digest('hex');
if (!force && existsSync(output) && existsSync(hashFile)) {
  if (readFileSync(hashFile, 'utf8').trim() === sourceHash) {
    process.exit(0);
  }
}

const candidates = [
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
];
const csc = candidates.find(candidate => existsSync(candidate));
if (!csc) {
  console.error('union-tray: Windows .NET Framework csc.exe not found.');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const staged = path.join(outDir, `union-tray.${process.pid}.tmp.exe`);
const icon = path.join(outDir, `union-tray.${process.pid}.tmp.ico`);
try {
  execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-File', renderer, '-Source', mark, '-Output', icon,
  ], { cwd: root, stdio: 'inherit', windowsHide: true });
  execFileSync(
    csc,
    [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      '/utf8output',
      '/codepage:65001',
      '/r:System.dll',
      '/r:System.Core.dll',
      '/r:System.Drawing.dll',
      '/r:System.Windows.Forms.dll',
      '/r:System.Web.Extensions.dll',
      `/out:${staged}`,
      `/win32icon:${icon}`,
      `/resource:${icon},Union.ico`,
      ...sources,
    ],
    { cwd: root, stdio: 'inherit', windowsHide: true },
  );
  try {
    renameSync(staged, output);
    writeFileSync(hashFile, `${sourceHash}\n`, 'utf8');
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    const locked = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
    if (locked) {
      console.error('union-tray: dist/union-tray.exe is currently running and locked; stop it from the Dashboard Web UI before rebuilding.');
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
} finally {
  for (const temp of [icon, staged]) {
    try { unlinkSync(temp); } catch { /* Best-effort cleanup. */ }
  }
}
