import {useEffect,useState} from 'react';
import {ApiError,request} from '../api';
import {a,type Word} from './words';

export type CalendarTrigger=
 |{type:'interval';start:number;minutes:number}
 |{type:'daily';zone:string;time:string}
 |{type:'weekly';zone:string;time:string;days:number[]}
 |{type:'once';zone:string;time:string;date:string;offset?:string};
export type Trigger=CalendarTrigger|{type:'event';source:string}|{type:'condition';source:string};
export type Target={actor:string;room:string;text:string};
export type RunStep={step_key:string;purpose:string;actor?:string|null;room:string;state:string;reason?:string|null;
  message_id?:number|null;reply_id?:number|null;transport?:string|null;retrieved_at?:number|null;acknowledged_at?:number|null};
export type Run={id:string;run_title?:string|null;run_destination?:'local'|'private'|'steps'|null;version?:number;occurrence_key?:string;unseen?:number;state:string;reason?:string;scheduled_at:number;queued_at:number;completed_at?:number;
  skipped:number;transport?:string;retrieved_at?:number;acknowledged_at?:number;message_id?:number;reply_id?:number;room_id?:string;steps?:RunStep[]};
export type AgentPermission='pause'|'resume'|'run'|'cancel'|'update'|'delete';
export type StepSummary={step_key:string;depends_on?:string;purpose:string;actor?:string;room:string;text:string};
export type Rule={id:string;private_target?:boolean;version:number;title:string;trigger:Trigger;target?:Target;steps?:StepSummary[];next_at:number|null;quota:number|null;
  used:number;expires:number|null;approved:number;state:'active'|'paused'|'draft'|'ended';last?:Run;unseen?:number;misfire:'latest'|'skip';
  condition_state?:{status:string;reason?:string|null;updated:number};
  agent_grant?:{permissions:AgentPermission[];proposed:boolean;approved:boolean}};
export type Meta={destinations:Pick<Choice,'room'|'actor'>[];isolated:boolean;local:boolean;external:boolean;paused:boolean;version:number;outstanding:number;attention:number};
export type Choice={actor:string;room:string;label:string};
export type Route={id?:string;edit?:boolean;destination?:string};
export const base='/api/work/automations';
export const post=<T,>(path:string,body:unknown,signal?:AbortSignal)=>
  request<T>(base+path,{method:'POST',body:JSON.stringify(body),signal});
