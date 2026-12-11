import type {ImageBlock} from './dashboard-media.js';
import { Buffer } from 'node:buffer';
import {redactCliArgs,redactStoredPreview} from './telemetry-display-redact.js';

export const DEFAULT_PREVIEW_MAX_BYTES = 4096;

const SENSITIVE_KEY_PATTERN = /token|secret|password|passwd|authorization|cookie|api[_-]?key|jwt|assertion|credential|private[_-]?key|passphrase/i;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const API_KEY_PATTERN = /\b(?:sk|pk|rk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g;
const LARGE_BLOB_PATTERN = /^[A-Za-z0-9+/=_-]{1025,}$/;

export type RedactedPreview = {
  preview: string;
  originalBytes: number;
  hasImages: boolean;
  truncated: boolean;
};

export type RequestSummary = {
  action: string | null;
  contextId: string | null;
  operationId: string | null;
  targetSummary: string | null;
};

function redactString(value: string): string {
  if (value.length > 1024 && LARGE_BLOB_PATTERN.test(value)) {
    return `[OMITTED_BLOB:${value.length}c]`;
  }
  return redactStoredPreview(value)!
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(API_KEY_PATTERN, '[REDACTED_KEY]');
}

function sanitizeValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  state: { hasImages: boolean; images?: ImageBlock[] },
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) {
    return `[BUFFER:${value.length}b]`;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[CIRCULAR]';
  if (depth >= 8) return '[MAX_DEPTH]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const cap = 64;
      const out: unknown[] = [];
      const limit = Math.min(value.length, cap);
      const items=redactCliArgs(value);
      for (let i = 0; i < limit; i++) {
        out.push(sanitizeValue(items[i], seen, depth + 1, state));
      }
      if (value.length > cap) {
        out.push(`[+${value.length - cap} more items]`);
      }
      return out;
    }
    const record = value as Record<string, unknown>;
    if (record.type === 'image' && typeof record.data === 'string') {
      state.hasImages = true;
      if(state.images&&state.images.length<16&&typeof record.mimeType==='string')
        state.images.push({data:record.data,mimeType:record.mimeType});
      return {
        type: 'image',
        mimeType: typeof record.mimeType === 'string' ? record.mimeType : 'image/png',
        omitted: true,
        bytes: record.data.length,
      };
    }
    const out: Record<string, unknown> = {};
    const entries = Object.entries(record);
    const cap = 64;
    const limit = Math.min(entries.length, cap);
    for (let i = 0; i < limit; i++) {
      const [key, entryValue] = entries[i]!;
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeValue(entryValue, seen, depth + 1, state);
      }
    }
    if (entries.length > cap) {
      out.__omitted_keys__ = entries.length - cap;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

// Shorten the already redacted tree, never a prefix of the serialized JSON.
function compactPreview(value: unknown, maxBytes: number): string {
  const shorten = (item: unknown, limit: number, depth: number): unknown => {
    if (typeof item === 'string' && item.length > limit) {
      if (depth && /^[{[]/.test(item)) {
        try { return JSON.stringify(shorten(JSON.parse(item), limit, depth - 1)); }
        catch { return '[INCOMPLETE_PREVIEW]'; }
      }
      const end = /[\uD800-\uDBFF]/.test(item[limit - 1]!) ? limit - 1 : limit;
      return item.slice(0, end) + '…';
    }
    if (!item || typeof item !== 'object') return item;
    if (!depth) return '[MAX_DEPTH]';
    if (Array.isArray(item)) return item.slice(0, 4).map(v => shorten(v, limit, depth - 1));
    return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, shorten(v, limit, depth - 1)]));
  };
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value : { content: value };
  for (const [limit, depth] of [[1200, 5], [300, 4], [80, 3], [32, 1]] as const) {
    const summary = shorten(record, limit, depth) as Record<string, unknown>;
    delete summary.__truncated__;
    const json = JSON.stringify({ __truncated__: true, ...summary });
    if (Buffer.byteLength(json) <= maxBytes) return json;
  }
  const marker = '{"__truncated__":true}';
  return maxBytes >= marker.length ? marker : maxBytes >= 2 ? '{}' : '';
}

