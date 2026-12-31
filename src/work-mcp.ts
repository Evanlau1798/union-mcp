import {recordPickup,type Pickup} from './work-timing.js';
import {recordRpcPickup} from './bot-rpc-timing.js';
import { redactCliArgs, redactCliString } from './telemetry-display-redact.js';
import { acceptChat, chatDenied, chatPage, chatWaitUntil, checkChat, idleChatLimit, openChat, offerChatReply, offerStandby, takeChatReply, yieldIdleChat } from './work-chat-scope.js';
import { randomUUID } from 'node:crypto';
import type { ContextRequest, ToolName } from './contracts.js';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import type { ContextState, HostState } from './host-state.js';
import { absolutePath, directoryPath } from './native.js';
import type { ScheduleRequest, WorkRequest } from './work-mcp-contracts.js';
import type { WorkStore } from './work-store.js';
import { recordRetrieval } from './work-receipts.js';
import { recordEventRead } from './work-events-monitor.js';
import { recordInboxExit, returnUnused, take, toolStarted, toolFinished, type Receiver } from './work-handling.js';
import {mainWaitUntil,offerMainReply,offerMainStandby,replyInboxResult,takeMainReply,takeMainResume,type MainWait,type ReplyOffer} from './work-main-standby.js';

export type WorkBinding = {
  actor: string; token: string; taskId?: string; connection?: string; generation?: number;
  mainWait?: MainWait;
  deliveryRoom?: string; avatarTaskId?: string; receiver?: Receiver; acted?: boolean;
};
function receiverFor({connection,generation}:WorkBinding):Receiver {
  return {owner:randomUUID(),catchUp:!!connection,connection,generation};
}
type Row = Record<string, unknown>;

// Put routing and any reply window before the large manifest and inline guides in MCP text.
function inboxResult({context_id,...context}:Row,work:Row,work_hint:number):Row {
  return {context_id,work,work_hint,...context};
}
const active = new Set(['queued', 'running', 'waiting']);
const authError = () => new UnionError('WORK_AUTH', 'Open a new Work context with a valid pairing.');
const disabled = () => new UnionError('WORK_DISABLED', 'Work requires an explicitly configured local preview database.');

function assignment(snapshot: Row, actor: string, requested?: string): string | undefined {
  const tasks = (snapshot.tasks as Row[]).filter(t => t.agent_id === actor && active.has(String(t.status)));
  if (requested && !tasks.some(t => t.id === requested)) {
    throw new UnionError('INVALID_ARGUMENT', 'Select an active task assigned to this agent.');
  }
  return requested ?? (tasks.length === 1 ? String(tasks[0].id) : undefined);
}

function publicStatus(data?: Row) {
  if (data?.pending) return 'pending';
  if (data?.denied) return 'denied';
  if (!data || data.isError || data.all_succeeded === false || data.error ||
      data.round_state === 'not-sent' || data.action_state === 'not-sent') return 'failed';
  if (data.round_state === 'unknown' || data.action_state === 'unknown') return 'unknown';
  if (typeof data.status === 'string' && ['queued', 'running', 'waiting', 'failed', 'unknown', 'stopped', 'cancelled', 'timed_out', 'orphaned'].includes(data.status)) {
    return data.status;
  }
  if (typeof data.exit_code === 'number' && data.exit_code !== 0) return 'failed';
  return 'completed';
}

function summary(tool: ToolName, data?: Row) {
  if (tool === 'search' && Array.isArray(data?.matches)) return `${data.matches.length} matches`;
  if (tool === 'run' && Number.isSafeInteger(data?.exit_code)) return `exit code ${data?.exit_code}`;
  if (tool === 'discover' && Array.isArray(data?.tools)) return `${data.tools.length} tools`;
  if (tool === 'read') return 'Read local data';
  if (tool === 'write') return 'Write a file';
  if (tool === 'edit') return 'Replace text in a file';
  if (tool === 'run') return 'Run a native process';
  return tool.replaceAll('_', ' ');
}

