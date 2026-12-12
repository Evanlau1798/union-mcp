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

test('queued work is distinct from execution and paused channels retain their state',()=>{
 const s=snapshot();s.channels=[{channel_id:'alpha',name:'Alpha',paused:true}];s.active_requests=[request('one','a','owned')];
 s.active_jobs=[{job_id:'job',backend_instance:'a',channel_id:'alpha',context_id:'open',operation_id:'owned',tool:'run',executable:'node',cwd:'C:/synthetic',lifetime:'background',status:'queued',pid:null,stdout_bytes:0,stderr_bytes:0,started_at:1,updated_at:2}];
 const view=buildConnectionView(s,20);assert.equal(view.tasks[0].stage,'queued');
 assert.equal(view.tasks[0].output,undefined);
});
test('a returned dispatch receipt does not certify background success after the job disappears',async()=>{
 const {jobOutcome}=await import('../dist/dashboard-connections.js');
 for(const [tool,action] of [['run',null],['browser_use','run']]){
   const activity={...request('dispatch','a','owned',tool,action),status:'completed'};
   const label=result=>jobOutcome?.({...activity,result_preview:JSON.stringify(result)})??'已完成';
   assert.equal(label({status:'running'}),'已派發 · 結果未回報');
   assert.equal(label({status:'queued'}),'已派發 · 結果未回報');
   assert.equal(label({status:'timed_out'}),'已逾時');
   assert.equal(label({status:'failed'}),'失敗');
   assert.equal(label({status:'completed'}),'已完成');
   assert.equal(jobOutcome(activity),'請求已回傳');
 }
});
test('live command metadata follows its own backend through dispatch, queue and background execution',()=>{
 const s=snapshot();
 const r={...request('one','a','owned'),context_id:'ctx',started_at:10};
 s.active_requests=[r];
 s.active_contexts=['b','a'].map(backend_instance=>({backend_instance,context_id:'ctx',state:'active',cwd:'C:/'+backend_instance}));
 const task=()=>buildConnectionView(s,100).tasks[0];
 assert.equal(task().cwd,'C:/a');
 r.args_preview=JSON.stringify({cwd:'work',execution:{executable:'node',args:['--token','sensitive']}});
 assert.equal(task().cwd,'work');
 assert.doesNotMatch(task().command,/sensitive/);
 s.active_jobs=[{backend_instance:'a',channel_id:'alpha',job_id:'job',operation_id:'owned',tool:'run',
   executable:'node',cwd:'C:/a/work',status:'running',started_at:15,stdout_bytes:2048,stderr_bytes:0,lifetime:'oneshot'}];
 const running=task();
 assert.equal(running.cwd,'C:/a/work');
 assert.deepEqual(running.output,{stdout:2048,stderr:0});
 assert.equal(running.background,false);
 s.active_requests=[];s.recent_requests=[{...r,status:'completed'}];
 const background=task();
 assert.equal(background.key,running.key);
 assert.equal(background.background,true);
 assert.equal(background.startedAt,running.startedAt);
 assert.equal(background.startedAt,10);
 assert.doesNotMatch(background.command,/sensitive/);
 s.active_jobs=[];
 assert.equal(buildConnectionView(s,110).tasks.length,0);
});
test('browser dispatch and dotted job share a safe action summary without script arguments',()=>{
 const s=snapshot();
 const r={...request('one','a','owned','browser_use','run'),args_preview:JSON.stringify({source:'await page.fill("#password","private"); await page.screenshot()'})};
 s.active_requests=[r];
 s.active_jobs=[{backend_instance:'a',channel_id:'alpha',job_id:'job',operation_id:'owned',tool:'browser_use.run',
   executable:'ego',cwd:'C:/demo',status:'running',started_at:2,stdout_bytes:0,stderr_bytes:0,lifetime:'oneshot'}];
 const [active]=buildConnectionView(s,10).tasks;
 assert.match(active.command,/page\.screenshot/);
 assert.doesNotMatch(active.command,/password|private/);
 s.active_requests=[];s.recent_requests=[{...r,status:'completed'}];
 const [background]=buildConnectionView(s,15).tasks;
 assert.equal(background.command,active.command);
 assert.equal(background.name,'browser_use.run');
 s.recent_requests[0].args_preview=JSON.stringify({source:'await page.keyboard.type("private")'});
 assert.doesNotMatch(buildConnectionView(s,16).tasks[0].command,/private/);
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

test('activity keeps live work first, removes duplicates and returns finished rows to start order',async()=>{
 const {mergeActivities}=await import('../dist/dashboard-connections.js');
 const early=request('early','a','op'), late={...request('late','b','op'),started_at:20,finished_at:25,duration_ms:5,status:'completed'};
 const live={...snapshot(),active_requests:[early]};
 const tasks=buildConnectionView(live,30).tasks;
 const done={...early,status:'completed',finished_at:40,duration_ms:39};
 const list=(recent,active,history)=>mergeActivities(history,recent,active).map(r=>[r.request_id,r.status]);
 assert.deepEqual(list([early],tasks,[early,late]),[['early','running'],['late','completed']]);
 assert.deepEqual(list([done],[],[early,late]),[['late','completed'],['early','completed']]);
 assert.deepEqual(list([early],tasks,[done,late]),[['late','completed'],['early','completed']]);
 assert.deepEqual(list([early],[],[done,late]),[['late','completed'],['early','completed']]);
});
