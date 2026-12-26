import * as z from 'zod/v4';
import { antigravityTools, type AntigravityRequest, type AntigravityTool } from './antigravity-contracts.js';
import { type BrowserRequest } from './browser-contracts.js';
import { type DesktopRequest } from './desktop-contracts.js';
import { type CodexListRequest, type CodexReadRequest, type CodexSendRequest, type CodexStatusInput, type CodexStopRequest, type CodexWatchRequest } from './codex-contracts.js';
import { packageVersion, toolDefinitions, type ContextRequest, type DiscoverRequest, type EditRequest, type JobRequest, type McpRequest, type ReadRequest, type RunRequest, type SearchRequest, type TaskCloseRequest, type ToolName, type WriteRequest } from './contracts.js';
import { UnionError } from './errors.js';
import { HostBrowser } from './host-browser.js';
import { HostCodex } from './host-codex.js';
import { HostDesktop } from './host-desktop.js';
import { HostFiles } from './host-files.js';
import { HostJobs } from './host-jobs.js';
import { HostMcp } from './host-mcp.js';
import { HostRun } from './host-run.js';
import { HostState, type UnionHostOptions } from './host-state.js';
import { type McpRequestOptions } from './mcp-client.js';
import { type HostObserver, type ObservableHost, type RuntimeSnapshot } from './host-observer.js';
import { type UpdateSource } from './updates.js';
import { maintenanceLease } from './maintenance.js';
import { WorkMcp } from './work-mcp.js';
import { workTools, type ScheduleRequest, type WorkRequest } from './work-mcp-contracts.js';

export type { UnionHostOptions } from './host-state.js';

// Private tools expose only fixed action names, even before schema validation.
const workActions = new Set(['open','status','refresh','snapshot','read_attachment','task','delegate','report',
  'get','wait','typing','read','ack','room','image','send','pair','rename','profile','wake_report','steer','stop','clear',
  'preview','list','history','create','update','pause','resume','run','cancel','delete']);

export class UnionHost implements ObservableHost {
  readonly tools: Readonly<Partial<typeof toolDefinitions>>;
  private readonly state: HostState;
  private readonly work: WorkMcp;
  private readonly files: HostFiles;
  private readonly runs: HostRun;
  private readonly jobs: HostJobs;
  private readonly mcp: HostMcp;
  private readonly codex: HostCodex;
  private readonly browser: HostBrowser;
  private readonly desktop: HostDesktop;
  private readonly updates?: UpdateSource;
  private readonly providers: Record<string, boolean>;
  private lastUpdateStatus: Record<string, unknown> | null = null;
  private observer?: HostObserver;
  private readonly bots=new Set<UnionHost>();
  private maintenanceRoot?:string;

  // Isolate provider state and operation IDs while keeping one channel's maintenance and control surface.
  attachBot(child:UnionHost) {
    this.bots.add(child);
    child.maintenanceRoot=this.state.store.stateDirectory;
    child.setObserver(this.observer);
  }

  async detachBot(child:UnionHost, revoked=false) {
    this.bots.delete(child);
    child.setObserver(undefined);
    try { if(revoked)await child.emergencyFreeze(); }
    finally { await child.shutdown(); }
  }

  constructor(options: UnionHostOptions, readonly bot?: {actor:string,id:string,generation?:number,guard?:()=>boolean}) {
    this.updates = options.updateChecker;
    this.state = new HostState(options);
    this.tools = this.state.antigravity ? toolDefinitions
      : Object.fromEntries(Object.entries(toolDefinitions).filter(([name]) => !Object.hasOwn(antigravityTools, name)));
    this.providers = {
      antigravity: Boolean(this.state.antigravity),
      codex_desktop: Boolean(options.codexDesktop),
      codex_daemon: Boolean(options.codexDaemon),
      ego_browser: Boolean(options.egoBrowser),
      agent_desktop: Boolean(options.desktopProvider),
      cua_driver: Boolean(options.cuaDesktopProvider),
    };
    this.work = new WorkMcp(this.state);
    this.files = new HostFiles(this.state);
    this.runs = new HostRun(this.state);
    this.jobs = new HostJobs(this.state, this.runs);
    this.mcp = new HostMcp(this.state, options.maxSpoolBytes ?? 16 * 1024 * 1024);
    this.codex = new HostCodex(this.state, options.codexDesktop, options.codexDaemon);
    this.browser = new HostBrowser(this.state, this.runs, options.egoBrowser, options.maxSpoolBytes ?? 16 * 1024 * 1024);
    this.desktop = new HostDesktop(this.state, { 'agent-desktop': options.desktopProvider, 'cua-driver': options.cuaDesktopProvider });
  }

