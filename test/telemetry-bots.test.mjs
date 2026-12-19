import './enable-work.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HostObserver } from '../dist/host-observer.js';
import { UnionHost } from '../dist/host.js';
import { WorkStore } from '../dist/work-store.js';
import { changeConnection, botRequest, connections } from '../dist/work-connections.js';
import { TelemetryStore } from '../dist/telemetry-store.js';
import { createDashboardRoutes } from '../dist/dashboard-routes.js';
import { buildConnectionView, mergeActivities } from '../dist/dashboard-connections.js';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'union-tele48-'));
  const old = process.env.UNION_MCP_WORK_DB;
  const work = new WorkStore(process.env.UNION_MCP_WORK_DB = join(cwd,'work.sqlite'));
  const opts = {harnessDirectory:resolve('harness'),stateDirectory:join(cwd,'host')};
  const host = new UnionHost(opts);
  const dbPath = join(cwd,'telemetry.sqlite');
  const store = new TelemetryStore({dbPath});
  const observer = new HostObserver(host,{dbPath,transport:'http',channelId:'sample',pollIntervalMs:0});
  host.setObserver(observer);
  observer.start();
  const {agent_id,token} = await work.call('user',{operation_id:randomUUID(),action:'pair',name:'Sample Bot'});
  const origin = 'https://union.example.invalid';
  changeConnection(work.db,origin,{action:'create',agent_id});
  const [{url}] = connections(work.db);
  const id = new URL(url).pathname.split('/')[2];
  botRequest(work.db,id,origin,'sample');
  assert(changeConnection(work.db,origin,{action:'confirm',agent_id,url}));
  const child = new UnionHost({...opts,stateDirectory:join(cwd,'child')},botRequest(work.db,id,origin,'sample'));
  host.attachBot(child);
  t.after(async()=>{
    await host.detachBot(child);
    await host.shutdown();
    store.close();
    work.close();
    if(old===undefined)delete process.env.UNION_MCP_WORK_DB;
    else process.env.UNION_MCP_WORK_DB=old;
    await rm(cwd,{recursive:true,force:true,maxRetries:5});
  });
  const route = createDashboardRoutes({work,store,port:()=>0,auth:{getSession:()=>({})}});
  async function list(query){
    let result;
    await route({method:'GET',socket:{}},{writeHead:code=>assert.equal(code,200),end:body=>result=JSON.parse(body)},
      new URL('/api/requests?'+query,origin));
    return result;
  }
  const open = {action:'open',cwd,task:'private-task',mode:'work',work_token:token,inbox_after:0};
  return {store,child,host,open,agent_id,token,id,list,work,observer};
}

test('verified Bot traffic spans paired and token contexts, excluding forged and unverified sources',async t=>{
  const {host,child,open,store,agent_id,id,token,list}=await fixture(t);
  const {context_id}=await child.call('context',{...open,work_token:'paired'});
  await child.call('inbox',{context_id,action:'get',after:0});
  await assert.rejects(child.call('message',{context_id,action:'private-invalid',text:'private-body'}));
  const manual=await host.call('context',open);
  await host.call('work',{context_id:manual.context_id,action:'snapshot'});
  await assert.rejects(host.call('context',{...open,work_token:'wrong'}));
  await assert.rejects(host.call('message',{action:'send',agent_id,bot_id:agent_id,text:'private-body'}));
  store.setChannelPaused('sample',true);
  await assert.rejects(child.call('inbox',{context_id,action:'wait',after:0,wait_ms:1}),{code:'CHANNEL_PAUSED'});
  const all=store.listRequests();
  assert.equal(all.length,8);
  assert.doesNotMatch(JSON.stringify(all),/private-|Sample Bot/);
  assert(![id,token].some(secret=>JSON.stringify(all).includes(secret)));
  const filtered=await list('bots=1&timeline=5');
  assert.equal(filtered.total,6);
  assert.deepEqual(filtered.requests.map(r=>r.tool),['inbox','work','context','message','inbox','context']);
  assert(filtered.requests.every(r=>r.bot_id===agent_id && !('args_preview' in r)));
  assert.deepEqual(filtered.bots,[{id:agent_id,name:'Sample Bot'}]);
  const page=await list('bots=1&status=errors&limit=1');
  assert.equal(page.total,2);
  assert.equal(page.requests[0].status,'blocked_paused');
  const next=await list('bots=1&status=errors&before_seq='+page.requests[0].seq);
  assert.equal(next.total,2);
  assert.equal(next.requests.length,1);
  assert.equal((await list('bots=1&search=inbox.get')).total,1);
  assert.equal((await list('bots=1&channel_id=other')).total,0);
});

