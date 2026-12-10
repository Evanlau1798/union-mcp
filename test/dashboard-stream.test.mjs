import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {serveDashboard} from '../dist/dashboard-server.js';
import {writeAuthFile} from '../dist/dashboard-auth.js';

test('slow live service polling is shared across stream ticks instead of launching overlapping queries',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'union-dash-stream-'));const artifacts=path.join(root,'.artifacts');await mkdir(artifacts);
 const config=path.join(artifacts,'services.json');await writeFile(config,JSON.stringify({services:[]}));
 const auth=path.join(artifacts,'auth.json');writeAuthFile(auth,'stream','SyntheticStream#2026');
 let clock=Date.now(),blocked=false,active=0,peak=0;const releases=[];
 const server=await serveDashboard({port:0,repoRoot:root,artifactsRoot:artifacts,dbPath:path.join(artifacts,'telemetry.sqlite'),authPath:auth,managedServicesPath:config,autostartPath:config,staticDir:root,streamIntervalMs:15,now:()=>clock,
 services:{async listStatuses(){if(blocked){active++;peak=Math.max(peak,active);await new Promise(resolve=>releases.push(resolve));active--;}return [];},async startService(){throw Error('No starts');},async stopService(){throw Error('No stops');},async restartService(){throw Error('No restarts');}}});
 const abort=new AbortController();let reader;
 t.after(async()=>{blocked=false;for(const resolve of releases)resolve();abort.abort();await reader?.cancel().catch(()=>{});await server.close();await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
 const login=await fetch(server.url+'/api/auth/login',{method:'POST',headers:{origin:server.url,'content-type':'application/json'},body:JSON.stringify({username:'stream',password:'SyntheticStream#2026'})});assert.equal(login.status,200);
 const stream=await fetch(server.url+'/api/stream',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]},signal:abort.signal});reader=stream.body.getReader();await reader.read();
 blocked=true;clock+=6000;
 const deadline=Date.now()+2000;while(active===0&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(active>0);
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(peak,1,'stream ticks must not start another native status query while the previous one is pending');
 blocked=false;for(const resolve of releases)resolve();
 const add=id=>server.store.upsertChannel({channel_id:id,name:id,kind:'stdio_local',managed:true,autostart:false,paused:false,service_name:null,state_directory:null,config:{}});
 const observe=async id=>{
  const timer=setTimeout(()=>abort.abort(),2000);
  try{let text='';while(!text.includes(`"channel_id":"${id}"`)){const frame=await reader.read();assert.equal(frame.done,false);text+=new TextDecoder().decode(frame.value);}}
  finally{clearTimeout(timer);}
 };
 add('first-change');await observe('first-change');
 add('next-change');clock+=6000;await observe('next-change');
});

test('a service restart during a slow snapshot queues one fresh query and publishes PID-only changes',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'union-dash-stream-race-'));const artifacts=path.join(root,'.artifacts');await mkdir(artifacts);
 const config=path.join(artifacts,'services.json');await writeFile(config,JSON.stringify({services:[]}));
 const auth=path.join(artifacts,'auth.json');writeAuthFile(auth,'stream','SyntheticStream#2026');
 let clock=Date.now(),blocked=false,pid=111,entered=false;const releases=[];
 const server=await serveDashboard({port:0,repoRoot:root,artifactsRoot:artifacts,dbPath:path.join(artifacts,'telemetry.sqlite'),authPath:auth,managedServicesPath:config,autostartPath:config,staticDir:root,streamIntervalMs:15,now:()=>clock,
 services:{async listStatuses(){const observed=pid;if(blocked){entered=true;await new Promise(resolve=>releases.push(resolve));}return [{name:'synthetic',running:true,pid:observed,ambiguous:false,ready_port:28593}];},async startService(){throw Error('No starts');},async stopService(){throw Error('No stops');},async restartService(){pid=222;return {started:true};}}});
 server.store.upsertChannel({channel_id:'managed',name:'Managed',kind:'stdio_local',managed:true,autostart:false,paused:false,service_name:'synthetic',state_directory:null,config:{service_names:['synthetic']}});
 const abort=new AbortController();let reader;
 t.after(async()=>{blocked=false;for(const resolve of releases)resolve();abort.abort();await reader?.cancel().catch(()=>{});await server.close();await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
 const login=await fetch(server.url+'/api/auth/login',{method:'POST',headers:{origin:server.url,'content-type':'application/json'},body:JSON.stringify({username:'stream',password:'SyntheticStream#2026'})});const csrf=(await login.json()).csrf_token;
 const headers={cookie:login.headers.get('set-cookie').split(';')[0],origin:server.url,'content-type':'application/json','X-Union-CSRF':csrf};
 const stream=await fetch(server.url+'/api/stream',{headers,signal:abort.signal});reader=stream.body.getReader();await reader.read();
 blocked=true;clock+=6000;const deadline=Date.now()+2000;while(!entered&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(entered,true);
 const restarted=await fetch(server.url+'/api/channels/managed/service/restart',{method:'POST',headers,body:'{}'});assert.equal(restarted.status,200);
 blocked=false;for(const resolve of releases)resolve();
 const observe=async value=>{const timer=setTimeout(()=>abort.abort(),1500);try{let text='';while(!text.includes(`"pid":${value}`)){const frame=await reader.read();assert.equal(frame.done,false);text+=new TextDecoder().decode(frame.value);}}catch(error){throw new Error(`Did not publish PID ${value}`,{cause:error});}finally{clearTimeout(timer);}};
 await observe(222);
 pid=333;clock+=6000;await observe(333);
});