function changesState(tool: ToolName, args: Row) {
  switch (tool) {
    case 'write': case 'edit': case 'run': case 'codex_send': case 'codex_resume': case 'codex_stop': return true;
    case 'browser_use': return args.action === 'run';
    case 'computer_use': return 'operation_id' in args;
    case 'mcp': return ['connect', 'call', 'close'].includes(String(args.action));
    case 'job': return args.action === 'cancel' || args.action === 'input';
    default: return false;
  }
}

export class WorkMcp {
  private store?: WorkStore;
  private links?: typeof import('./work-connections.js');
  private path?: string;

  constructor(private readonly state: HostState) {}

  close() {
    if(!this.store)return;
    try{
      const abandon=this.store.db.prepare("UPDATE work_handling SET tools=0,uncertain=1 WHERE owner=? AND tools>0");
      for(const {work} of this.state.contexts.values())if(work?.receiver)abandon.run(work.receiver.owner);
    }finally{
      this.store.close();
      this.store=undefined;
    }
  }

  context(tool: ToolName, args: Row) {
    if (!this.store) return;
    const { store, owner, contexts } = this.state;
    const context = contexts.get(args.context_id as string);
    if (tool !== 'job') return context;
    const id = args.job_id as string | undefined;
    const op = id?.startsWith('watch:') ? id.slice(6) : !id ? args.operation_id as string : undefined;
    const record = op ? store.getOperation(owner, op) : undefined;
    const jobId = id ?? record?.job_id;
    const origin = jobId ? store.getJob(owner, jobId)?.context_id : undefined;
    const jobContext = contexts.get(origin ?? record?.result?.context_id as string);
    if (args.action === 'input' && jobContext?.work && jobContext !== context) {
      throw new UnionError('WORK_REQUIRED', 'Use the job’s own Work context for input.');
    }
    return context ?? jobContext;
  }

  async authorize(context: ContextState, tool: ToolName, args: Row, signal?: AbortSignal) {
    this.state.getContext(context.id);
    const binding = context.work!;
    this.authenticate(binding);
    if (binding.receiver?.chat) chatDenied();
    if (!['context','discover'].includes(tool)) binding.acted = true;
    if (!changesState(tool, args)) {
      if (binding.receiver && !['context','discover','job'].includes(tool))
        toolStarted(this.store!.db,binding.actor,binding.receiver,()=>this.authenticate(binding));
      return;
    }
    const id = args.operation_id ?? (tool === 'job' && args.action === 'cancel' ? args.job_id : undefined);
    if (!id) throw new UnionError('INVALID_ARGUMENT', 'Provide a stable operation_id in Work mode.');
    const scope = context.scopeRevision;
    const decision = await this.boundCall(binding, {
      action: 'authorize', operation_id: 'native-' + sha256(JSON.stringify([context.id, scope, tool, id])),
      tool, digest: sha256(JSON.stringify(args)),
      summary: args.action ? `${summary(tool)} · ${args.action}` : summary(tool),
    }, signal);
    if (decision.pending === true) return { pending: true, id: decision.id,
      next_action: 'After approval, repeat the exact same arguments and operation_id (same job_id for cancellation).' };
    if (decision.denied === true) return { denied: true };
    if (decision.authorized !== true) throw new UnionError('WORK_DENIED', 'Missing Work authorization.');
    const current = this.state.getContext(context.id);
    if (current.scopeRevision !== scope) throw new UnionError('SCOPE_CHANGED', 'Work scope changed during authorization.');
    this.authenticate(binding);
    if (binding.receiver) toolStarted(this.store!.db,binding.actor,binding.receiver,()=>this.authenticate(binding));
  }

  private authenticate({ token, actor: expected, connection, generation }: { token: string; actor?: string; connection?: string; generation?: number }) {
    if (!this.store || this.path !== process.env.UNION_MCP_WORK_DB) throw disabled();
    try {
      if (connection !== undefined) {
        if (!expected || expected === 'user' || !this.links?.paired(this.store.db, expected, connection, generation)) throw authError();
        return expected;
      }
      const actor = this.store.authenticate(token);
      if (!actor || actor === 'user' || (expected && actor !== expected)) throw authError();
      return actor;
    } catch { throw authError(); }
  }

