import path from 'node:path';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { canonicalPath, readUtf8 } from './native.js';

export type ServerTransportKind = 'stdio' | 'http' | 'unknown';
export type ProtocolEra = 'legacy' | '2026-07-28' | 'unknown';

export type ImportedServerPreview = {
  server_id: string;
  source: string;
  transport: ServerTransportKind;
  command: string | null;
  args: string[];
  url: string | null;
  cwd: string | null;
  env_names: string[];
  credential_refs: string[];
  enabled: boolean;
  protocol_era: ProtocolEra;
  pending_issues: string[];
  connectable: boolean;
};

export type ImportedServerConfig = ImportedServerPreview & {
  local_args: string[];
  local_env: Record<string, string>;
  local_headers: Record<string, string>;
  local_url: string | null;
  project_identity_uri: string | null;
};

const MAX_CONFIG_BYTES = 1024 * 1024;

function isDynamicCommand(value: string): boolean {
  return value.trim().startsWith('!');
}

function hasInteractivePlaceholder(value: string): boolean {
  return /\$\{[^}]+\}|<insert[^>]*>|\{\{[^}]+\}\}/i.test(value);
}

const credentialFlag = /^(?:-H|--?(?:[\w-]*[-_])?(?:token|key|secret|password|auth|authorization|credential|header|api[-_]?key|bearer))(?:=|$)/i;

function previewUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin + url.pathname : '<redacted>';
  } catch { return '<redacted>'; }
}

function previewArgs(args: string[]): string[] {
  return args.map((arg, i) => {
    if (i && credentialFlag.test(args[i - 1]) && !args[i - 1].includes('=')) return '<redacted>';
    if (credentialFlag.test(arg) && arg.includes('=')) return `${arg.split('=', 1)[0]}=<redacted>`;
    if (/^https?:\/\//i.test(arg)) return previewUrl(arg);
    return arg;
  });
}

function invalid(source: string, message: string): never {
  throw new UnionError('INVALID_CONFIG', message, { path: source });
}

function buildEntry(
  serverId: string,
  source: string,
  raw: Record<string, unknown>,
): ImportedServerConfig {
  const pending: string[] = [];
  for (const key of ['command', 'url', 'cwd', 'type', 'protocol_era', 'protocol_version', 'project_identity_uri']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') invalid(source, `Expected a string for '${key}'.`);
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') invalid(source, "Expected a boolean for 'enabled'.");
  if (raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.some(value => typeof value !== 'string'))) {
    invalid(source, "Expected an array of strings for 'args'.");
  }
  for (const key of ['env', 'headers', 'http_headers']) {
    const value = raw[key];
    if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.values(value).some(item => typeof item !== 'string'))) invalid(source, `Expected a string table for '${key}'.`);
  }
  const enabled = raw.enabled !== false;
  const rawCommand = typeof raw.command === 'string' ? raw.command : null;
  const rawArgs = (raw.args ?? []) as string[];
  const rawUrl = typeof raw.url === 'string' ? raw.url : null;
  const rawCwd = typeof raw.cwd === 'string' ? raw.cwd : null;

  let transport: ServerTransportKind = 'unknown';
  if (raw.type === 'stdio' || (!raw.type && rawCommand)) transport = 'stdio';
  else if (raw.type === 'http' || raw.type === 'streamable-http' || (!raw.type && rawUrl)) transport = 'http';
  else pending.push(`unsupported_transport:${String(raw.type ?? 'unspecified')}`);

  if (rawCommand && isDynamicCommand(rawCommand)) {
    pending.push('dynamic_command_not_evaluated');
  }
  if (rawCommand && hasInteractivePlaceholder(rawCommand)) {
    pending.push('interactive_placeholder_in_command');
  }
  for (const arg of rawArgs) {
    if (isDynamicCommand(arg)) pending.push('dynamic_command_in_args');
    if (hasInteractivePlaceholder(arg)) pending.push('interactive_placeholder_in_args');
  }
  if (rawUrl && hasInteractivePlaceholder(rawUrl)) {
    pending.push('interactive_placeholder_in_url');
  }

  if (transport === 'stdio' && !rawCommand) pending.push('command_required');
  if (transport === 'http' && !rawUrl) pending.push('url_required');
  if (rawCwd && hasInteractivePlaceholder(rawCwd)) pending.push('interactive_placeholder_in_cwd');

  const localEnv: Record<string, string> = Object.create(null);
  const envNames: string[] = [];
  const credentialRefs: string[] = [];
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
      envNames.push(k);
      if (typeof v === 'string') {
        if (isDynamicCommand(v)) {
          pending.push(`dynamic_command_in_env:${k}`);
        } else if (hasInteractivePlaceholder(v)) {
          credentialRefs.push(`env:${k}`);
          pending.push(`unresolved_secret_ref:${k}`);
        } else {
          localEnv[k] = v;
          if (/token|secret|key|pass|auth/i.test(k)) credentialRefs.push(`env:${k}`);
        }
      }
    }
  }
  const localHeaders = { ...raw.headers as Record<string, string>, ...raw.http_headers as Record<string, string> };
  for (const [key, value] of Object.entries(localHeaders)) {
    credentialRefs.push(`header:${key}`);
    if (isDynamicCommand(value) || hasInteractivePlaceholder(value)) pending.push(`unresolved_header_ref:${key}`);
  }

  const protocolEra: ProtocolEra =
    raw.protocol_era === '2026-07-28' || raw.protocol_version === '2026-07-28'
      ? '2026-07-28'
      : raw.protocol_era === 'legacy'
        ? 'legacy'
        : 'unknown';

  const uniquePending = [...new Set(pending)];
  const connectable = enabled && transport !== 'unknown' && uniquePending.length === 0;

  return {
    server_id: serverId,
    source,
    transport,
    command: rawCommand && isDynamicCommand(rawCommand) ? '<redacted>' : rawCommand,
    args: previewArgs(rawArgs),
    url: rawUrl ? previewUrl(rawUrl) : null,
    cwd: rawCwd,
    env_names: envNames.sort(),
    credential_refs: [...new Set(credentialRefs)].sort(),
    enabled,
    protocol_era: protocolEra,
    pending_issues: uniquePending,
    connectable,
    local_args: rawArgs,
    local_env: localEnv,
    local_headers: localHeaders,
    local_url: rawUrl,
    project_identity_uri: typeof raw.project_identity_uri === 'string' ? raw.project_identity_uri : null,
  };
}

