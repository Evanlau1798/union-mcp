import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {serveCloudflare} from '../dist/dashboard-cloudflare.js';

const endpoint='/api/cloudflare/gemini-client';
const host='mcp.example.org',team='demo.cloudflareaccess.com',issuer='https://'+team;
const account='a'.repeat(32),appId='b'.repeat(32);
const callback='https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-1234567890abcdef12345678';
const discovery=issuer+'/.well-known/oauth-authorization-server';
const register=issuer+'/cdn-cgi/access/oauth/registration';
const body={channel_id:'main',created_at:3,hostname:host,redirect_uri:callback};
const fake={client_id:'sample_public',client_secret:'sample_private'};
const sensitive=['only-for-tests','explicit-token','manage-this-client','untrusted-detail',fake.client_secret,callback];

function fixture(t,pinned=false) {
  const channel={kind:'http_cloudflare',managed:true,paused:false,created_at:3};
  const config={public_url:'https://'+host,issuer,audience:'expected'};
  const payload={...body};
  if(pinned)for(const v of [config,payload])Object.assign(v,v===config?
    {cf_account_id:account,cf_access_app_id:appId}:{account_id:account,app_id:appId});
  const dcr={enabled:true,allowed_uris:['https://other.example.org/callback',callback]};
  const app={id:appId,domain:host,aud:'expected',type:'self_hosted',oauth_configuration:{enabled:true,dynamic_client_registration:dcr}};
  const meta={issuer,registration_endpoint:register,token_endpoint_auth_methods_supported:['client_secret_basic','client_secret_post']};
  const receipt={...fake,redirect_uris:[callback],token_endpoint_auth_method:'client_secret_post',
    grant_types:['refresh_token','authorization_code'],response_types:['code'],
    registration_access_token:'manage-this-client',registration_client_uri:register+'/sample'};
  const calls=[],posts=[],session={};
  const cf='https://api.cloudflare.com/client/v4';
  const org=cf+'/accounts/'+account+'/access';
  const opt={local:true,active:true,mutations:0,expired:0,resolved:0,
    apps:[app],organization:{auth_domain:team},meta:()=>Response.json(meta),registration:()=>Response.json(receipt,{status:201})};
  const store={resolveToken:async()=>{opt.resolved++;return {token:'only-for-tests',fromSaved:true}},
    markExpired(){opt.expired++},markForbidden(){opt.forbidden=true}};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const req={url:String(url),method:init?.method??'GET',headers:new Headers(init?.headers),...init};
    calls.push(req);
    if(url===discovery)return opt.meta();
    if(url===register){posts.push(req);return opt.registration();}
    if(opt.cfError)return Response.json({success:false,errors:[{message:'untrusted-detail'}]},{status:opt.cfError});
    const data=new Map([[cf+'/zones?status=active&per_page=50',[{name:'example.org',account:{id:account}}]],
      [org+'/organizations',opt.organization],[org+'/apps?per_page=100',opt.apps],[org+'/apps/'+appId,app]]);
    assert(data.has(url),'unexpected provider request');
    return Response.json({success:true,result:data.get(url)});
  });
  async function submit(patch={},method='POST',login=session){
    const req=Readable.from([Buffer.from(JSON.stringify({...payload,...patch}))]);req.method=method;
    let status,data,headers;
    const res={writeHead(s,h){status=s;headers=h;},end(b){data=JSON.parse(b)}};
    const get=id=>id===body.channel_id?channel:null;
    await serveCloudflare(new URL('http://localhost'+endpoint),req,res,{isActive:()=>opt.active},login,
      {getChannel:get},{getConfiguration:id=>get(id)?config:{}},store,async fn=>{opt.mutations++;return fn()},
      55500,opt.local,()=>assert.fail('no local configuration changes'));
    assert.equal(headers['Cache-Control'],'no-store');
    if(status>=400)for(const x of sensitive)assert(!JSON.stringify(data).includes(x),'sensitive details should not be exposed');
    return {status,data};
  }
  return {submit,calls,posts,channel,config,dcr,app,meta,receipt,opt};
}