export function errorText(err:unknown) {
 if(err instanceof ApiError&&['AUTH_LOCKED','REAUTH_FAILED','INVALID_CSRF'].includes(err.code)&&err.message)return err.message;
 const codes:Record<string,Word>={INVALID_RULE:'無效規則',NO_FUTURE_OCCURRENCE:'無效時間',INVALID_TRIGGER:'無效規則',
  NONEXISTENT_TIME:'無此時間',AMBIGUOUS_TIME:'夏令時間偏移',INACTIVE_TARGET:'無收件端',IN_PROGRESS:'仍在執行',
  PASSWORD_REQUIRED:'驗證失敗',INVALID_CREDENTIALS:'驗證失敗',CONFIRM_TARGET:'驗證失敗',
  LOCAL_ONLY:'本機限定',VERSION_CONFLICT:'資料已更新',LIMIT_REACHED:'已達上限',PAUSED:'暫停中',
  NOT_ACTIVE:'未啟用',NOT_RUNNING:'已取消',ONCE_CONSUMED:'已結束',MAINTENANCE:'維護中',
  SAFETY_HOLD:'已拒絕',PERMISSION_DENIED:'本機限定',SOURCE_DISABLED:'事件來源已停用',REPO_NOT_ALLOWED:'事件來源已停用',
  CONDITION_UNAVAILABLE:'條件不可用',STEP_CYCLE:'無效規則',
  LOCAL_REMINDERS_ONLY:'隔離提示',PREVIEW_ONLY:'隔離提示',MISSING_BUDGET:'無效規則'};
 return a(err instanceof ApiError&&codes[err.code]||'操作失敗');
}
export function result(run:Run):Word{
 if(run.state==='completed')return run.reply_id?'已回覆':run.run_destination==='local'?'已提醒':'已完成';
 if(run.reason==='safety_hold'||run.transport==='refused'||run.transport==='stopped')return '已拒絕';
 if(run.state==='unknown'||run.state==='failed'||run.transport==='unknown'||run.transport==='failed')return '需確認';
 if(run.state==='cancelled')return '已取消';
 if(run.reason==='busy'||run.reason==='overlap')return '忙碌';
 if(run.reason==='chain'||run.reason==='expired')return '已達上限';
 if(run.reason==='isolated')return '隔離提示';
 if(run.reason==='version')return '已取消';
 if(run.state==='held')return '無收件端';
 if(run.state==='missed')return '錯過';
 if(run.state==='timed_out')return '逾時';
 if(run.retrieved_at||run.acknowledged_at)return '已取件';
 if(run.transport==='accepted')return '未查收';
 if(run.transport==='sent')return '已送出';
 return '待送出';
}
export function stepResult(step:RunStep):Word{
 if(step.state==='succeeded')return step.reply_id?'已回覆':'已完成';
 if(step.reason==='safety_hold'||step.transport==='refused'||step.transport==='stopped')return '已拒絕';
 if(step.state==='unknown'||step.state==='failed'||step.transport==='unknown'||step.transport==='failed')return '需確認';
 if(step.state==='cancelled')return '已取消';
 if(step.reason==='busy'||step.reason==='overlap')return '忙碌';
 if(step.reason==='chain'||step.reason==='expired')return '已達上限';
 if(step.reason==='isolated')return '隔離提示';
 if(step.state==='held')return '無收件端';
 if(step.state==='timed_out')return '逾時';
 if(step.retrieved_at||step.acknowledged_at)return '已取件';
 if(step.transport==='accepted')return '未查收';
 if(step.state==='dispatched'||step.transport==='sent')return '已送出';
 return '待送出';
}
export const stateLabel={active:'啟用中',paused:'已暫停',draft:'草稿',ended:'已結束'} as const;
export function useMeta(version:string,onUnauthorized:()=>void){
 const [data,setData]=useState<Meta>();
 const [failed,fail]=useState(false);
 useEffect(()=>{
   const ctrl=new AbortController();
   request<Meta>(base+'/control',{signal:ctrl.signal}).then(meta=>{
     if(!ctrl.signal.aborted){setData(meta);fail(false)}
   }).catch(err=>{
     if(ctrl.signal.aborted)return;
     if(err instanceof ApiError&&err.status===401)onUnauthorized();
     fail(true);
   });
   return ()=>ctrl.abort();
 },[version,onUnauthorized]);
 return {data,failed};
}
export function useList<T extends {id:string}>(key:'rules'|'runs',path:string|null,version:string,onUnauthorized?:()=>void){
 const [saved,set]=useState<{path:string;items:T[];more:boolean}>();
 const [size,grow]=useState({path,count:1});
 const [failedPath,fail]=useState<string|null>(null);
 const count=size.path===path?size.count:1;
 useEffect(()=>{
   if(path===null)return;
   fail(current=>current===path?null:current);
   const ctrl=new AbortController();
   void (async()=>{
     const items:T[]=[];
     let next:number|null=null;
     for(let n=0;n<count;n++){
       const page:Record<typeof key,T[]>&{next:number|null}=await request(base+path+'?limit=30'+(next?'&before='+next:''),{signal:ctrl.signal});
       if(ctrl.signal.aborted)return;
       items.push(...page[key]);next=page.next;
       if(!next)break;
     }
     set({path,items,more:!!next});fail(null);
   })().catch(err=>{
     if(ctrl.signal.aborted)return;
     if(err instanceof ApiError&&err.status===401)onUnauthorized?.();
     fail(path);
   });
   return ()=>ctrl.abort();
 },[path,count,key,version,onUnauthorized]);
 const page=saved?.path===path?saved:undefined;
 return {items:page?.items,failed:path!==null&&failedPath===path,more:page?.more?()=>grow({path,count:count+1}):undefined};
}
