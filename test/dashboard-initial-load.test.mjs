import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {serveDashboard} from '../dist/dashboard-server.js';
import {writeAuthFile} from '../dist/dashboard-auth.js';
import {DashboardChannelManager} from '../dist/dashboard-channels.js';

test('initial overview and live telemetry do not wait for slow native service inspection',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'union-dashboard-fast-')),artifacts=path.join(root,'.artifacts');await mkdir(artifacts);
 const config=path.join(artifacts,'services.json');await writeFile(config,'{"services":[]}');
 const auth=path.join(artifacts,'auth.json');writeAuthFile(auth,'reader','SyntheticOnly#2026');
 let release;const pending=new Promise(resolve=>{release=resolve;});let active=0,peak=0;
 const server=await serveDashboard({port:0,repoRoot:root,artifactsRoot:artifacts,dbPath:path.join(artifacts,'telemetry.sqlite'),authPath:auth,managedServicesPath:config,autostartPath:config,staticDir:root,streamIntervalMs:15,
  services:{async listStatuses(){active++;peak=Math.max(peak,active);await pending;active--;return [];},async startService(){throw Error('No starts');},async stopService(){throw Error('No stops');},async restartService(){throw Error('No restarts');}}});
 const abort=new AbortController();let reader;
 t.after(async()=>{release();abort.abort();await reader?.cancel().catch(()=>{});await server.close();await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50});});
 server.store.upsertChannel({channel_id:'visible',name:'Visible immediately',kind:'stdio_local',managed:true,autostart:false,paused:false,service_name:null,state_directory:null,config:{}});
 const record={backend_instance:'fixture',channel_id:'visible',channel_name:'Visible immediately',transport:'stdio',tool:'run',action:null,context_id:null,operation_id:null,target_summary:'node --password LegacyTarget#2026',started_at:1,args_preview:JSON.stringify({execution:{args:['--password','LegacyArg#2026']}})};
 server.store.recordRequestStart({...record,request_id:'long-running',status:'running'});
 for(let i=0;i<90;i++)server.store.recordRequestStart({...record,request_id:`finished-${i}`,status:'completed',started_at:i+2,finished_at:i+3,duration_ms:1});
 const login=await fetch(server.url+'/api/auth/login',{method:'POST',headers:{origin:server.url,'content-type':'application/json'},body:JSON.stringify({username:'reader',password:'SyntheticOnly#2026'})});
 const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
 const overviewPromise=fetch(server.url+'/api/overview',{headers,signal:abort.signal}).then(r=>r.json()).catch(()=>null);
 const initial=await Promise.race([overviewPromise,new Promise(resolve=>setTimeout(()=>resolve(null),500))]);
 assert.ok(initial,'already available telemetry must return before native inspection settles');assert.equal(initial.channels[0].name,'Visible immediately');
 assert.ok(Array.isArray(initial.active_requests),'active requests need their own bounded feed independent of the latest traffic page');
 assert.equal(initial.active_requests[0].request_id,'long-running');
 for(const url of ['/api/overview','/api/requests','/api/requests/long-running']){
  const text=await(await fetch(server.url+url,{headers})).text();assert.doesNotMatch(text,/LegacyTarget#2026|LegacyArg#2026/,'legacy stored previews must be redacted at every read boundary');
 }
 const streamPromise=fetch(server.url+'/api/stream',{headers,signal:abort.signal}).then(r=>{reader=r.body.getReader();return reader.read();}).catch(()=>null);
 const frame=await Promise.race([streamPromise,new Promise(resolve=>setTimeout(()=>resolve(null),500))]);
 assert.ok(frame,'the first SSE snapshot must also be available while native inspection is pending');
 assert.doesNotMatch(new TextDecoder().decode(frame.value),/LegacyTarget#2026|LegacyArg#2026/);
 server.store.upsertChannel({channel_id:'visible',name:'Changed while inspection pending',kind:'stdio_local',managed:true,autostart:false,paused:false,service_name:null,state_directory:null,config:{}});
 const timeout=setTimeout(()=>abort.abort(),1000);try{let text='';while(!text.includes('Changed while inspection pending')){const next=await reader.read();assert.equal(next.done,false);text+=new TextDecoder().decode(next.value);}}finally{clearTimeout(timeout);}
 assert.equal(peak,1,'initial API, SSE and timer share the same pending service inspection');
});

test('failed background inspection respects retry backoff even when an older successful cache exists',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'union-dashboard-retry-')),artifacts=path.join(root,'.artifacts');await mkdir(artifacts);
 const auth=path.join(artifacts,'auth.json');writeAuthFile(auth,'reader','SyntheticOnly#2026');
 let clock=Date.now(),reject=false,failures=0,calls=0;
 const original=DashboardChannelManager.prototype.listChannelViews;
 DashboardChannelManager.prototype.listChannelViews=function(){calls++;if(reject&&++failures<=8)return Promise.reject(Error('Synthetic whole-inspection failure'));return original.call(this);};
 const server=await serveDashboard({port:0,repoRoot:root,artifactsRoot:artifacts,dbPath:path.join(artifacts,'telemetry.sqlite'),authPath:auth,managedServicesPath:path.join(artifacts,'missing.json'),autostartPath:path.join(artifacts,'missing.json'),staticDir:root,streamIntervalMs:15,now:()=>clock});
 const abort=new AbortController();let reader;
 t.after(async()=>{reject=false;abort.abort();await reader?.cancel().catch(()=>{});await server.close();DashboardChannelManager.prototype.listChannelViews=original;await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:50});});
 const login=await fetch(server.url+'/api/auth/login',{method:'POST',headers:{origin:server.url,'content-type':'application/json'},body:JSON.stringify({username:'reader',password:'SyntheticOnly#2026'})});
 const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
 const stream=await fetch(server.url+'/api/stream',{headers,signal:abort.signal});reader=stream.body.getReader();await reader.read();
 await new Promise(resolve=>setTimeout(resolve,30));assert.ok(calls>0);
 reject=true;clock+=6000;await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(failures,1,'a failed refresh must not recursively re-query through its completion broadcast');
 clock+=6000;await new Promise(resolve=>setTimeout(resolve,50));assert.equal(failures,2);
});
