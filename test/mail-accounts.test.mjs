import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {MailAccounts} from '../dist/mail-accounts.js';
import {createHash} from 'node:crypto';
import SMTPConnection from 'nodemailer/lib/smtp-connection';

const windows={skip:process.platform!=='win32'};
const path='/api/work/mail-accounts';
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'mail-accounts-'));
  const mail=new MailAccounts(dir,join(dir,'absent.json'));
  t.after(()=>{mail.close();rmSync(dir,{recursive:true,force:true})});
  async function api(data,local=true,service=mail){
    const req=Readable.from(data?[JSON.stringify({password:'dashboard-pass',...data})]:[]);
    req.method=data?'POST':'GET';
    let status=404,body;
    const res={writeHead(n){status=n},end(s){body=JSON.parse(s)}};
    await service.serve(path,req,res,local,i=>{
      if(i.password==='dashboard-pass')return true;
      status=403;
      return false;
    },id=>removed.push(id));
    return {status,body};
  }
  const removed=[];
  return {api,mail,dir,removed};
}
test('account endpoint permits local dashboard only, with password confirmation',async t=>{
  const {api}=setup(t);
  assert.deepEqual(await api(),{status:200,body:{local:true,accounts:[]}});
  assert.deepEqual(await api(null,false),{status:200,body:{local:false,accounts:[]}});
  assert.equal((await api({action:'gmail'},false)).status,403);
  assert.equal((await api({action:'gmail',password:'wrong'})).status,403);
  assert.equal((await api({action:'gmail',client_json:'{"web":{}}'})).body.code,'MAIL_INVALID');
});

