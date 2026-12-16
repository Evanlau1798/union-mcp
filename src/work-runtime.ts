import { randomUUID } from 'node:crypto';
import * as z from 'zod/v4';
import { publicTurn } from './codex-observation.js';
import { validImage } from './dashboard-media.js';
import { UnionError } from './errors.js';
import { directoryPath, isWithin } from './native.js';
import { redactCliString } from './telemetry-display-redact.js';
import { openCodex, type BeforeReply } from './work-codex-rpc.js';

type Rpc = ReturnType<typeof openCodex>;
type Approval = { id:string; item_id:string; kind:'command'; text:string; cwd:string; expires_at:number };
export type Task = {
  id:string; title:string; cwd:string; thread_id:string | null; compact?:boolean;
  access?:'project'|'full'; authorized?:(threadId?:string,running?:boolean)=>boolean;
  read?:(tool:string,args:unknown,beforeReply:BeforeReply)=>unknown;
  root?:string; model?:string; effort?:string; context?:string; images?:string[]; stream?:boolean;
  onTitle?:(name:string)=>void;
  onStage?:(stage:string)=>void;
  approve?:(request:Approval, signal:AbortSignal) => Promise<boolean>;
};
export type Emit = (event: {
  text:string; kind?:string; status?:string; thread_id?:string;
  item_id?:string; phase?:'started'|'delta'|'completed'; detail?:string;
}) => void;

export const invalid = () => new UnionError('CODEX_IDENTITY_MISMATCH', 'Cannot confirm the Codex session, working directory or permissions.');
export function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}

export function localDirectory(value: string) {
  // Refuse network shares before a native path lookup can initiate authentication.
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) throw invalid();
  const resolved = directoryPath(value);
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(resolved)) throw invalid();
  return resolved;
}

export async function initialize(rpc: Rpc, experimental=false) {
  const init = validate(z.object({ userAgent: z.string().min(1), codexHome: z.string() }),
    await rpc.request('initialize', { ...(experimental?{capabilities:{experimentalApi:true}}:{}),clientInfo: { name: 'union-mcp-work', version: '1' } }));
  if (directoryPath(init.codexHome) !== rpc.home) throw invalid();
  rpc.send({ method:'initialized' });
}

const slug = z.string().min(1).max(256).regex(/^[A-Za-z0-9._:/-]+$/);
const catalog = z.object({
  data:z.array(z.object({
    model:slug, hidden:z.boolean(), isDefault:z.boolean(), defaultReasoningEffort:slug,
    supportedReasoningEfforts:z.array(z.object({reasoningEffort:slug})),
  })), nextCursor:z.string().min(1).max(8192).nullish(),
});

export async function models(rpc:Rpc) {
  const rows = [];
  let cursor:string | null | undefined;
  for(let page=0;page<8;page++) {
    const result = validate(catalog, await rpc.request('model/list',{cursor,limit:100,includeHidden:false}));
    for(const entry of result.data) {
      if (!entry.hidden) rows.push({
        model:entry.model, efforts:entry.supportedReasoningEfforts.map(e=>e.reasoningEffort),
        isDefault:entry.isDefault, defaultEffort:entry.defaultReasoningEffort,
      });
    }
    cursor=result.nextCursor;
    if(!cursor) return rows;
  }
  throw invalid();
}

async function discover<T>(read:(rpc:Rpc)=>Promise<T>) {
  const rpc = openCodex(()=>{},()=>{});
  try {
    await initialize(rpc);
    return await read(rpc);
  } finally { await rpc.close(); }
}

export async function listWorkModels() {
  return discover(models);
}

export async function workModelAvailability() {
  try {
    return await discover(async rpc=>{
      const {account,requiresOpenaiAuth}=validate(z.object({
        account:z.object({type:z.string().min(1)}).nullable(),requiresOpenaiAuth:z.boolean(),
      }),await rpc.request('account/read',{refreshToken:false}));
      if (requiresOpenaiAuth && !account) return {models:[],status:'signed_out'} as const;
      const rows=await models(rpc);
      return {models:rows,status:rows.length?'ready':'unavailable'} as const;
    });
  } catch {
    return {models:[],status:'unavailable'} as const;
  }
}

const titleMarker='[session-title]';

