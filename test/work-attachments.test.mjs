import './enable-work.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkStore} from '../dist/work-store.js';
import {serveWork} from '../dist/dashboard-work.js';
import {changeProject} from '../dist/work-projects.js';
import {readAttachment,bindAttachments,messageAttachments,
  cleanupAttachments,attachmentImage} from '../dist/work-attachments.js';

async function setup(t,file=':memory:'){
  const store=new WorkStore(file);
  const server=createServer(async(req,res)=>{
    const password=body=>{
      if(body?.password==='yes')return true;
      res.writeHead(403).end();
      return false;
    };
    try{
      const url=new URL(req.url,'http://localhost');
      if(!await serveWork(store,url,req,res,req.headers.remote!=='1',password))res.writeHead(404).end();
    }catch(e){res.writeHead(e.code==='INVALID_ARGUMENT'?400:500).end()}
  });
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    store.close();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const request=(path,options)=>fetch('http://127.0.0.1:'+server.address().port+'/api/work/'+path,options);
  const upload=(name,body)=>request('attachments?name='+encodeURIComponent(name),{method:'POST',body});
  const policy=(days,capacity_mb=5120,password='yes')=>request('attachment-policy',{
    method:'PUT',body:JSON.stringify({days,capacity_mb,password})
  });
  const db=store.db;
  db.exec(`INSERT INTO agents(id) VALUES('agent'),('guest');
    INSERT INTO members(room,actor) VALUES('one','agent');
    INSERT INTO rooms(id) VALUES('one');`);
  function bind(...ids){
    db.exec('BEGIN IMMEDIATE');
    try{
      const msg=Number(db.prepare("INSERT INTO messages(room_id,sender_id) VALUES('one','user')").run().lastInsertRowid);
      bindAttachments(db,msg,ids);
      db.exec('COMMIT');
      return msg;
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  return {store,db,request,upload,policy,bind};
}

test('Work retention is independent of monitoring and requires password confirmation',async t=>{
  const {request,policy}=await setup(t);
  const response=await request('attachment-policy');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{days:30,capacity_mb:5120,used_bytes:0,local:true});
  assert.equal((await policy(1,100,'no')).status,403);
  const headers={remote:'1'};
  assert.equal((await (await request('attachment-policy',{headers})).json()).local,false);
  assert.equal((await request('attachment-policy',{method:'PUT',headers,body:'{}'})).status,403);
  for(const [days,mb] of [[-1,100],[2,100],['1',100],[1,99],[0,102401],[0,100.5]])
    assert.equal((await policy(days,mb)).status,400);
  for(const days of [1,7,30,90,365,0]){
    const capacity_mb=days===0?102400:100;
    assert.deepEqual(await (await policy(days,capacity_mb)).json(),{days,capacity_mb,used_bytes:0,local:true});
  }
});

test('raw upload stages inaccessible bytes, then only a bound message enables download',async t=>{
  const {request,upload,bind,db,store}=await setup(t);
  store.media.update({...store.media.policy(),enabled:false});
  const response=await upload('測試.ts','const test=1;');
  assert.equal(response.status,200);
  const meta=await response.json();
  assert.deepEqual(meta,{id:meta.id,name:'測試.ts',size:13,mime:'text/plain'});
  assert.equal((await request('attachments/'+meta.id)).status,404);
  await assert.rejects(readAttachment(db,'user',meta.id));
  const payload=db.prepare('SELECT payload FROM work_attachments').get().payload;
  assert.ok(!Buffer.from(payload).includes('const test'));
  assert.throws(()=>bind(meta.id,crypto.randomUUID()));
  assert.throws(()=>bind(meta.id,meta.id));
  assert.equal(db.prepare('SELECT count(*) n FROM messages').get().n,0);
  const msg=bind(meta.id);
  assert.deepEqual(messageAttachments(db,msg),[meta]);
  assert.throws(()=>bind(meta.id));
  const download=await request('attachments/'+meta.id);
  assert.equal(download.status,200);
  assert.equal(download.headers.get('content-type'),'application/octet-stream');
  assert.match(download.headers.get('content-disposition'),/^attachment;.*UTF-8''%E6%B8%AC%E8%A9%A6.ts/);
  assert.equal(download.headers.get('x-content-type-options'),'nosniff');
  assert.equal(download.headers.get('cache-control'),'no-store');
  assert.equal(download.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.equal(await download.text(),'const test=1;');
  db.prepare('UPDATE work_attachments SET payload=zeroblob(length(payload))').run();
  assert.equal((await request('attachments/'+meta.id)).status,404);
  db.exec('DELETE FROM messages');
  assert.equal(db.prepare('SELECT count(*) n FROM work_attachments').get().n,0);
});

test('agent text pages respect membership, active status and explicit shares',async t=>{
  const {db,upload,bind}=await setup(t);
  const {id}=await (await upload('file.js','a😀測試')).json();
  const msg=bind(id);
  const first=await readAttachment(db,'agent',id,0,2);
  assert.equal(first.text,'a😀');
  const last=await readAttachment(db,'agent',id,first.next,2);
  assert.equal(last.text,'測試');
  assert.equal(last.next,null);
  for(const args of [[-1,1],[1,0],[1,16001],[1,2.5]])await assert.rejects(readAttachment(db,'user',id,...args));
  const allow=(actor,m)=>actor==='guest'&&m===msg;
  await assert.rejects(readAttachment(db,'guest',id));
  await assert.rejects(readAttachment(db,'user',id,0,1,allow));
  await assert.rejects(readAttachment(db,'agent',id,0,1,allow));
  assert.equal((await readAttachment(db,'guest',id,0,1,allow)).text,'a');
  db.exec("UPDATE agents SET archived=1 WHERE id='guest'; DELETE FROM members");
  await assert.rejects(readAttachment(db,'agent',id));
  await assert.rejects(readAttachment(db,'guest',id,0,1,allow));
  await assert.rejects(readAttachment(db,'unknown',id,0,1,()=>true));
  db.exec("UPDATE messages SET state='cancelled'");
  await assert.rejects(readAttachment(db,'user',id));
});

test('purge abandoned staging and expired payloads without reviving them on policy changes',async t=>{
  const {db,request,upload,policy,bind}=await setup(t);
  const {id}=await (await upload('old.txt','old')).json();
  const staged=await (await upload('staged.txt','x')).json();
  const msg=bind(id);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  t.mock.timers.tick(3600001);
  assert.throws(()=>bind(staged.id));
  cleanupAttachments(db);
  assert.equal((await (await request('attachment-policy')).json()).used_bytes,3);
  await policy(0);
  t.mock.timers.tick(366*86400000);
  assert.equal((await readAttachment(db,'user',id)).text,'old');
  await policy(1);
  assert.deepEqual(messageAttachments(db,msg),[{id,name:'old.txt',size:3,mime:'text/plain',expired:true}]);
  await assert.rejects(readAttachment(db,'user',id));
  assert.equal((await (await policy(0)).json()).used_bytes,0);
  assert.equal((await request('attachments/'+id)).status,404);
});

test('unsafe names, binary contents, spoofed images, over-limit lists and byte quotas',async t=>{
  const {db,upload,bind,policy,request}=await setup(t);
  for(const name of ['../bad','bad\\path','bad\r\n.txt','trick\u202Epdf.exe','a'.repeat(256)])
    assert.equal((await upload(name,'test')).status,400);
  assert.equal((await upload('large.bin',Buffer.alloc(25*1024*1024+1))).status,413);
  assert.equal((await upload('empty.txt','')).status,400);
  const blob=await (await upload('fake.png',Buffer.from([0,1,2]))).json();
  assert.equal(blob.mime,'application/octet-stream');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const photo=await (await upload('photo.png',png)).json();
  assert.equal(await attachmentImage(db,photo.id),undefined);
  bind(blob.id,photo.id);
  await assert.rejects(readAttachment(db,'user',blob.id));
  assert.equal(await attachmentImage(db,blob.id),undefined);
  assert.deepEqual(await attachmentImage(db,photo.id),{data:png,mime:'image/png'});
  const preview=await request('attachments/'+photo.id,{headers:{'Sec-Fetch-Dest':'image'}});
  assert.equal(preview.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()),png);
  const ids=[];
  for(let i=0;i<11;i++)ids.push((await (await upload('a','a')).json()).id);
  assert.throws(()=>bind(...ids));
  const msg=bind(...ids.slice(0,10).reverse());
  assert.deepEqual(messageAttachments(db,msg).map(m=>m.id),ids.slice(0,10).reverse());
  await policy(1,100);
  db.prepare('UPDATE work_attachments SET size=? WHERE id=?').run(25*1024*1024,ids[10]);
  const other=await (await upload('b','b')).json();
  const extra=await (await upload('c','c')).json();
  db.prepare('UPDATE work_attachments SET size=? WHERE id=?').run(25*1024*1024,other.id);
  assert.throws(()=>bind(other.id,ids[10],extra.id));
  bind(other.id,ids[10]);
  db.prepare('UPDATE work_attachments SET size=? WHERE id=?').run(50*1024*1024,extra.id);
  assert.equal((await upload('too much','a')).status,413);
});

test('message receipt, attachment binding and encrypted access survive a second Work connection',async t=>{
  const root=mkdtempSync(join(tmpdir(),'work-attachment-'));
  const file=join(root,'work.sqlite');
  const {store,upload}=await setup(t,file);
  const second=new WorkStore(file);
  t.after(()=>{second.close();rmSync(root,{recursive:true,force:true})});
  const user=(action,data)=>store.call('user',{action,operation_id:crypto.randomUUID(),...data});
  const agent=store.authenticate((await user('pair',{name:'Worker',platform:'Dots'})).token);
  const {room_id}=await user('room',{peer_id:agent});
  const meta=await (await upload('example.ts','const n=123')).json();
  const send={action:'send',operation_id:crypto.randomUUID(),room_id,text:'',attachments:[meta.id]};
  await assert.rejects(store.call('user',{...send,attachments:[meta.id,crypto.randomUUID()]}));
  const {message_id}=await store.call('user',send);
  assert.equal((await second.call('user',send)).message_id,message_id);
  const {messages}=await second.call(agent,{action:'snapshot',room_id});
  assert.equal(messages.length,1);
  assert.deepEqual(messages[0].attachments,[meta]);
  const read={action:'read_attachment',id:meta.id};
  assert.equal((await second.call(agent,read)).text,'const n=123');
  await assert.rejects(user('send',{...send,operation_id:crypto.randomUUID()}));
  assert.ok(changeProject(store.db,{action:'register',root:process.cwd(),password:''}));
  const group=await user('room',{name:'Review',members:[agent]});
  const privateMeta=await (await upload('private.txt','private')).json();
  const development=await user('develop',{room_id:group.room_id,cwd:process.cwd(),title:'check',attachments:[privateMeta.id]});
  assert.deepEqual(messageAttachments(store.db,development.message_id),[privateMeta]);
  const publicState=await second.call(agent,{action:'snapshot',room_id:group.room_id});
  assert.ok(!JSON.stringify(publicState).includes(privateMeta.id));
  await assert.rejects(second.call(agent,{...read,id:privateMeta.id}));
});

test('simultaneous upload buffers are bounded and released on disconnect',async t=>{
  const {store,upload}=await setup(t);
  const chunk=Buffer.alloc(1024*1024);
  const hold=Promise.withResolvers();
  const started=[Promise.withResolvers(),Promise.withResolvers()];
  const url=new URL('http://localhost/api/work/attachments?name=upload');
  const inFlight=started.map(ready=>serveWork(store,url,{
    method:'POST',headers:{},
    async *[Symbol.asyncIterator](){
      for(let n=0;n<25;n++)yield chunk;
      ready.resolve();
      await hold.promise;
      throw Error('aborted');
    }
  },{},true,()=>true));
  await Promise.all(started.map(r=>r.promise));
  try{
    assert.equal((await upload('full.txt','a')).status,413);
  }finally{
    hold.resolve();
    await Promise.allSettled(inFlight);
  }
  assert.equal((await upload('ok.txt','a')).status,200);
});

function pdf(){
  const stream='BT /F1 12 Tf 10 50 Td (Hello PDF) Tj ET';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 200 200] /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  ];
  let doc='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((item,i)=>{
    xref+=String(doc.length).padStart(10,'0')+' 00000 n \n';
    doc+=`${i+1} 0 obj\n${item}\nendobj\n`;
  });
  return doc+xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+doc.length+'\n%%EOF';
}

