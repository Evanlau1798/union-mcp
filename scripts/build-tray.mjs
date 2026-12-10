import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src', 'tray', 'UnionTray.cs');
const outDir = path.join(root, 'dist');
const output = path.join(outDir, 'union-tray.exe');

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

mkdirSync(outDir, { recursive: true });
execFileSync(
  csc,
  [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/utf8output',
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Web.Extensions.dll',
    `/out:${output}`,
    source,
  ],
  { cwd: root, stdio: 'inherit', windowsHide: true },
);
