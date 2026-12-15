import { spawn } from 'node:child_process';
import { existsSync, readFileSync, openSync, closeSync, mkdirSync, writeFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { UpdateChecker, installedBuild, type UpdateStatus } from './updates.js';
import { UnionError } from './errors.js';

export type DashboardUpdateJob = {
  id: string;
  request_id?: string;
  status: string;
  started_at: string;
  target_commit?: string;
  finished_at?: string;
  message?: string;
  stage?: string;
  reason?: string;
};
export type DashboardInstallation = DashboardUpdateJob & { release_notes?: string };
export type DashboardVersion = {
  version: string;
  service_version: string | null;
  versions_match: boolean | null;
  commit: string | null;
  dirty: boolean;
  check: UpdateStatus;
  can_install: boolean;
  can_migrate?: boolean;
  job: DashboardUpdateJob | null;
  release_notes?: string;
};
export interface DashboardUpdates {
  read(notesFor?: string): DashboardVersion;
  check(): Promise<DashboardVersion>;
  install(expectedCommit: string, requestId: string): Promise<DashboardInstallation>;
}
type Options = {
  repoRoot: string;
  artifactsRoot: string;
  nodeExecutable?: string;
  checker?: UpdateChecker;
  onSystemShutdown?: () => void;
  run?: (script: string, config: string, commit: string, log: string) => Promise<string>;
};

const stages = ['configuration', 'preflight', 'release', 'local_commit', 'prepare', 'drain', 'switch', 'startup', 'health', 'dashboard_build', 'dashboard_switch', 'rollback'];
const reasons = ['active_work', 'invalid_state', 'release_changed', 'invalid_build', 'update_locked', 'tunnel_failed', 'service_identity', 'startup_failed', 'health_failed', 'launcher_failed'];
function diagnostics(value: DashboardUpdateJob) {
  return {
    stage: stages.includes(value.stage ?? '') ? value.stage : undefined,
    reason: reasons.includes(value.reason ?? '') ? value.reason : undefined,
  };
}

function serviceBuild(config: string): ReturnType<typeof installedBuild> & { version: string | null } {
  const unknown = { commit: null, version: null };
  try {
    const { targets, portable_root, node_executable } = JSON.parse(readFileSync(config, 'utf8'));
    if (portable_root && path.isAbsolute(node_executable) && targets?.length===0) {
      const root=path.dirname(node_executable);
      const stamp=installedBuild(pathToFileURL(path.join(root,'dist/build-info.json')));
      const {version}=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
      if (!stamp.commit || typeof version!=='string' || !/^\d+\.\d+\.\d+$/.test(version)) return unknown;
      return {...stamp,version};
    }
    if (!Array.isArray(targets) || !targets.length || targets.length > 8) return unknown;
    const builds = targets.map(({ launcher }) => {
      const entries = [...readFileSync(launcher, 'utf8').matchAll(/^& '(?:[^']|'')+' '((?:[^']|'')+)'\r?$/gm)];
      const entry = entries[0]?.[1].replaceAll("''", "'");
      if (entries.length !== 1 || !entry || !path.isAbsolute(entry) || path.basename(entry) !== 'server.js') return unknown;
      const dir = path.dirname(entry);
      const build = installedBuild(pathToFileURL(path.join(dir, 'build-info.json')));
      if (!build.commit) return unknown;
      let version = null;
      try {
        const pkg = JSON.parse(readFileSync(path.join(dir, '..', 'package.json'), 'utf8'));
        if (typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version)) version = pkg.version;
      } catch {
        // Older installations may only have a valid commit stamp.
      }
      return { ...build, version };
    });
    if (!builds.every(build => build.commit === builds[0].commit)) return unknown;
    return builds.every(build => build.version === builds[0].version) ? builds[0] : { ...builds[0], version: null };
  } catch {
    return unknown;
  }
}

export class DashboardUpdateService implements DashboardUpdates {
  private checker: UpdateChecker;
  private job: DashboardUpdateJob | null = null;
  private jobNotes?: string;
  private readonly jobFile: string;
  private readonly config: string;
  private installed: ReturnType<typeof serviceBuild>;
  private readonly build: { version: string; commit: string | null; dirty: boolean };
  private checkPending?: Promise<DashboardVersion>;
  constructor(private readonly options: Options) {
    const stamp = path.join(options.repoRoot, 'dist', 'build-info.json');
    let info: Record<string, unknown> = {},
      pkg: Record<string, unknown> = {};
    try {
      info = JSON.parse(readFileSync(stamp, 'utf8'));
    } catch {}
    try {
      pkg = JSON.parse(readFileSync(path.join(options.repoRoot, 'package.json'), 'utf8'));
    } catch {}
    this.build = {
      version: typeof pkg.version === 'string' ? pkg.version : 'unknown',
      commit: typeof info.commit === 'string' && /^[a-f0-9]{40}$/.test(info.commit) ? info.commit : null,
      dirty: info.dirty !== false,
    };
    this.config = path.join(options.artifactsRoot, 'union-update.json');
    this.installed = serviceBuild(this.config);
    this.checker =
      options.checker ?? new UpdateChecker({ ...this.installed, enabled: process.env.UNION_MCP_UPDATE_CHECK !== 'off' });
    this.jobFile = path.join(options.artifactsRoot, 'dashboard', 'update-job.json');
    try {
      if (existsSync(this.jobFile)) {
        if (statSync(this.jobFile).size > 4096) throw Error('Invalid journal');
        const previous = JSON.parse(readFileSync(this.jobFile, 'utf8'));
        if (typeof previous.id !== 'string' || !/^[a-f0-9]{24}$/.test(previous.id)) throw Error('Invalid journal');
        this.job = {
          ...diagnostics(previous),
          id: previous.id,
          request_id: typeof previous.request_id === 'string' && /^[a-f0-9-]{36}$/.test(previous.request_id) ? previous.request_id : undefined,
          status: ['updated', 'current', 'rolled_back', 'rollback_failed', 'failed'].includes(previous.status) ? previous.status : 'unknown',
          started_at: String(previous.started_at),
          finished_at: previous.finished_at,
          target_commit:
            typeof previous.target_commit === 'string' && /^[a-f0-9]{40}$/.test(previous.target_commit) ? previous.target_commit : undefined,
        };
        if (options.checker) this.acceptVerifiedCommit();
        // A successful full update replaces this process. Recover only the
        // bounded public notes belonging to the authenticated job.
        try {
          const file = path.join(path.dirname(this.jobFile), 'update-notes.json');
          if (statSync(file).size <= 131072) {
            const data = JSON.parse(readFileSync(file, 'utf8'));
            if (data.id === this.job.id && data.commit === this.job.target_commit && typeof data.body === 'string')
              this.jobNotes = data.body;
          }
        } catch { /* The release link remains available without cached notes. */ }
      }
    } catch {
      this.job = { id: 'invalid', status: 'unknown', started_at: '', message: '更新紀錄無法確認，請先核對本機紀錄。' };
    }
  }
  read(notesFor?: string): DashboardVersion {
    if (this.job?.status === 'unknown' && /^[a-f0-9]{24}$/.test(this.job.id)) {
      try {
        const result = this.readReceipt(path.join(path.dirname(this.jobFile), `update-${this.job.id}.log`));
        this.finish(result);
      } catch {}
    }
    if (this.job?.status === 'running' || this.job?.status === 'unknown') {
      try {
        const file = path.join(path.dirname(this.jobFile), 'update-' + this.job.id + '.log.stderr');
        if (statSync(file).size < 65536) {
          const stage = [...readFileSync(file, 'utf8').matchAll(/^stage=(\w+)$/gm)].at(-1)?.[1];
          if (stage && stages.includes(stage)) this.job.stage = stage;
        }
      } catch {
        /* No progress yet. */
      }
    }
    let migration=false;
    if (this.checker.snapshot.status==='current' && this.checker.snapshot.latest_release && this.installed.commit &&
        this.installed.commit===this.build.commit && this.installed.commit===this.checker.snapshot.latest_commit && !this.build.dirty) {
      try {
        const config=JSON.parse(readFileSync(this.config,'utf8'));
        migration=!!config.repository && !!config.startup_config && !config.portable_root;
      } catch { /* Not a managed source installation. */ }
    }
    return {
      ...this.build,
      can_migrate:migration,
      versions_match: this.installed.commit && this.build.commit
        ? !this.build.dirty && this.installed.commit === this.build.commit && this.installed.version === this.build.version : null,
      release_notes: notesFor && notesFor === this.job?.request_id && this.job.status === 'updated'
        && this.job.target_commit === this.checker.snapshot.installed_commit ? this.jobNotes : undefined,
      service_version: this.installed.commit === this.checker.snapshot.installed_commit ? this.installed.version : null,
      check: this.checker.snapshot,
      can_install:
        existsSync(this.config) &&
        (migration || this.checker.snapshot.status === 'available' ||
          (this.checker.snapshot.status === 'current' && !this.build.dirty && !!this.build.commit &&
           this.installed.commit === this.checker.snapshot.latest_commit && this.installed.commit !== this.build.commit &&
           this.installed.ancestors?.includes(this.build.commit) === true)) &&
        !['running', 'unknown', 'rollback_failed'].includes(this.job?.status ?? ''),
      job: this.job,
    };
  }
  async check(): Promise<DashboardVersion> {
    if (this.checkPending) return this.checkPending;
    if (['running', 'unknown'].includes(this.job?.status ?? '')) return this.read();
    // A user check bypasses the hourly host cache; concurrent clicks share one bounded query.
    this.installed = serviceBuild(this.config);
    if (!this.options.checker)
      this.checker = new UpdateChecker({ ...this.installed, enabled: process.env.UNION_MCP_UPDATE_CHECK !== 'off' });
    this.checkPending = this.checker
      .check()
      .then(() => this.read())
      .finally(() => {
        this.checkPending = undefined;
      });
    return this.checkPending;
  }
  async install(expectedCommit?: string, requestId?: string): Promise<DashboardInstallation> {
    this.read();
    // A transport can replay a POST when the connection breaks before the response.
    if (requestId && requestId === this.job?.request_id && expectedCommit === this.job.target_commit) {
      return { ...this.job, release_notes: this.jobNotes };
    }
    if (['running', 'unknown', 'rollback_failed'].includes(this.job?.status ?? ''))
      throw new UnionError('UPDATE_BUSY', 'An update is already running or its outcome needs reconciliation.');
    const commit = this.checker.snapshot.latest_commit;
    if (expectedCommit !== undefined && expectedCommit !== commit)
      throw new UnionError('UPDATE_NOT_AVAILABLE', '正式版本已變更，請重新檢查更新。');
    if (!this.read().can_install || !commit || !/^[a-f0-9]{40}$/.test(commit))
      throw new UnionError('UPDATE_NOT_AVAILABLE', 'Check for an installable update first.');
    const id = randomBytes(12).toString('hex');
    const log = path.join(path.dirname(this.jobFile), `update-${id}.log`);
    this.jobNotes = this.checker.releaseNotes;
    this.job = { id, request_id: requestId, stage: 'configuration', status: 'running', target_commit: commit, started_at: new Date().toISOString() };
    this.persist();
    const run = this.options.run ?? this.run.bind(this);
    void Promise.resolve()
      .then(() => run(path.join(this.options.repoRoot, 'scripts', 'update.mjs'), this.config, commit, log))
      .then(
        (status) => this.finish(status),
        () => this.finish('failed'),
      );
    if (this.jobNotes) {
      try {
        const file = path.join(path.dirname(this.jobFile), 'update-notes.json');
        writeFileSync(file + '.tmp', JSON.stringify({id, commit, body:this.jobNotes}), 'utf8');
        renameSync(file + '.tmp', file);
      } catch { /* The initiating tab also holds a copy. */ }
    }
    // Keep the bounded public notes out of the job journal, telemetry and polling responses.
    return { ...this.job, release_notes: this.jobNotes };
  }
  private persist() {
    mkdirSync(path.dirname(this.jobFile), { recursive: true });
    const temporary = this.jobFile + '.tmp';
    writeFileSync(temporary, JSON.stringify(this.job), 'utf8');
    renameSync(temporary, this.jobFile);
  }
  private acceptVerifiedCommit() {
    const commit = this.job?.target_commit;
    if (!commit || !['updated', 'current'].includes(this.job?.status ?? '')) return;
    // A receipt cannot replace the revision read from the configured launchers.
    if (!this.options.checker && this.installed.commit !== commit) {
      this.checker = new UpdateChecker({ ...this.installed, enabled: process.env.UNION_MCP_UPDATE_CHECK !== 'off' });
      return;
    }
    this.checker.snapshot = { ...this.checker.snapshot, status: 'current', installed_commit: commit, latest_commit: commit };
  }
  private finish(status: string) {
    this.job = {
      ...this.job!,
      status: ['updated', 'current', 'rolled_back', 'rollback_failed', 'failed', 'unknown'].includes(status) ? status : 'unknown',
      finished_at: new Date().toISOString(),
    };
    try {
      this.persist();
      this.installed = serviceBuild(this.config);
      this.acceptVerifiedCommit();
    } catch {
      this.job = { ...this.job, status: 'unknown', message: '無法儲存更新結果，請核對本機紀錄。' };
    }
  }
  private readReceipt(log: string): string {
    if (statSync(log).size > 65536) throw Error('Oversized receipt');
    const receipt = JSON.parse(readFileSync(log, 'utf8'));
    const status = receipt.status;
    if (this.job) Object.assign(this.job, diagnostics(receipt));
    if (!['updated', 'current', 'rolled_back', 'rollback_failed', 'failed'].includes(status)) throw Error('Invalid receipt');
    return status;
  }
  private run(script: string, config: string, commit: string, log: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const fd = openSync(log, 'wx');
      let errorFd: number | undefined;
      try {
        errorFd = openSync(log + '.stderr', 'wx');
        // The updater also launches the live services. Only its smoke test disables telemetry.
        const child = spawn(this.options.nodeExecutable ?? process.execPath, [script, config, '--release-commit', commit], {
          cwd: this.options.repoRoot,
          windowsHide: true,
          detached: true,
          stdio: this.options.onSystemShutdown ? ['ignore', fd, errorFd, 'ipc'] : ['ignore', fd, errorFd],
        });
        child.on('message', message => {
          if (message === 'shutdown-dashboard' && this.job?.status === 'running') this.options.onSystemShutdown?.();
        });
        child.unref();
        child.once('error', reject);
        child.once('exit', (code) => {
          try {
            const status = this.readReceipt(log);
            resolve(code !== 0 && ['updated', 'current'].includes(status) ? 'failed' : status);
          } catch {
            resolve('unknown');
          }
        });
      } finally {
        closeSync(fd);
        if (errorFd !== undefined) closeSync(errorFd);
      }
    });
  }
}
