import * as z from 'zod/v4';
import { isLocalCodex } from './codex-observation.js';
import { UnionError } from './errors.js';
import { isWithin } from './native.js';
import { redactCliString } from './telemetry-display-redact.js';
import { projectConfig, projectTool, projectTools } from './work-project-tools.js';
import { openCodex } from './work-codex-rpc.js';
import { chatTools } from './work-runtime-chat.js';
import { commandApproval, contextInput, initialize, invalid, itemId, localDirectory, models, sessionText, toolDetail, validate, visible,
  type Emit, type Task } from './work-runtime.js';
export { listWorkModels, type Task } from './work-runtime.js';

type Frame = Record<string, unknown>;
type Active = {
  rpc: ReturnType<typeof openCodex>; threadId: string | null; turnId?: string; emit: Emit;
  interrupt?: Promise<void>; stopped?: boolean;
  compact?: 'preparing' | 'sent'; deadline?: NodeJS.Timeout;
};
const thread = z.object({
  id: z.uuid(), cwd: z.string(), status: z.object({ type: z.enum(['idle', 'notLoaded']) }),
  ephemeral:z.boolean().optional(), environments:z.array(z.unknown()).nullish(),
  kind: z.string().optional(), hostId: z.string().optional(),
});
const session = z.object({
  thread, cwd: z.string(), approvalPolicy: z.enum(['never','on-request']), approvalsReviewer:z.string().optional(), model:z.string().optional(),
  sandbox: z.discriminatedUnion('type', [
    z.object({type:z.literal('dangerFullAccess')}),
    z.object({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
    z.object({ type: z.literal('workspaceWrite'), networkAccess: z.literal(false), writableRoots: z.array(z.string()),
      excludeTmpdirEnvVar: z.literal(true), excludeSlashTmp: z.literal(true) }),
  ]),
});
const turnId = z.string().min(1).max(512);
const inactive = () => new UnionError('CODEX_NOT_ACTIVE', 'The requested Codex turn is not active.');
const input = (text: string) => [{ type: 'text', text, text_elements: [] }];

function verifyThread(value: z.infer<typeof thread>, cwd: string, expected: string | null) {
  if (!isLocalCodex(value) || (expected && value.id !== expected) || localDirectory(value.cwd) !== cwd) throw invalid();
}

// Only publish known error categories. Stderr and patch diagnostics can contain arbitrary file contents.
function diagnostic(value: unknown) {
  if (typeof value !== 'string') return;
  if (/blocked by policy|rejected by policy|approval required/i.test(value)) return 'blocked by policy';
  if (/access (?:is )?denied|permission denied|拒絕存取|存取被拒|os error 5\b/i.test(value)) return 'access denied';
  if (/not found|cannot find|no such file|找不到|os error [23]\b/i.test(value)) return 'not found';
  if (/sandbox/i.test(value)) return 'sandbox error';
  if (/timed? out|timeout/i.test(value)) return 'timeout';
  if (/verification failed|failed to find expected lines/i.test(value)) return 'patch context mismatch';
}

function itemEvent(raw: unknown, emit: Emit, diagnostics?: Map<string, string>, phase?: 'started' | 'completed', cwd?: string,
  onTitle?: Task['onTitle']) {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as Frame;
  function show(kind: string, value: unknown, detail?:string) {
    if (typeof value !== 'string' || !value.trim()) return;
    let text=visible(value);
    if(onTitle && item.type==='agentMessage'){
      text=sessionText(text,onTitle);
      if(!text.trim())return;
    }
    emit({ kind, text, ...(phase && itemId(item.id) ? { item_id:item.id, phase } : {}),
      ...(detail ? {detail} : {}) });
  }
  function operation(kind: string, label: unknown) {
    const summary = typeof label === 'string' && label ? redactCliString(label) : kind;
    if (phase === 'started') {
      show(kind, '[running] ' + summary);
      return;
    }
    const exit = Number.isSafeInteger(item.exitCode) ? item.exitCode : undefined;
    const declined = item.status === 'declined';
    const failed = declined || item.status === 'failed' || item.success === false || (exit !== undefined && exit !== 0);
    const ok = !failed && (item.status === 'completed' || item.success === true || exit === 0);
    const state = declined ? 'declined' : failed ? 'failed' : ok ? 'success' : 'unconfirmed';
    const reason = diagnostic(item.aggregatedOutput) ?? diagnostic((item.error as Frame)?.message ?? item.error)
      ?? (typeof item.id === 'string' ? diagnostics?.get(item.id) : undefined);
    if (typeof item.id === 'string') diagnostics?.delete(item.id);
    const details = [state, exit !== undefined && 'exit ' + exit, failed && reason].filter(Boolean).join(' · ');
    show(kind, '[' + details + '] ' + summary, phase === 'completed' && cwd ? toolDetail(item,cwd) : undefined);
    return !ok;
  }
  switch (item.type) {
    case 'agentMessage':
      if (phase === 'started') return;
      if (item.phase == null) show('message', item.text);
      else if (item.phase === 'commentary') show('commentary', item.text);
      else if (item.phase === 'final_answer' || item.phase === 'final') show('result', item.text);
      break;
    case 'plan': if (phase !== 'started') show('plan', item.text); break;
    case 'commandExecution': return operation('tool', item.command);
    case 'dynamicToolCall':
    case 'collabAgentToolCall': return operation('tool', item.tool);
    case 'fileChange': return operation('file', Array.isArray(item.changes)
      ? item.changes.map(change => change?.path).join('\n') : '');
    case 'mcpToolCall':
      return operation('mcp', typeof item.server === 'string' && typeof item.tool === 'string' ? item.server + '/' + item.tool : '');
    case 'webSearch': show('search', item.query || 'webSearch'); break;
  }
}

export class WorkCodex {
  private readonly active = new Map<string, Active>();
  private readonly closing = new Set<Promise<void>>();
  private closed = false;

  private release(id: string, run: Active, status?: string, text = (run.compact ? 'Codex compaction ' : 'Codex turn ') + status) {
    if (this.active.get(id) !== run) return;
    this.active.delete(id);
    clearTimeout(run.deadline);
    const done = run.rpc.close();
    this.closing.add(done);
    void done.then(() => this.closing.delete(done));
    if (status) run.emit({ kind: 'status', text, status });
  }

  async start(task: Task, emit: Emit): Promise<void> {
    const { id, title, thread_id, model, effort, approve, stream, onStage, compact } = task;
    if (this.closed || !id || !title.trim() || this.active.has(id)) throw inactive();
    const occupied = (target: string) => [process.env.CODEX_THREAD_ID, process.env.UNION_CODEX_CALLER_THREAD_ID,
      ...[...this.active.values()].map(run => run.threadId)].some(value => value?.toLowerCase() === target.toLowerCase());
    if (thread_id !== null && (!z.uuid().safeParse(thread_id).success || occupied(thread_id))) throw invalid();
    const root = task.root ?? process.env.UNION_MCP_WORK_ROOT;
    const cwd = localDirectory(task.cwd);
    const project=task.access==='project',full=task.access==='full';
    const chat=!!task.read && (project||full);
    if(task.access!==undefined && ((!project&&!full)||approve||!task.root||cwd!==task.root||!task.authorized?.()||(full&&thread_id)))throw invalid();
    if (compact && (!project || !thread_id || task.authorized?.(thread_id)!==true)) throw invalid();
    const context = compact ? [] : contextInput(task);
    const approval = approve ? {approvalPolicy:'on-request', approvalsReviewer:'user'} : {approvalPolicy:'never'};
    const write = root !== undefined;
    if (write && !isWithin(cwd, localDirectory(root))) throw invalid();

    // The server may send a complete short turn before returning the turn/start receipt.
    const early: [string, Frame][] = [];
    const messages = new Map<string,{kind:string; text:string; last:number}>();
    const operations = new Set<string>();
    const diagnostics = new Map<string, string>();
    let unconfirmed = false, downgraded = false;
    let onCompact: ((method:string, params:Frame)=>void) | undefined;
    const receive = (method: string, params: Frame) => {
      if (params.threadId !== run.threadId || this.active.get(id) !== run) return;
      if (compact) return onCompact?.(method,params);
      if (!['turn/completed', 'turn/plan/updated', 'item/completed', 'denied',
        ...(stream ? ['item/started','item/agentMessage/delta'] : []),
        'item/fileChange/outputDelta', 'item/commandExecution/outputDelta'].includes(method)) return;
      if (!run.turnId) {
        if (early.length >= 128) throw invalid();
        early.push([method, params]);
        return;
      }
      if (method === 'turn/completed') {
        const turn = params.turn as Frame | undefined;
        if (turn?.id !== run.turnId) return;
        const status = turn.status === 'interrupted' ? 'stopped' : turn.status === 'completed' ? 'completed'
          : turn.status === 'failed' ? 'failed' : 'unknown';
        if (status === 'completed' && (unconfirmed || downgraded || operations.size || run.rpc.awaitingApproval(run.threadId,run.turnId))) {
          const reason = downgraded ? 'read-only sandbox' : 'failed or unconfirmed operations';
          this.release(id, run, 'unknown', 'Codex turn completed with ' + reason + '. Work outcome unverified.');
          return;
        }
        run.stopped = status === 'stopped';
        this.release(id, run, status);
      } else if (params.turnId === run.turnId) {
        if (method.endsWith('/outputDelta') && typeof params.itemId === 'string' && diagnostics.size < 128) {
          const reason = diagnostic(params.delta);
          if (reason) diagnostics.set(params.itemId, reason);
        }
        if (method === 'item/started') {
          const item = params.item as Frame | undefined;
          if (!item || !itemId(item.id)) return;
          if (item.type === 'agentMessage') {
            const kind = item.phase === 'commentary' ? 'commentary'
              : item.phase === 'final_answer' || item.phase === 'final' ? 'result' : undefined;
            if (kind && messages.size < 16) messages.set(item.id,{kind,text:'',last:0});
          } else {
            if (['commandExecution','fileChange','dynamicToolCall','mcpToolCall','collabAgentToolCall'].includes(String(item.type))) {
              operations.add(item.id);
            }
            itemEvent(item,emit,diagnostics,'started');
          }
        }
        if (method === 'item/agentMessage/delta' && itemId(params.itemId) && typeof params.delta === 'string') {
          const msg=messages.get(params.itemId);
          if (!msg || msg.text.length >= 16000) return;
          msg.text += params.delta.slice(0,16000-msg.text.length);
          const now=Date.now();
          if(now-msg.last<100) return;
          // Re-redact the entire prefix and withhold unfinished credentials across chunk boundaries.
          const safe=task.onTitle ? sessionText(visible(msg.text)) : visible(msg.text);
          let end=safe.length;
          while (end && /[A-Za-z0-9_./+=-]/.test(safe[end-1])) end--;
          const text=safe.slice(0,end);
          if(text.trim()){
            msg.last=now;
            emit({kind:msg.kind,item_id:params.itemId,phase:'delta',text});
          }
        }
        if (method === 'item/completed') {
          const key=(params.item as Frame | undefined)?.id;
          if (itemId(key)) {
            messages.delete(key);
            operations.delete(key);
          }
          if (itemEvent(params.item, emit, diagnostics, stream ? 'completed' : undefined, cwd, task.onTitle)) unconfirmed = true;
        }
        if (method === 'denied') {
          unconfirmed = true;
          emit({ kind: 'status', text: 'Codex approval declined.' });
        }
        if (method === 'turn/plan/updated' && Array.isArray(params.plan)) {
          itemEvent({ type: 'plan', text: params.plan.map(entry => entry?.step).join('\n') }, emit);
        }
      }
    };
    onStage?.('initialize');
    const rpc = openCodex(receive, () => this.release(id, run, run.turnId || run.compact==='sent' ? 'unknown' : undefined),
      approve ? async (params, signal, expires) => {
        const active = () => !signal.aborted && !this.closed && this.active.get(id) === run && !run.interrupt &&
          !!run.turnId && run.threadId === params.threadId && run.turnId === params.turnId;
        if (!active()) return false;
        const request = commandApproval(params,cwd,expires);
        return !!request && await approve(request,signal) === true && active();
      } : undefined,project || chat ? (params,beforeReply)=>{
        const active=()=>!!run.threadId && !!run.turnId && params.threadId===run.threadId && params.turnId===run.turnId &&
          !run.interrupt && !this.closed && this.active.get(id)===run && task.authorized?.(run.threadId,true)===true;
        if(!active() || params.namespace!=null)throw invalid();
        if(chat && (params.tool==='read_chat'||params.tool==='read_attachment')){
          beforeReply(active);
          return task.read!(params.tool,params.arguments,beforeReply);
        }
        if(!project)throw invalid();
        return projectTool(cwd,params);
      }:undefined,project);
    const run: Active = { rpc, threadId: thread_id, emit, compact: compact ? 'preparing' : undefined };
    this.active.set(id, run);
    try {
      await initialize(rpc,project||chat);
      onStage?.('model/list');
      const catalog = model !== undefined || effort !== undefined ? await models(rpc) : undefined;
      if (model !== undefined && !catalog?.some(row=>row.model===model)) throw invalid();
      if (thread_id) {
        onStage?.('thread/read');
        const result = await rpc.request('thread/read', { threadId: thread_id, includeTurns: false });
        verifyThread(validate(z.object({ thread }), result).thread, cwd, thread_id);
      }
      onStage?.('config/read');
      const config: Frame = { 'sandbox_workspace_write.writable_roots': [], 'sandbox_workspace_write.network_access': false,
        'sandbox_workspace_write.exclude_tmpdir_env_var': true, 'sandbox_workspace_write.exclude_slash_tmp': true };
      let allowWrite = write;
      if (write && !task.access && process.platform === 'win32') {
        const settings = validate(z.object({ config: z.object({
          windows: z.object({ sandbox: z.string().nullish() }).nullish(), sandbox_mode: z.string().nullish(),
        }) }), await rpc.request('config/read', { cwd, includeLayers: false })).config;
        allowWrite = settings.sandbox_mode !== 'read-only';
        // Without a Windows sandbox Codex silently lowers workspace-write to read-only.
        if (allowWrite && settings.windows?.sandbox == null) config['windows.sandbox'] = 'unelevated';
      }
      const tools=[...(project?projectTools:[]),...(chat?chatTools:[])];
      const base={cwd,...approval,model,...(!thread_id && tools.length?{dynamicTools:tools.map(t=>({type:'function',...t}))}:{})};
      const settings=task.access?validate(z.object({config:z.record(z.string(),z.unknown())}),
        await rpc.request('config/read',{cwd,includeLayers:false})).config:{};
      if(task.access && settings.sandbox_mode==='read-only'){
        onStage?.('read-only policy');
        throw invalid();
      }
      const options = project ? {...base,environments:[],config:projectConfig(settings),
        developerInstructions:'Only use '+tools.map(t=>t.name).join(', ')+'. Read AGENTS.md if present. You cannot run commands. Never claim tests ran.'}
        :full?{...base,sandbox:'danger-full-access',ephemeral:true}
        :{...base,sandbox:allowWrite?'workspace-write':'read-only',config};
      onStage?.(thread_id?'thread/resume':'thread/start');
      if (compact && thread_id && task.authorized?.(thread_id)!==true) throw invalid();
      const receipt = thread_id
        ? await rpc.request('thread/resume', { ...options, threadId: thread_id, excludeTurns: true })
        : await rpc.request('thread/start', options);
      // Detached threads have no executor. Their account's default sandbox is never sent to turn/start.
      onStage?.('thread verification');
      const opened=validate(session.omit({sandbox:true}),receipt);
      verifyThread(opened.thread, cwd, thread_id);
      if (opened.approvalPolicy !== approval.approvalPolicy || (approve && opened.approvalsReviewer !== 'user')
        || (model !== undefined && opened.model !== model)
        || (effort !== undefined && !catalog?.find(row=>row.model===opened.model)?.efforts.includes(effort))) throw invalid();
      const sandbox=project?undefined:validate(session,receipt).sandbox;
      if(full && !opened.thread.ephemeral)throw invalid();
      if(project){
        onStage?.('environment verification');
        // Older servers restore a local environment on resume, even when passed an empty list.
        if(thread_id)await rpc.request('thread/settings/update',{threadId:thread_id,environments:[]});
        const actual=thread_id?validate(z.object({thread}),await rpc.request('thread/read',{threadId:thread_id,includeTurns:false})).thread:opened.thread;
        verifyThread(actual,cwd,opened.thread.id);
        if(actual.environments?.length!==0)throw invalid();
        onStage?.('mcpServerStatus/list');
        validate(z.object({data:z.array(z.object({runtimeStatus:z.literal('disabled')})),nextCursor:z.null()}),
          await rpc.request('mcpServerStatus/list',{threadId:opened.thread.id}));
      }else if((sandbox?.type==='dangerFullAccess')!==full)throw invalid();
      onStage?.('session authorization');
      if (localDirectory(opened.cwd) !== cwd || (!thread_id && occupied(opened.thread.id)) ||
        (!project && sandbox?.type === 'workspaceWrite' && (!allowWrite || sandbox.writableRoots.some(path => !isWithin(localDirectory(path), cwd))))) {
        throw invalid();
      }
      if(task.access&&!task.authorized?.(opened.thread.id))throw invalid();
      run.threadId = opened.thread.id;
      if (compact) {
        if (opened.thread.ephemeral) throw invalid();
        onStage?.('thread/compact/start');
        if (task.authorized?.(run.threadId)!==true) throw invalid();
        if (this.active.get(id)!==run) throw inactive();
        // The empty receipt has no turn ID. Keep compaction separate from steer, tools and approvals.
        let turn: string | undefined, item: string | undefined, completed = false;
        let outcome: string | undefined;
        onCompact = (method,params)=>{
          if (outcome) return;
          const event = params.turn as Frame | undefined;
          if (method==='turn/started' && !turn && event?.status==='inProgress' && itemId(event.id)) {
            turn = event.id;
          } else if (turn && method==='turn/completed' && event?.id===turn) {
            outcome = event.status==='interrupted' ? 'stopped' : event.status==='failed' || event.error!=null ? 'failed'
              : event.status==='completed' && completed ? 'completed' : 'unknown';
          } else if (turn && params.turnId===turn) {
            if (method==='error' && params.willRetry===false) outcome='failed';
            const entry = params.item as Frame | undefined;
            if (entry?.type==='contextCompaction' && itemId(entry.id)) {
              if (method==='item/started' && !item) item=entry.id;
              if (method==='item/completed' && entry.id===item) completed=true;
            }
          }
          if (outcome && run.deadline) this.release(id,run,outcome);
        };
        run.compact='sent';
        const ack = await rpc.request('thread/compact/start',{threadId:run.threadId});
        validate(z.strictObject({}),ack);
        if (this.active.get(id)!==run) throw inactive();
        run.deadline=setTimeout(()=>this.release(id,run,'unknown','Codex compaction timed out. Outcome unknown.'),180000);
        emit({kind:'status',status:'running',thread_id:run.threadId,text:'Codex: compacting context'});
        if (outcome) this.release(id,run,outcome);
        return;
      }
      onStage?.('turn/start');
      const result = await rpc.request('turn/start', {
        threadId: run.threadId, input: [...input(title), ...context], cwd, ...approval, model, effort, ...(project?{environments:[]}:{sandboxPolicy:sandbox}),
      });
      if (this.active.get(id) !== run) throw inactive();
      run.turnId = validate(z.object({ turn: z.object({ id: turnId, status: z.literal('inProgress') }) }), result).turn.id;
      const mode = task.access ?? (sandbox?.type === 'readOnly' ? 'read-only' : 'workspace-write');
      downgraded = !project && write && sandbox?.type === 'readOnly';
      emit({ kind: 'status', status: 'running', thread_id: run.threadId, text: 'Codex: running (' + mode + ')' });
      for (const [method, params] of early) receive(method, params);
      early.length = 0;
    } catch (error) {
      const rejected = error instanceof UnionError && ['CODEX_REQUEST_REJECTED','UNSUPPORTED_CAPABILITY'].includes(error.code);
      this.release(id, run, run.compact==='sent' ? (rejected ? 'failed' : 'unknown') : undefined);
      throw error;
    }
  }

  async steer(id: string, text: string): Promise<void> {
    const run = this.active.get(id);
    if (!run?.turnId || run.interrupt || this.closed || !text.trim()) throw inactive();
    const response = await run.rpc.request('turn/steer', {
      threadId: run.threadId, expectedTurnId: run.turnId, input: input(text),
    });
    if (validate(z.object({ turnId }), response).turnId !== run.turnId) throw invalid();
  }

  async stop(id: string): Promise<void> {
    const run = this.active.get(id);
    if (run?.compact) {
      // There is no interrupt ID in the receipt. Closing cannot prove the server stopped.
      this.release(id,run,run.compact==='sent' ? 'unknown' : 'stopped');
      return;
    }
    if (!run?.turnId) throw inactive();
    run.rpc.cancelApprovals();
    run.interrupt ??= run.rpc.request('turn/interrupt', { threadId: run.threadId, turnId: run.turnId }, 5000)
      .then(result => { validate(z.object({}), result); });
    // An interrupted turn/completed can arrive before the interrupt response.
    try { await run.interrupt; }
    catch (error) {
      if (error instanceof UnionError && error.code === 'CODEX_REQUEST_REJECTED') run.interrupt = undefined;
      if (!run.stopped) throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.active].map(async ([id, run]) => {
      if (run.turnId) await this.stop(id).catch(() => {});
      this.release(id, run, run.turnId || run.compact==='sent' ? 'unknown' : undefined);
    }));
    await Promise.all(this.closing);
  }
}
