import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {existsSync,linkSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {DashboardAuthManager,writeAuthFile} from '../dist/dashboard-auth.js';
import {createDashboardRoutes} from '../dist/dashboard-routes.js';
import {WorkStore} from '../dist/work-store.js';

const password='SyntheticPassword#2026';
const api='/api/work/projects';
function setup(t){
  const dir=realpathSync.native(mkdtempSync(path.join(tmpdir(),'union-projects-')));
  const root=path.join(dir,'project');
  mkdirSync(root);
  const work=new WorkStore(path.join(dir,'work.sqlite'));
  t.after(()=>{work.close(); rmSync(dir,{recursive:true,force:true,maxRetries:4})});
  const file=path.join(dir,'auth.json');
  writeAuthFile(file,'operator',password);
  const auth=new DashboardAuthManager(file);
  const login=auth.login('operator',password);
  const route=createDashboardRoutes({auth,work,port:()=>4567});
  const origin='http://127.0.0.1:4567';
  async function call(url,body,headers={},remote=false){
    const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
    req.socket={remoteAddress:'127.0.0.1'};
    req.method=body?'POST':'GET';
    req.headers={cookie:login.setCookie.split(';')[0],host:'127.0.0.1:4567',origin:remote?origin.replace('http:','https:'):origin,
      'x-union-csrf':login.session.csrfToken,...headers};
    const res=new EventEmitter();
    res.writeHead=status=>{res.status=status};
    res.end=data=>{res.data=JSON.parse(data)};
    await route(req,res,new URL(url,origin),remote?auth:undefined);
    return res;
  }
  return {root,dir,work,call,register:{action:'register',root,password}};
}

test('project grants require dashboard authentication, password and CSRF on desktop and LAN',async t=>{
  const {call,register,work,root}=setup(t);
  assert.equal((await call(api,undefined,{cookie:''})).status,401);
  assert.equal((await call(api,register,{'x-union-csrf':''})).status,403);
  assert.equal((await call(api,{...register,password:''},{},true)).status,403);
  assert.equal((await call(api,register,{'x-union-csrf':''},true)).status,403);
  assert.equal((await call(api,{...register,password:'wrong'})).status,403);
  const catalog=(await call(api)).data;
  assert.deepEqual(catalog.projects,[]);
  assert.equal(catalog.local,true);
  assert.equal(catalog.home.root,realpathSync.native(homedir()));
  const revision=work.revision();
  const created=await call(api,register);
  assert.equal(created.status,200);
  assert.ok(work.revision()>revision);
  const {id}=created.data.projects[0];
  const {projectRoot}=await import('../dist/work-projects.js');
  assert.equal(projectRoot(work.db,root),root);
  assert.equal(projectRoot(work.db,path.dirname(root)),undefined);
  mkdirSync(path.join(root,'sub'));
  assert.equal(projectRoot(work.db,path.join(root,'sub')),undefined);
  assert.deepEqual((await call(api,register)).data.projects,[{id,name:'project',root,archived:false}]);
  const archive={action:'archive',id,archived:true,password};
  assert.equal((await call(api,{...archive,password:undefined})).status,403);
  assert.equal((await call(api,archive)).status,200);
  assert.equal(projectRoot(work.db,root),undefined);
  assert.equal((await call(api+'/'+id+'/diff')).status,404);
  await call(api,{...archive,archived:false});
  assert.equal(projectRoot(work.db,root),root);
  renameSync(root,root+'-moved');
  mkdirSync(root);
  assert.equal(projectRoot(work.db,root),undefined);
});

test('preview allows verified project registration without enabling other service mutations',async t=>{
  const {call,register}=setup(t);
  const old=process.env.UNION_MCP_WORK_PREVIEW;
  process.env.UNION_MCP_WORK_PREVIEW='1';
  try{
    assert.equal((await call(api,{...register,password:''})).data.code,'PASSWORD_REQUIRED');
    assert.equal((await call(api,register)).status,200);
    assert.equal((await call('/api/channels',register)).data.code,'PREVIEW_ONLY');
  }finally{
    if(old===undefined)delete process.env.UNION_MCP_WORK_PREVIEW;
    else process.env.UNION_MCP_WORK_PREVIEW=old;
  }
});

test('registration rejects aliases, junctions and broad or remote roots',async t=>{
  const {call,register,root}=setup(t);
  symlinkSync(root,root+'-link','junction');
  for(const target of [root+'-link',path.parse(root).root,'relative','//server/share']){
    assert.equal((await call(api,{...register,root:target})).status,400);
  }
});

test('read-only diff handles changed, added, deleted and hidden files without escaping the project',async t=>{
  const {root,dir,call,register}=setup(t);
  const write=(name,data)=>writeFileSync(path.join(root,name),data);
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'});
  git('init','-q');
  git('config','core.autocrlf','false');
  write('file.txt','first\nold\n');
  write('deleted.txt','deleted\n');
  write('.gitignore','ignored.txt\n');
  git('add','.');
  git('-c','user.name=fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-qm','fixture');
  write('file.txt','first\nnew\n');
  rmSync(path.join(root,'deleted.txt'));
  write('added.txt','added\n');
  write('.env','SENSITIVE');
  write('data.json','{"password":"SENSITIVE"}');
  write('service.ini','SERVICE_ACCESS_TOKEN=SENSITIVE');
  write('ignored.txt','SENSITIVE');
  write('huge.txt','SENSITIVE'.repeat(50000));
  write('binary.dat',Buffer.from([0,1,2,3]));
  write('../private','SENSITIVE');
  linkSync(path.join(dir,'private'),path.join(root,'linked.txt'));
  symlinkSync(dir,path.join(root,'escape'),'junction');
  const before=git('status','--porcelain');
  write('.git/info/attributes','*.txt filter=probe diff=probe\n');
  git('config','filter.probe.clean','echo ran > filter-ran; cat');
  git('config','diff.probe.textconv','echo ran > filter-ran; cat');
  const res=await call(api,register);
  assert.equal(res.status,200);
  const endpoint=api+'/'+res.data.projects[0].id+'/diff';
  const references=await call(api+'/'+res.data.projects[0].id+'/files?q=.txt');
  assert.deepEqual(references.data.files.sort(),['added.txt','file.txt']);
  const detail=file=>call(endpoint+'?path='+encodeURIComponent(file));
  const {files}= (await call(endpoint)).data;
  const row=key=>files.find(file=>file.path===key);
  assert.deepEqual(row('file.txt'),{path:'file.txt',status:'modified',added:1,removed:1,omitted:false});
  assert.equal(row('deleted.txt').removed,1);
  assert.equal(row('added.txt').added,1);
  assert.equal(row('ignored.txt'),undefined);
  assert.match((await detail('file.txt')).data.diff,/-old\n\+new/);
  for(const file of ['service.ini','.env','data.json','huge.txt','binary.dat','ignored.txt','linked.txt','../private','escape/private','.git/config','/private','file.txt:stream']){
    const answer=await detail(file);
    assert.notEqual(answer.status,200,file);
    assert.doesNotMatch(JSON.stringify(answer.data),/SENSITIVE/);
  }
  assert.equal(existsSync(path.join(root,'filter-ran')),false);
  rmSync(path.join(root,'.git/info/attributes'));
  assert.deepEqual(git('status','--porcelain'),before);
});

test('diff binds evidence to one authorized development turn and leaves later changes unattributed',async t=>{
  const {root,dir,work,call,register}=setup(t);
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'});
  const write=(name,value)=>writeFileSync(path.join(root,name),value);
  git('init','-q');
  write('existing','first\n');
  write('modified','first\n');
  git('add','.');
  git('-c','user.name=fixture','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-qm','fixture');
  write('existing','prior edits\n');
  write('oversized.txt','x'.repeat(160000));
  const id=(await call(api,register)).data.projects[0].id;
  const url=api+'/'+id+'/diff?task=';
  assert.equal((await call(url+crypto.randomUUID())).status,404);
  const {task_id}=await work.call('user',{action:'develop',operation_id:crypto.randomUUID(),cwd:root,title:'test'});
  const other=path.join(dir,'other');
  mkdirSync(other);
  const otherId=(await call(api,{...register,root:other})).data.projects.find(p=>p.root===other).id;
  assert.equal((await call(api+'/'+otherId+'/diff?task='+task_id)).status,404);
  const cmd=work.claim();
  const {captureTurnBaseline}=await import('../dist/work-projects-diff.js');
  await captureTurnBaseline(work.db,task_id,root);
  assert.doesNotMatch(work.db.prepare('SELECT hashes FROM work_baselines WHERE task=?').get(task_id).hashes,/prior edits|oversized\.txt/);
  work.finish(cmd,true);
  await delay(35);
  write('modified','during\n');
  write('new','during\n');
  await delay(35);
  work.event(task_id,{status:'completed',text:'done'});
  const listing=await call(url+task_id);
  const origin=name=>listing.data.files.find(file=>file.path===name).origin;
  assert.equal(origin('existing'),'preexisting');
  assert.equal(origin('modified'),'during');
  assert.equal(origin('new'),'during');
  const detail=url+task_id+'&path=modified';
  assert.equal((await call(detail)).data.origin,'during');
  write('modified','other edits\n');
  assert.equal((await call(detail)).data.origin,'unknown');
  await call(api,{action:'archive',id,password,archived:true});
  assert.equal((await call(detail)).status,404);
});

test('full access requires a local password for this turn only and never follows the queue',async t=>{
  const {call,register,work,root}=setup(t);
  await call(api,register);
  const post=(input,remote=false)=>call('/api/work',{operation_id:crypto.randomUUID(),...input},{},remote);
  const full={action:'develop',cwd:root,title:'test',access:'full'};
  assert.equal((await post(full)).status,403);
  assert.equal((await post({...full,password},true)).status,403);
  assert.equal((await post({...full,password:'wrong'})).status,403);
  assert.equal((await post({...full,access:'bad'})).status,400);
  const {task_id,session_id}= (await post({...full,password})).data;
  assert.ok(task_id);
  const snapshot=async()=> (await call('/api/work')).data;
  assert.equal((await snapshot()).tasks[0].access,'full');
  assert.equal((await post({action:'steer',task_id,text:'test'},true)).status,403);
  assert.equal((await post({action:' steer ',task_id,text:'test'},true)).status,403);
  const cmd=work.claim();work.finish(cmd,true);
  assert.equal((await post({action:'enqueue',session_id,text:'next',access:'full'})).status,400);
  assert.equal((await post({action:'enqueue',session_id,text:'next'})).status,200);
  work.event(task_id,{status:'completed',thread_id:crypto.randomUUID(),text:'done'});
  work.advance();
  const next=work.claim();
  assert.equal(next.thread_id,null);
  assert.equal((await snapshot()).tasks.find(t=>t.id===next.task).access,'project');
  assert.ok(!JSON.stringify(await snapshot()).includes(password));
});

test('project file tools write original files with revision checks and reject escapes, links and reserved names',async t=>{
  const {projectTool}=await import('../dist/work-project-tools.js');
  const {root,dir}=setup(t);
  const run=(tool,path,data={})=>projectTool(root,{tool:'project_'+tool,arguments:{path,...data}});
  for(const name of ['.kube','.config','.docker','.azure','AppData','.cloudflared']){
    mkdirSync(path.join(root,name));
    writeFileSync(path.join(root,name,'config'),'synthetic');
    assert.throws(()=>run('read',name+'/config'),name);
    assert.throws(()=>run('list',name));
    assert.throws(()=>run('write',name+'/new',{text:'oops',revision:'new'}));
    assert.ok(!run('list','.').entries.includes(name+'/'));
  }
  for(const name of ['.netrc','.git-credentials','id_ed25519','client.pem','.bash_history']){
    writeFileSync(path.join(root,name),'synthetic');
    assert.throws(()=>run('read',name),name);
    assert.ok(!run('list','.').entries.includes(name));
  }
  const file=path.join(root,'demo.ts');
  writeFileSync(file,'before');
  const {revision}=run('read','demo.ts');
  assert.throws(()=>run('write','demo.ts',{text:'oops',revision:'new'}));
  run('write','demo.ts',{text:'after',revision});
  assert.equal(run('read','demo.ts').text,'after');
  assert.throws(()=>run('write','demo.ts',{text:'oops',revision}));
  run('write','new.ts',{text:'new',revision:'new'});
  assert.ok(existsSync(path.join(root,'new.ts')));
  symlinkSync(dir,path.join(root,'jump'),'junction');
  linkSync(file,path.join(dir,'hard'));
  for(const name of ['../escape','jump/out','C:/tmp/x','abc:meta','.git/config','.codex/config.toml','demo.ts','CON.txt']){
    assert.throws(()=>run('write',name,{text:'oops',revision:'new'}));
    assert.throws(()=>run('read',name));
  }
  assert.ok(!existsSync(path.join(dir,'out')));
});

test('unstarted full access expires on restart without an active delivery',async t=>{
  const {work,call,register,root}=setup(t);
  await call(api,register);
  const {task_id,message_id}= (await call('/api/work',{operation_id:crypto.randomUUID(),action:'develop',cwd:root,title:'Test',access:'full',password})).data;
  work.recover();
  assert.equal(work.claim(),undefined);
  assert.equal(work.db.prepare('SELECT status FROM tasks WHERE id=?').get(task_id).status,'failed');
  assert.equal(work.db.prepare('SELECT state FROM messages WHERE id=?').get(message_id).state,'cancelled');
});

test('project edits keep the permissions and only publish complete revisions to concurrent readers',async t=>{
  const {projectTool}=await import('../dist/work-project-tools.js');
  const {root}=setup(t);
  const file=path.join(root,'private.txt');
  writeFileSync(file,'private text',{mode:0o600});
  function acl(command=''){
    if(process.platform!=='win32')return;
    return execFileSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';$file=$env:TEST_FILE;"+command+"[IO.File]::GetAccessControl($file).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::All)"],
      {encoding:'utf8',env:{...process.env,TEST_FILE:file}}).trim();
  }
  const security=acl(`
    $acl=[Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user,'FullControl','Allow'))
    [IO.File]::SetAccessControl($file,$acl)
  `);
  const before=fs.statSync(file,{bigint:true});
  const read=()=>projectTool(root,{tool:'project_read',arguments:{path:'private.txt'}});
  const write=text=>projectTool(root,{tool:'project_write',arguments:{path:'private.txt',revision:read().revision,text}});
  const observed=[];
  const flushToDisk=fs.fsyncSync;
  const flushSpy=t.mock.method(fs,'fsyncSync',(...args)=>{observed.push(read().text);return flushToDisk(...args)});
  syncBuiltinESMExports();
  try{
    write('edited');
    assert.deepEqual([...new Set(observed)],['private text']);
  }finally{flushSpy.mock.restore();syncBuiltinESMExports()}
  const after=fs.statSync(file,{bigint:true});
  assert.equal(acl(),security);
  assert.equal(after.mode,before.mode);
  assert.equal(read().text,'edited');
  const flush=t.mock.method(fs,'fsyncSync',()=>{throw Error('disk failure')},{times:1});
  syncBuiltinESMExports();
  try{assert.throws(()=>write('longer than the original contents'))}
  finally{flush.mock.restore();syncBuiltinESMExports()}
  assert.equal(read().text,'edited');
});