test('Bot labels stay distinct across filters and omit private URLs even from legacy profiles',async t=>{
  const {child,open,work,list,id,agent_id}=await fixture(t);
  await child.call('context',open);
  const other=await work.call('user',{operation_id:randomUUID(),action:'pair',name:'Sample Bot'});
  const result=await list('bots=1&limit=1');
  const index=[agent_id,other.agent_id].sort().indexOf(agent_id)+1;
  assert.deepEqual(result.bots,[{id:agent_id,name:'Sample Bot #'+index}]);
  work.db.prepare('UPDATE agents SET name=? WHERE id=?').run('https://example.invalid/bots/'+id+'/mcp',agent_id);
  assert(!JSON.stringify(await list('bots=1')).includes(id));
});

test('shared backend operations stay separate per Bot and merge only their own job and SSE duplicates',()=>{
  const store=new TelemetryStore({dbPath:':memory:'});
  try{
    const base={backend_instance:'a',channel_id:'demo',channel_name:'Demo',transport:'http',
      operation_id:'same',tool:'run',action:null,started_at:1,context_id:'ctx',target_summary:null,args_preview:'{}'};
    const [first,second]=[randomUUID(),randomUUID()];
    for(const bot_id of [first,second,undefined])store.recordRequestStart({...base,request_id:bot_id??'local',bot_id});
    const active_requests=store.listRequests();
    const active_jobs=[{...base,bot_id:first,job_id:'one',cwd:'first',status:'queued'}];
    const {tasks}=buildConnectionView({channels:[],instances:[{...base,status:'online',metrics:{}}],
      active_requests,active_jobs,active_contexts:[]});
    assert.equal(tasks.length,3);
    assert.deepEqual(tasks.filter(t=>t.stage==='queued').map(t=>t.request.bot_id),[first]);
    assert.equal(mergeActivities(store.timelineRows(store.listRequests({timeline:true})),active_requests,tasks).length,3);
  }finally{store.close()}
});

test('a Bot job completes on the shared observer without matching another source by operation',async t=>{
  const {host,child,store,agent_id,observer}=await fixture(t);
  const now=Date.now();
  const job={job_id:'job',backend_instance:child.backendInstance,operation_id:'same',context_id:'ctx',
    created_at:now,updated_at:now+10,status:'running'};
  t.mock.method(child,'inspectJob',()=>job);
  const snapshot=child.inspectRuntimeSnapshot();
  t.mock.method(child,'inspectRuntimeSnapshot',()=>({...snapshot,jobs:job.status!=='running'?[]:[{
    ...job,bot_id:agent_id,tool:'run',cwd:'demo',executable:'node',started_at:now,lifetime:'context',
    stdout_bytes:0,stderr_bytes:0,pid:null,
  }]}));
  const request={...job,backend_instance:host.backendInstance,channel_id:'sample',channel_name:'sample',
    tool:'run',transport:'http',action:null,target_summary:null,started_at:now,args_preview:'{}'};
  for(const request_id of ['mine','other']){
    store.recordRequestStart({...request,request_id,bot_id:request_id==='mine'?agent_id:undefined});
    store.recordRequestFinish({request_id,pendingJobId:request_id==='mine'?'job':undefined,
      status:'completed',finished_at:now+1,duration_ms:1,error_code:null,response_bytes:0,has_images:false,result_preview:'{}'});
  }
  observer.syncSnapshot();
  assert.equal(store.listActiveJobs()[0].bot_id,agent_id);
  assert.equal(store.countRequests({activity:true,status:'running'}),1);
  job.status='completed';
  observer.syncSnapshot();
  assert.equal(store.getRequest('mine').job_status,'completed');
});