function tomlParts(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0, depth = 0, quote = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') {
      if (++depth > 16) throw new SyntaxError('TOML nesting exceeds the supported limit.');
    } else if (ch === ']' || ch === '}') {
      if (--depth < 0) throw new SyntaxError('Unexpected TOML closing delimiter.');
    }
    else if (ch === delimiter && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || depth !== 0) throw new SyntaxError('Incomplete TOML expression.');
  parts.push(input.slice(start).trim());
  return parts;
}

function tomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key;
  const parsed = parseTomlValue(key);
  if (typeof parsed !== 'string' || !parsed) throw new SyntaxError('Invalid TOML key.');
  return parsed;
}

function parseTomlValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.startsWith('"') ? JSON.parse(trimmed) : trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const parts = tomlParts(trimmed.slice(1, -1), ',');
    if (!parts.at(-1)) parts.pop();
    return parts.map(parseTomlValue);
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const table = Object.create(null) as Record<string, unknown>;
    const inner = trimmed.slice(1, -1).trim();
    for (const item of inner ? tomlParts(inner, ',') : []) tomlAssignment(table, item);
    return table;
  }
  throw new SyntaxError('Unsupported TOML value.');
}

function tomlAssignment(target: Record<string, unknown>, line: string): void {
  const parts = tomlParts(line, '=');
  if (parts.length !== 2) throw new SyntaxError('Expected a TOML assignment.');
  const key = tomlKey(parts[0]);
  if (Object.hasOwn(target, key)) throw new SyntaxError('Duplicate TOML field.');
  target[key] = parseTomlValue(parts[1]);
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && quote === '"') { escaped = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function parseCodexTomlServers(text: string, source: string): ImportedServerConfig[] {
  const servers = new Map<string, Record<string, unknown>>();
  const sections = new Set<string>();
  let target: Record<string, unknown> | undefined;
  const lines = text.split(/\r?\n/).map(line => stripTomlComment(line).trim());
  try {
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (!line) continue;
      if (line.startsWith('[')) {
        target = undefined;
        if (!/^\[\s*mcp_servers\s*\./.test(line)) continue;
        if (!line.endsWith(']')) throw new SyntaxError('Incomplete MCP server table.');
        const keys = tomlParts(line.slice(1, -1), '.').map(tomlKey);
        if (keys.length > 3) continue;
        const [, name, field] = keys;
        if (field && !['env', 'headers', 'http_headers'].includes(field)) continue;
        const qualified = JSON.stringify(keys);
        if (sections.has(qualified)) throw new SyntaxError('Duplicate MCP server table.');
        sections.add(qualified);
        const entry = servers.get(name) ?? Object.create(null) as Record<string, unknown>;
        servers.set(name, entry);
        if (field) {
          if (Object.hasOwn(entry, field)) throw new SyntaxError('Duplicate MCP config table.');
          entry[field] = Object.create(null);
        }
        target = field ? entry[field] as Record<string, unknown> : entry;
        continue;
      }
      if (!target) continue;
      const array = /=\s*\[/.test(line);
      if (array) {
        const beginning = i;
        while (true) {
          try { tomlParts(line, '='); break; }
          catch (error) {
            if (!(error instanceof SyntaxError) || error.message !== 'Incomplete TOML expression.'
              || i + 1 >= lines.length || i - beginning >= 256 || line.length > 65536
              || /^\[\s*mcp_servers\s*\./.test(lines[i + 1])) throw error;
            line += ` ${lines[++i]}`;
          }
        }
      }
      tomlAssignment(target, line);
    }
  } catch { invalid(source, 'Unsupported or invalid TOML in an MCP server table.'); }

  return [...servers.entries()].map(([id, raw]) => buildEntry(id, source, raw));
}

export function importMcpConfigFile(
  filePath: string,
  format: 'auto' | 'json' | 'toml' = 'auto',
): { source: string; revision: string; servers: ImportedServerConfig[] } {
  const canonical = canonicalPath(filePath);
  const body = readUtf8(canonical, MAX_CONFIG_BYTES, canonical);
  const text = body.toString('utf8').replace(/^\uFEFF/, '');
  const detected = format === 'auto'
    ? (path.extname(canonical).toLowerCase() === '.toml' ? 'toml' : 'json')
    : format;

  let servers: ImportedServerConfig[];
  if (detected === 'toml') {
    servers = parseCodexTomlServers(text, canonical);
  } else {
    let parsed: unknown;
    try { parsed = JSON.parse(text); }
    catch { throw new UnionError('INVALID_CONFIG', 'Failed to parse MCP JSON configuration file.', { path: canonical }); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UnionError('INVALID_CONFIG', 'MCP JSON configuration must be an object.', { path: canonical });
    }
    const obj = parsed as Record<string, unknown>;
    const container = (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers))
      ? (obj.mcpServers as Record<string, unknown>)
      : (obj.servers && typeof obj.servers === 'object' && !Array.isArray(obj.servers))
        ? (obj.servers as Record<string, unknown>)
        : null;
    if (!container) {
      throw new UnionError('INVALID_CONFIG', 'MCP JSON configuration must contain an mcpServers or servers object.', { path: canonical });
    }
    servers = Object.entries(container)
      .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
      .map(([id, value]) => buildEntry(id, canonical, value as Record<string, unknown>));
  }

  return { source: canonical, revision: sha256(body), servers };
}

export function toServerPreview(config: ImportedServerConfig): ImportedServerPreview {
  const { local_args: _args, local_env: _env, local_headers: _headers, local_url: _url, project_identity_uri: _identity, ...preview } = config;
  return preview;
}
