import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {serveCloudflare} from '../dist/dashboard-cloudflare.js';
import {fixture} from './work-webhook-fixture.mjs';
import {claimInbox} from './work-event-fixture.mjs';

const tunnel='f70a00ad-059a-4dff-bd04-25b72e6f9127',target=tunnel+'.cfargotunnel.com';
const host='mcp.example.org',origin='https://'+host,notify='notify.example.org';
const account='a'.repeat(32),zone='b'.repeat(32),app='c'.repeat(32);
const exact={hostname:notify,path:'^/event$',service:'http://127.0.0.1:59273'};
const pass={service:'http_status:404'},api='/api/cloudflare/wake';

async function lab(t){
  const {db,user}=await fixture(t);
  const {agent_id}=await user('pair',{name:'Muse',platform:'Muse',origin});
  const url=origin+'/bots/'+db.prepare('SELECT id FROM work_connections WHERE actor=?').get(agent_id).id+'/mcp';
  assert.ok(claimInbox(db,agent_id,origin,undefined,undefined,url).confirm());
  const cfg={public_url:origin,port:29888,issuer:'https://team.cloudflareaccess.com',audience:'aud'};
  const channel={name:'Both',channel_id:'cf',created_at:100,kind:'http_cloudflare',managed:true,config:cfg,
    service_names:['server','tunnel'],service_statuses:['server','tunnel'].map(name=>({name,running:true}))};
  const state={cfg,channel,session:{},active:true,writes:[],dns:[],ready:true,
    apps:[{id:app,type:'self_hosted',domain:host,aud:'aud'}],
    config:{ingress:[{hostname:host,service:'http://127.0.0.1:29888',originRequest:{httpHostHeader:host}},exact,pass],
      'warp-routing':{enabled:false}},version:4};
  const channels={getConfiguration:()=>({...cfg}),listChannelViews:async()=>({channels:[channel]}),
    async updateChannel(_,patch){state.writes.push('local');Object.assign(cfg,patch)},
    async controlChannelServices(_,action){state.writes.push(action)}};
  const input={channel_id:'cf',created_at:100,origin,agent_id,wake_origin:'wss://'+notify,wake_port:59273,action:'preview'};
  const tokenStore={resolveToken:async()=>({token:'private-test-token',fromSaved:false})};
  t.mock.method(globalThis,'fetch',async(url,{method,body})=>{
    const {pathname,searchParams}=new URL(url);
    const reply=result=>Response.json({success:true,result});
    if(method!=='GET')state.writes.push(method);
    if(pathname.endsWith('/zones'))return reply([{name:'example.org',account:{id:account},id:zone,status:'active'}]);
    if(pathname.endsWith('/access/organizations'))return reply({auth_domain:'team.cloudflareaccess.com'});
    if(pathname.endsWith('/access/apps'))return reply(state.apps);
    if(pathname.endsWith('/dns_records')){
      if(method==='POST'){
        if(state.race)state.version++;
        if(state.dnsFailure)return Response.json({success:false},{status:403});
        state.dns=[{...JSON.parse(body),id:'d'.repeat(32)}];
        if(state.drop)throw Error('lost');
        return reply(state.dns[0]);
      }
      return reply(searchParams.get('name')===host?[{type:'CNAME',name:host,proxied:true,content:target}]:state.dns);
    }
    if(pathname.endsWith('/'+tunnel))return reply({id:tunnel,account_tag:account,config_src:'cloudflare',deleted_at:null});
    if(pathname.endsWith('/configurations')){
      if(method==='PUT'){
        state.config.ingress.unshift({hostname:'concurrent.example.org',service:'http_status:404'});
        state.version++;
        state.config=JSON.parse(body).config;state.version++;
        if(state.drop)throw Error('lost');
      }
      return reply({config:state.config,version:state.version});
    }
    throw Error('unexpected');
  });
  const run=async(extra={},local=true,session=state.session)=>{
    let status,out;
    const req=Object.assign(Readable.from([JSON.stringify({...input,...extra})]),{method:'POST'});
    await serveCloudflare(new URL('http://localhost'+api),req,
      {writeHead(n){status=n},end(json){out=JSON.parse(json)}},
      {isActive:()=>state.active},session,{getChannel:()=>channel},channels,tokenStore,f=>f(),28330,local,()=>{},
      {db,ready:async()=>state.ready?{origin:cfg.wake_origin,port:cfg.wake_port,publicUrl:origin}:undefined});
    return {status,out};
  };
  const approve=async()=>{
    const {status,out}=await run();
    assert.equal(status,200,JSON.stringify(out));
    assert.ok(out.ticket);
    assert.ok(!JSON.stringify(out).includes('private-test-token'));
    return {action:'apply',ticket:out.ticket,confirm:true};
  };
  return {run,approve,state,db,agent_id};
}
test('local preview is read only; confirmation retains exact notification route after listener readiness',async t=>{
  const {run,approve,state}=await lab(t);
  const before=structuredClone(state.config);
  assert.equal((await run({},false)).status,403);
  const approval=await approve();
  assert.deepEqual(state.writes,[]);
  assert.equal((await run(approval,true,{})).status,409);
  assert.equal((await run(approval)).status,200);
  assert.deepEqual(state.writes,['local','restart','POST']);
  assert.deepEqual(state.config,before);
  assert.equal(state.dns[0].content,target);
  assert.equal(state.dns[0].proxied,true);
  assert.equal((await run(approval)).status,409);
});
for(const which of ['version','port','intent','stopped','expired','host','access','shadow','conflict']){
  test('no changes on '+which,async t=>{
    const {run,approve,state,db,agent_id}=await lab(t);
    const approval=await approve();
    if(which==='version')state.version++;
    if(which==='port')approval.wake_port=59274;
    if(which==='intent')db.prepare('UPDATE work_away_choice SET selected=0 WHERE actor=?').run(agent_id);
    if(which==='stopped')state.channel.service_statuses[0].running=false;
    if(which==='expired')t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER);
    if(which==='host')state.cfg.public_url='https://changed.example.org';
    if(which==='access')state.apps[0].aud='mismatch';
    if(which==='shadow')state.config.ingress.unshift({hostname:'*.example.org',service:'http://127.0.0.1:28330'});
    if(which==='conflict')state.dns.push({name:notify,content:'other.example.org'});
    assert.ok((await run(approval)).status>=400);
    assert.deepEqual(state.writes,[]);
  });
}
test('missing ingress never risks overwriting another administrator in the read-to-PUT window',async t=>{
  const {state,run}=await lab(t);
  state.config.ingress.splice(1,1);
  const {out}=await run();
  if(out.ticket)await run({action:'apply',ticket:out.ticket,confirm:true});
  assert.deepEqual(state.writes,[]);
  assert.equal(out.needs_route,true);
  assert.equal(out.ticket,undefined);
});
test('a preconfigured DNS record needs no write',async t=>{
  const {state,approve,run}=await lab(t);
  state.dns.push({name:notify,type:'CNAME',content:target,proxied:true});
  assert.equal((await run(await approve())).status,200);
  assert.deepEqual(state.writes,['local','restart']);
});
test('lost DNS response is verified without a second write',async t=>{
  const {run,approve,state}=await lab(t);
  state.drop=true;
  assert.equal((await run(await approve())).status,200);
  assert.deepEqual(state.writes,['local','restart','POST']);
});
for(const which of ['dnsFailure','race','listener']){
  test('never modify ingress on '+which,async t=>{
    const {run,approve,state}=await lab(t);
    state.dnsFailure=which!=='race';
    state.race=which==='race';
    if(which==='listener')state.ready=false;
    const res=await run(await approve());
    assert.ok(res.status>=400);
    assert.equal(state.writes.filter(x=>x==='PUT').length,0);
    assert.equal(state.config.ingress.length,3);
    if(which!=='race')assert.equal(state.cfg.wake_port,null);
    else assert.equal(res.out.code,'CF_CLEANUP_INCOMPLETE');
  });
}
