import test from 'node:test';
import assert from 'node:assert/strict';
import {buildConnectionView} from '../dist/dashboard-connections.js';
const metrics={active_contexts:1,live_jobs:0,queued_jobs:0,active_run_slots:0,max_concurrent_runs:4,downstream_mcp:1,codex_watches:0,retained_bytes:0,in_flight_tools:1};
const instance=(id,channel,status='online')=>({backend_instance:id,channel_id:channel,channel_name:channel,transport:'stdio',owner_hash:'synthetic',pid:1,started_at:1,last_heartbeat_at:10,status,http_in_flight:0,http_auth_failures:0,providers:{},update_status:null,metrics});
const request=(id,backend,operation,tool='run',action=null)=>({seq:1,request_id:id,backend_instance:backend,channel_id:backend==='a'?'alpha':'beta',channel_name:backend==='a'?'Alpha':'Beta',transport:'stdio',tool,action,context_id:null,operation_id:operation,target_summary:null,status:'running',error_code:null,started_at:1,finished_at:null,duration_ms:null,args_preview:JSON.stringify({execution:{kind:'program',executable:'node',args:['worker.mjs']}}),result_preview:null,response_bytes:0,has_images:false});
const snapshot=()=>({channels:[],instances:[instance('b','beta'),instance('a','alpha')],active_contexts:[],active_jobs:[],downstream_connections:[],active_requests:[]});
test('downstream cards show the MCP action and tool without routing identifiers',()=>{
 const s=snapshot();
 s.active_requests=[{...request('one','a','op','mcp','call'),args_preview:'{"server_id":"internal-42","tool_name":"list_files"}',target_summary:'internal-42 / list_files'}];
 const [task]=buildConnectionView(s).tasks;
 assert.deepEqual([task.name,task.command],['mcp.call','list_files']);
});
test('idle connections keep stable identity order and open contexts alone are not running tasks',()=>{
 const s=snapshot();s.active_contexts=[{context_id:'open',backend_instance:'a',channel_id:'alpha',state:'active',expires_at:1000,task:'Waiting',cwd:'C:/synthetic',docs_required:1,docs_complete:1,updated_at:1}];
 const first=buildConnectionView(s,20);assert.deepEqual(first.channels.map(c=>c.id),['alpha','beta']);assert.equal(first.tasks.length,0);
 s.instances.reverse();s.instances[0].last_heartbeat_at=100;assert.deepEqual(buildConnectionView(s,25),first);
});
test('requests and live jobs are correlated by backend and operation; inactive backends and history stay hidden',()=>{
 const s=snapshot();s.instances.push(instance('off','offline','offline'));
 s.active_requests=[request('one','a','same'),request('two','b','same','mcp','call'),request('off','off','off'),request('poll','a','poll','job','status'),{...request('old','a','old'),status:'completed'}];
 s.active_jobs=[{job_id:'job',backend_instance:'a',channel_id:'alpha',context_id:'open',operation_id:'same',tool:'run',executable:'node',cwd:'C:/synthetic',lifetime:'background',status:'running',pid:7,stdout_bytes:0,stderr_bytes:0,started_at:1,updated_at:2}];
 const view=buildConnectionView(s,20);assert.equal(view.tasks.length,2);assert.ok(view.tasks.every(t=>t.stage==='downstream'));assert.equal(new Set(view.tasks.map(t=>t.key)).size,2);
 assert.ok(!JSON.stringify(view.tasks.map(t=>t.command)).includes('{'));assert.match(view.tasks[0].command,/node/);
});

test('background task descriptions reuse their own retained dispatch arguments without showing the completed receipt as the job result',()=>{
 const s=snapshot();s.active_jobs=[{job_id:'job',backend_instance:'a',channel_id:'alpha',context_id:'open',operation_id:'owned',tool:'run',executable:'node',cwd:'C:/synthetic',lifetime:'background',status:'running',pid:7,stdout_bytes:0,stderr_bytes:0,started_at:1,updated_at:2}];
 s.recent_requests=[{...request('receipt','a','owned'),status:'completed',result_preview:'{"status":"completed","job_id":"job"}'}];
 const task=buildConnectionView(s,20).tasks[0];assert.match(task.command,/worker\.mjs/);assert.equal(task.request.status,'running');assert.ok(!task.request.result_preview.includes('completed'));
});

test('selection identity survives dispatch becoming a background job and stays unique per backend operation',()=>{
 const s=snapshot();s.active_requests=[request('one','a','owned'),request('retry','a','owned'),request('two','b','owned')];
 const initial=buildConnectionView(s,20);assert.equal(initial.tasks.length,2);
 const selected=initial.tasks.find(t=>t.request.backend_instance==='a');
 s.recent_requests=[{...s.active_requests[0],status:'completed'}];s.active_requests=[];
 s.active_jobs=[{job_id:'job',backend_instance:'a',channel_id:'alpha',context_id:'open',operation_id:'owned',tool:'run',executable:'node',cwd:'C:/synthetic',lifetime:'background',status:'running',pid:7,stdout_bytes:0,stderr_bytes:0,started_at:1,updated_at:2}];
 const current=buildConnectionView(s,30).tasks.find(t=>t.key===selected.key);
 assert.ok(current);assert.equal(current.request.status,'running');assert.notEqual(initial.tasks[0].key,initial.tasks[1].key);
});

test('queued correlated work remains in processing and paused channels retain their state',()=>{
 const s=snapshot();s.channels=[{channel_id:'alpha',name:'Alpha',paused:true}];s.active_requests=[request('one','a','owned')];
 s.active_jobs=[{job_id:'job',backend_instance:'a',channel_id:'alpha',context_id:'open',operation_id:'owned',tool:'run',executable:'node',cwd:'C:/synthetic',lifetime:'background',status:'queued',pid:null,stdout_bytes:0,stderr_bytes:0,started_at:1,updated_at:2}];
 const view=buildConnectionView(s,20);assert.equal(view.tasks[0].stage,'processing');
});
test('paused and draining channel indicators do not claim to be online',()=>{
 const s=snapshot();s.channels=[{channel_id:'alpha',name:'Alpha',paused:true}];s.instances[0].status='draining';
 const view=buildConnectionView(s,20);assert.equal(view.channels.find(c=>c.id==='alpha').status,'paused');
 assert.equal(view.channels.find(c=>c.id==='beta').status,'draining');
 s.instances[0].status='online';
 const online=buildConnectionView(s,20);
 assert.equal(online.channels.find(c=>c.id==='beta').status,'online');
});
test('timeline keeps 20ms work visible, separates overlaps and folds dense bursts without loss',async()=>{
 const {timelineGroups}=await import('../dist/dashboard-connections.js');
 const short={...request('short','a',null),started_at:100,finished_at:120,duration_ms:20,status:'completed'};
 const events=Array.from({length:6},(_,i)=>({...short,request_id:String(i),started_at:100+i}));
 const groups=timelineGroups(events,0,60000,600);
 assert.equal(groups.flatMap(g=>g.events).length,6);
 assert.equal(groups.length,3);
 assert.ok(groups.every(g=>g.width>=10));
 assert.equal(new Set(groups.map(g=>g.lane)).size,3);
});