  private received(actor: string, result: Row, pickup?:Pickup, receiver?:Receiver) {
    const ids = (result.messages as Row[]).map(m => Number(m.id));
    recordRetrieval(this.store!.db, actor, ids);
    recordEventRead(this.store!.db, actor, ids);
    if(pickup)recordPickup(this.store!.db,actor,ids,pickup,receiver?.generation,receiver?.connection);
  }

  private collect(binding:WorkBinding, input:Row, pickup:Pickup, signal?:AbortSignal, ready?:(page:Row)=>void, permitted?:()=>boolean) {
    const store=this.store!,db=store.db;
    const receiver=binding.receiver??=receiverFor(binding);
    db.exec('BEGIN IMMEDIATE');
    try {
      signal?.throwIfAborted();
      const actor=this.authenticate(binding);
      if(permitted && !permitted()) return {standby_ended:true};
      const page=store.deliveryView(actor,input,!ready,permitted?{...receiver,continuation:true}:receiver);
      if(receiver.task && !page.tasks.some(t=>t.id===receiver.task)) throw authError();
      // An exact task notification narrows subsequent waits even without an explicit work_task_id.
      const linked=page.messages[0]?.task_id;
      if(ready && receiver.exact && receiver.catchUp && typeof linked==='string')receiver.task??=linked;
      if(page.messages.some(m=>m.sender_id==='automation')){
        if(!receiver.connection||page.messages.length!==1)chatDenied();
        receiver.chat??={after:0,canReply:false};
        receiver.chat.automated=true;
        if('delivery' in page&&page.delivery)Object.assign(page.delivery,{scope:'reply_only'});
      }
      if (receiver.chat) acceptChat(receiver.chat,page);
      ready?.(page);
      if (page.messages.length && !receiver.task && receiver.connection && !receiver.chat?.automated && !receiver.chat?.direct) {
        const grant=this.links?.replyWaitGrant(db,actor);
        if(!receiver.chat)offerMainReply(db,binding,page,grant,!!permitted);
        else offerChatReply(db,actor,receiver.chat,page,grant);
      }
      const ids=page.messages.map(m=>Number(m.id));
      take(db,actor,receiver.owner,ids);
      this.received(actor,page,pickup,receiver);
      db.exec('COMMIT');
      recordRpcPickup(actor,ids,pickup,receiver.connection,receiver.generation);
      if(receiver.chat)return chatPage(page,!!ready,receiver.chat);
      if(ready)return page;
      const {me,tasks,...result}=page;
      return result;
    }finally{if(db.isTransaction)db.exec('ROLLBACK')}
  }

  returnUnused(binding?: WorkBinding) {
    if (!binding?.connection || !this.store || binding.taskId || !binding.receiver || binding.receiver.task) return;
    const actor = this.authenticate(binding);
    recordInboxExit(this.store.db,actor,binding.receiver.owner);
    if(!binding.acted)returnUnused(this.store.db, actor, binding.receiver.owner, binding.connection, binding.generation);
  }

  private boundCall(binding: WorkBinding, input: Row, signal?: AbortSignal) {
    if (!['snapshot','read_chat','image','read_attachment'].includes(String(input.action))) binding.acted = true;
    // Revocation may commit while the caller is waiting for the SQLite write lock.
    const guard = () => this.authenticate(binding);
    return this.store!.call(binding.actor, input, signal, false, guard,binding.receiver?.owner??'');
  }

