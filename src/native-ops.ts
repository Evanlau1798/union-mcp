import { Buffer, isUtf8 } from 'node:buffer';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { UnionError } from './errors.js';
import { absolutePath, canonicalPath, directoryPath, hostEnvironment, isWithin, readUtf8 } from './native.js';

const windows = process.platform === 'win32';
const fsCode = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN';

export type ResolvedWriteTarget = {
  logical: string;
  canonical: string;
  exists: boolean;
  existingAncestor: string;
  logicalExistingAncestor: string;
  logicalParent: string;
  missingParents: boolean;
};

export function resolveWriteTarget(input: string, cwd: string, mkdirParents: boolean): ResolvedWriteTarget {
  const logical = absolutePath(input, cwd);
  const logicalParent = path.dirname(logical);
  if (existsSync(logical)) {
    const canonical = canonicalPath(logical);
    let stat;
    try { stat = statSync(canonical); }
    catch (error) { throw new UnionError('INVALID_PATH', 'The target path cannot be inspected.', { path: canonical, fs_code: fsCode(error) }); }
    if (!stat.isFile()) throw new UnionError('UNSUPPORTED_CAPABILITY', 'Only regular UTF-8 files can be written or edited.', { path: canonical });
    return {
      logical,
      canonical,
      exists: true,
      existingAncestor: directoryPath(logicalParent),
      logicalExistingAncestor: logicalParent,
      logicalParent,
      missingParents: false,
    };
  }

  // Walk upward to resolve the nearest existing ancestor canonically while preserving its logical path.
  const missingSegments: string[] = [path.basename(logical)];
  let cursor = logicalParent;
  let missingParents = false;
  while (!existsSync(cursor)) {
    missingParents = true;
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new UnionError('INVALID_PATH', 'No existing parent directory found for the target path.', { path: logical });
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  if (missingParents && !mkdirParents) {
    throw new UnionError('INVALID_PATH', 'Parent directory does not exist; pass mkdir_parents=true to create it.', { path: logicalParent });
  }
  const existingAncestor = directoryPath(cursor);
  const canonical = path.join(existingAncestor, ...missingSegments);
  return {
    logical,
    canonical,
    exists: false,
    existingAncestor,
    logicalExistingAncestor: cursor,
    logicalParent,
    missingParents,
  };
}

export function atomicWriteUtf8(target: string, body: Buffer, mkdirParents: boolean): void {
  const parent = path.dirname(target);
  if (mkdirParents && !existsSync(parent)) {
    mkdirSync(parent, { recursive: true });
  }
  const temp = path.join(parent, `.union-mcp-${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, body);
    renameSync(temp, target);
  } catch (error) {
    try { if (existsSync(temp)) unlinkSync(temp); } catch { /* Best-effort temp cleanup. */ }
    if (error instanceof UnionError) throw error;
    throw new UnionError('FILE_WRITE_ERROR', 'Failed to write file atomically.', { path: target, fs_code: fsCode(error) });
  }
}

export type SearchMatch = {
  path: string;
  line?: number;
  column?: number;
  preview?: string;
};

export type SearchResult = {
  root: string;
  mode: 'files' | 'content';
  matches: SearchMatch[];
  truncated: boolean;
  visited_files: number;
};

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, windows ? 'i' : '');
}

export function searchNativeFiles(options: {
  root: string;
  logicalRoot: string;
  mode: 'files' | 'content';
  pattern: string;
  isRegex: boolean;
  maxResults: number;
  maxFileBytes: number;
  isInScope: (canonical: string) => boolean;
  onDirectory?: (logicalDir: string, canonicalDir: string) => void;
}): SearchResult {
  const root = canonicalPath(options.root);
  if (root !== options.root || !options.isInScope(root))
    throw new UnionError('SCOPE_CHANGED', 'The search target changed before it could be inspected.');
  const target = statSync(root);
  if (!target.isDirectory() && !target.isFile())
    throw new UnionError('INVALID_PATH', 'Search requires a directory or a regular file.');
  let regex: RegExp | null = null;
  let globRegex: RegExp | null = null;
  if (options.isRegex) {
    try { regex = new RegExp(options.pattern); }
    catch { throw new UnionError('INVALID_ARGUMENT', 'Invalid regular expression pattern.'); }
  } else if (options.mode === 'files' && /[*?]/.test(options.pattern)) {
    globRegex = globToRegExp(options.pattern);
  }

  const matches: SearchMatch[] = [];
  let truncated = false;
  let visitedFiles = 0;
  function visit(real: string, name: string, size: number) {
    visitedFiles++;
    const relative = path.relative(root, real) || name;
    if (options.mode === 'files') {
      const matched = regex
        ? regex.test(relative) || regex.test(name)
        : globRegex
          ? globRegex.test(name) || globRegex.test(relative)
          : relative.toLocaleLowerCase().includes(options.pattern.toLocaleLowerCase());
      if (matched) matches.push({ path: real });
      return;
    }
    if (size > options.maxFileBytes) return;
    let body: Buffer;
    try {
      body = readUtf8(real, options.maxFileBytes, real);
    } catch {
      return;
    }
    if (!isUtf8(body)) return;
    const text = body.toString('utf8');
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      let col = -1;
      if (regex) {
        const hit = regex.exec(line);
        if (hit) col = hit.index;
      } else {
        col = line.indexOf(options.pattern);
      }
      if (col >= 0) {
        matches.push({
          path: real,
          line: index + 1,
          column: col + 1,
          preview: line.length > 240 ? `${line.slice(0, 240)}...` : line,
        });
        if (matches.length >= options.maxResults) {
          truncated = true;
          break;
        }
      }
    }
  }

  if (target.isFile()) {
    visit(root, path.basename(root), target.size);
    return { root, mode: options.mode, matches, truncated, visited_files: visitedFiles };
  }

  const maxVisited = 20000;
  const visitedDirs = new Set<string>([root]);
  const queue: Array<{ logical: string; canonical: string }> = [{ logical: options.logicalRoot, canonical: root }];

  while (queue.length > 0 && !truncated) {
    const dir = queue.shift()!;
    if (options.onDirectory) {
      options.onDirectory(dir.logical, dir.canonical);
    }
    let entries;
    try { entries = readdirSync(dir.canonical, { withFileTypes: true }); }
    catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (matches.length >= options.maxResults || visitedFiles >= maxVisited) {
        truncated = true;
        break;
      }
      const logicalEntry = path.join(dir.logical, entry.name);
      const entryPath = path.join(dir.canonical, entry.name);
      let real: string;
      let stat;
      try {
        lstatSync(entryPath);
        real = canonicalPath(entryPath);
        stat = statSync(real);
      } catch {
        continue;
      }
      // Must stay within both the requested search root AND the context scope.
      if (!isWithin(real, root) || !options.isInScope(real)) continue;
      if (stat.isDirectory()) {
        if (!visitedDirs.has(real)) {
          visitedDirs.add(real);
          queue.push({ logical: logicalEntry, canonical: real });
        }
        continue;
      }
      if (!stat.isFile()) continue;
      visit(real, entry.name, stat.size);
    }
  }

  return { root, mode: options.mode, matches, truncated, visited_files: visitedFiles };
}

export type ResolvedExecution = {
  executable: string;
  args: string[];
  kind: 'command' | 'program';
  shellId?: string;
};

export function resolveShellExecution(cwd: string, shellId: string, command: string): ResolvedExecution {
  const env = hostEnvironment(cwd);
  const shells = env.shells as Array<{ id: string; executable: string; kind: string }>;
  const shell = shells.find(item => item.id === shellId);
  if (!shell) {
    throw new UnionError('UNSUPPORTED_CAPABILITY', `Shell '${shellId}' is not available in this host environment.`, {
      shell_id: shellId,
      available_shells: shells.map(item => item.id),
    });
  }
  if (shell.kind === 'powershell') {
    const utf8Setup = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::InputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;\n';
    const encoded = Buffer.from(`${utf8Setup}${command}`, 'utf16le').toString('base64');
    return {
      executable: shell.executable,
      args: ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', encoded],
      kind: 'command',
      shellId: shell.id,
    };
  }
  return {
    executable: shell.executable,
    args: ['-c', command],
    kind: 'command',
    shellId: shell.id,
  };
}

export function resolveProgramExecution(executableInput: string, args: string[], cwd: string): ResolvedExecution {
  if (!executableInput || executableInput.includes('\0')) {
    throw new UnionError('INVALID_ARGUMENT', 'A nonempty executable path or name is required.');
  }
  const lower = executableInput.toLocaleLowerCase();
  if (windows && (lower.endsWith('.cmd') || lower.endsWith('.bat') || lower.endsWith('.ps1'))) {
    throw new UnionError(
      'INVALID_ARGUMENT',
      'Script files (.cmd, .bat, .ps1) must be executed via their explicit local interpreter executable and argv.',
      { executable: executableInput },
    );
  }

  const hasSeparator = executableInput.includes('\\') || executableInput.includes('/') || (windows && /^[A-Za-z]:/.test(executableInput));
  if (hasSeparator) {
    let resolved: string;
    let stat;
    try {
      resolved = canonicalPath(executableInput, cwd);
      stat = statSync(resolved);
    } catch (error) {
      if (error instanceof UnionError && error.code === 'INVALID_PATH' && error.details.fs_code === 'ENOENT') {
        throw new UnionError('EXECUTABLE_NOT_FOUND', `Executable '${executableInput}' does not exist.`, {
          executable: executableInput,
          fs_code: 'ENOENT',
        });
      }
      if (error instanceof UnionError) throw error;
      throw new UnionError('EXECUTABLE_NOT_FOUND', 'The specified executable cannot be inspected.', {
        executable: executableInput,
        fs_code: fsCode(error),
      });
    }
    if (!stat.isFile()) throw new UnionError('EXECUTABLE_NOT_FOUND', 'The specified executable is not a regular file.', { executable: resolved });
    return { executable: resolved, args, kind: 'program' };
  }

  if (lower === 'node' || lower === 'node.exe') {
    return { executable: canonicalPath(process.execPath), args, kind: 'program' };
  }

  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const extensions = windows
    ? (path.extname(executableInput) ? [''] : ['.exe', '.com'])
    : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${executableInput}${ext}`);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          const resolved = canonicalPath(candidate);
          if (windows && /[\\/](?:OpenAI\.Codex[^\\/]*|Codex)[\\/]/i.test(resolved)) continue;
          return { executable: resolved, args, kind: 'program' };
        }
      } catch {
        continue;
      }
    }
  }
  throw new UnionError('EXECUTABLE_NOT_FOUND', `Executable '${executableInput}' was not found on native PATH; no automatic install or fallback was attempted.`, {
    executable: executableInput,
  });
}

export async function terminateProcessTree(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (windows) {
    return await new Promise<boolean>((resolve) => {
      const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
      const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe');
      const child = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0 || code === 128));
    });
  }
  try {
    process.kill(-pid, 'SIGTERM');
    return true;
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
      return true;
    } catch {
      return false;
    }
  }
}
