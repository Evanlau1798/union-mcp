import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';
import { redactStoredPreview, sanitizeRequestPreviews } from './telemetry-display-redact.js';
import type { RequestRecord } from './telemetry-types.js';
import { activityCwd, type Activity } from './dashboard-connections.js';
import { timelineSummary } from './dashboard-request-summary.js';

const time=z.int().min(0).max(8640000000000000);
const key=z.object({live:z.int().min(0).max(1),started_at:time,seq:z.int().positive()}).strict();
export const activitySchema=z.object({
  from:time.optional(),to:time.optional(),asOf:time.optional(),through:z.int().nonnegative().optional(),
  revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),parts:z.int().min(1).max(120).optional(),limit:z.int().min(1).max(200).optional(),before:key.optional(),
  search:z.string().trim().max(256).optional(),channelId:z.string().max(256).optional(),
  tool:z.string().max(128).optional(),status:z.enum(['running','errors','']).optional(),
  images:z.boolean().optional(),slow:z.boolean().optional(),bots:z.boolean().optional(),showPolls:z.boolean().optional(),
}).strict().refine(v=>(v.from===undefined&&v.to===undefined||v.from!==undefined&&v.to!==undefined&&v.from<v.to)
  && (!v.before||v.through!==undefined));
export type ActivityInput=z.infer<typeof activitySchema>;
type Cursor=z.infer<typeof key>;
export type Bin={from:number;to:number;starts:number;carry:number};
type Row=Cursor&{end:number|null;poll:number;job:string|null;status:string};
const activeJob=`FROM active_jobs j JOIN instances i ON i.backend_instance=j.backend_instance
    WHERE j.backend_instance=requests.backend_instance AND j.operation_id=requests.operation_id
      AND j.channel_id=requests.channel_id AND j.bot_id IS requests.bot_id AND j.tool=requests.tool||coalesce('.'||requests.action,'')
      AND j.status IN ('running','queued') AND i.status<>'offline' ORDER BY j.started_at,j.job_id LIMIT 1`;
const projection='seq,request_id,backend_instance,channel_id,channel_name,transport,tool,action,operation_id,bot_id,status,error_code,started_at,finished_at,duration_ms,first_response_ms,job_status,response_bytes,has_images';

