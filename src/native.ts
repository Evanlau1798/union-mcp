import { Buffer, isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UnionError } from './errors.js';

const windows = process.platform === 'win32';
const fsCode = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';

export function absolutePath(input: string, cwd?: string): string {
  if (!input || input.includes('\0')) throw new UnionError('INVALID_PATH', 'A nonempty native path is required.');
  if (windows) {
    const drive = /^[A-Za-z]:[\\/]/.test(input);
    const unc = /^[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(input);
    if (/^[\\/]{2}[?.][\\/]/.test(input)) throw new UnionError('UNSUPPORTED_CAPABILITY', 'Device namespace paths are not supported.');
    if ((!drive && /^[A-Za-z]:/.test(input)) || (!unc && /^[\\/]/.test(input)) || input.slice(drive ? 2 : 0).includes(':')) {
      throw new UnionError('INVALID_PATH', 'Use a fully qualified drive/UNC path or a path relative to the declared cwd.');
    }
  } else if (/^[A-Za-z]:|^\\|^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(input)) {
    throw new UnionError('INVALID_PATH', 'The path does not use this host\'s native path convention.');
  }
  if (path.isAbsolute(input)) return path.normalize(input);
  if (!cwd) throw new UnionError('INVALID_PATH', 'Relative paths require an explicit cwd.');
  const base = absolutePath(cwd);
  try {
    if (!statSync(base).isDirectory()) throw new UnionError('INVALID_PATH', 'The declared cwd is not a directory.');
  } catch (error) {
    if (error instanceof UnionError) throw error;
    throw new UnionError('INVALID_PATH', 'The declared cwd is unavailable.', { path: base, fs_code: fsCode(error) });
  }
  return path.resolve(base, input);
}

export function canonicalPath(input: string, cwd?: string): string {
  const absolute = absolutePath(input, cwd);
  try { return realpathSync.native(absolute); }
  catch (error) { throw new UnionError('INVALID_PATH', 'The native path cannot be resolved.', { path: absolute, fs_code: fsCode(error) }); }
}

export function directoryPath(input: string): string {
  const resolved = canonicalPath(input);
  try {
    if (!statSync(resolved).isDirectory()) throw new UnionError('INVALID_PATH', 'The cwd must be an existing directory.');
  } catch (error) {
    if (error instanceof UnionError) throw error;
    throw new UnionError('INVALID_PATH', 'The cwd cannot be inspected.', { path: resolved, fs_code: fsCode(error) });
  }
  return resolved;
}

export function isWithin(target: string, root: string): boolean {
  const driveCase = (value: string): string => windows ? value.replace(/^[a-z]:/, match => match.toUpperCase()) : value;
  const base = driveCase(path.normalize(root)), file = driveCase(path.normalize(target));
  const relative = path.relative(base, file);
  // Win32 relative() folds case; canonical names must still match on case-sensitive directories.
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && (!windows || path.resolve(base, relative) === file);
}

export function projectRulePaths(cwd: string, targets: string[]): string[] {
  const logicalCwd = absolutePath(cwd);
  directoryPath(logicalCwd);
  if (targets.length > 256) throw new UnionError('LIMIT_EXCEEDED', 'Too many declared rule targets.');
  const directories = new Set<string>();
  for (const input of [logicalCwd, ...targets]) {
    const logical = absolutePath(input, logicalCwd), real = canonicalPath(logical);
    let directory: boolean;
    try { directory = statSync(real).isDirectory(); }
    catch (error) { throw new UnionError('RULES_UNAVAILABLE', 'A rule target changed during discovery.', { path: real, fs_code: fsCode(error) }); }
    for (const target of [logical, real]) {
      let current = directory ? target : path.dirname(target);
      for (;;) {
        directories.add(current);
        if (directories.size > 512) throw new UnionError('LIMIT_EXCEEDED', 'The project rule ancestor limit was exceeded.');
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
  }
  const depth = (value: string): number => value.slice(path.parse(value).root.length).split(path.sep).filter(Boolean).length;
  const rules = new Set<string>();
  for (const directory of [...directories].sort((a, b) => depth(a) - depth(b))) {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      const candidate = path.join(directory, name);
      try { lstatSync(candidate); }
      catch (error) {
        if (fsCode(error) === 'ENOENT') continue;
        throw new UnionError('RULES_UNAVAILABLE', 'A project rule cannot be inspected.', { path: candidate, fs_code: fsCode(error) });
      }
      try {
        const resolved = canonicalPath(candidate);
        if (!statSync(resolved).isFile()) throw new UnionError('RULES_UNAVAILABLE', 'A project rule must be a regular file.', { path: candidate });
        rules.add(resolved);
      } catch (error) {
        if (error instanceof UnionError && error.code === 'RULES_UNAVAILABLE') throw error;
        throw new UnionError('RULES_UNAVAILABLE', 'An existing project rule is unreadable or changed.', { path: candidate, fs_code: fsCode(error) });
      }
      break;
    }
  }
  return [...rules];
}

export function hostEnvironment(cwd: string): Record<string, unknown> {
  const candidates = windows ? [
    { id: 'powershell-7', kind: 'powershell', path: path.join(process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe') },
    { id: 'windows-powershell', kind: 'powershell', path: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') }
  ] : [{ id: 'native-sh', kind: 'sh', path: '/bin/sh' }];
  const shells: Array<Record<string, unknown>> = [], identities: unknown[] = [];
  for (const candidate of candidates) {
    try {
      const executable = canonicalPath(candidate.path), stat = statSync(executable, { bigint: true });
      if (!stat.isFile() || /[\\/](?:OpenAI\.Codex[^\\/]*|Codex)[\\/]/i.test(executable)) continue;
      shells.push({ id: candidate.id, executable, kind: candidate.kind, profile_mode: 'no-profile', version: { kind: 'unverified' } });
      identities.push([executable, String(stat.dev), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
    } catch { /* Missing or inaccessible optional shells remain unavailable; never consult private runtime PATH. */ }
  }
  const descriptor = {
    os: process.platform, arch: process.arch, path_style: windows ? 'windows' : 'posix',
    cwd: directoryPath(cwd), temp_directory: directoryPath(tmpdir()),
    default_shell_id: shells[0]?.id ?? null, shells,
    executables: [{ id: 'node', path: canonicalPath(process.execPath), version: { kind: 'verified', value: process.version, evidence_id: 'host_runtime_metadata' } }]
  };
  return { ...descriptor, environment_revision: createHash('sha256').update(JSON.stringify([descriptor, identities])).digest('hex') };
}

export function readUtf8(file: string, maxBytes: number, approvedCanonicalPath?: string): Buffer {
  return readFileSnapshot(file, maxBytes, approvedCanonicalPath, true);
}

export function readBinarySnapshot(file: string, maxBytes: number, approvedCanonicalPath: string): Buffer {
  return readFileSnapshot(file, maxBytes, approvedCanonicalPath, false);
}

function readFileSnapshot(file: string, maxBytes: number, approvedCanonicalPath: string | undefined, expectUtf8: boolean): Buffer {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new UnionError('INVALID_ARGUMENT', 'maxBytes must be a nonnegative safe integer.');
  const resolved = canonicalPath(file);
  if (approvedCanonicalPath !== undefined && resolved !== approvedCanonicalPath) {
    throw new UnionError('FILE_CHANGED', 'The file no longer resolves to the approved canonical target.');
  }
  let fd: number | undefined;
  try {
    const before = statSync(resolved, { bigint: true });
    if (!before.isFile()) throw new UnionError('UNSUPPORTED_CAPABILITY', 'Only regular UTF-8 files can be read.', { path: resolved });
    if (before.size > BigInt(maxBytes)) throw new UnionError('FILE_TOO_LARGE', 'The complete file exceeds the byte limit.', { path: resolved, max_bytes: maxBytes });
    fd = openSync(resolved, constants.O_RDONLY | (windows ? 0 : constants.O_NONBLOCK));
    const opened = fstatSync(fd, { bigint: true });
    const same = (a: typeof before, b: typeof before): boolean => a.isFile() && b.isFile()
      && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
    if (!same(before, opened)) throw new UnionError('FILE_CHANGED', 'The file changed before its snapshot could be read.');
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (count === 0) break;
      length += count;
    }
    let current: typeof before, currentPath: string;
    try { current = statSync(resolved, { bigint: true }); currentPath = canonicalPath(file); }
    catch { throw new UnionError('FILE_CHANGED', 'The file path changed during snapshot reading.'); }
    if (length !== Number(before.size) || !same(opened, fstatSync(fd, { bigint: true })) || !same(opened, current) || currentPath !== resolved) {
      throw new UnionError('FILE_CHANGED', 'The file changed during snapshot reading.');
    }
    const bytes = buffer.subarray(0, length);
    if (expectUtf8 && !isUtf8(bytes)) throw new UnionError('INVALID_UTF8', 'The file contains invalid UTF-8 bytes.', { path: resolved });
    return bytes;
  } catch (error) {
    if (error instanceof UnionError) throw error;
    throw new UnionError('FILE_READ_ERROR', 'The file snapshot could not be read.', { path: resolved, fs_code: fsCode(error) });
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); }
      catch (error) { throw new UnionError('FILE_READ_ERROR', 'The snapshot handle could not be closed.', { path: resolved, fs_code: fsCode(error) }); }
    }
  }
}