  async open(request: Extract<ContextRequest, { mode: 'work' }>, signal?: AbortSignal, bot?: { actor: string; id: string; generation?: number }) {
    const started=Date.now();
    const path = process.env.UNION_MCP_WORK_DB;
    if (!path?.trim()) throw disabled();
    if (!this.store) {
      const { WorkStore } = await import('./work-store.js');
      if (path !== process.env.UNION_MCP_WORK_DB) throw disabled();
      this.store ??= new WorkStore(path);
      this.path = path;
    }
    if (bot) this.links ??= await import('./work-connections.js');
    const token = bot ? '' : request.work_token ?? '';
    const connection = bot?.id;
    const generation = bot?.generation;
    const actor = this.authenticate({ token, actor: bot?.actor, connection, generation });
    const scope=this.store.taskScope(actor);
    if(scope&&request.work_task_id&&scope!==request.work_task_id)throw authError();
    const { inbox_message_id, inbox_wait_ms, inbox_standby_ms } = request;
    if(inbox_standby_ms!==undefined&&!request.chat_only)chatDenied();
    let inbox_after=request.inbox_after??(scope&&inbox_message_id===undefined?0:undefined);
    const binding: WorkBinding = { actor, token, connection, generation };
    if(inbox_after!==undefined||inbox_message_id!==undefined||request.chat_only)
      binding.receiver={...receiverFor(binding),task:scope??request.work_task_id,exact:inbox_message_id!==undefined};
    if(request.chat_only)inbox_after=openChat(this.store.db,actor,binding.receiver!,request,started,
      inbox_standby_ms?this.links?.replyWaitGrant(this.store.db,actor):undefined);
    const chat=binding.receiver?.chat;
    const permitted=chat?.session?()=>this.waitUntil(actor,chat.grant,chat.session?.until,chat)>0:undefined;
    if (inbox_wait_ms !== undefined) {
      if (inbox_after === undefined || inbox_message_id !== undefined)
        throw new UnionError('INVALID_ARGUMENT', 'Use inbox_wait_ms with inbox_after only.');
      const validate = () => this.authenticate({ token, actor, connection, generation });
      const poll=await this.store.wait(actor, { after: inbox_after, wait_ms: inbox_wait_ms }, signal, bot ? validate : undefined,binding.receiver,{source:'open',permitted});
      validate();
      if(binding.receiver?.chat?.direct && !(poll.messages as Row[]).length){
        signal?.throwIfAborted();
        const context=this.state.context({...request,cwd:process.cwd()},binding);
        const offer=permitted&&!poll.already_waiting?offerStandby(binding.receiver.chat,permitted()&&!poll.standby_ended):{};
        return {...context,work:{me:actor,messages:[],already_waiting:poll.already_waiting,...offer}};
      }
      if (poll.already_waiting) {
        signal?.throwIfAborted();
        const work_hint=this.store.hint(actor);
        const context=this.state.context(request,binding);
        return inboxResult(context,{me:actor,...poll},work_hint);
      }
    }
    if(binding.receiver){
      let opened!:Row;
      const work:Row=this.collect(binding,{inbox_after,inbox_message_id},{started,path:inbox_wait_ms?'open_wait':'open'},signal,page=>{
        if(permitted&&!permitted())chatDenied();
        if (binding.receiver?.chat) {
          opened=this.state.context({...request,cwd:process.cwd()},binding);
          return;
        }
        const assigned=assignment(page,actor,request.work_task_id);
        const relevant=!bot||request.work_task_id||(page.messages as Row[]).some(m=>m.task_id===assigned);
        if(relevant)binding.taskId=binding.avatarTaskId=assigned;
        if(inbox_message_id!==undefined)binding.deliveryRoom=String((page.delivery as Row|undefined)?.room_id??'');
        opened=this.state.context(request,binding);
      });
      if (bot) this.links!.recordFirstOpen(this.store.db,bot.id,generation);
      if (binding.receiver.chat) return {...opened,...(work.reply_next?{next_action:work.next_action}:{}),work};
      const work_hint = this.store.hint(actor,binding.receiver.task);
      return inboxResult(opened,work,work_hint);
    }
    // Opening an ordinary tool session must not read private chats, take a delivery
    // or associate an unrelated file operation with the Bot's only active task.
    if (bot && !request.work_task_id) {
      signal?.throwIfAborted();
      this.authenticate(binding);
      const work_hint = this.store.hint(actor);
      const context = this.state.context(request, binding);
      this.links!.recordFirstOpen(this.store.db, bot.id, generation);
      return { ...context, work: { me: actor, inbox_checked: false }, work_hint };
    }
    const work = await this.store.call(actor, { action: 'snapshot', inbox_after, inbox_message_id }, signal);
    const taskId = assignment(work, actor, request.work_task_id);
    binding.taskId=binding.avatarTaskId=taskId;
    signal?.throwIfAborted();
    if (bot) this.authenticate(binding);
    const work_hint = this.store.hint(actor);
    const context = this.state.context(request, binding);
    this.received(actor, work);
    if (bot) this.links!.recordFirstOpen(this.store.db,bot.id,generation);
    return { ...context, work, work_hint };
  }

