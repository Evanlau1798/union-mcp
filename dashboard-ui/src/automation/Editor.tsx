import {useEffect,useMemo,useState} from 'react';
import {GlassButton,GlassInput,GlassSelect} from '../components/liquid-glass';
import {ApiError} from '../api';
import {languageState} from '../i18n';
import {chip,primary} from '../work/Composer';
import type {Session} from '../work/data';
import {errorText,post,type CalendarTrigger,type Choice,type Meta,type Rule} from './data';
import {a,format} from './words';

function localTime(date:Date){
 return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
function seed(rule:Rule|undefined,room?:string){
 const t=rule?.trigger.type==='event'||rule?.trigger.type==='condition'?undefined:rule?.trigger;
 const tomorrow=new Date();
 if(tomorrow.getHours()>=9)tomorrow.setDate(tomorrow.getDate()+1);
 tomorrow.setHours(9,0,0,0);
 const local=localTime(t?.type==='interval'?new Date(t.start):tomorrow);
 return {
  title:rule?.target&&rule.title!==rule.target.text?rule.title:'',
  text:rule?.target?.text??rule?.title??'',type:t?.type??'once' as CalendarTrigger['type'],
  zone:t&&t.type!=='interval'?t.zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
  date:t?.type==='once'?t.date:local.slice(0,10),time:t&&t.type!=='interval'?t.time:local.slice(11),
  days:t?.type==='weekly'?t.days:[1],minutes:String(t?.type==='interval'?t.minutes:30),
  offset:t?.type==='once'?t.offset:undefined,room:rule?.target?.room??room??'',
  misfire:rule?.misfire??'latest',limit:String(rule?.quota??(room?3:'')),
  end:rule?.expires??(room?Date.now()+7*86400000:undefined),
  duration:rule?.expires?(rule.expires<=Date.now()?'':String(Math.max(1,Math.ceil((rule.expires-Date.now())/86400000)))):room?'7':'',
 };
}
type Draft=ReturnType<typeof seed>;
function schedule(form:Draft):CalendarTrigger{
 const {type,date,time,zone,days,offset}=form;
 switch(type){
  case 'interval':return {type,start:new Date(date+'T'+time).getTime(),minutes:Number(form.minutes)};
  case 'once':return {type,date,time,zone,offset};
  case 'daily':return {type,time,zone};
  case 'weekly':return {type,days,time,zone};
 }
}
type Preview={occurrences:{at:number;offset?:string}[];next_day:number;exceptions:{date:string;reason:string}[]};
function usePreview(key:string|null,onUnauthorized?:()=>void){
 const [data,set]=useState<{key:string;result?:Preview;error?:string;offsets?:string[]}>();
 useEffect(()=>{
  if(!key)return;
  const controller=new AbortController();
  const id=setTimeout(()=>{
   post<Preview>('/preview',{...JSON.parse(key),count:3},controller.signal).then(result=>{
     if(!controller.signal.aborted)set({key,result});
   }).catch(err=>{
     if(controller.signal.aborted)return;
     if(err instanceof ApiError&&err.status===401)onUnauthorized?.();
     set({key,error:errorText(err),offsets:err instanceof ApiError&&err.code==='AMBIGUOUS_TIME'?err.offsets:undefined});
   });
  },220);
  return ()=>{controller.abort();clearTimeout(id)};
 },[key,onUnauthorized]);
 return data?.key===key?data:null;
}
export function Editor({session,rule,choices,meta,room,cancel,save,busy,error,onUnauthorized}:{
 session:Session;rule?:Rule;choices:Choice[];meta:Meta;room?:string;cancel:()=>void;
 save:(input:Pick<Rule,'title'|'trigger'|'target'|'misfire'>&{limit?:number;expires?:number},active:boolean,clear:()=>void,next?:number)=>void;
 busy:boolean;error?:string;onUnauthorized?:()=>void;
}){
 const key='automation-draft:'+(rule?.id??'new:'+(room??''));
 const revision=key+':revision';
 const stale=session.has(key)&&session.get(revision)!==rule?.version;
 const [restored,restore]=useState(()=>session.has(key));
 const clear=()=>{session.delete(key);session.delete(revision);restore(false)};
 const [draft,set]=useState<Draft>(()=>session.get(key) as Draft??seed(rule,room));
 const [ambiguous,setAmbiguous]=useState<{slot:string;offsets:string[]}>();
 const slot=draft.type==='once'?draft.date+'|'+draft.time+'|'+draft.zone:'';
 const update=(values:Partial<Draft>)=>{
   const next={...draft,...values};
   if('date' in values||'zone' in values||'time' in values||'type' in values)next.offset=undefined;
   if('duration' in values)next.end=next.duration?Date.now()+Number(next.duration)*86400000:undefined;
   if(!session.has(key))session.set(revision,rule?.version);
   session.set(key,next);set(next);
 };
 const trigger=schedule(draft);
 const limit=Number(draft.limit),duration=Number(draft.duration);
 const end=draft.end;
 const bots=!!draft.room;
 const maxText=bots?2000:160;
 const range=(value:string,min:number,max:number,required:boolean)=>
   !value&&!required||Number.isInteger(Number(value))&&Number(value)>=min&&Number(value)<=max
    ?null:<small role="alert">{a('整數範圍')} · {min}–{max}</small>;
 const durationRange=range(draft.duration,1,bots?30:3650,bots);
 const expired=end!=null&&end<=Date.now()&&(!draft.duration||!durationRange);
 const limitError=range(draft.limit,(rule?.used??0)+1,bots?100:100000,bots);
 const durationError=expired?<small role="alert">{a('修改有效期')}{!bots&&<> <button type="button" className="wk-link" onClick={()=>update({duration:''})}>{a('清除')}</button></>}</small>:durationRange;
 const minutesError=draft.type==='interval'?range(draft.minutes,5,525600,true):null;
 const textError=draft.text.length>maxText?<small role="alert">{a('文字過長')} · {maxText}</small>:null;
 const invalid=limitError||durationError||minutesError||textError;
 const [more,setMore]=useState(()=>bots||!!limitError||!!durationError);
 useEffect(()=>{if(bots||limitError||durationError)setMore(true)},[bots,!!limitError,!!durationError]);
 const preview=usePreview(invalid?null:JSON.stringify({trigger,remaining:limit?limit-(rule?.used??0):undefined,expires:end}),onUnauthorized);
 useEffect(()=>{
   if(slot&&preview?.offsets)setAmbiguous({slot,offsets:preview.offsets});
 },[slot,preview?.offsets]);
 useEffect(()=>{
   if(!slot||!draft.offset||ambiguous?.slot===slot)return;
   const ctrl=new AbortController();
   post('/preview',{trigger:{type:'once',date:draft.date,time:draft.time,zone:draft.zone},count:1},ctrl.signal).catch(err=>{
     if(ctrl.signal.aborted)return;
     if(err instanceof ApiError&&err.status===401)onUnauthorized?.();
     if(err instanceof ApiError&&err.code==='AMBIGUOUS_TIME'&&err.offsets)setAmbiguous({slot,offsets:err.offsets});
   });
   return ()=>ctrl.abort();
 },[slot,draft.offset,ambiguous?.slot,onUnauthorized]);
 const offsetOptions=slot&&ambiguous?.slot===slot?ambiguous.offsets:preview?.offsets;
 const target=choices.find(c=>c.room===draft.room);
 const days=new Intl.DateTimeFormat(languageState().resolved,{weekday:'short',timeZone:'UTC'});
 const zones=useMemo(()=>Array.from(new Set([draft.zone,'UTC',...Intl.supportedValuesOf('timeZone')])),[draft.zone]);
 const canSave=!stale&&!busy&&!invalid&&!!preview?.result&&!!draft.text.trim()
    &&(!bots||!!target&&meta.external);
 function submit(active:boolean){
   if(!canSave||active&&!meta.local)return;
   const text=draft.text.trim();
   save({title:bots?(draft.title.trim()||Array.from(text).slice(0,80).join('')):text,trigger,misfire:draft.misfire,
     ...(limit&&{limit}),...(duration&&{expires:end}),
     ...(target&&{target:{actor:target.actor,room:target.room,text}})},active,clear,preview?.result?.occurrences[0]?.at);
 }
 return <form className="au-editor" onSubmit={e=>{e.preventDefault();submit(true)}}>
   <div className="au-body">
    {restored&&!stale&&<p role="status">{a('已還原')}</p>}
    {stale&&<p role="alert">{a('草稿衝突')} <button className="wk-link" type="button"
        onClick={()=>{clear();set(seed(rule,room))}}>{a('放棄草稿')}</button></p>}
    <label className="au-field"><span>{a('提醒內容')}</span>
      <GlassInput aria-label={a('提醒內容')} clearLabel={a('清除')} aria-invalid={!!textError} className="w-full" value={draft.text} required maxLength={maxText}
       placeholder={a('提醒範例')} onChange={e=>update({text:e.currentTarget.value})}/>
      {textError}
    </label>
    <GlassSelect tempo="quick" label={a('提醒時間')} value={draft.type}
      options={(['once','daily','weekly','interval'] as const).map((value,i)=>({value,label:a((['只提醒一次','每天','每週','固定間隔'] as const)[i])}))}
      onValueChange={type=>type&&update({type:type as CalendarTrigger['type']})}/>
    {draft.type==='weekly'&&<fieldset><legend>{a('週幾')}</legend><div className="au-days">
      {[1,2,3,4,5,6,7].map(day=><button key={day} type="button" aria-pressed={draft.days.includes(day)}
       onClick={()=>update({days:draft.days.includes(day)?draft.days.filter(d=>d!==day):[...draft.days,day].sort()})}>
       {days.format(Date.UTC(2024,0,day))}</button>)}
    </div></fieldset>}
    <div className="au-fields">
      {(draft.type==='once'||draft.type==='interval')&&<label>{a(draft.type==='once'?'日期':'開始日期')}
        <input required type="date" value={draft.date} onChange={e=>update({date:e.target.value})}/></label>}
      <label>{a('時間')}<input required type="time" value={draft.time} onChange={e=>update({time:e.target.value})}/></label>
      {draft.type==='interval'&&<label>{a('分鐘')}<input required type="number" min={5} max={525600} aria-invalid={!!minutesError} value={draft.minutes}
       onChange={e=>update({minutes:e.target.value})}/>{minutesError}</label>}
    </div>
    {offsetOptions&&<GlassSelect tempo="quick" label={a('夏令時間偏移')} value={draft.offset??null}
      options={offsetOptions.map(value=>({value,label:'UTC'+value}))} onValueChange={v=>v&&update({offset:v})}/>}
    {choices.length>0&&meta.external?<GlassSelect tempo="quick" label={a('送往')} value={draft.room||'self'}
      options={[{value:'self',label:a('提醒我')},...choices.map(c=>({value:c.room,label:c.label}))]}
      onValueChange={nextRoom=>{
        if(!nextRoom)return;
        if(nextRoom==='self'){update({room:'',limit:'',duration:''});return}
        const minLimit=(rule?.used??0)+1;
        const keepLimit=draft.room&&draft.limit&&Number(draft.limit)>=minLimit&&Number(draft.limit)<=100;
        const keepDuration=draft.room&&draft.duration&&Number(draft.duration)>=1&&Number(draft.duration)<=30&&(!draft.end||draft.end>Date.now());
        update({room:nextRoom,...(!keepLimit&&{limit:String(Math.min(100,Math.max(3,minLimit)))}),...(!keepDuration&&{duration:'7'})});
      }}/>
      :<div className="au-to">{a('送往')}<strong>{bots?target?.label??a('無收件端'):a('提醒我')}</strong></div>}
    <p className="muted">{a(bots?'私訊提示':'本機提示')} {meta.isolated&&a('隔離提示')}</p>
    {bots&&!target&&<p role="alert">{a('不可用')}</p>}
    <details open={more} onToggle={e=>setMore(e.currentTarget.open)}><summary>{a('進階選項')}</summary>
      {bots&&<label className="au-field">{a('自訂名稱')}<GlassInput clearLabel={a('清除')} value={draft.title} maxLength={160}
        onChange={e=>update({title:e.currentTarget.value})}/></label>}
      {draft.type!=='interval'&&<GlassSelect tempo="quick" label={a('時區')} value={draft.zone}
        options={zones.map(value=>({value,label:value}))} onValueChange={zone=>zone&&update({zone})}/>}
      <GlassSelect tempo="quick" label={a('服務中斷時')} value={draft.misfire} onValueChange={value=>value&&update({misfire:value as Draft['misfire']})}
        options={[{value:'latest',label:a('補最近一次')},{value:'skip',label:a('略過')}]}/>
      <div className="au-fields">
        <label>{a('執行上限')}<input type="number" min={(rule?.used??0)+1} max={bots?100:100000} required={bots}
          aria-invalid={!!limitError} value={draft.limit} onChange={e=>update({limit:e.target.value})}/>{limitError}</label>
        <label>{a('天數')}<input type="number" min={1} max={bots?30:3650} required={bots}
          aria-invalid={!!durationError} value={draft.duration} onChange={e=>update({duration:e.target.value})}/>{durationError}</label>
      </div>
    </details>
    {!invalid&&<section className="au-preview" aria-live="polite"><strong>{a('接下來')} · {draft.type==='interval'?Intl.DateTimeFormat().resolvedOptions().timeZone:draft.zone}</strong>
      {preview?.result?<><ol>{preview.result.occurrences.map(o=><li key={o.at}>{format(o.at,draft.type==='interval'?undefined:draft.zone)}{draft.type==='once'&&o.offset?' (UTC'+o.offset+')':''}</li>)}</ol>
        <p>{a('一天內')} · {preview.result.next_day}</p>
        {!!preview.result.exceptions.length&&<p>{a('時間例外')}</p>}</>:<p>{preview?.error??a('載入中')}</p>}
    </section>}
    {error&&<p role="alert">{error}</p>}
   </div>
   <footer>
    <GlassButton {...chip} type="button" disabled={busy} onClick={()=>{clear();cancel()}}>{a('取消')}</GlassButton>
    <GlassButton {...chip} type="button" disabled={!canSave} onClick={()=>submit(false)}>{a(rule?.state==='active'||rule?.state==='paused'?'停用並儲存':'儲存草稿')}</GlassButton>
    {meta.local?<GlassButton {...primary} type="submit" disabled={!canSave}>{a(rule?'儲存並啟用':'建立並啟用')}</GlassButton>:<span>{a('本機限定')}</span>}
   </footer>
 </form>;
}