  get backendInstance() { return this.state.backendInstance; }
  get stats() { return this.state.stats; }

  setObserver(observer?: HostObserver): void {
    this.observer = observer;
  }

  async checkForUpdates() {
    const result = await this.updates?.check();
    if (result) this.lastUpdateStatus = result as unknown as Record<string, unknown>;
    return result;
  }

  private async withUpdate(result: Record<string, unknown>): Promise<Record<string, unknown>> {
    const update = await this.checkForUpdates();
    return update ? { ...result, update_check: update, ...(update.status === 'available' ? { agent_notice: update.reminder } : {}) } : result;
  }

  async shutdown(): Promise<void> {
    this.work.close();
    this.codex.watches.shutdown();
    await Promise.all([this.mcp.shutdown(), this.desktop.shutdown()]);
    this.observer?.close();
  }

  inspectJob(jobId: string): ReturnType<HostState['store']['getJob']> {
    for(const child of this.bots){
      const job=child.inspectJob(jobId);
      // The shared observer records the parent's backend, never a previous child's instance.
      if(job)return job.backend_instance === child.backendInstance ? {...job,backend_instance:this.backendInstance} : job;
    }
    return this.state.store.getJob(this.state.owner, jobId);
  }

  inspectRuntimeSnapshot(): RuntimeSnapshot {
    this.state.sweep();
    const contexts = [...this.state.contexts.values()].map(ctx => {
      let complete = 0;
      for (const doc of ctx.documents.values()) if (doc.complete) complete++;
      return {
        context_id: ctx.id,
        task: ctx.work ? '[Work]' : ctx.task,
        cwd: ctx.work ? '' : ctx.cwd,
        state: ctx.state,
        docs_required: ctx.documents.size,
        docs_complete: complete,
        expires_at: ctx.expiresAt,
      };
    });
    const jobs = this.state.store.listActiveJobs(this.state.owner).map(job => {
      const op = this.state.store.getOperation(this.state.owner, job.operation_id);
      return {
        job_id: job.job_id,
        bot_id: this.bot?.actor ?? this.state.contexts.get(job.context_id)?.work?.actor,
        context_id: job.context_id,
        operation_id: job.operation_id,
        tool: op?.tool ?? 'run',
        executable: job.executable,
        cwd: job.cwd,
        lifetime: job.lifetime,
        status: job.status,
        pid: job.pid,
        stdout_bytes: job.stream_bytes.stdout,
        stderr_bytes: job.stream_bytes.stderr,
        started_at: job.created_at,
        updated_at: job.updated_at,
      };
    });
    const downstream = this.mcp.listConnections().map(conn => ({
      connection_id: conn.connection_id,
      server_id: conn.server_id,
      instance_id: conn.instance_id,
      project_root: conn.project_root,
      protocol_version: conn.protocol_version,
      tool_count: conn.tools.length,
      connected_at: conn.connected_at,
    }));
    const snapshot:RuntimeSnapshot = {
      backendInstance: this.state.backendInstance,
      owner: this.state.owner,
      stateDirectory: this.state.store.stateDirectory,
      maxConcurrentRuns: this.state.maxConcurrentRuns,
      activeRunSlots: this.runs.activeRunSlotCount,
      queuedJobs: this.runs.queuedJobCount,
      codexWatches: this.codex.watches.liveCount,
      retainedBytes: this.state.retainedBytes(),
      providers: { ...this.providers },
      updateStatus: this.lastUpdateStatus,
      contexts,
      jobs,
      downstream,
    };
    for(const child of this.bots) {
      const part=child.inspectRuntimeSnapshot();
      for(const key of ['activeRunSlots','queuedJobs','codexWatches','retainedBytes'] as const)snapshot[key]+=part[key];
      contexts.push(...part.contexts);
      snapshot.jobs.push(...part.jobs);
      downstream.push(...part.downstream);
    }
    return snapshot;
  }