  async schedule({ context_id, ...input }: ScheduleRequest, signal?: AbortSignal): Promise<Row> {
    const context = this.state.getContext(context_id);
    const binding = context.work;
    if (!binding || !this.store) throw new UnionError('WORK_REQUIRED', 'Open a paired Work context first.');
    this.authenticate(binding);
    if (binding.receiver?.chat) chatDenied();
    if (binding.taskId || binding.avatarTaskId || binding.receiver?.task || binding.connection === undefined)
      throw new UnionError('WORK_DENIED', 'Schedule management requires an unrestricted paired Bot connection.');
    this.state.docs.assertReady(context, this.state.docs.synchronize(context));
    signal?.throwIfAborted();
    if (!['preview', 'list', 'get', 'history'].includes(input.action)) binding.acted = true;
    const [{ schedule }, { ScheduleError }, { ClockError }] = await Promise.all([
      import('./scheduler/agent.js'), import('./scheduler/errors.js'), import('./scheduler/calendar.js'),
    ]);
    try {
      const result = schedule(this.store.db, binding, input);
      this.authenticate(binding);
      return result;
    } catch (error) {
      if (error instanceof ScheduleError) {
        const code = error.status === 403 ? 'WORK_DENIED' : error.status === 404 ? 'NOT_FOUND'
          : error.status === 429 ? 'LIMIT_REACHED' : error.status === 409 ? 'CONFLICT' : 'INVALID_ARGUMENT';
        throw new UnionError(code, error.code);
      }
      if (error instanceof ClockError) throw new UnionError('INVALID_ARGUMENT', error.code, error.offsets ? { offsets: error.offsets } : {});
      throw error;
    }
  }

  async call({ context_id, ...input }: WorkRequest, signal?: AbortSignal): Promise<Row> {
    const started=Date.now();
    const context = this.state.getContext(context_id);
    const binding = context.work;
    if (!binding || !this.store) throw new UnionError('WORK_REQUIRED', 'Open a paired Work context first.');
    const actor = this.authenticate(binding);
    if (binding.receiver?.chat) checkChat(binding.receiver.chat,input,()=>idleChatLimit(this.store!.db,actor,binding.receiver!)>20000);
    let target: string | undefined;
    if (input.action === 'codex_start') {
      target = directoryPath(absolutePath(input.cwd, context.cwd));
      this.state.checkScope(context, target);
      input.cwd = target;
    }
    if (!binding.receiver?.chat) this.state.docs.assertReady(context, this.state.docs.synchronize(context, target));
    if(input.action==='get')return this.collect(binding,input,{started,path:'get'},signal);
    if (input.action === 'wait') return this.wait(context,binding,started,input,signal);
    if (input.action === 'delegate' && input.task_id !== binding.taskId) {
      throw new UnionError('INVALID_ARGUMENT', 'Open the parent task context before delegating.');
    }
    if (input.action === 'pair') {
      if (input.parent_id && input.parent_id !== actor) throw new UnionError('INVALID_ARGUMENT', 'Use your own agent ID.');
      input.parent_id = actor;
    }
    if (input.action === 'room_avatar' && binding.deliveryRoom !== undefined && input.room_id !== binding.deliveryRoom) {
      throw new UnionError('INVALID_ARGUMENT', 'Use the group of the requested delivery.');
    }
    const {replayed,...result} = await this.boundCall(binding, input.action === 'room_avatar' && binding.avatarTaskId
      ? { ...input, task_id: binding.avatarTaskId } : input, signal);
    if (binding.connection !== undefined) this.authenticate(binding);
    if (input.action === 'read_chat' || input.action === 'snapshot') {
      signal?.throwIfAborted();
      this.received(actor, result);
    }
    if (input.action === 'image') {
      return { content: [{ type: 'image', data: result.data, mimeType: result.mimeType }] };
    }
    if (input.action === 'snapshot' && !binding.taskId&&!binding.receiver) binding.taskId = assignment(result, actor);
    if (input.action === 'task' && input.agent_id === actor && !binding.taskId && typeof result.task_id === 'string') {
      binding.taskId = result.task_id;
    }
    if (input.action === 'report' && !result.pending) {
      binding.avatarTaskId ??= input.task_id;
      if (input.status && !active.has(input.status)) {
        if (binding.taskId === input.task_id) binding.taskId = undefined;
      } else binding.taskId ??= input.task_id;
    }
    if (input.action === 'pair' && result.agent_id && input.task_id === binding.taskId) binding.taskId = undefined;
    // Finishing or transferring a task must never broaden avatar permissions in this context.
    binding.avatarTaskId ??= binding.taskId;
    const chat=binding.receiver?.chat;
    if (input.action==='send' && input.ack_reply && result.message_id && !replayed &&
        this.state.contexts.get(context.id)===context && !chat?.automated) {
      const db=this.store.db,grant=this.links?.replyWaitGrant(db,actor);
      const main=chat?undefined:takeMainReply(binding,input),mainUntil=main?mainWaitUntil(db,binding,main,grant):0;
      const until=chat?takeChatReply(chat,input,Number(result.message_id),grant):main?.until;
      if(signal?.aborted||main&&!mainUntil)return result;
      if(chat?.session&&!input.reply_wait_ms)return {...result,...offerStandby(chat,this.waitUntil(actor,chat.grant,chat.session.until,chat)>0)};
      if(main&&!input.reply_wait_ms)return {...result,...offerMainStandby(binding,main,0,mainUntil)};
      if(input.reply_wait_ms&&until!==undefined){
        const inbox=await this.wait(context,binding,started,{after:chat?.after??0,wait_ms:input.reply_wait_ms},signal,Number(result.message_id),until,main);
        return replyInboxResult(result,inbox,!!chat&&!chat.session);
      }
    }
    return result;
  }

