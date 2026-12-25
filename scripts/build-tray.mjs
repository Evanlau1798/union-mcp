import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'dist');
const force = process.argv.includes('--force');

if (process.platform !== 'win32') {
  console.log('union-tray: non-Windows platform; skipping native WinExe build.');
  process.exit(0);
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

const sha256File = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function atomicInstall(staged, output, onInstalled, lockedMessage) {
  try {
    renameSync(staged, output);
    onInstalled();
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      console.error(lockedMessage);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}

function buildTray() {
  const sources = ['UnionTray.cs', 'TrayActions.cs', 'TrayHost.cs'].map(name => path.join(root, 'src', 'tray', name));
  const mark = path.join(root, 'dashboard-ui', 'public', 'union.svg');
  const renderer = path.join(root, 'scripts', 'build-tray-icon.ps1');
  const output = path.join(outDir, 'union-tray.exe');
  const hashFile = path.join(outDir, 'union-tray.sha256');

  const hash = createHash('sha256');
  for (const input of [...sources, mark, renderer, fileURLToPath(import.meta.url)]) hash.update(readFileSync(input));
  const sourceHash = hash.digest('hex');
  if (!force && existsSync(output) && existsSync(hashFile) && readFileSync(hashFile, 'utf8').trim() === sourceHash) {
    return;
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
    atomicInstall(
      staged,
      output,
      () => writeFileSync(hashFile, `${sourceHash}\n`, 'utf8'),
      'union-tray: dist/union-tray.exe is currently running and locked; stop it from the Dashboard Web UI before rebuilding.',
    );
  } finally {
    for (const temp of [icon, staged]) {
      try { unlinkSync(temp); } catch { /* Best-effort cleanup. */ }
    }
  }
}

function buildNativeDll({ source, name, refs }) {
  const sourcePath = path.join(root, 'scripts', source);
  const output = path.join(outDir, `${name}.dll`);
  const hashFile = path.join(outDir, `${name}.sha256`);
  const sourceHash = sha256File(sourcePath);

  if (!force && existsSync(output) && existsSync(hashFile)) {
    const expected = `${sourceHash} ${sha256File(output)}`;
    if (readFileSync(hashFile, 'utf8').trim() === expected) {
      return;
    }
  }

  mkdirSync(outDir, { recursive: true });
  const stageDir = path.join(outDir, `.stage-${name}-${process.pid}`);
  mkdirSync(stageDir, { recursive: true });
  const staged = path.join(stageDir, `${name}.dll`);
  try {
    execFileSync(
      csc,
      [
        '/nologo',
        '/target:library',
        '/optimize+',
        '/utf8output',
        '/codepage:65001',
        ...refs.map(ref => `/r:${ref}`),
        `/out:${staged}`,
        sourcePath,
      ],
      { cwd: root, stdio: 'inherit', windowsHide: true },
    );
    const dllHash = sha256File(staged);
    atomicInstall(
      staged,
      output,
      () => writeFileSync(hashFile, `${sourceHash} ${dllHash}\n`, 'utf8'),
      `union-native: dist/${name}.dll is currently locked by a running Windows service script.`,
    );
  } finally {
    try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* Best-effort cleanup. */ }
  }
}

buildTray();
buildNativeDll({ source: 'ServiceIdentity.cs', name: 'UnionServiceIdentity', refs: ['System.dll'] });
buildNativeDll({ source: 'ServiceNative.cs', name: 'UnionServiceNative', refs: ['System.dll', 'System.Core.dll'] });
