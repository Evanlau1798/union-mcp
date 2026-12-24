import {Temporal} from '@js-temporal/polyfill';
import * as z from 'zod/v4';

const clock=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const zone=z.string().max(128).regex(/^[A-Za-z][A-Za-z0-9._+\-/]*$/).refine(value=>{
  try{new Intl.DateTimeFormat('en',{timeZone:value});return true}catch{return false}
});
const local={time:clock,zone};
export const calendarSchema=z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('once'),...local,date:z.iso.date(),offset:z.string().regex(/^[+-]\d\d:\d\d$/).optional()}),
  z.strictObject({type:z.literal('daily'),...local}),
  z.strictObject({type:z.literal('weekly'),...local,days:z.array(z.int().min(1).max(7)).min(1).max(7)
    .refine(days=>new Set(days).size===days.length)}),
  z.strictObject({type:z.literal('interval'),start:z.int().min(0).max(253402300799999),minutes:z.int().min(5).max(525600)})
]);
export type Calendar=z.infer<typeof calendarSchema>;
export type Occurrence={at:number,key:string,offset?:string};
type Exception={date:string,reason:'nonexistent'|'earlier'};

export class ClockError extends Error{
  constructor(readonly code:string,readonly offsets?:string[]){super(code)}
}

// The two disambiguations converge for an ordinary minute. A gap maps to
// different wall times on both sides. Never silently shift it by an hour.
function candidates(date:Temporal.PlainDate,rule:Exclude<Calendar,{type:'interval'}>){
  const wall=date.toPlainDateTime(rule.time);
  const first=wall.toZonedDateTime(rule.zone,{disambiguation:'earlier'});
  if(!wall.equals(first.toPlainDateTime()))return [];
  const last=wall.toZonedDateTime(rule.zone,{disambiguation:'later'});
  return first.equals(last)?[first]:[first,last];
}

export function intervalKey(start:number,minutes:number,n:number){return ['interval',start,minutes,n].join(':')}

export function nextOccurrences(rule:Calendar,after:number,count=1){
  const occurrences:Occurrence[]=[],exceptions:Exception[]=[];
  if(!Number.isSafeInteger(after)||!Number.isInteger(count)||count<1||count>30)throw new ClockError('INVALID_RANGE');
  if(rule.type==='interval'){
    const period=rule.minutes*60000;
    const first=Math.max(0,Math.floor((after-rule.start)/period)+1);
    for(let n=first;n<first+count;n++){
      const at=rule.start+n*period;
      if(at>253402300799999)break;
      occurrences.push({at,key:intervalKey(rule.start,rule.minutes,n)});
    }
  }else if(rule.type==='once'){
    const options=candidates(Temporal.PlainDate.from(rule.date),rule);
    if(!options.length)throw new ClockError('NONEXISTENT_TIME');
    if(options.length>1&&!rule.offset)throw new ClockError('AMBIGUOUS_TIME',options.map(o=>o.offset));
    const time=rule.offset?options.find(o=>o.offset===rule.offset):options[0];
    if(!time)throw new ClockError('INVALID_OFFSET');
    if(time.epochMilliseconds>after)occurrences.push({at:time.epochMilliseconds,key:'once',offset:time.offset});
  }else{
    const start=Temporal.Instant.fromEpochMilliseconds(after).toZonedDateTimeISO(rule.zone);
    let date=start.toPlainDate();
    for(let days=0;occurrences.length<count&&days<240;days++,date=date.add({days:1})){
      if(rule.type==='weekly'&&!rule.days.includes(date.dayOfWeek))continue;
      const options=candidates(date,rule);
      const time=options[0];
      if(!time){
        if(days||rule.time>start.toPlainTime().toString().slice(0,5))exceptions.push({date:String(date),reason:'nonexistent'});
        continue;
      }
      if(time.epochMilliseconds<=after)continue;
      if(options.length>1)exceptions.push({date:String(date),reason:'earlier'});
      occurrences.push({at:time.epochMilliseconds,offset:time.offset,key:rule.zone+':'+date.toString()+'T'+rule.time});
    }
  }
  return {occurrences,exceptions};
}

const preview=z.strictObject({trigger:calendarSchema,remaining:z.int().positive().optional(),expires:z.int().positive().max(253402300799999).optional(),count:z.int().min(1).max(30).default(5)});
export function previewCalendar(input:unknown,now=Date.now()){
  const result=preview.safeParse(input);
  if(!result.success)return {code:'INVALID_TRIGGER'};
  try{
    const rule=result.data.trigger;
    const {expires=Number.MAX_SAFE_INTEGER,remaining=Number.MAX_SAFE_INTEGER}=result.data;
    const data=nextOccurrences(rule,now,Math.min(result.data.count,remaining));
    data.occurrences=data.occurrences.filter(row=>row.at<expires);
    const first=data.occurrences[0]?.at;
    if(!first)return {code:'NO_FUTURE_OCCURRENCE'};
    if(rule.type!=='interval'&&data.exceptions.length&&expires<Number.MAX_SAFE_INTEGER){
      data.exceptions=data.exceptions.filter(ex=>{
        const instant=Temporal.PlainDate.from(ex.date).toPlainDateTime(rule.time).toZonedDateTime(rule.zone,{disambiguation:'earlier'});
        const at=(ex.reason==='nonexistent'?instant.getTimeZoneTransition('next'):instant)?.epochMilliseconds??instant.epochMilliseconds;
        return at<expires;
      });
    }
    const until=Math.min(now+86400000,expires-1);
    const next_day=rule.type==='interval'?Math.max(0,1+Math.floor((until-first)/(60000*rule.minutes))):
      nextOccurrences(rule,now,3).occurrences.filter(o=>o.at<=until).length;
    return {...data,next_day:Math.min(remaining,next_day)};
  }catch(e){
    if(e instanceof ClockError)return {code:e.code,offsets:e.offsets};
    if(e instanceof RangeError)return {code:'INVALID_TRIGGER'};
    throw e;
  }
}