  private waitUntil(actor:string,expected?:string|null,until?:number,chat?:Receiver['chat']){
    const db=this.store!.db;
    if(!expected||!until||Date.now()>=until||expected!==this.links?.replyWaitGrant(db,actor))return 0;
    if(chat)return chatWaitUntil(db,actor,chat,until);
    return db.prepare("SELECT 1 FROM work_silent WHERE actor=? AND room=''").get(actor)?0:until;
  }

  private async wait(context:ContextState,binding:WorkBinding,started:number,input:Row,signal?:AbortSignal,replyId?:number,
    until=binding.receiver?.chat?.resumeUntil,main?:ReplyOffer):Promise<Row>{
    const checkContext=()=>{
      if (signal?.aborted) throw new UnionError('WORK_CANCELLED', 'Inbox wait cancelled.');
      if (!this.store || this.path !== process.env.UNION_MCP_WORK_DB) throw disabled();
      if (this.state.contexts.get(context.id) !== context) throw new UnionError('SCOPE_CHANGED', 'Work scope changed during the inbox wait.');
      if (context.state !== 'active' || this.state.now() >= context.expiresAt) this.state.getContext(context.id);
    };
    const guard=()=>{
      checkContext();
      if (binding.connection !== undefined) this.authenticate(binding);
    };
    const receiver=binding.receiver??=receiverFor(binding);
    const chat=receiver.chat;
    if(!chat&&binding.mainWait&&replyId===undefined&&input.standby_until===undefined){
      const db=this.store!.db,resume=takeMainResume(db,binding,this.links?.replyWaitGrant(db,binding.actor));
      if(resume===null)return {messages:[],standby_ended:true};
      main=resume;
      until=main?.until;
    }
    const gated=until!==undefined||!!chat||replyId!==undefined;
    // Consume the continuation before yielding. A cancelled or concurrent wait cannot claim its successor.
    if(chat){delete chat.resumeUntil;delete chat.resumeWaitMs;}
    const activeUntil=()=>main?mainWaitUntil(this.store!.db,binding,main,this.links?.replyWaitGrant(this.store!.db,binding.actor)):
      this.waitUntil(binding.actor,chat?.grant,until,chat);
    const permitted=()=>activeUntil()>Date.now();
    if(gated){
      const remaining=activeUntil()-Date.now();
      if(remaining<=0)return {messages:[],standby_ended:true};
      if(chat?.session)input={...input,after:Math.max(Number(input.after),chat.session.floor)};
      const limit=chat&&replyId===undefined?idleChatLimit(this.store!.db,binding.actor,receiver):20000;
      // On restored fallback with no time left, still check for a same-room delivery unless another waiter holds the lease.
      if(!limit&&this.store!.db.prepare('SELECT 1 FROM work_waiting WHERE actor=? AND until>?').get(binding.actor,Date.now()))
        return {messages:[],cursor:input.after,already_waiting:true};
      input={...input,wait_ms:Math.max(0,Math.min(Number(input.wait_ms),limit,remaining))};
    }
    let nextNativeCheck=0;
    const yieldIfIdle=chat?.offer&&!chat.session?(atDeadline:boolean)=>{
      const now=performance.now();
      if(!atDeadline&&now<nextNativeCheck)return false;
      nextNativeCheck=now+1000;
      return yieldIdleChat(this.store!.db,binding.actor,chat,receiver);
    }:undefined;
    const result=await this.store!.wait(binding.actor,input,signal,guard,gated?{...receiver,continuation:true}:receiver,gated?
      {source:replyId?'reply':'wait',replyId,permitted,yieldIfIdle}:undefined).finally(guard);
    if(result.standby_ended||result.already_waiting)return result;
    // task_close can run between the promise's finally callback and this continuation.
    checkContext();
    const page=this.collect(binding,input,{started,path:replyId?'reply_wait':'wait'},signal,undefined,gated?permitted:undefined);
    const active_until=gated&&Array.isArray(page.messages)&&!page.messages.length?activeUntil():0,now=Date.now();
    if(active_until>now){
      const limit=chat?idleChatLimit(this.store!.db,binding.actor,receiver,replyId===undefined?Number(input.wait_ms):undefined):20000;
      if(!limit)return {messages:[],standby_ended:true};
      const wait_ms=Math.min(20000,active_until-now);
      if(main)return {...page,active_until,wait_ms,...offerMainStandby(binding,main,Number(input.after),active_until)};
      if(chat)return {...page,...offerStandby(chat,true,active_until,limit,context.id)};
    }
    return page;
  }

