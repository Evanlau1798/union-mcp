import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {serveWork} from '../dist/dashboard-work.js';
import {WorkStore} from '../dist/work-store.js';

async function preview(trigger,now,status=200){
  const store=new WorkStore(':memory:');
  try{
    const previous=Date.now;
    Date.now=()=>Date.parse(now);
    try{
      let body;
      const request=Object.assign(Readable.from([JSON.stringify({trigger,count:3})]),{method:'POST'});
      const result=await serveWork(store,new URL('http://localhost/api/work/automations/preview'),request,{
        writeHead(code){assert.equal(code,status)},end(value){body=JSON.parse(value)}
      },true,()=>false);
      assert.equal(result,true,'expected a preview response');
      return body;
    }finally{Date.now=previous}
  }finally{store.close()}
}
const times=data=>data.occurrences.map(item=>new Date(item.at).toISOString().slice(0,16));

test('calendar preview stays in the chosen time zone across weekends, midnight, leap day and the date line',async()=>{
  const daily={type:'weekly',time:'09:00',zone:'Asia/Taipei',days:[1,2,3,4,5]};
  assert.deepEqual(times(await preview(daily,'2024-02-28T15:59Z')),['2024-02-29T01:00','2024-03-01T01:00','2024-03-04T01:00']);
  for(const [zone,first] of [['Pacific/Kiritimati','2027-01-03T19:00'],['Pacific/Honolulu','2027-01-04T19:00']]){
    assert.equal(times(await preview({...daily,zone},'2027-01-03T09:00Z'))[0],first);
  }
});
test('skips spring gaps including half-hour DST, picks first fall occurrence and never repeats it',async()=>{
  const t={type:'daily',time:'02:30',zone:'America/New_York'};
  const gap=await preview(t,'2027-03-13T12:00Z');
  assert.equal(times(gap)[0],'2027-03-15T06:30');
  assert.equal(gap.exceptions[0].reason,'nonexistent');
  assert.equal(times(await preview({...t,time:'02:15',zone:'Australia/Lord_Howe'},'2027-10-02T12:00Z'))[0],'2027-10-03T15:15');
  const fall={...t,time:'01:30'};
  const first=await preview(fall,'2027-11-07T01:00Z');
  assert.deepEqual(times(first).slice(0,2),['2027-11-07T05:30','2027-11-08T06:30']);
  assert.equal(first.exceptions[0].reason,'earlier');
  assert.equal(times(await preview(fall,'2027-11-07T05:31Z'))[0],'2027-11-08T06:30');
});
test('one-off ambiguity needs explicit choice, invalid dates and unrecognized fields are rejected',async()=>{
  const when={type:'once',zone:'America/New_York',date:'2027-11-07',time:'01:30'};
  const now='2027-01-01T00:00Z';
  const ambiguous=await preview(when,now,400);
  assert.deepEqual(ambiguous.offsets,['-04:00','-05:00']);
  assert.deepEqual(times(await preview({...when,offset:'-05:00'},now)),['2027-11-07T06:30']);
  for(const changes of [{date:'2027-03-14',time:'02:30'},{date:'2027-02-30'},{zone:'+01:00'},{zone:'Bogus/City'},{time:'25:15'},{extra:1}]){
    await preview({...when,...changes},now,400);
  }
});
test('fixed intervals stay on the anchor even after missed ticks',async()=>{
  const now='2027-01-01T23:59Z', start=Date.parse('2026-12-01T00:00Z');
  const interval={type:'interval',start,minutes:20};
  assert.deepEqual(times(await preview(interval,now)),['2027-01-02T00:00','2027-01-02T00:20','2027-01-02T00:40']);
  for(const minutes of [0,4,5.1,Number.MAX_SAFE_INTEGER])await preview({...interval,minutes},now,400);
});
