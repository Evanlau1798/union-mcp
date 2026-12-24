import './enable-work.mjs';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { WorkStore } from '../dist/work-store.js';
import { pairInbox } from './work-event-fixture.mjs';
export async function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),'work-handling-'));
  const previous=process.env.UNION_MCP_WORK_DB;
  const store=new WorkStore(process.env.UNION_MCP_WORK_DB=join(cwd,'store.sqlite')),db=store.db;
  const hosts=[],create=()=>{
    const host=new UnionHost({stateDirectory:join(cwd,'state'+hosts.length),harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url))});
    hosts.push(host);
    return host;
  };
  t.after(async()=>{
    for(const host of hosts)await host.shutdown();
    store.close();
    if(previous===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=previous;
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  });
  const host=create(),user=(action,fields)=>store.call('user',{action,operation_id:randomUUID(),...fields});
  const {agent_id:actor}=await user('pair',{name:'bot'});
  const other=await user('pair',{name:'other'});
  const {room_id}=await user('room',{peer_id:actor});
  const group=await user('room',{name:'shared',members:[actor,other.agent_id]});
  const origin='https://union.example.invalid';
  const {url,bot}=pairInbox(db,actor,origin,'proof');
  const open=(input={},server=host,identity=bot)=>server.work.open({action:'open',mode:'work',task:'inbox',cwd,...input},undefined,identity);
  const send=(fields={})=>user('send',{room_id,text:'hello',...fields}).then(x=>x.message_id);
  const reply=(context_id,reply_to,fields={},server=host)=>server.work.call({context_id,action:'send',room_id,
    text:'answer',operation_id:randomUUID(),reply_to,ack_reply:true,...fields});
  let time=Date.now();
  const advance=ms=>time+=ms;
  t.mock.method(Date,'now',()=>time);
  return {store,db,url,host,actor,room_id,group,other,bot,user,send,open,reply,create,advance};
}