for(const pinned of [true,false])test('Gemini DCR uses a verified '+(pinned?'managed':'manual')+' Access app, limiting the reply to copyable fields',async t=>{
  const {submit,calls,posts,opt}=fixture(t,pinned);
  const res=await submit(pinned?{api_token:'explicit-token'}:{});
  assert.deepEqual(res,{status:201,data:fake});
  assert.equal(opt.mutations,1);assert.equal(opt.resolved,pinned?0:1);
  assert.equal(posts.length,1);
  assert.deepEqual(calls.slice(-2).map(x=>[x.url,x.method]),[[discovery,'GET'],[register,'POST']]);
  for(const req of calls){
    const headers=new Headers(req.headers);
    if(req.url.startsWith(issuer+'/')){
      assert.equal(headers.has('Authorization'),false);assert.equal(headers.has('Cookie'),false);
      assert.equal(req.redirect,'error');assert(req.signal);assert(!JSON.stringify(req).includes('only-for-tests'));
    }else{
      assert.equal(req.method,'GET');
      assert.equal(headers.get('authorization'),'Bearer '+(pinned?'explicit-token':'only-for-tests'));
    }
  }
  assert.deepEqual(JSON.parse(posts[0].body),{client_name:'Gemini',redirect_uris:[callback],
    token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']});
  const duplicate=await submit();
  assert.equal(duplicate.data.code,'GEMINI_DCR_UNCERTAIN');assert.equal(posts.length,1);
});

test('only a local active authenticated POST can start Gemini registration',async t=>{
  const {submit,opt,calls}=fixture(t);
  opt.local=false;assert.equal((await submit()).status,403);
  opt.local=true;opt.active=false;assert.equal((await submit()).status,401);
  opt.active=true;assert.equal((await submit({},'GET')).status,404);
  assert.equal(calls.length,0);assert.equal(opt.mutations,0);
});

test('reject unrelated callback, channel, and endpoint choices before any provider request',async t=>{
  const {submit,channel,config,opt,calls}=fixture(t);
  for(const redirect_uri of [callback+'?x',callback+'#',callback+'/',callback+'\n',callback+'*',callback.replace('https:','http:'),
    callback.replace('googleusercontent.com','googleusercontent.com.example.org'),callback.replace('user_bound_','other-'),
    callback.replace('/r/','/a/../r/'),callback.replace('/r/','/r/%2f'),'https://example.org/redirect']){
    assert.equal((await submit({redirect_uri})).data.code,'GEMINI_CALLBACK_REQUIRED');
  }
  for(const patch of [{channel_id:'changed'},{created_at:4},{hostname:'elsewhere.example.org'},{account_id:account},
    {app_id:appId},{issuer},{registration_endpoint:register}])assert((await submit(patch)).status>=400);
  for(const [key,bad] of [['managed',false],['paused',true],['kind','stdio_local']]){
    const saved=channel[key];channel[key]=bad;assert((await submit()).status>=400);channel[key]=saved;
  }
  for(const u of [issuer+'.example.org',issuer+'/path',issuer+':8443','http://'+team,issuer+'?x',issuer+'@example.org',issuer+'#']){
    config.issuer=u;assert((await submit()).status>=400);
  }
  assert.equal(calls.length,0);assert.equal(opt.resolved,0);
});

test('recheck exact app, organization, audience, OAuth and callback, never modify allowlist',async t=>{
  const {submit,app,dcr,opt,calls,posts}=fixture(t);
  for(const [obj,key,bad] of [[opt,'apps',[app,app]],[opt,'organization',{auth_domain:'elsewhere.cloudflareaccess.com'}],
    [app,'aud','other'],[app,'domain','other.example.org'],[app,'type','saas'],[app,'id','outside'],
    [app.oauth_configuration,'enabled',false],[dcr,'enabled',false],[dcr,'allowed_uris',[callback+'x',callback.slice(0,-1)+'*']]]){
    const saved=obj[key];obj[key]=bad;const r=await submit();obj[key]=saved;
    assert(['GEMINI_CALLBACK_REQUIRED','CF_NOT_FOUND'].includes(r.data.code));
  }
  assert.equal(posts.length,0);assert(calls.every(x=>x.method==='GET'&&!x.url.startsWith(issuer)));
});

test('do not submit an unverified provider endpoint, even if discovery suggests it',async t=>{
  const {submit,meta,posts,calls}=fixture(t,true);
  for(const delta of [{issuer:issuer+'/'+'other'},{registration_endpoint:register+'?more'},{registration_endpoint:'https://elsewhere.example.org/'},
    {registration_endpoint:issuer+'/elsewhere'},{token_endpoint_auth_methods_supported:['none']}]){
    const saved={...meta};Object.assign(meta,delta);const result=await submit();Object.assign(meta,saved);
    assert.equal(result.data.code,'GEMINI_DCR_UNAVAILABLE');
  }
  assert.equal(posts.length,0);assert(calls.every(x=>x.method==='GET'));
});

test('check the live channel and session again after discovery and before delivering the result',async t=>{
  const {submit,config,posts,opt}=fixture(t);
  const normal=opt.meta;
  opt.meta=()=>{config.audience='changed';return normal()};
  assert.equal((await submit()).data.code,'CF_NOT_FOUND');assert.equal(posts.length,0);
  config.audience='expected';opt.meta=normal;
  const registered=opt.registration;
  opt.registration=()=>{opt.active=false;return registered()};
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');assert.equal(posts.length,1);
  opt.active=true;opt.registration=registered;
  assert.equal((await submit({},'POST',{})).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal(posts.length,1,'a new login must not replay a successful registration');
});

test('a pause after submitting suppresses credentials and blocks replay after resuming',async t=>{
  const {submit,channel,posts,opt}=fixture(t);
  const registered=opt.registration;
  opt.registration=()=>{channel.paused=true;return registered()};
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');
  channel.paused=false;opt.registration=registered;
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal(posts.length,1);
});

test('a new login cannot resubmit a lost reply to the same provider',async t=>{
  const {submit,opt,posts}=fixture(t);
  opt.registration=()=>{throw Error('untrusted-detail')};
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal((await submit({},'POST',{})).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal(posts.length,1);
});

test('management API denial and OAuth service denial are different, neither echoes provider errors',async t=>{
  const {submit,opt,posts}=fixture(t,true);
  opt.cfError=401;assert.equal((await submit()).data.code,'CF_TOKEN_EXPIRED');
  assert.equal(opt.expired,1);assert.equal(posts.length,0);
  opt.cfError=undefined;
  opt.registration=()=>Response.json({error_description:'untrusted-detail'},{status:401});
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNAVAILABLE');
  assert.equal(opt.expired,1);assert.equal(posts.length,1);
});

for(const [scenario,response] of [
  ['lost response',()=>{throw Error('untrusted-detail')}],
  ['invalid JSON',()=>new Response('untrusted-detail',{status:201})],
  ['partial',()=>Response.json({client_id:'partial'},{status:201})],
  ['wrong callback',r=>Response.json({...r,redirect_uris:[callback,'https://elsewhere.example.org']},{status:201})],
  ['wrong method',r=>Response.json({...r,token_endpoint_auth_method:'none'},{status:201})],
  ['unexpected grant',r=>Response.json({...r,grant_types:['client_credentials']},{status:201})],
  ['empty secret',r=>Response.json({...r,client_secret:''},{status:201})],
  ['overlong',r=>Response.json({...r,extra:'x'.repeat(66000)},{status:201})],
  ['transient error',()=>Response.json({error:'untrusted-detail'},{status:503})],
])test('an uncertain '+scenario+' cannot leak a credential or start a second registration',async t=>{
  const {submit,opt,posts,receipt}=fixture(t,true);
  opt.registration=()=>response(receipt);
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal((await submit()).data.code,'GEMINI_DCR_UNCERTAIN');
  assert.equal(posts.length,1);
});