  async adminCancelJob(jobId: string): Promise<Record<string, unknown>> {
    for(const child of this.bots){
      if(child.inspectJob(jobId)||(jobId.startsWith('watch:')&&child.state.store.getOperation(child.state.owner,jobId.slice(6))))
        return child.adminCancelJob(jobId);
    }
    if (jobId.startsWith('watch:')) {
      return this.codex.watches.job({ action: 'cancel', job_id: jobId });
    }
    const cancelledBrowser = await this.browser.cancelQueued(jobId);
    if (cancelledBrowser) return cancelledBrowser;
    return this.jobs.job({ action: 'cancel', job_id: jobId });
  }

  async adminCloseContext(contextId: string, cancelOwnedJobs = true): Promise<Record<string, unknown>> {
    for(const child of this.bots)if(child.state.contexts.has(contextId))return child.adminCloseContext(contextId,cancelOwnedJobs);
    const owned_jobs = cancelOwnedJobs ? 'cancel' : 'retain';
    const [result, observations] = await Promise.all([
      this.jobs.close({ context_id: contextId, owned_jobs }),
      this.codex.watches.closeContext(contextId, cancelOwnedJobs),
      cancelOwnedJobs ? this.browser.cancelContextQueue(contextId) : Promise.resolve([]),
      this.desktop.closeContext(contextId),
    ]);
    return { ...result, observations };
  }

  async adminDisconnectMcp(serverId: string, instanceId: string): Promise<boolean> {
    const owners=[this,...this.bots].filter(h=>h.mcp.listConnections().some(c=>c.server_id===serverId&&c.instance_id===instanceId));
    return owners.length===1 && owners[0].mcp.adminDisconnect(serverId,instanceId);
  }

  async emergencyFreeze(): Promise<Record<string, unknown>> {
    const freezes=Array.from(this.bots,child=>child.emergencyFreeze());
    const activeJobIds = new Set<string>([
      ...this.runs.listQueuedJobIds(),
      ...this.runs.liveProcesses.keys(),
      ...this.state.store.listActiveJobs(this.state.owner).map(job => job.job_id),
    ]);
    const cancelledBrowserQueue = await this.browser.cancelAllQueued();
    let cancelledJobs = 0;
    for (const jobId of activeJobIds) {
      try {
        await this.jobs.job({ action: 'cancel', job_id: jobId });
        cancelledJobs++;
      } catch { /* Best-effort cancellation during emergency freeze. */ }
    }
    this.codex.watches.shutdown();
    let closedContexts = 0;
    for (const context of this.state.contexts.values()) {
      if (context.state === 'active') {
        this.state.release(context);
        context.state = 'closed';
        context.expiresAt = this.state.now() + this.state.ttlMs;
        closedContexts++;
      }
    }
    const [disconnectedMcp] = await Promise.all([
      this.mcp.disconnectAll(),
      this.desktop.closeAllContexts(),
    ]);
    const result={
      cancelled_jobs: cancelledJobs,
      cancelled_browser_queue: cancelledBrowserQueue,
      closed_contexts: closedContexts,
      disconnected_mcp: disconnectedMcp,
    };
    for(const frozen of await Promise.all(freezes)){
      for(const k of Object.keys(result) as (keyof typeof result)[])result[k]+=Number(frozen[k]);
    }
    return result;
  }