// Strip metadata only after redacting the whole message, including multi-line credentials.
export function sessionText(text:string,onTitle?:Task['onTitle']){
  const value=text.trimStart();
  if(!onTitle && titleMarker.startsWith(value))return '';
  if(!value.startsWith(titleMarker))return text;
  const end=value.indexOf('\n');
  if(onTitle){
    const name=value.slice(titleMarker.length,end<0?undefined:end).trim();
    if(name && name.length<=100 && !/\[REDACTED|[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(name)){
      try{onTitle(name)}catch{ /* Keep the opening excerpt if metadata cannot be saved. */ }
    }
  }
  return end<0?'':value.slice(end+1);
}

export const maxImages=4, maxImageChars=6*1024*1024;
export function contextInput({context,images=[],onTitle}:Task) {
  const parts = [];
  if (context !== undefined) {
    validate(z.string().max(64000),context);
    if (context.trim()) parts.push({type:'text',text:context,text_elements:[]});
  }
  if(onTitle)parts.push({type:'text',text:`Start your first commentary with a separate line: ${titleMarker} <concise task title in the user's language, at most 36 characters, no secrets>. Then continue normally.`,text_elements:[]});
  if (!Array.isArray(images) || images.length>maxImages) throw invalid();
  let size=0;
  for(const url of images) {
    if(typeof url!=='string' || (size+=url.length)>maxImageChars) throw invalid();
    const match=/^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/]+=*)$/.exec(url);
    if (!match) throw invalid();
    const bytes=Buffer.from(match[2],'base64');
    if(bytes.toString('base64')!==match[2] || !validImage(bytes,match[1])) throw invalid();
    parts.push({type:'image',url});
  }
  return parts;
}

export function visible(text:string) {
  // The closing quote can arrive several deltas later. Never preview a quoted credential suffix.
  text = text.replace(/(?:token|password|passwd|authorization|cookie|secret|api[_-]?key|credential|passphrase)["']?\s*[:=]\s*["'][\s\S]*/i,'[REDACTED]');
  const [message] = publicTurn({id:'',items:[{type:'agentMessage',text:redactCliString(text)}]},16000).messages;
  return message.text.replace(/(?:uw|uevt|uwake)_[a-f0-9]{1,64}/gi,'[REDACTED]');
}

export function itemId(value:unknown):value is string {
  return typeof value==='string' && /^[a-zA-Z0-9._:-]{1,256}$/.test(value);
}

// Regenerate known counters. Neither stderr nor arbitrary tool output is safe to publish.
export function toolDetail(item:Record<string,unknown>,cwd:string) {
  const lines:string[]=[];
  const {durationMs,exitCode,aggregatedOutput}=item;
  if (typeof durationMs==='number' && Number.isSafeInteger(durationMs) && durationMs>=0 && durationMs<=604800000) {
    lines.push('duration: '+durationMs+' ms');
  }
  if (item.type==='commandExecution') {
    if (item.cwd===cwd && cwd.length<=512 && visible(cwd)===cwd && !/[\u0000-\u001f]/.test(cwd)) lines.push('cwd: '+cwd);
    if (Number.isSafeInteger(exitCode)) lines.push('exit '+exitCode);
    if (typeof aggregatedOutput==='string') {
      lines.push('output: '+Buffer.byteLength(aggregatedOutput)+' B');
      const summary=aggregatedOutput.length<=128 &&
        /^# tests (\d{1,6})\r?\n# pass (\d{1,6})\r?\n# fail (\d{1,6})(?:\r?\n)?$/.exec(aggregatedOutput);
      if (summary && Number(summary[1])===Number(summary[2])+Number(summary[3])) {
        lines.push('tests '+Number(summary[1])+' · pass '+Number(summary[2])+' · fail '+Number(summary[3]));
      }
    }
  }
  return lines.join('\n');
}

export function commandApproval(params:Record<string,unknown>,cwd:string,expires_at:number):Approval | undefined {
  const {command,itemId:id,kind,networkApprovalContext,environmentId,availableDecisions} = params;
  if(!itemId(id) || typeof params.cwd!=='string' || (kind!==undefined && kind!=='command')
    || networkApprovalContext!=null || (environmentId!=null && environmentId!=='local') || params.additionalPermissions!=null
    || (availableDecisions!=null && (!Array.isArray(availableDecisions) || !availableDecisions.includes('accept')))
    || typeof command!=='string' || !command.trim() || command.length>4096 || visible(command)!==command
    || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(command)) return;
  const dir=localDirectory(params.cwd);
  if(!isWithin(dir,cwd)) return;
  return {id:randomUUID(),item_id:id,kind:'command',text:command,cwd:dir,expires_at};
}
