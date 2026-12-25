import type {DatabaseSync} from 'node:sqlite';
import {check} from './work-data.js';

// Runs inside the same immediate transaction as the user action and its receipt.
export function removeChat(db:DatabaseSync,room:string,removeRoom:boolean){
  const run=(sql:string)=>db.prepare(sql).run(room);
  const exists=(table:string)=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const tasks='SELECT id FROM tasks WHERE room_id=?';
  const sessions='SELECT id FROM dev_sessions WHERE room_id=?';
  const busy="status IN ('queued','running','waiting')";
  const guard=db.prepare(`SELECT 1 FROM tasks WHERE ${busy} AND (room_id=:room OR
    room_id IN (SELECT room_id FROM dev_sessions WHERE public_room_id=:room) OR
    id IN (SELECT child FROM task_children WHERE parent IN (SELECT id FROM tasks WHERE room_id=:room)))
    UNION ALL SELECT 1 FROM commands WHERE task IN (SELECT id FROM tasks WHERE room_id=:room)
      AND state IN ('attaching','dispatching','queued')
    UNION ALL SELECT 1 FROM dev_queue WHERE session_id IN (SELECT id FROM dev_sessions WHERE room_id=:room)
    UNION ALL SELECT 1 FROM approvals WHERE json_extract(input,'$.room_id')=:room
      OR json_extract(input,'$.task_id') IN (SELECT id FROM tasks WHERE room_id=:room)`);
  check(!guard.get({room}),'Stop or transfer active work first.');

  if(exists('automation_targets')){
    run('UPDATE automation_targets SET revoked=1 WHERE room=?');
    const rules='SELECT rule_id FROM automation_targets WHERE room=?';
    run(`UPDATE automation_replays SET result=NULL WHERE rule_id IN (${rules})`);
    if(removeRoom){
      if(exists('automation_event_cursors'))run(`DELETE FROM automation_event_cursors WHERE rule_id IN (${rules})`);
      if(exists('automation_conditions'))run(`DELETE FROM automation_conditions WHERE rule_id IN (${rules})`);
      run(`UPDATE automation_rules SET state='deleted',title='',trigger='{}',next_at=NULL,approved=0
        WHERE id IN (${rules})`);
      run('DELETE FROM automation_targets WHERE room=?');
    }
  }
  if(exists('automation_rule_steps')){
    run('UPDATE automation_rule_steps SET revoked=1 WHERE room=?');
    const srules='SELECT DISTINCT rule_id FROM automation_rule_steps WHERE room=?';
    run(`UPDATE automation_replays SET result=NULL WHERE rule_id IN (${srules})`);
    if(removeRoom){
      if(exists('automation_event_cursors'))run(`DELETE FROM automation_event_cursors WHERE rule_id IN (${srules})`);
      if(exists('automation_conditions'))run(`DELETE FROM automation_conditions WHERE rule_id IN (${srules})`);
      run(`UPDATE automation_rules SET state='deleted',title='',trigger='{}',next_at=NULL,approved=0
        WHERE id IN (${srules})`);
      run(`DELETE FROM automation_rule_steps WHERE rule_id IN (${srules})`);
    }
  }
  db.prepare('DELETE FROM work_shares WHERE source=? OR target=?').run(room,room);
  run('DELETE FROM delivery WHERE msg IN (SELECT id FROM messages WHERE room_id=?)');
  // Images, attachments, streaming items and notifications follow their owning message.
  run('DELETE FROM messages WHERE room_id=?');
  run(`UPDATE messages SET task_id=NULL WHERE task_id IN (${tasks})`);
  for(const table of ['commands','dev_turns','dev_access','dev_pending_titles']){
    run(`DELETE FROM ${table} WHERE task IN (${tasks})`);
  }
  if(exists('work_baselines'))run(`DELETE FROM work_baselines WHERE task IN (${tasks})`);
  run(`DELETE FROM runtime_approvals WHERE task_id IN (${tasks})`);
  run('DELETE FROM tasks WHERE room_id=?');
  if(exists('dev_chat_threads'))run(`DELETE FROM dev_chat_threads WHERE session IN (${sessions})`);
  run(`DELETE FROM dev_selected_access WHERE session IN (${sessions})`);
  run('DELETE FROM dev_sessions WHERE room_id=?');
  if(!removeRoom)return;

  run('UPDATE dev_sessions SET public_room_id=NULL WHERE public_room_id=?');
  run('DELETE FROM work_pins WHERE room=?');
  run('DELETE FROM members WHERE room=?');
  run('DELETE FROM rooms WHERE id=?');
}