  async call(name: ToolName, args: unknown, requestOptions: McpRequestOptions = {}): Promise<Record<string, unknown>> {
    const validate=()=>{
      if(this.bot?.guard&&!this.bot.guard())throw new UnionError('WORK_AUTH','Connection changed.');
    };
    validate();
    const input = args as { action?: string; context_id?: string; mode?: unknown; work_token?: unknown; token?: unknown } | undefined;
    // Cached catalogs can still send the exact test as a legacy context.open.
    // Normalize before any telemetry or Work routing, even for a paired client.
    if(name==='context'&&input?.action==='open'&&args&&typeof args==='object'&&'task' in args&&typeof args.task==='string'){
      const compat=/^Union MCP verify ([A-Z2-9]{3}-[A-Z2-9]{2})$/.exec(args.task);
      if(compat){
        if(!('cwd' in args)||args.cwd!=='.'||Object.keys(args).length!==3)
          throw new UnionError('INVALID_ARGUMENT','Use the exact connection test without additional arguments.');
        return this.call(name,{action:'verify',code:compat[1]},requestOptions);
      }
    }
    let binding = input?.context_id ? this.state.contexts.get(input.context_id)?.work : undefined;
    const privateCall = Object.hasOwn(workTools, name) || (name === 'context' &&
      Boolean(this.bot || binding || input?.mode !== undefined || input?.work_token !== undefined || input?.token !== undefined));
    const checking = name==='context' && input?.action==='verify';
    const preview = checking ? {action:'verify'} : privateCall ? (input?.action && workActions.has(input.action) ? {action:input.action} : {}) : args;
    const actor = this.bot?.actor ?? binding?.actor;
    this.observer?.assertAllowed(name, preview, actor);
    const lease = maintenanceLease(this.maintenanceRoot??this.state.store.stateDirectory);
    const callToken = this.observer?.beginCall(name, preview, actor);
    const definition = Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
    const report = !privateCall && name !== 'task_close' && definition !== undefined;
    try {
      if (!definition) throw new UnionError('INVALID_ARGUMENT', 'Unknown tool.');
      let parsed: Record<string, unknown>;
      try { parsed = definition.schema.parse(args); }
      catch { throw new UnionError('INVALID_ARGUMENT', 'Arguments do not match this tool\'s closed schema.'); }
      if (checking) {
        if (!callToken || !this.observer || requestOptions.signal?.aborted)
          throw new UnionError('VERIFICATION_UNAVAILABLE','Unable to confirm this call with the local dashboard.');
        validate();
        const result=this.observer.checks.claim(this.observer.channelId,callToken.requestId,String(parsed.code),this.bot);
        this.observer.endCall(callToken,{ok:true,data:{verified:true}},actor);
        if(!this.observer.checks.recorded(callToken.requestId))
          throw new UnionError('VERIFICATION_UNAVAILABLE','The local dashboard did not record a completed call.');
        return result;
      }
      this.state.sweep();
      await this.desktop.sweep();
      this.jobs.sweep();
      let decision;
      if (name !== 'task_close' && !Object.hasOwn(workTools, name)) {
        const context = this.work.context(name, parsed);
        if (context?.work) {
          binding = context.work;
          decision = await this.work.authorize(context, name, parsed, requestOptions.signal);
        }
      }
      validate();
      const data: Record<string, unknown> = decision ?? await this.dispatch(name, parsed, requestOptions);
      validate();
      if (callToken) {
        // Token-based opens acquire their identity only after authentication.
        const opened = name === 'context' && parsed.action === 'open' && typeof data.context_id === 'string'
          ? this.state.contexts.get(data.context_id)?.work : undefined;
        this.observer?.endCall(callToken, { ok: true, data: privateCall || decision ? {} : data }, opened?.actor ?? binding?.actor);
      }
      if (binding) return await this.work.finish(binding, report ? name : undefined, data, decision ? undefined : parsed) ?? data;
      return data;
    } catch (error) {
      if (callToken) {
        // Only the fixed, non-identifying reason is safe to expose in Work telemetry.
        const unavailable = error instanceof UnionError && error.details.reason === 'WORK_DELIVERY_UNAVAILABLE';
        const safeError = privateCall ? unavailable
          ? new UnionError('WORK_DELIVERY_UNAVAILABLE', 'Check the delivery in its original context.')
          : new UnionError(error instanceof UnionError ? error.code : 'INTERNAL_ERROR', 'Work request failed.') : error;
        this.observer?.endCall(callToken, { ok: false, error: safeError, aborted: requestOptions.signal?.aborted });
      }
      if (report && binding) await this.work.finish(binding, name);
      throw error;
    } finally {
      lease.close();
    }
  }

