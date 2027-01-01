import test from 'node:test';
import assert from 'node:assert/strict';
import {addCloudflareRedirectUri,inspectCloudflare,serveCloudflare} from '../dist/dashboard-cloudflare.js';
import {compensateCloudflare} from '../dist/dashboard-cloudflare-cleanup.js';
import {Readable} from 'node:stream';

const input={api_token:'synthetic-example',account_id:'a'.repeat(32),app_id:'b'.repeat(32),hostname:'new.example.com',redirect_uri:'https://qa.example.com/callback'};
const success=result=>Response.json({success:true,result});
const app={id:input.app_id,domain:input.hostname,aud:'app-aud'};

test('only advertise automatic callbacks confirmed by the app or its readback',async()=>{
  const {provisionCloudflare}=await import('../dist/dashboard-cloudflare.js');
  for(const confirmed of [false,true]){
    const config={api_token:input.api_token,account_id:input.account_id,zone_id:'d'.repeat(32),subdomain:'new',
      allowed_email:'owner@example.com',onboarding_platform:'chatgpt',name:'test',port:28788,start_immediately:false,cloudflared_executable:'fake'};
    let requested,receipt,posts=0;
    const channels={createChannel:async(data,info)=>{receipt=info;return {channel:data}}};
    const fetchImpl=async(url,{method,body})=>{
      const p=new URL(url).pathname;
      if(p.endsWith(config.zone_id))return success({name:'example.com',status:'active',account:{id:config.account_id}});
      if(p.endsWith('/organizations'))return success({auth_domain:'test.cloudflareaccess.com'});
      if(method==='GET'&&p.endsWith('/token'))return success('synthetic');
      if(method==='GET'&&p.endsWith('/'+app.id))return success(confirmed?{...app,oauth_configuration:requested}:app);
      if(method==='GET')return success([]);
      if(p.endsWith('/access/apps')){posts++;requested=JSON.parse(body).oauth_configuration;return success(app)}
      return success({id:'c'.repeat(32)});
    };
    const result=await provisionCloudflare(config,{channels,fetchImpl});
    const expected=confirmed?requested.dynamic_client_registration.allowed_uris:[];
    assert.deepEqual(receipt.acceptedRedirectUris,expected);
    assert.deepEqual(result.cloudflare.preconfigured_redirect_uris,expected);
    assert.equal(posts,1);
  }
});
test('retry checks a confirmed callback first without repeating a successful write',async()=>{
  let writes=0;
  const oauth_configuration={enabled:true,dynamic_client_registration:{enabled:true,allowed_uris:[input.redirect_uri]}};
  const result=await addCloudflareRedirectUri(input,async(_,req)=>{
    if(req.method==='PUT')writes++;
    return success({...app,oauth_configuration});
  });
  assert.deepEqual(result.allowed_uris,[input.redirect_uri]);
  assert.equal(writes,0);
});

test('Gemini adds only its personal callback, confirms it by readback and does not rewrite an already-allowed URI', async () => {
  const personal = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-000000000000000000000001';
  const existing = ['https://keep.example.com/callback', 'https://chatgpt.com/connector/oauth/*'];
  const expected = [...existing, personal];
  let oauth = { enabled: true, dynamic_client_registration: { enabled: true, allowed_uris: existing } };
  const methods = [];
  const apply = () => addCloudflareRedirectUri({ ...input, redirect_uri: personal }, async (_, req) => {
    methods.push(req.method);
    if (req.method === 'PUT') {
      oauth = JSON.parse(req.body).oauth_configuration;
      assert.equal(oauth.enabled, true);
      assert.equal(oauth.dynamic_client_registration.enabled, true);
      assert.deepEqual(oauth.dynamic_client_registration.allowed_uris, expected);
      return success(app); // Cloudflare omits the configuration, requiring a fresh readback.
    }
    return success({ ...app, oauth_configuration: oauth });
  });
  assert.deepEqual((await apply()).allowed_uris, expected);
  assert.deepEqual(methods, ['GET', 'PUT', 'GET']);
  assert.deepEqual((await apply()).allowed_uris, expected);
  assert.deepEqual(methods, ['GET', 'PUT', 'GET', 'GET']);
});

for(const mode of ['lost','invalid','server','timeout','timeout-absent','changed','missing','wrong-initial']){
  test('fallback OAuth PUT checks before compensation: '+mode,async()=>{
    const {provisionCloudflare}=await import('../dist/dashboard-cloudflare.js');
    const config={api_token:input.api_token,account_id:input.account_id,zone_id:'d'.repeat(32),subdomain:'new',
      allowed_email:'owner@example.com',onboarding_platform:'chatgpt',name:'test',port:28788,start_immediately:false,cloudflared_executable:'fake'};
    let requested,reads=0,writes=0,deleted=0;
    const channels={createChannel:async data=>({channel:data})};
    const fetchImpl=async(url,{method,body})=>{
      const p=new URL(url).pathname;
      if(method==='DELETE'){deleted++;return success({});}
      if(p.endsWith(config.zone_id))return success({name:'example.com',status:'active',account:{id:config.account_id}});
      if(p.endsWith('/organizations'))return success({auth_domain:'test.cloudflareaccess.com'});
      if(method==='GET'&&p.endsWith('/token'))return success('synthetic');
      if(method==='GET'&&p.endsWith('/'+app.id)){
        reads++;
        return success({...app,aud:mode==='wrong-initial'||(mode==='changed'&&writes)?'wrong':app.aud,
          oauth_configuration:mode==='missing'||mode==='timeout-absent'?undefined:requested});
      }
      if(method==='GET')return success([]);
      if(p.endsWith('/access/apps'))return JSON.parse(body).oauth_configuration?new Response(null,{status:400}):success(app);
      if(p.endsWith('/'+app.id)&&method==='PUT'){
        requested=JSON.parse(body).oauth_configuration;
        writes++;
        if(mode==='lost')throw new Error('timeout');
        return new Response('{',{status:mode==='server'?503:mode.startsWith('timeout')?408:200});
      }
      return success({id:'c'.repeat(32)});
    };
    const run=()=>provisionCloudflare(config,{channels,fetchImpl});
    if(['timeout-absent','changed','missing','wrong-initial'].includes(mode)){
      await assert.rejects(run());
      assert.equal(deleted,1);
    }else{
      const result=await run();
      assert.equal(result.cloudflare.preconfigured_redirect_uris.length,2);
      assert.equal(deleted,0);
    }
    assert.equal(writes,mode==='wrong-initial'?0:1);
    assert.equal(reads,writes+1);
  });
}

