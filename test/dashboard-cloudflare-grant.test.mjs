import {test} from 'node:test';
import assert from 'node:assert/strict';
import {manageGrant} from '../dist/dashboard-cloudflare-grant.js';

const account='a'.repeat(32),app='b'.repeat(32),domain='mcp.example.com';
function setup(){
  const cfg={public_url:'https://'+domain,issuer:'https://owner.cloudflareaccess.com',audience:'bound'};
  const original={id:app,domain,aud:'bound',type:'self_hosted',name:'personal',session_duration:'24h',
    policies:[{id:'private',reusable:false,name:'self',decision:'allow',include:[{email:{email:'user@example.org'}}]}],
    oauth_configuration:{enabled:true,dynamic_client_registration:{enabled:true,allowed_uris:['https://example.org/auth']}}};
  let current=structuredClone(original);
  const puts=[];
  const modes={active:true};
  const http=async(url,init)=>{
    let result;
    if(url.endsWith('/access/apps/'+app)){
      if(init.method==='PUT'){
        const body=JSON.parse(init.body); puts.push(body);
        if(!modes.drop) current={...current,...body};
        if(modes.lost)throw Error('lost');
        if(modes.changed)current.policies=[];
      }
      result=current;
    }else if(url.includes('/zones?'))result=[{name:'example.com',account:{id:account}}];
    else if(url.includes('/access/apps?'))result=[original];
    else if(url.endsWith('/access/organizations'))result={auth_domain:'owner.cloudflareaccess.com'};
    else assert.fail('unexpected request');
    return Response.json({success:true,result});
  };
  const run=(revision,days=14)=>manageGrant({channel_id:'demo',created_at:3,days,revision},{
    active:()=>modes.active,channel:()=>({kind:'http_cloudflare',created_at:3}),config:()=>cfg,
    tokenStore:{resolveToken:async()=>({token:'only-for-test',fromSaved:true})},fetchImpl:http});
  return {run,original,current,cfg,puts,modes};
}
test('existing Access app only changes grant and verifies on readback, including after lost PUT response',async()=>{
  const {run,original,puts,modes}=setup();
  const before=await run();
  assert.equal(before.session,null);assert.equal(puts.length,0);
  assert(!JSON.stringify(before).includes('example.org'));
  modes.lost=true;
  const done=await run(before.revision);
  assert.equal(done.matches,true);
  assert.equal(puts.length,1);
  assert.deepEqual(puts[0].oauth_configuration,{...original.oauth_configuration,grant:{session_duration:'336h',access_token_lifetime:'15m'}});
  assert.deepEqual(puts[0].policies[0].include,original.policies[0].include);
  assert.equal(puts[0].session_duration,'24h');
  assert.equal((await run(done.revision)).matches,true);
  assert.equal(puts.length,1);
});
test('refuse a stale preview, changed grant duration, app or caller before writing',async()=>{
  for(const key of ['policy','aud','issuer','session','duration','app','dcr']){
    const {run,current,cfg,puts,modes}=setup();
    const {revision}=await run();
    if(key==='policy')current.policies[0].name='changed';
    if(key==='aud')current.aud='different';
    if(key==='issuer')cfg.issuer='https://other.cloudflareaccess.com';
    if(key==='session')modes.active=false;
    if(key==='app')current.id='other';
    if(key==='dcr')current.oauth_configuration.enabled=false;
    await assert.rejects(run(revision,key==='duration'?7:14));
    assert.equal(puts.length,0,key);
  }
});
test('server refuses unsafe inputs, unconfirmed grants or altered policies without replay',async()=>{
  for(const kind of ['drop','changed']){
    const {run,modes,puts}=setup();
    await assert.rejects(run(undefined,999));
    modes[kind]=true;
    await assert.rejects(run((await run()).revision));
    assert.equal(puts.length,1);
  }
});