const gmailScope='https://www.googleapis.com/auth/gmail.send';
const gmail={action:'gmail',client_json:JSON.stringify({installed:{
  client_id:'123-desktop.apps.googleusercontent.com',client_secret:'google-secret',token_uri:'https://invalid.example'
}})};
const loopback=globalThis.fetch;
function google(t) {
  const state={requests:[],verified:true,revoked:true,scope:'openid email '+gmailScope};
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    state.requests.push({url,init});
    switch(url){
      case 'https://oauth2.googleapis.com/token':
        return Response.json({access_token:'access',refresh_token:'refresh',scope:state.scope});
      case 'https://openidconnect.googleapis.com/v1/userinfo':
        return Response.json({email:smtp.email,email_verified:state.verified});
      case 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send':
        return Response.json({id:'ok'},{status:state.status??200});
      case 'https://oauth2.googleapis.com/revoke':
        return new Response(null,{status:state.revoked?200:500});
      default:throw Error('Unexpected destination');
    }
  });
  return state;
}
async function login(api){
  const {body,status}=await api(gmail);
  assert.equal(status,200);
  assert.equal(body.login,'pending');
  const url=new URL(body.url);
  assert.equal(url.origin+url.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
  assert(!body.url.includes('google-secret'));
  const q=url.searchParams;
  assert.equal(q.get('code_challenge_method'),'S256');
  assert.equal(q.get('access_type'),'offline');
  assert.deepEqual(q.get('scope').split(' ').sort(),['openid','email',gmailScope].sort());
  assert(q.get('state').length>=32);
  assert.match(q.get('redirect_uri'),/^http:\/\/127\.0\.0\.1:\d+\//);
  const callback=new URL(q.get('redirect_uri'));
  callback.searchParams.set('state',q.get('state'));
  callback.searchParams.set('code','test-google-code');
  return {callback,q};
}
test('a packaged desktop client starts sign-in without JSON and never exposes credentials',async t=>{
  const {api,dir}=setup(t);
  const path=join(dir,'google-desktop.json');
  fs.writeFileSync(path,gmail.client_json);
  const service=new MailAccounts(dir,path);
  t.after(()=>service.close());
  assert.equal((await api(null,true,service)).body.google_client,'bundled');
  assert.deepEqual((await api(null,false,service)).body,{local:false,accounts:[]});
  const result=await api({action:'gmail'},true,service);
  assert.equal(result.status,200);
  assert.equal(new URL(result.body.url).searchParams.get('client_id'),'123-desktop.apps.googleusercontent.com');
  assert(!JSON.stringify(result).includes('google-secret'));
  const custom={...gmail,client_json:gmail.client_json.replace('123-desktop','456-custom')};
  const override=await api(custom,true,service);
  assert.equal(new URL(override.body.url).searchParams.get('client_id'),'456-custom.apps.googleusercontent.com');
  assert.equal((await api({action:'gmail',client_json:''},true,service)).status,400);
});
test('self builds can reuse a single saved desktop identity after restart until removal',windows,async t=>{
  const {api,dir}=setup(t);
  google(t);
  assert.equal((await api({action:'gmail'})).status,400);
  assert.equal((await loopback((await login(api)).callback)).status,200);
  const service=new MailAccounts(dir,join(dir,'absent.json'));
  t.after(()=>service.close());
  const {body}=await api(null,true,service);
  assert.equal(body.google_client,'saved');
  const next=await api({action:'gmail'},true,service);
  assert.equal(next.body.login,'pending');
  assert(!JSON.stringify(next).includes('refresh'));
  await api({action:'cancel'},true,service);
  await api({action:'remove',id:body.accounts[0].id},true,service);
  assert.equal((await api({action:'gmail'},true,service)).status,400);
});
test('desktop login uses one-shot loopback and PKCE, accepts only verified Google identities with send scope',async t=>{
  const {api,dir}=setup(t),state=google(t);
  const {callback,q}=await login(api);
  assert.deepEqual((await api()).body,{accounts:[],local:true,login:'pending'});
  const invalid=new URL(callback);
  invalid.searchParams.set('state','invalid');
  assert.equal((await loopback(invalid)).status,400);
  assert.equal(state.requests.length,0);
  state.verified=false;
  const response=await loopback(callback);
  assert.equal(response.status,400);
  assert.doesNotMatch(await response.text(),/google-secret|test-google-code|access|refresh/);
  assert.equal((await api()).body.login,'failed');
  const [token,user]=state.requests;
  assert.equal(token.init.redirect,'error');
  assert.equal(token.init.body.get('code'),'test-google-code');
  assert.equal(token.init.body.get('redirect_uri'),q.get('redirect_uri'));
  assert.equal(createHash('sha256').update(token.init.body.get('code_verifier')).digest('base64url'),q.get('code_challenge'));
  assert.equal(user.init.headers.Authorization,'Bearer access');
  await assert.rejects(loopback(callback));
  state.verified=true;
  state.scope='openid email';
  assert.equal((await loopback((await login(api)).callback)).status,400);
  assert.deepEqual(readdirSync(dir),[]);
});
test('cancel, close and replacement invalidate old Google callbacks',async t=>{
  const {api,mail}=setup(t),state=google(t);
  const a=await login(api),b=await login(api);
  assert.notEqual(a.q.get('state'),b.q.get('state'));
  await assert.rejects(loopback(a.callback));
  assert.equal((await api({action:'cancel'})).status,200);
  await assert.rejects(loopback(b.callback));
  const c=await login(api);
  mail.close();
  await assert.rejects(loopback(c.callback));
  assert.equal((await api(gmail)).status,400);
  assert.deepEqual(state.requests,[]);
});
test('loopback cannot outlive the short sign-in window',async t=>{
  const {api}=setup(t);
  google(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const {callback}=await login(api);
  t.mock.timers.tick(180001);
  assert.equal((await api()).body.login,'pending');
  t.mock.timers.tick(420000);
  assert.equal((await api()).body.login,'expired');
  t.mock.timers.reset();
  await assert.rejects(loopback(callback));
});
test('duplicate Gmail authorization identifies the existing account without overwriting it',windows,async t=>{
  const {api,dir}=setup(t);
  google(t);
  const first=await login(api);
  assert.equal((await loopback(first.callback)).status,200);
  const [name]=readdirSync(dir),prior=readFileSync(join(dir,name));
  const again=await login(api);
  const response=await loopback(again.callback);
  assert.equal(response.status,409);
  assert.match(await response.text(),/already connected/i);
  assert.equal((await api()).body.login,'duplicate');
  assert.deepEqual(readdirSync(dir),[name]);
  assert.deepEqual(readFileSync(join(dir,name)),prior);
});
test('Gmail refresh checks eligibility before send, fixed test template, ambiguous result and revocation',windows,async t=>{
  const {api,mail,dir,removed}=setup(t),state=google(t);
  const {callback}=await login(api);
  assert.equal((await loopback(callback)).status,200);
  const {body}=await api();
  const [{id}]=body.accounts;
  assert.deepEqual(body,{local:true,accounts:[{kind:'gmail',email:smtp.email,id}],login:'success',google_client:'saved'});
  const data=readFileSync(join(dir,readdirSync(dir)[0]));
  for(const key of ['google-secret','access','refresh',smtp.email])assert(!data.includes(key));
  const send=guard=>mail.send(id,to,guard,{...notice,kind:'test',code:'a1b2c3'});
  assert.equal(await send(()=>!state.requests.some(r=>r.init.body?.get?.('grant_type')==='refresh_token')),'cancelled');
  assert.equal(state.requests.at(-1).init.body.get('refresh_token'),'refresh');
  assert.equal(await send(()=>true),'sent');
  const request=state.requests.at(-1);
  assert.equal(request.url,'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  assert.equal(request.init.headers.Authorization,'Bearer access');
  const raw=Buffer.from(JSON.parse(request.init.body).raw,'base64url').toString();
  assert.match(raw,/a1b2c3/);
  assert.doesNotMatch(raw,/access|refresh|secret|private chat|leak|https?:/);
  state.status=403;
  assert.equal(await send(()=>true),'failed');
  state.status=503;
  assert.equal(await send(()=>true),'unknown');
  state.revoked=false;
  const removedAccount=await api({action:'remove',id});
  assert.equal(removedAccount.body.revoked,false);
  assert.equal(state.requests.at(-1).url,'https://oauth2.googleapis.com/revoke');
  assert.equal(state.requests.at(-1).init.body.get('token'),'refresh');
  assert.deepEqual(removed,[id]);
  assert.deepEqual(readdirSync(dir),[]);
  assert.equal(await send(()=>true),'cancelled');
});


const smtp={action:'smtp',host:'smtp.example.com',port:587,email:'me@example.com',
  username:'me@example.com',smtp_password:'secret SMTP password'};
const to='bot@example.org',notice={kind:'unread',message_id:42,text:'private chat',bcc:'leak@example.org'};
function fakeSMTP(t) {
  const state={auth:true,secure:true,connections:[],deliveries:[],logins:0};
  t.mock.method(SMTPConnection.prototype,'connect',function(done){
    state.connections.push(this.options);
    this.secure=state.secure;
    done();
  });
  t.mock.method(SMTPConnection.prototype,'login',function(auth,done){
    state.logins++;
    this.authenticated=state.auth&&auth.user===smtp.username&&auth.pass===smtp.smtp_password;
    state.onLogin?.();
    done(this.authenticated?null:Error(smtp.smtp_password),this.authenticated);
  });
  t.mock.method(SMTPConnection.prototype,'send',function(envelope,raw,done){
    state.deliveries.push({envelope,raw:String(raw)});
    done(state.error,null);
  });
  return state;
}
test('SMTP rejects spoofed sender, plaintext, non-TLS ports and authentication errors without storing secrets',async t=>{
  const {api,dir}=setup(t),state=fakeSMTP(t);
  for(const patch of [{email:to},{host:'smtp.example.com/path'},{port:25},{email:'a@x.io\r\nCc:a@b.com'},
    {smtp_password:''},{username:'other@example.org'},{host:'127.0.0.1'},{smtp_password:'bad\0login'},
    {smtp_password:'dashboard-pass'}]){
    assert.equal((await api({...smtp,...patch})).body.code,'MAIL_INVALID');
  }
  assert.equal(state.connections.length,0);
  state.secure=false;
  assert.deepEqual(await api(smtp),{status:400,body:{code:'MAIL_SMTP'}});
  assert.equal(state.logins,0);
  state.secure=true;
  state.auth=false;
  assert.deepEqual(await api({...smtp,port:465}),{status:400,body:{code:'MAIL_SMTP'}});
  for(const [i,options] of state.connections.entries()){
    assert.equal(options.secure,!!i);
    assert.equal(options.requireTLS,true);
    assert.equal(options.tls.rejectUnauthorized,true);
    assert.equal(options.tls.servername,smtp.host);
    assert.equal(options.tls.minVersion,'TLSv1.2');
  }
  assert.equal(state.connections.length,2);
  assert.deepEqual(readdirSync(dir),[]);
});
test('a torn credential write does not leave a broken account or prevent later listing',windows,async t=>{
  const {api,dir}=setup(t);
  fakeSMTP(t);
  const write=fs.writeFileSync;
  const broken=t.mock.method(fs,'writeFileSync',(file,data,options)=>{
    if(typeof file!=='string'||!file.startsWith(dir))return write(file,data,options);
    write(file,data.subarray(0,10),options);
    throw Error('Disk full');
  });
  syncBuiltinESMExports();
  try{
    assert.deepEqual(await api(smtp),{status:400,body:{code:'MAIL_STORAGE'}});
    assert.deepEqual(readdirSync(dir),[]);
    assert.deepEqual((await api()).body.accounts,[]);
  }finally{
    broken.mock.restore();
    syncBuiltinESMExports();
  }
});
test('SMTP survives restart with DPAPI, never sends to injected recipients, cancellation rechecked after authentication',windows,async t=>{
  const {api,mail,dir,removed}=setup(t),state=fakeSMTP(t);
  const saved=await api(smtp);
  assert.equal(saved.status,200);
  const [{id}]=saved.body.accounts;
  assert.deepEqual(saved.body,{local:true,accounts:[{kind:'smtp',email:smtp.email,id}]});
  assert.equal(state.deliveries.length,0);
  assert.deepEqual((await api(null,false)).body.accounts,[]);
  const files=readdirSync(dir);
  assert.equal(files.length,1);
  const bytes=readFileSync(join(dir,files[0]));
  for(const key of [smtp.smtp_password,smtp.email,'dashboard-pass'])assert(!bytes.includes(key));
  mail.close();
  const service=new MailAccounts(dir);
  t.after(()=>service.close());
  assert(service.has(id));
  assert.deepEqual(await api(null,true,service),saved);
  const send=(address=to,n=notice,guard=()=>true)=>service.send(id,address,guard,n);
  for(const bad of ['bad',to+'\r\nCc: a@b.com',to+',a@b.com',to+'\n','Name <'+to+'>'])
    assert.equal(await send(bad),'failed');
  assert.equal(await send(to,{...notice,kind:'test',code:'malicious'}),'failed');
  assert.equal(await send(to,notice,()=>false),'cancelled');
  let allowed=true;
  state.onLogin=()=>{allowed=false};
  assert.equal(await send(to,notice,()=>allowed),'cancelled');
  assert.equal(state.deliveries.length,0);
  const dispatch=service.send;
  assert.equal(await dispatch(id,to,()=>true,notice),'sent');
  const [{envelope,raw}]=state.deliveries;
  assert.deepEqual(envelope,{from:smtp.email,to:[to]});
  assert.match(raw,/^From: me@example\.com\r\nTo: bot@example\.org\r\n/);
  assert.match(raw,/Union MCP/);
  assert.doesNotMatch(raw,/BCC|private chat|leak|https?:|secret|example\.com.*example\.com/i);
  state.error=Error('drop');
  assert.equal(await send(),'unknown');
  state.error=Object.assign(Error('rejected'),{responseCode:550});
  assert.equal(await send(),'failed');
  assert.deepEqual((await api({action:'remove',id},true,service)).body.accounts,[]);
  assert.deepEqual(removed,[id]);
  assert.equal(service.has(id),false);
  assert.equal(await send(),'cancelled');
  assert.deepEqual(readdirSync(dir),[]);
});
