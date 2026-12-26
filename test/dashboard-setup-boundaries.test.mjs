import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createDashboardRoutes} from '../dist/dashboard-routes.js';
import {CloudflareTokenStore,cfCall} from '../dist/dashboard-cloudflare-token.js';
import {compensateCloudflare} from '../dist/dashboard-cloudflare-cleanup.js';

const ok=result=>Response.json({success:true,result});
for(const [verify,zones] of [['html','html'],['active','html'],['html','valid'],['active','wrong'],['missing','valid'],['invalidDate','valid'],['403','wrong']]){
 test('unconfirmed token never replaces stored credentials: '+verify+'/'+zones,async()=>{
  let writes=0;
  const reply=kind=>kind==='403'?new Response('',{status:403}):kind==='html'?new Response('<html/>'):
    ok(kind==='valid'?[]:kind==='active'?{status:'active'}:kind==='invalidDate'?{status:'active',expires_on:'???'}:{});
  const store=new CloudflareTokenStore({targetPath:'unused',allowedRoot:'unused',getStatus:()=>({configured:true,updated_at:1}),
    writeSecret:async()=>{writes++;return {updated_at:1}},fetchImpl:async url=>reply(url.includes('verify')?verify:zones)});
  await assert.rejects(store.saveToken('x'.repeat(42)),{code:'CF_UPSTREAM'});
  assert.equal(writes,0);
 });
}
for(const status of [403,404])test('zone proof still works for restricted verification endpoint '+status,async()=>{
 let writes=0;
 const store=new CloudflareTokenStore({targetPath:'unused',allowedRoot:'unused',getStatus:()=>({configured:true,updated_at:1}),
  writeSecret:async()=>{writes++;return {updated_at:1}},fetchImpl:async url=>url.includes('verify')?new Response('',{status}):ok([])});
 assert.equal((await store.saveToken('x'.repeat(42))).status,'valid');assert.equal(writes,1);
});
for(const status of [408,500,502,503,504])test('unconfirmed create '+status+' requires checking each unidentifiable resource',async()=>{
 for(const stage of ['dns','access_app','tunnel']){
  const err=await cfCall(async()=>new Response('',{status}),'test','POST','/fixture').catch(e=>e);
  const calls=[];
  await assert.rejects(compensateCloudflare(async url=>{calls.push(url);return ok({})},'test',err,stage,[{kind:stage,route:'/unsafe'}]),e=>{
    assert.equal(e.code,'CF_CLEANUP_INCOMPLETE');assert.equal(e.details.cleanup[0].unknown,true);return true;
  });
  assert.equal(calls.length,0);
 }
});

for(const action of ['provision','download'])test('maintenance and concurrent setup are excluded during '+action,{timeout:15000},async t=>{
 const enter=Promise.withResolvers(),resume=Promise.withResolvers(),calls=[];
 const config={api_token:'synthetic-only',account_id:'a'.repeat(32),zone_id:'d'.repeat(32),subdomain:'new',
   allowed_email:'owner@example.com',onboarding_platform:'chatgpt',name:'test',port:28788,start_immediately:true,cloudflared_executable:'fake'};
 const request=globalThis.fetch;
 t.mock.method(globalThis,'fetch',async (url,{method,body})=>{
   const p=new URL(url).pathname;
   if(p.endsWith(config.zone_id))return ok({name:'example.com',status:'active',account:{id:config.account_id}});
   if(p.endsWith('/organizations'))return ok({auth_domain:'test.cloudflareaccess.com'});
   if(method==='GET'&&p.endsWith('/token'))return ok('synthetic');
   if(method==='GET')return ok([]);
   if(p.endsWith('/access/apps')){
     calls.push('create');enter.resolve();await resume.promise;
     return ok({id:'b'.repeat(32),domain:'new.example.com',aud:'test-aud',oauth_configuration:JSON.parse(body).oauth_configuration});
   }
   return ok({id:'c'.repeat(32)});
 });
 const api=createDashboardRoutes({auth:{getSession:()=>({csrfToken:'fixture'}),reauthenticate:()=>({ok:true}),isActive:()=>true},
   port:()=>port,store:{listChannels:()=>[]},channels:{createChannel:async data=>({channel:data}),controlChannelServices:async()=>calls.push('started'),
   installTunnel:async()=>{calls.push('install');enter.resolve();await resume.promise;return 'synthetic'}},
   updates:{read:()=>({}),install:async()=>{calls.push('update');return {}}},shutdown(){},broadcast(){},invalidateServices(){},
   uninstall:async()=>{calls.push('uninstall');return {state:'accepted'}}});
 const server=createServer((req,res)=>api(req,res,new URL(req.url,origin)).catch(e=>{res.writeHead(e.code==='CHANNEL_BUSY'?409:500);res.end()})).listen(0,'127.0.0.1');
 await once(server,'listening');const port=server.address().port,origin='http://127.0.0.1:'+port;
 const post=async(path,data)=>{const res=await request(origin+'/api/'+path,{method:'POST',headers:{origin,'x-union-csrf':'fixture','content-type':'application/json'},body:JSON.stringify(data)});await res.text();return res.status};
 const update=()=>post('version/install',{password:'fixture',expected_commit:'d'.repeat(40),request_id:randomUUID()});
 try{
   const pending=action==='download'?post('tunnel-clients',{client:'openai'}):post('cloudflare/provision',config);
   t.signal.addEventListener('abort',()=>resume.resolve(),{once:true});
   await Promise.race([enter.promise,pending]);
   assert.equal(await update(),409);
   assert.equal(await post('system/uninstall',{password:'fixture'}),409);
   assert.equal(await post('tunnel-clients',{client:'openai'}),409);
   assert.equal(await post('cloudflare/provision',config),409);
   resume.resolve();
   assert.equal(await pending,action==='download'?200:201);
   assert.deepEqual(calls,action==='download'?['install']:['create','started']);
   assert.equal(await post('system/uninstall',{password:'fixture'}),202);
   assert.equal(await post('cloudflare/provision',config),409);
   assert.equal(await post('tunnel-clients',{client:'openai'}),409);
   assert.equal(calls.at(-1),'uninstall');
 }finally{resume.resolve();server.close()}
});