  private async dispatch(name: ToolName, parsed: unknown, requestOptions: McpRequestOptions): Promise<Record<string, unknown>> {
    switch (name) {
      case 'read_chat':
      case 'work':
      case 'inbox':
      case 'message':
      case 'agent':
      case 'steer':
      case 'codex_start': return this.work.call(parsed as WorkRequest, requestOptions.signal);
      case 'schedule': return this.work.schedule(parsed as ScheduleRequest, requestOptions.signal);
      case 'antigravity_list':
      case 'antigravity_status':
      case 'antigravity_read': return this.readAntigravity(name, parsed as AntigravityRequest);
      case 'codex_list': return this.codex.list(parsed as CodexListRequest);
      case 'codex_status': return this.codex.status(parsed as CodexStatusInput);
      case 'codex_read': return this.codex.read(parsed as CodexReadRequest);
      case 'codex_send':
      case 'codex_resume': return this.codex.control(name, parsed as CodexSendRequest, requestOptions.signal);
      case 'codex_stop': return this.codex.control(name, parsed as CodexStopRequest, requestOptions.signal);
      case 'codex_watch': return this.codex.watch(parsed as CodexWatchRequest);
      case 'browser_use': return this.browser.call(parsed as BrowserRequest, requestOptions.signal);
      case 'computer_use': return this.desktop.call(parsed as DesktopRequest, requestOptions.signal);
      case 'context': {
        const request = parsed as ContextRequest;
        if(this.bot && request.action==='open' && !('mode' in request))throw new UnionError('WORK_REQUIRED','Use Work mode.');
        if ('mode' in request && request.chat_only) return this.work.open(request, requestOptions.signal, this.bot);
        const result='mode' in request ? await this.work.open(request, requestOptions.signal, this.bot) : this.state.context(request);
        if(request.action!=='open')return this.withUpdate(result);
        // Configuration facts for this process only. Never probe a provider or expose paths/identity here.
        const status=(registered:boolean,configured:boolean,next:string)=>({registered,configured,...(!configured&&{next})});
        return this.withUpdate({...result,provider_status:{
          codex_desktop:status(!!this.tools.codex_read,this.providers.codex_desktop,'Channel settings → providers: set the trusted Desktop caller thread; never infer it from another session.'),
          codex_daemon:status(!!this.tools.codex_read,this.providers.codex_daemon,'Channel settings → providers: set both the existing daemon home and executable.'),
          antigravity:status(!!this.tools.antigravity_read,this.providers.antigravity,'Persisted history is not enabled for this channel. Only the owner can opt in via its launch settings.'),
          ego_browser:status(!!this.tools.browser_use,this.providers.ego_browser,'Select and confirm the installed Ego executable in this channel’s setup or provider settings.'),
          skills:{registered:!!this.tools.discover,explicit_sources:this.state.skillSources.length,catalog:'not_scanned',next:'Use discover(kind="skills") for project sources; configure UNION_MCP_SKILL_SOURCES in this channel launcher if needed.'},
          note:'Configured is not a connectivity check. A client may expose fewer tools than this server.'
        }});
      }
      case 'read': {
        const read = parsed as ReadRequest;
        if (read.source.kind === 'document' && read.source.doc_id.startsWith('mcp_instructions:')) {
          this.mcp.prepareInstructions(read.context_id, read.source.doc_id);
        }
        return this.files.read(read);
      }
      case 'search': return this.files.search(parsed as SearchRequest);
      case 'write': return this.files.write(parsed as WriteRequest);
      case 'edit': return this.files.edit(parsed as EditRequest);
      case 'run': return this.runs.run(parsed as RunRequest);
      case 'job': {
        const job = parsed as JobRequest;
        if (job.action === 'image') return this.browser.image(job.job_id, job.index);
        if (this.codex.watches.handles(job)) return this.codex.watches.job(job);
        const { owner, store } = this.state;
        if (job.action === 'cancel') {
          const cancelled = await this.browser.cancelQueued(job.job_id);
          if (cancelled) return cancelled;
        }
        let native = job;
        if ((job.action === 'status' || job.action === 'read') && job.wait_ms > 0) {
          const jobId = job.action === 'read' ? job.job_id : job.job_id ?? (job.operation_id ? store.getOperation(owner, job.operation_id)?.job_id : undefined);
          const queued = jobId ? this.browser.waitQueued(jobId, job.wait_ms) : undefined;
          if (queued) {
            await queued;
            native = { ...job, wait_ms: 0 };
          }
        }
        const ret = await this.jobs.job(native);
        const op = typeof ret.operation_id === 'string' ? store.getOperation(owner, ret.operation_id)
          : job.job_id ? store.getOperation(owner, store.getJob(owner, job.job_id)?.operation_id ?? '') : undefined;
        if (job.action === 'read' && op?.error) return { ...ret, error: op.error };
        if (op?.tool === 'browser_use.run') {
          if (job.action === 'status') return this.browser.receipt(op);
          if (job.action === 'cancel') return { ...ret, round_state: op.result?.round_state, automatic_retry_safe: false };
        }
        return ret;
      }
      case 'discover': return this.discover(parsed as DiscoverRequest);
      case 'mcp': return this.mcp.call(parsed as McpRequest, requestOptions);
      case 'task_close': {
        const request = parsed as TaskCloseRequest;
        const context = this.state.getContext(request.context_id, true);
        const wasActive = context.state === 'active';
        const [result, observations, queued] = await Promise.all([
          this.jobs.close(request),
          this.codex.watches.closeContext(request.context_id, request.owned_jobs === 'cancel'),
          request.owned_jobs === 'cancel' ? this.browser.cancelContextQueue(request.context_id) : [],
          this.desktop.closeContext(request.context_id),
        ]);
        const canceledQueued = new Set(queued.map(job => job.job_id));
        const jobs = (result.owned_jobs as { job_id: string }[]).map(job => canceledQueued.has(job.job_id)
          ? { job_id: job.job_id, disposition: 'cancelled', status: 'cancelled', stop_observed: false }
          : job);
        if (wasActive && !jobs.length && !observations.length) this.work.returnUnused(context.work);
        const closed = { ...result, owned_jobs: [...jobs, ...observations] };
        return context.work?.receiver?.chat ? closed : this.withUpdate(closed);
      }
    }
  }