test('desktop and authenticated phone picker list only real folders and keep recent projects first',async t=>{
  const {call,root,dir,register}=setup(t);
  const endpoint='/api/work/directories?path='+encodeURIComponent(dir);
  const link=path.join(dir,'alias');
  symlinkSync(root,link,'junction');
  const other=path.join(dir,'a 開發');mkdirSync(other);
  assert.equal((await call(endpoint,undefined,{cookie:''})).status,401);
  assert.equal((await call(endpoint,undefined,{},true)).status,403);
  const browse={action:'browse',path:dir,password};
  assert.equal((await call(api,{...browse,password:''},{},true)).status,403);
  const local=await call(endpoint);
  assert.equal(local.status,200);
  assert.deepEqual(local.data.dirs.map(x=>x.path),[other,root]);
  assert.ok(local.data.roots.includes(path.parse(dir).root));
  assert.deepEqual((await call(api,browse,{},true)).data,local.data);
  for(const bad of [link,'//server/share','../x',dir+'/..'])assert.equal((await call(api,{...browse,path:bad})).status,400);
  const phone=await call(api,register,{},true);
  assert.equal(phone.status,200);
  assert.equal(phone.data.local,false);
  assert.equal(phone.data.project.root,root);
  await call(api,{...register,root:other});
  assert.equal((await call('/api/work',{action:'develop',operation_id:crypto.randomUUID(),cwd:root,title:'visit'})).status,200);
  assert.equal((await call(api)).data.projects[0].root,root);
});

test('opening home is inert and first send registers it only after successful explicit authorization',async t=>{
  const {work,call}=setup(t);
  const {home}= (await call(api)).data;
  assert.equal(home.registered,false);
  assert.equal((await call('/api/work')).data.sessions.length,0);
  const body={action:'develop',operation_id:crypto.randomUUID(),title:'hello',cwd:home.root};
  assert.equal((await call('/api/work',body)).status,403);
  await assert.rejects(call('/api/work',{...body,password,title:''}),{code:'INVALID_ARGUMENT'});
  assert.equal((await call(api)).data.home.registered,false);
  assert.equal((await call('/api/work',{...body,password})).status,200);
  assert.equal((await call(api)).data.home.registered,true);
  assert.equal((await call('/api/work')).data.sessions.length,1);
  assert.equal(work.db.prepare('select count(*) n from work_projects').get().n,1);
  // A real home grant must remain revocable like any other project.
  const {id}=(await call(api)).data.projects[0];
  assert.equal((await call(api,{action:'archive',id,archived:true,password})).status,200);
  assert.equal((await call(api)).data.home.registered,false);
  assert.equal((await call('/api/work',{...body,operation_id:crypto.randomUUID()})).status,403);
});
