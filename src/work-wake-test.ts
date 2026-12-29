import type { DatabaseSync } from 'node:sqlite';

const pattern='Union MCP · Wake test. Reply to this message within 120 seconds with only this code: '
  +'[0-9a-f]'.repeat(12);

export function hasWakeTests(db:DatabaseSync){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_event_tests'").get();
}

// sendWakeTest bypasses WorkStore.call. Even old dashboards leave the original
// singleton mention and delivery but no user operation receipt. Use that only
// for an exact match to the legacy format, after the latest test row is gone.
function legacyProbe(probe:string,recipient?:string){
  const addressed=recipient?`${probe}.mentions=json_array(${recipient})`:
    `EXISTS(SELECT 1 FROM delivery target WHERE target.msg=${probe}.id AND ${probe}.mentions=json_array(target.actor))`;
  return `CASE WHEN ${probe}.sender_id='user' AND ${probe}.kind='message' AND ${probe}.task_id IS NULL
    AND ${probe}.reply_to IS NULL AND ${probe}.image_id IS NULL AND ${probe}.depth=0 AND ${probe}.text GLOB '${pattern}'
    THEN ${addressed}
      AND NOT EXISTS(SELECT 1 FROM receipts op WHERE op.actor='user' AND json_extract(op.result,'$.message_id')=${probe}.id)
    ELSE 0 END`;
}

// Return false for system challenges or the addressed Bot's replies to them.
// An ordinary poll can still pick up the current live challenge for its target.
export function withoutWakeTest(message:string,tracked:boolean,live?:{actor:string;clock:string}){
  const probe=(p:string,recipient?:string)=>{
    const matches=recipient?` AND test.actor=${recipient}`:'';
    const recorded=tracked?`EXISTS(SELECT 1 FROM work_event_tests test WHERE test.msg=${p}.id${matches}) OR `:'';
    return `(${recorded}${legacyProbe(p,recipient)})`;
  };
  const current=tracked&&live?` AND NOT EXISTS(SELECT 1 FROM work_event_tests test
    WHERE test.msg=${message}.id AND test.actor=${live.actor} AND test.expires>${live.clock} AND test.passed_at IS NULL)`:'';
  return `NOT (${probe(message)}${current}) AND NOT EXISTS(
    SELECT 1 FROM messages question WHERE question.id=${message}.reply_to AND question.room_id=${message}.room_id
      AND ${probe('question',`${message}.sender_id`)})`;
}