  async finish(binding: WorkBinding, tool: ToolName | undefined, data?: Row, args?: Row): Promise<Row | undefined> {
    const verified = binding.connection !== undefined && data ? this.authenticate(binding) : undefined;
    if ((!binding.token && binding.connection === undefined) || !this.store) return data;
    let receipt = data;
    try {
      const actor = verified ?? this.authenticate(binding);
      if(tool&&binding.receiver&&!['context','discover'].includes(tool)&&!data?.pending&&!data?.denied){
        const receiver=binding.receiver,job=typeof data?.job_id==='string'?data.job_id:undefined;
        const status=publicStatus(data),running=active.has(status);
        let release=tool!=='job'||!!args&&changesState(tool,args);
        if(job&&running&&tool!=='job'){
          const jobs=receiver.jobs??=new Set();
          release=jobs.has(job);
          jobs.add(job);
        }
        if(job&&!running&&receiver.jobs?.delete(job))release=true;
        if(release)toolFinished(this.store.db,actor,receiver.owner,!data||status==='unknown'||status==='orphaned');
      }
      if (data && !binding.receiver?.chat) receipt = { ...data, work_hint: this.store.hint(actor,binding.receiver?.task) };
      if (tool && binding.taskId) {
        const execution = tool === 'run' ? args?.execution as Row | undefined : undefined;
        const detail = execution?.kind === 'program'
          ? redactCliArgs([execution.executable, ...(execution.args as string[] ?? [])])
            .map(arg => typeof arg === 'string' && /^[\w./:\\-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(' ')
          : execution?.kind === 'command' ? redactCliString(String(execution.command)) : undefined;
        await this.boundCall(binding, {
          action: 'report', task_id: binding.taskId, kind: 'tool', operation_id: randomUUID(),
          detail: detail?.slice(0, 16000),
          text: `${tool} · ${publicStatus(data)} · ${summary(tool, data)}`,
        });
      }
    } catch {
      // A failed notification must never turn a completed native operation into a retry.
    }
    return receipt;
  }
}
