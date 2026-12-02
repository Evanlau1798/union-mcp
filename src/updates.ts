import { readFileSync } from 'node:fs';

export const updateRepository = 'https://github.com/Evanlau1798/union-mcp';
const api = 'https://api.github.com/repos/Evanlau1798/union-mcp';
const sha = /^[a-f0-9]{40}$/;

export type UpdateStatus = {
  status: 'available' | 'current' | 'unavailable' | 'disabled' | 'unknown_revision' | 'local_ahead' | 'diverged';
  repository: string;
  installed_commit: string | null;
  latest_commit?: string;
  commits_ahead?: number;
  checked_at?: string;
  reason?: string;
  reminder?: string;
};

export type UpdateSource = { readonly snapshot: UpdateStatus; check(): Promise<UpdateStatus> };

export class UpdateChecker implements UpdateSource {
  snapshot: UpdateStatus;
  private expires = 0;
  private pending?: Promise<UpdateStatus>;
  constructor(readonly options: { commit: string | null; enabled?: boolean; fetch?: typeof fetch; now?: () => number; timeoutMs?: number }) {
    this.snapshot = { status: 'unavailable', installed_commit: options.commit && sha.test(options.commit) ? options.commit : null, repository: updateRepository };
  }

  async check(): Promise<UpdateStatus> {
    const now = this.options.now ?? Date.now;
    if (now() < this.expires) return this.snapshot;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const unavailable: UpdateStatus = { repository: updateRepository, installed_commit: this.snapshot.installed_commit, status: 'unavailable', reason: 'check_failed' };
      try {
        const result = this.options.enabled === false ? { ...unavailable, status: 'disabled' as const, reason: undefined }
          : !this.snapshot.installed_commit ? { ...unavailable, status: 'unknown_revision' as const, reason: undefined }
          : await Promise.race([
            this.query(controller.signal),
            new Promise<UpdateStatus>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(unavailable); }, this.options.timeoutMs ?? 2000); }),
          ]).catch(() => unavailable);
        this.snapshot = { ...result, checked_at: new Date(now()).toISOString() };
        this.expires = now() + 60 * 60 * 1000;
        return this.snapshot;
      } finally { clearTimeout(timer); controller.abort(); }
    })().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async json(url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await (this.options.fetch ?? fetch)(url, {
      signal, redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'union-mcp-update-check' },
    });
    if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw new Error('GitHub check unavailable.'); }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read(); if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > 65536) throw new Error('GitHub response exceeds its bound.');
        chunks.push(chunk.value);
      }
      const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid GitHub response.');
      return data as Record<string, unknown>;
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }

  private async query(signal: AbortSignal): Promise<UpdateStatus> {
    const reference = (await this.json(api + '/git/ref/heads/main', signal)).object;
    const latest = reference && typeof reference === 'object' && 'sha' in reference && 'type' in reference && reference.type === 'commit' ? reference.sha : undefined;
    if (typeof latest !== 'string' || !sha.test(latest)) throw new Error('Invalid GitHub commit.');
    const base = { repository: updateRepository, installed_commit: this.snapshot.installed_commit, latest_commit: latest };
    if (latest === base.installed_commit) return { ...base, status: 'current' };
    const compared = await this.json(`${api}/compare/${base.installed_commit}...${latest}?per_page=1&page=2`, signal);
    if (compared.status === 'ahead' && Number.isSafeInteger(compared.ahead_by) && (compared.ahead_by as number) > 0 && compared.behind_by === 0) {
      return { ...base, status: 'available', commits_ahead: compared.ahead_by as number,
        reminder: 'At task end, tell the user a Union MCP update is available to install. Do not install automatically. Use the repository scripts/update.mjs from an external terminal after the user requests an update.' };
    }
    if (compared.status === 'behind') return { ...base, status: 'local_ahead' };
    if (compared.status === 'diverged') return { ...base, status: 'diverged' };
    throw new Error('Invalid GitHub comparison.');
  }
}

export function installedCommit(file = new URL('./build-info.json', import.meta.url)): string | null {
  try {
    const info = JSON.parse(readFileSync(file, 'utf8'));
    return info.repository === updateRepository && info.dirty === false && typeof info.commit === 'string' && sha.test(info.commit) ? info.commit : null;
  } catch { return null; }
}
