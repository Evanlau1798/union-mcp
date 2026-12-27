import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {languageState} from '@/i18n';
import type {Range,Result} from './query';
import {useStrip,type StripClock} from './useStrip';

const second=1000,minute=60*second,hour=60*minute,day=24*hour;
const intervals=[1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200,10800,21600,43200,86400,172800,604800,1209600];
const pad=(n:number)=>String(n).padStart(2,'0');

function ticks(from:number,to:number,width:number,locale:string){
  const span=to-from;
  const spacing=span<8*minute?70:62;
  const slots=Math.max(2,Math.min(8,Math.floor(width/spacing)));
  const step=intervals.find(s=>s*second*slots>=span-1);
  const ms=step?step*second:Infinity;
  const result:{time:number;left:number;label:string}[]=[];
  const start=new Date(from);
  const months=[1,2,3,6,12,24,60,120,240,600,1200].find(n=>n*30*day*slots>=span)
    ??Math.ceil(span/(slots*365*day))*12;
  const calendar=ms>=day;
  const date=calendar?new Intl.DateTimeFormat(locale,step?{month:'numeric',day:'numeric'}:
    months<12?{month:'short'}:{year:'numeric'}):undefined;
  // Align to local wall-clock boundaries, not the left edge of the query.
  // Calendar steps follow actual local midnights across clock changes.
  if(!step){
    start.setDate(1);
    const month=start.getFullYear()*12+start.getMonth();
    start.setMonth(start.getMonth()-month%months);
  }else if(ms>day){
    // Count civil days from a fixed Monday so a month or week boundary
    // cannot change the phase of a two-day or fortnightly grid.
    const days=(Date.UTC(start.getFullYear(),start.getMonth(),start.getDate())-Date.UTC(1970,0,5))/day;
    const stride=ms/day;
    start.setDate(start.getDate()-((days%stride)+stride)%stride);
  }
  if(calendar)start.setHours(0,0,0,0);
  const offset=start.getTimezoneOffset()*minute;
  let time=calendar?start.getTime():Math.floor((from-offset)/ms)*ms+offset;
  let previous=-Infinity;
  for(let i=0;i<24&&time<=to;i++){
    const left=(time-from)*width/span;
    const d=new Date(time);
    if(left>=0){
      const label=date?date.format(d):pad(d.getHours())+':'+pad(d.getMinutes())+(ms<minute?':'+pad(d.getSeconds()):'');
      const show=left>=spacing/2&&left<=width-spacing/2&&left-previous>=spacing-6;
      result.push({time,left,label:show?label:''});
      if(show)previous=left;
    }
    time=!calendar?time+ms:step?d.setDate(d.getDate()+ms/day):d.setMonth(d.getMonth()+months);
  }
  return result;
}

export function TimeRuler({clock,from,to,live,detailed,density=[]}:Range&{
  clock:StripClock;live:boolean;detailed:boolean;density?:Result['bins'];
}){
  const ref=useRef<HTMLDivElement>(null);
  const [{left,width},place]=useState({left:0,width:0});
  const {strip,travel}=useStrip(clock,live,from,to,width);
  useLayoutEffect(()=>{
    const plot=ref.current!.parentElement!;
    const measure=()=>{
      const track=plot.querySelector<HTMLElement>('.time-track,.act-bins');
      if(!track)return;
      const left=track.offsetLeft,width=track.clientWidth;
      place(old=>old.left===left&&old.width===width?old:{left,width});
    };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(plot);
    const lanes=plot.querySelector('.act-lanes');
    if(lanes)observer.observe(lanes);
    return ()=>observer.disconnect();
  },[detailed]);
  const locale=languageState().resolved;
  const marks=useMemo(()=>ticks(from,to,width,locale),[from,to,width,locale]);
  const peak=Math.max(1,...density.map(b=>b.starts+b.carry));
  return <div className="act-ruler muted" ref={ref} style={{left,width}} aria-hidden="true">
    <div className="act-ruler-strip" ref={strip}>
      {density.filter(b=>b.starts+b.carry>0).map(b=><i key={'density-'+b.from} className="act-density" style={{
        left:width*(b.from-from)/(to-from)+travel,width:100*(b.to-b.from)/(to-from)+'%',
        height:`calc((100% - 23px) * ${(b.starts+b.carry)/peak})`,
      }}/>)}
      {marks.map(mark=><div key={mark.time} className="act-tick" style={{left:mark.left+travel}}>
        {mark.label&&<span>{mark.label}</span>}
      </div>)}
    </div>
  </div>;
}