  private async readAntigravity(tool: AntigravityTool, request: AntigravityRequest): Promise<Record<string, unknown>> {
    if (!this.state.antigravity) throw new UnionError('INVALID_ARGUMENT', 'Unknown tool.');
    const required = ['guide:antigravity'];
    const context = this.state.getContext(request.context_id), revision = context.scopeRevision;
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, undefined, undefined, required), required);
    if (this.state.beforeStart) await this.state.beforeStart();
    const current = this.state.getContext(context.id);
    if (current.scopeRevision !== revision) throw new UnionError('SCOPE_CHANGED', 'The context changed before the history query started.');
    this.state.docs.assertReady(current, this.state.docs.synchronize(current, undefined, undefined, required), required);
    return this.state.antigravity.call(tool, request);
  }

  private discover(request: DiscoverRequest): Record<string, unknown> {
    const context = this.state.getContext(request.context_id);
    const query = request.query?.toLocaleLowerCase() ?? '';
    if (request.ids && (request.id !== undefined || request.query !== undefined ||
        !['tools', 'schema'].includes(request.kind) || request.ids.some(name => !Object.hasOwn(this.tools, name)))) {
      throw new UnionError('INVALID_ARGUMENT', 'Use ids alone with tools or schema and exact tool names.');
    }
    if (request.kind === 'skills') return this.state.docs.discoverSkills(context, request, query);
    if (request.kind === 'servers') return this.mcp.discover(request, query);
    const tools = Object.entries(this.tools).filter(([name, definition]) => (!request.ids || request.ids.includes(name)) && (!request.id || request.id === name) && `${name} ${definition.description}`.toLocaleLowerCase().includes(query))
      .map(([name, definition]) => ({ name, description: definition.description, inputSchema: z.toJSONSchema(definition.schema, { io: 'input' }), annotations: { readOnlyHint: definition.readOnly, destructiveHint: definition.destructive, openWorldHint: 'openWorld' in definition ? definition.openWorld : true } }));
    return { kind: request.kind, catalog_revision: 'union-mcp-' + packageVersion, tools };
  }

}
