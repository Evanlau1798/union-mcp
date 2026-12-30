import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixture} from './work-handling-fixture.mjs';
import {openWorkEvents,WorkEvents} from '../dist/work-events.js';
import {mail} from '../dist/work-sharing.js';

async function receiver(t) {
  const {db,actor,room_id,send}=await fixture(t);
  const messages=[await send(),await send(),await send(),await send()];
  db.exec('DELETE FROM work_notifications');
  const calls=[];
  let block;
  t.mock.method(WorkEvents.prototype,'deliver',async function(){
    calls.push(db.prepare('SELECT count(*) AS n FROM work_notifications').get().n);
    await block?.promise;
    return 1000;
  });
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const events=openWorkEvents('test-owner');
  assert.notEqual(events.db,db);
  let i=0;
  const publish=()=>db.prepare("INSERT INTO work_notifications(actor,msg,kind,room,created) VALUES(?,?,'work.direct_message',?,?)")
    .run(actor,messages[i++],room_id,Date.now());
  const tick=async ms=>{
    t.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
    t.mock.timers.tick(1);
    await new Promise(resolve=>setImmediate(resolve));
  };
  return {calls,publish,tick,events,db,actor,block(){block=Promise.withResolvers();return block.resolve}};
}

test('a committed notification in a different connection wakes one dispatch before the periodic sweep',async t=>{
  const {calls,publish,tick,events,db}=await receiver(t);
  try {
    db.exec('BEGIN IMMEDIATE');
    publish();
    await tick(205);
    assert.deepEqual(calls,[],'uncommitted changes must not wake a receiver');
    db.exec('COMMIT');
    await tick(205);
    assert.deepEqual(calls,[1],'a new notification should not wait for the one-second sweep');
    db.exec('DELETE FROM work_notifications');
    await tick(205);
    assert.deepEqual(calls,[1],'pruning is not a new event');
    publish();publish();
    await tick(205);
    assert.deepEqual(calls,[1,2],'one check for a burst, including after pruning');
  } finally {
    if(db.isTransaction)db.exec('ROLLBACK');
    events.close();
  }
  publish();
  await tick(2000);
  assert.deepEqual(calls,[1,2],'no checks after closing');
});

test('unrelated writes do not increase full sweep frequency and an in-process wake is not duplicated',async t=>{
  const {calls,publish,tick,events,db}=await receiver(t);
  try{
    for(let i=0;i<4;i++){
      db.exec('UPDATE config SET rev=rev+1');
      await tick(200);
    }
    assert.deepEqual(calls,[]);
    await tick(220);
    assert.deepEqual(calls,[0],'periodic recovery still works');
    publish();
    mail.emit(db.location());
    await tick(1);
    assert.deepEqual(calls,[0,1]);
    await tick(350);
    assert.deepEqual(calls,[0,1],'no repeated poll for the same notification');
  }finally{events.close()}
});

test('a cross-process burst during dispatch coalesces without a concurrent delivery',async t=>{
  const {calls,publish,tick,events,block}=await receiver(t);
  const finish=block();
  try {
    publish();
    await tick(205);
    publish();publish();
    await tick(250);
    assert.deepEqual(calls,[1]);
    finish();
    await tick(5);
    assert.deepEqual(calls,[1,3]);
    await tick(210);
    assert.deepEqual(calls,[1,3]);
  } finally {finish();events.close()}
});