test('recover a lost PUT response only after fresh confirmation on the same app',async()=>{
  for(const changed of [false,true]){
    let writes=0,reads=0;
    const apply=()=>addCloudflareRedirectUri(input,async(_,req)=>{
      if(req.method==='PUT'){writes++;return new Response('{')}
      if(++reads===1)return success(app);
      return success({...app,domain:changed?'changed.example.com':app.domain,
        oauth_configuration:{enabled:true,dynamic_client_registration:{enabled:true,allowed_uris:[input.redirect_uri]}}});
    });
    if(changed)await assert.rejects(apply());
    else assert.deepEqual((await apply()).allowed_uris,[input.redirect_uri]);
    assert.equal(writes,1);
    assert.equal(reads,2);
  }
});

for(const mismatch of [{domain:'old.example.com'},{id:'c'.repeat(32)}]){
  test('do not mutate unrelated Access application '+Object.keys(mismatch),async()=>{
    let writes=0;
    await assert.rejects(addCloudflareRedirectUri(input,async(_,req)=>{
      if(req.method==='GET')return success({...app,...mismatch});
      writes++;return success(app);
    }));
    assert.equal(writes,0);
  });
}
for(const [name,response] of [['bad-json',()=>new Response('{')],['missing receipt',()=>success(null)],['other app',()=>success({...app,id:'wrong'})]]){
  test('reject unconfirmed redirect PUT '+name,async()=>{
    await assert.rejects(addCloudflareRedirectUri(input,async(_,req)=>req.method==='GET'?success(app):response()));
  });
}
test('a 401 from the identity endpoint is never replaced by a fallback identity',async()=>{
  await assert.rejects(inspectCloudflare({api_token:input.api_token},async url=>url.endsWith('/user')?
    new Response(null,{status:401}):success(url.includes('/accounts?')?[{id:input.account_id,name:'example'}]:[])),
    e=>e.code==='CF_UNAUTHORIZED');
});
for(const stage of ['dns','tunnel','access_app']){
  test('record unknown '+stage+' outcome without deleting an unidentified resource',async()=>{
    const deletes=[];
    await assert.rejects(compensateCloudflare(async url=>{deletes.push(url);return success({})},
      'mock',new Error('private value'),stage,[{kind:stage,route:'/unsafe'},{kind:'known',id:'1',route:'/known'}]),e=>{
      assert.equal(e.code,'CF_CLEANUP_INCOMPLETE');
      assert.ok(e.details.cleanup.some(r=>r.resource===stage&&r.unknown&&!r.removed));
      assert.doesNotMatch(e.message,/private value/);
      return true;
    });
    assert.equal(deletes.length,1);
    assert.ok(deletes[0].endsWith('/known'));
  });
}
test('redirect route checks current channel birth, hostname, issuer, audience and account before writing',async t=>{
  const config={public_url:'https://new.example.com/mcp',issuer:'https://team.cloudflareaccess.com',audience:'app-aud',
    cf_account_id:input.account_id,cf_access_app_id:input.app_id};
  const body={...input,channel_id:'test',created_at:123};
  let writes=0;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='PUT'){writes++;return success({...app,...JSON.parse(opts.body)})}
    return success(url.endsWith('/organizations')?{auth_domain:'team.cloudflareaccess.com'}:app);
  });
  async function attempt(overrides){
    const req=Readable.from([Buffer.from(JSON.stringify(body))]);req.method='POST';
    let status;
    await serveCloudflare(new URL('http://localhost/api/cloudflare/redirect-uri'),req,{writeHead:s=>{status=s},end:()=>{}},
      {isActive:()=>true},{},{getChannel:()=>({kind:'http_cloudflare',created_at:123,config:{...config,...overrides}})},
      {getConfiguration:()=>({...config,...overrides})},{},fn=>fn(),55909,true,()=>{});
    return status;
  }
  for(const wrong of [{public_url:'https://old.example.com/mcp'},{issuer:'https://old.cloudflareaccess.com'},{audience:'old'},{cf_account_id:'c'.repeat(32)}]){
    assert.notEqual(await attempt(wrong),200);
  }
  body.created_at++;
  assert.notEqual(await attempt({}),200);
  body.created_at--;
  assert.equal(writes,0);
  assert.equal(await attempt({}),200);
  assert.equal(writes,1);
});