test('PDF is extracted as inert text only on authorized reads',async t=>{
  const {upload,db,bind}=await setup(t);
  const file=await (await upload('file.pdf',pdf())).json();
  const broken=await (await upload('bad.pdf','%PDF-1.5\nnot a PDF')).json();
  assert.equal(file.mime,'application/pdf');
  bind(file.id,broken.id);
  const page=await readAttachment(db,'user',file.id,0,5);
  assert.equal(page.text,'Hello');
  assert.equal(page.next,5);
  assert.equal((await readAttachment(db,'user',file.id,page.next,8)).text,' PDF');
  await assert.rejects(readAttachment(db,'user',broken.id));
});
test('image tool follows the current attachment share even across revocation',async t=>{
  const {store,upload}=await setup(t);
  const user=(action,data)=>store.call('user',{action,operation_id:crypto.randomUUID(),...data});
  const {agent_id}=await user('pair',{name:'Reviewer'});
  const {room_id}=await user('room',{name:'private'});
  const {room_id:target_id}=await user('room',{name:'target',members:[agent_id]});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const photo=await (await upload('photo.png',png)).json();
  await user('send',{room_id,attachments:[photo.id]});
  const get=()=>store.call(agent_id,{action:'image',image_id:photo.id});
  await assert.rejects(get());
  await user('share_chat',{session_id:room_id,target_id});
  assert.deepEqual(Buffer.from((await get()).data,'base64'),png);
  await user('revoke_share',{session_id:room_id,target_id});
  await assert.rejects(get());
});
test('idle dashboard prunes expired attachments and undeliverable notifications without touching history',async t=>{
  const {serveDashboard}=await import('../dist/dashboard-server.js');
  const {writeAuthFile}=await import('../dist/dashboard-auth.js');
  const root=mkdtempSync(join(tmpdir(),'work-prune-'));
  let server,s;
  t.after(async()=>{s?.close();await server?.close();rmSync(root,{recursive:true,force:true,maxRetries:5})});
  const authPath=join(root,'auth.json');
  writeAuthFile(authPath,'preview','SyntheticPassword#2026');
  server=await serveDashboard({repoRoot:root,artifactsRoot:root,port:0,authPath,dbPath:join(root,'db.sqlite'),
    autostartPath:join(root,'startup.json'),managedServicesPath:join(root,'services.json'),staticDir:root,pruneIntervalMs:30,
    services:{async listStatuses(){return []}}});
  s=new WorkStore(join(root,'work.sqlite'));
  const call=(action,data)=>s.call('user',{action,operation_id:crypto.randomUUID(),...data});
  const {agent_id}=await call('pair',{name:'Idle'});
  const {room_id}=await call('room',{peer_id:agent_id});
  const {message_id}=await call('send',{room_id,text:'keep'});
  s.db.prepare("INSERT INTO work_attachments VALUES ('old','old','text/plain',1,1,?,0,x'01')").run(message_id);
  const count=()=>s.db.prepare('SELECT (SELECT count(*) FROM work_notifications) queued, payload IS NULL expired FROM work_attachments').get();
  for(let i=0;i<40&&!count().expired;i++)await new Promise(r=>setTimeout(r,25));
  assert.deepEqual({...count()},{queued:0,expired:1});
  assert.equal((await call('read_chat',{session_id:room_id})).messages.length,1);
});