export function redactPreview(value: unknown, maxBytes = DEFAULT_PREVIEW_MAX_BYTES,images?:ImageBlock[]): RedactedPreview {
  const state = { hasImages: false,images };
  const sanitized = sanitizeValue(value, new WeakSet<object>(), 0, state);
  let serialized: string;
  try {
    serialized = JSON.stringify(sanitized) ?? 'null';
  } catch {
    serialized = '"[UNSERIALIZABLE]"';
  }
  const originalBytes = Buffer.byteLength(serialized);
  const truncated = originalBytes > maxBytes;
  return {
    preview: truncated ? compactPreview(sanitized, maxBytes) : serialized,
    originalBytes,
    hasImages: state.hasImages,
    truncated,
  };
}

function clipSummary(value: string, maxChars = 140): string {
  const clean = redactString(value).replace(/\s+/g, ' ').trim();
  return clean.length <= maxChars ? clean : clean.slice(0, maxChars - 3) + '...';
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function extractRequestSummary(tool: string, args: unknown): RequestSummary {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { action: null, contextId: null, operationId: null, targetSummary: null };
  }
  const record = args as Record<string, unknown>;
  const action = asString(record.action);
  const contextId = asString(record.context_id);
  const operationId = asString(record.operation_id);
  let target: string | null = null;

  switch (tool) {
    case 'context': {
      const cwd = asString(record.cwd);
      const task = asString(record.task);
      target = [cwd, task].filter(Boolean).join(' | ') || contextId;
      break;
    }
    case 'read': {
      const source = record.source && typeof record.source === 'object' ? record.source as Record<string, unknown> : null;
      if (source) {
        target = source.kind === 'document' ? asString(source.doc_id) : asString(source.path);
      }
      break;
    }
    case 'search': {
      const searchPath = asString(record.path);
      const pattern = asString(record.pattern);
      target = [searchPath, pattern ? `/${pattern}/` : null].filter(Boolean).join(' ');
      break;
    }
    case 'write':
    case 'edit': {
      target = asString(record.path);
      break;
    }
    case 'run': {
      const execution = record.execution && typeof record.execution === 'object'
        ? record.execution as Record<string, unknown>
        : null;
      const exec = execution?.kind === 'program'
        ? asString(execution.executable)
        : execution?.kind === 'command'
          ? `shell:${asString(execution.shell_id) ?? 'default'}`
          : null;
      const cwd = asString(record.cwd);
      target = [exec, cwd].filter(Boolean).join(' @ ');
      break;
    }
    case 'job': {
      target = asString(record.job_id) ?? operationId;
      break;
    }
    case 'mcp': {
      const serverId = asString(record.server_id);
      const item = asString(record.tool_name) ?? asString(record.uri) ?? asString(record.name) ?? asString(record.instance_id);
      target = [serverId, item].filter(Boolean).join(' / ');
      break;
    }
    case 'browser_use': {
      const t = record.target && typeof record.target === 'object' ? record.target as Record<string, unknown> : null;
      if (t) {
        target = t.kind === 'new' ? `new:${asString(t.name) ?? ''}` : `space:${String(t.space_id ?? '')}`;
      } else {
        target = action;
      }
      break;
    }
    case 'computer_use': {
      const provider = asString(record.provider);
      const win = record.window_id !== undefined ? `win:${String(record.window_id)}` : null;
      target = [provider, action, win].filter(Boolean).join(' ');
      break;
    }
    case 'discover': {
      const kind = asString(record.kind);
      const id = asString(record.id) ?? asString(record.query);
      target = [kind, id].filter(Boolean).join(':');
      break;
    }
    case 'task_close': {
      target = asString(record.owned_jobs) ? `owned_jobs=${String(record.owned_jobs)}` : contextId;
      break;
    }
    default: {
      if (tool.startsWith('codex_')) {
        target = asString(record.thread_id) ?? asString(record.execution_backend);
      } else if (tool.startsWith('antigravity_')) {
        const source = asString(record.source);
        const conv = asString(record.conversation_id);
        target = [source, conv].filter(Boolean).join(':');
      }
      break;
    }
  }

  return {
    action,
    contextId,
    operationId,
    targetSummary: target ? clipSummary(target) : null,
  };
}
