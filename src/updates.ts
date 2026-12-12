import { readFileSync } from 'node:fs';
import {githubApi as api,githubJson,latestPublishedRelease,type PublishedRelease} from './github-release.js';

export const updateRepository = 'https://github.com/Evanlau1798/union-mcp';
const sha = /^[a-f0-9]{40}$/;

export type UpdateStatus = {
  status: 'available' | 'current' | 'unavailable' | 'disabled' | 'unknown_revision' | 'local_ahead' | 'diverged';
  repository: string;
  installed_commit: string | null;
  latest_commit?: string;
  latest_release?: string;
  latest_release_url?: string;
  commits_ahead?: number;
  checked_at?: string;
  reason?: string;
  reminder?: string;
};

type BuildRevision = { commit: string | null; ancestors?: readonly string[] };

export type UpdateSource = { readonly snapshot: UpdateStatus; check(): Promise<UpdateStatus> };

export class UpdateChecker implements UpdateSource {
  snapshot: UpdateStatus;
  private release?: PublishedRelease;
  get releaseNotes() {
    return this.release?.commit === this.snapshot.latest_commit && this.release?.tag === this.snapshot.latest_release
      ? this.release?.notes : undefined;
  }
  private expires = 0;
  private pending?: Promise<UpdateStatus>;
  constructor(readonly options: BuildRevision & { enabled?: boolean; fetch?: typeof fetch; now?: () => number; timeoutMs?: number }) {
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
          ]).catch(error => ({...unavailable,reason:error?.code==='NO_PUBLISHED_RELEASE'?'no_published_release':'check_failed'}));
        this.snapshot = { ...result, checked_at: new Date(now()).toISOString() };
        this.expires = now() + 60 * 60 * 1000;
        return this.snapshot;
      } finally { clearTimeout(timer); controller.abort(); }
    })().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async json(url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    return githubJson(url,signal,this.options.fetch);
  }

  private async query(signal: AbortSignal): Promise<UpdateStatus> {
    const release=await latestPublishedRelease(this.options.fetch,signal),latest=release.commit;
    this.release = release;
    const base = { repository: updateRepository, installed_commit: this.snapshot.installed_commit, latest_commit: latest, latest_release:release.tag,latest_release_url:release.url };
    if (latest === base.installed_commit) return { ...base, status: 'current' };
    if (this.options.ancestors?.includes(latest)) return { ...base, status: 'local_ahead' };
    let compared;
    try {
      compared = await this.json(`${api}/compare/${base.installed_commit}...${latest}?per_page=1&page=2`, signal);
    } catch (error) {
      if ((error as { status?: number })?.status !== 404) throw error;
      return { ...base, status: 'unavailable', reason: 'comparison_unavailable' };
    }
    if (compared.status === 'ahead' && Number.isSafeInteger(compared.ahead_by) && (compared.ahead_by as number) > 0 && compared.behind_by === 0) {
      return { ...base, status: 'available', commits_ahead: compared.ahead_by as number,
        reminder: 'At task end, tell the user a Union MCP update is available to install. Do not install automatically. Use the repository scripts/update.mjs from an external terminal after the user requests an update.' };
    }
    if (compared.status === 'behind') return { ...base, status: 'local_ahead' };
    if (compared.status === 'diverged') return { ...base, status: 'diverged' };
    throw new Error('Invalid GitHub comparison.');
  }
}

export function installedBuild(file = new URL('./build-info.json', import.meta.url)): BuildRevision {
  try {
    const { repository, dirty, commit, ancestors } = JSON.parse(readFileSync(file, 'utf8'));
    if (repository !== updateRepository || dirty !== false || typeof commit !== 'string' || !sha.test(commit)) {
      return { commit: null };
    }
    if (Array.isArray(ancestors) && ancestors.length <= 256 &&
        ancestors.every(value => typeof value === 'string' && sha.test(value))) return { commit, ancestors };
    return { commit };
  } catch { return { commit: null }; }
}

export function installedCommit(file?: URL): string | null {
  return installedBuild(file).commit;
}
