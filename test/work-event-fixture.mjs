import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {botRequest,changeConnection,connections,issueClaim} from '../dist/work-connections.js';
import {initConnections} from '../dist/work-inbox-schema.js';

// Import the state an owner had already confirmed in a pre-claim release.
// These credentials also support legacy manual tokens and event tickets.
export function confirmEventClient(db,agent_id,origin='https://events.example.invalid',proof='fixture-'+agent_id) {
  initConnections(db);
  const id=randomBytes(24).toString('hex'),now=Date.now();
  db.prepare('INSERT INTO work_connections(actor,id,origin,proof,requested_at,paired_at,last_seen) VALUES(?,?,?,?,?,?,?)')
    .run(agent_id,id,origin,proof,now,now,now);
  db.prepare('INSERT INTO work_identity(id) VALUES(?)').run(id);
  return {id,url:origin+'/bots/'+id+'/mcp'};
}

// Use the normal claim path for all newly created inboxes.
export function claimInbox(db,agent_id,origin,proof='fixture-'+agent_id,account='user',existingUrl) {
  if(!existingUrl)assert(changeConnection(db,origin,{agent_id,action:'create'}));
  const url=existingUrl??connections(db).find(link=>link.agent_id===agent_id).url;
  const id=new URL(url).pathname.split('/')[2];
  const claim=issueClaim(db,origin,agent_id,url);
  assert.ok(claim?.code);
  const bot=botRequest(db,id,origin,proof,account,claim.code);
  assert.equal(bot?.claimed,true);
  const confirm=()=>changeConnection(db,origin,{agent_id,url,action:'confirm',claim_id:claim.id});
  return {url,id,bot,confirm};
}
export function pairInbox(db,actor,origin,proof='fixture-'+actor,account='user') {
  const {url,id,confirm}=claimInbox(db,actor,origin,proof,account);
  assert(confirm());
  const bot=botRequest(db,id,origin,proof,account);
  assert.equal(bot?.confirmed,true);
  return {url,id,bot};
}