// Reuse the exact same selected keys for list, chart and total in this read transaction.
// No raw previews cross the worker boundary.
function rows(db:DatabaseSync,items:Cursor[],detail:boolean):Activity[]{
  if(!items.length)return [];
  const fields=detail?',args_preview,result_preview,target_summary,context_id':'';
  const bySeq=new Map<number,Activity>();
  const live=new Map(items.filter(k=>k.live).map(k=>[k.seq,(k as Row).job]));
  const lookup=live.size?db.prepare(`SELECT j.cwd,j.started_at FROM requests,active_jobs j
    WHERE requests.seq=? AND j.job_id=(SELECT j.job_id ${activeJob})`):undefined;
  for(const row of db.prepare('SELECT '+projection+fields+' FROM requests WHERE seq IN (SELECT value FROM json_each(?))')
      .iterate(JSON.stringify(items.map(k=>k.seq)))){
    const r=row as unknown as RequestRecord;
    if(!r.bot_id)delete r.bot_id;
    r.has_images=!!r.has_images;
    if(live.has(r.seq)){
      r.job_status=live.get(r.seq)??r.job_status;r.status='running';r.finished_at=null;r.duration_ms=null;
    }
    const job=live.get(r.seq)?lookup?.get(r.seq):undefined;
    const meta=job?{job_started_at:Number(job.started_at),cwd:redactStoredPreview(String(job.cwd??''))?.slice(0,1024)||null}:{};
    if(!detail){bySeq.set(r.seq,{...r,...meta});continue;}
    const clean=sanitizeRequestPreviews(r);
    const {args_preview,result_preview,target_summary,context_id,...rest}=clean;
    bySeq.set(r.seq,{...rest,...timelineSummary(r),...meta,cwd:meta.cwd??activityCwd(clean)?.slice(0,1024)??null});
  }
  return items.map(k=>bySeq.get(k.seq)!);
}
function query(db:DatabaseSync,f:ActivityInput,at:number,slowMs:number){
  const now=Math.min(at,f.asOf??at);
  const bounds=db.prepare('SELECT (SELECT max(seq) FROM requests) high,(SELECT min(started_at) FROM requests) earliest,(SELECT max(started_at) FROM requests) latest').get()!;
  const through=Math.min(Number(bounds.high),f.through??Number.MAX_SAFE_INTEGER);
  const from=f.from??0,to=f.to??now+1;
  const rules=['seq<=?', 'started_at<?','started_at<=?'];
  const args:(number|string)[]=[through,to,now];
  // Range candidates include older dispatches with a current background job.
  // Use individual indexes before invoking the JS redactor on matching previews.
  const jobs=!!db.prepare("SELECT 1 FROM active_jobs WHERE status IN ('running','queued') LIMIT 1").get();
  if(from>0&&now-from<Math.max(3600000,(now-Number(bounds.earliest))/2)){
    rules.push(`seq IN (
      SELECT seq FROM requests WHERE started_at>=? AND started_at<?
      UNION ALL SELECT seq FROM requests WHERE finished_at>? AND started_at<?
      UNION ALL SELECT seq FROM requests WHERE status='running'
      ${jobs?'UNION ALL SELECT seq FROM requests WHERE operation_id IN (SELECT operation_id FROM active_jobs)':''}
    )`);
    args.push(from,to,from,to);
  }
  if(f.bots)rules.push('bot_id IS NOT NULL');
  if(f.channelId){rules.push('channel_id=?');args.push(f.channelId);}
  if(f.tool){rules.push('tool=?');args.push(f.tool);}
  if(f.images)rules.push('has_images=1');
  if(f.search){
    const fields=["tool||coalesce('.'||action,'')",'channel_name','channel_id','request_id','operation_id','context_id','error_code',
      "(SELECT name FROM channels c WHERE c.channel_id=requests.channel_id)",
      'display_redacted(target_summary)','display_redacted(args_preview)','display_redacted(result_preview)'];
    rules.push('('+fields.map(s=>'instr(lower('+s+'),lower(?))>0').join(' OR ')+')');
    args.push(...fields.map(()=>f.search!));
  }
  // Older dispatch receipts can be completed while their job is still active.
  const job=!jobs?'NULL':`(SELECT j.status ${activeJob})`;
  const after=['(started_at>=? OR (live AND ?>=?) OR (NOT live AND finished_at>?))'];
  args.push(from,now,from,from);
  if(f.status==='errors')after.push("status NOT IN ('running','completed')");
  if(f.status==='running')after.push('live');
  if(f.slow){
    after.push(`(CASE WHEN live THEN ?-started_at ELSE duration_ms END)>=coalesce(
      (SELECT json_extract(config_json,'$.monitoring.slow_ms') FROM channels c WHERE c.channel_id=scoped.channel_id),?)`);
    args.push(now,slowMs);
  }
  const sql=`WITH matching AS (
    SELECT seq,started_at,finished_at,duration_ms,status,channel_id,CASE WHEN operation_id<>'' AND status IN ('running','completed') THEN ${job} END AS job,
      (tool='job' AND action IS 'status' AND status IN ('running','completed')) poll
    FROM requests WHERE ${rules.join(' AND ')})
    ,scoped AS (SELECT *, (status='running' OR job IS NOT NULL) AS live FROM matching)
    SELECT seq,started_at,live,poll,status,job,CASE WHEN live THEN NULL ELSE finished_at END AS end
    FROM scoped WHERE ${after.join(' AND ')} ORDER BY live DESC,started_at DESC,seq DESC`;
  const bounded=f.from!==undefined;
  const short=bounded&&to-from<=3600000;
  const width=Math.ceil((to-from)/(f.parts??60));
  const bins:Bin[]=bounded?Array.from({length:Math.ceil((to-from)/width)},(_,i)=>({
    from:from+i*width,to:Math.min(to,from+(i+1)*width),starts:0,carry:0
  })):[];
  const carry=new Array<number>(bins.length+1).fill(0);
  const limit=f.limit??100;
  const cursor=f.before;
  const page:Cursor[]=[], chart:Cursor[]=[];
  let total=0,polls=0,more=false,queued=0,running=0;
  const digest=createHash('sha256');
  let chunk='';
  for(const record of db.prepare(sql).iterate(...args)){
    const r=record as unknown as Row;
    if(r.poll&&!f.showPolls){polls++;continue;}
    total++;
    if(r.live){if(r.job==='queued')queued++;else running++;}
    chunk+=r.seq+':'+r.status+':'+r.job+':'+r.end+';';
    if(chunk.length>=16384){digest.update(chunk);chunk='';}
    const start=r.started_at;
    if(bounded){
      const n=Math.floor((start-from)/width);
      if(n>=0)bins[n]!.starts++;
      const first=Math.max(0,n+1);
      const stop=Math.min(bins.length,Math.ceil(((r.end??now+1)-from)/width));
      if(stop>first){carry[first]!++;carry[stop]!--;}
      if(short&&total<=2000)chart.push(r);
    }
    if(cursor&&(r.live>cursor.live||r.live===cursor.live&&(start>cursor.started_at||
      start===cursor.started_at&&r.seq>=cursor.seq)))continue;
    if(page.length<limit)page.push(r);
    else more=true;
  }
  let previous=0;
  for(const [index,bin] of bins.entries())bin.carry=previous+=carry[index]!;
  const revision=digest.update(chunk).digest('hex');
  const last=page.at(-1);
  const individual=short&&total<=2000;
  return {requests:rows(db,page,true),events:individual?rows(db,chart,false):[],bins:individual?[]:bins,
    through,timestamp:now,earliest:bounds.earliest as number|null,latest:bounds.latest as number|null,
    total,polls,queued,running,revision,changed:!!f.revision&&revision!==f.revision,
    next:more&&last?{live:last.live,started_at:last.started_at,seq:last.seq}:null};
}

export function queryActivity(dbPath:string,input:unknown,slowMs:number){
  const f=activitySchema.parse(input);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    db.function('display_redacted',value=>redactStoredPreview(String(value))??'');
    db.exec('PRAGMA busy_timeout=250; PRAGMA query_only=ON; BEGIN');
    return query(db,f,Date.now(),slowMs);
  }finally{db.close();}
}
export type ActivityResult=ReturnType<typeof queryActivity>;
