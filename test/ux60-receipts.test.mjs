import test from 'node:test';
import assert from 'node:assert/strict';
import {readableJobPreview} from '../dist/host-run.js';
import { toolDefinitions as tools } from '../dist/contracts.js';
test('UX60 file read admits zero as first line without changing positive offsets or permitting negative input',()=>{
  const r=x=>tools.read.schema.safeParse({context_id:'ctx',source:{kind:'file',path:'sample.txt'},offset:x,limit:1}).success;
  assert.equal(r(0),true);assert.equal(r(1),true);assert.equal(r(-1),false);
  const count={context_id:'ctx',source:{kind:'file',path:'sample.txt'},cursor:'token'};
  assert.equal(tools.read.schema.safeParse(count).success,true);
  for(const bounds of [{offset:0},{offset:1},{limit:1}]) assert.equal(tools.read.schema.safeParse({...count,...bounds}).success,false);
});
test('UX60 readable receipt preserves stderr-only successful CLI and separates CLIXML progress from real errors',async()=>{
  const {readableJobPreview}=await import('../dist/host-run.js');
  const progress='#< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="progress" RefId="0"><MS><S N="Record">progress</S></MS></Obj></Objs>';
  assert.equal(readableJobPreview('Ego CLI ready\n',0,14),'Ego CLI ready\n');
  assert.equal(readableJobPreview('hello\r\n'+progress,7,progress.length,{out:'hello\r\n',err:progress}),'hello\r\n');
  const stdout='text\r\n#< CLIXML\r\nend\r\n', mixed='#< CLIXML\r\n<Objs><S S="Error">error</S></Objs>';
  const stream=stdout+progress+'\r\n'+mixed;
  assert.equal(readableJobPreview(stream,stdout.length,stream.length-stdout.length,{out:stdout,err:stream.slice(stdout.length)}),stdout+mixed);
  const error=progress.replace('S="progress"','S="Error"');
  assert.match(readableJobPreview(error,0,error.length),/S="Error"/);
});

test('mixed stream examples and unbalanced progress markup must remain visible',()=>{
 const xml='#< CLIXML\r\n<Objs><Obj S="progress"><MS><S N="Record">progress</S></MS></Obj></Objs>\r\n';
 assert.equal(readableJobPreview(xml+'note',xml.length,4),xml+'note');
 const broken=xml.replace('</MS>','');
 assert.equal(readableJobPreview(broken,0,broken.length),broken);
 const shuffled='<Objs><Obj S="progress"><MS><S>x</MS></S></Obj></Objs>';
 const malformed='#< CLIXML\n'+shuffled;
 assert.equal(readableJobPreview(malformed,0,malformed.length),malformed);
});

test('UX60 registration versus configuration is explicit and does not start or reveal providers',async t=>{
  const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs'),{tmpdir}=await import('node:os'),path=await import('node:path');
  const {UnionHost}=await import('../dist/host.js');
  const base=mkdtempSync(path.join(tmpdir(),'union-ux60-providers-')); const host=new UnionHost({stateDirectory:base,harnessDirectory:path.resolve('harness'),antigravityEnabled:false});
  t.after(async()=>{await host.shutdown();rmSync(base,{recursive:true,force:true});});
  const got=await host.call('context',{action:'open',task:'inspect config only',cwd:base,include_guides:[]});
  const file=path.join(base,'sample.txt');writeFileSync(file,'one\ntwo\n');
  const lines=async offset=>(await host.call('read',{context_id:got.context_id,source:{kind:'file',path:file},offset,limit:1})).text;
  assert.equal(await lines(0),'one\n');assert.equal(await lines(1),'one\n');assert.equal(await lines(2),'two\n');
  const p=got.provider_status;
  assert.equal(p.codex_desktop.registered,true);assert.equal(p.codex_desktop.configured,false);
  assert.equal(p.antigravity.registered,false);
  assert.equal(p.skills.catalog,'not_scanned');
  assert.equal(p.ego_browser.configured,false);
  assert.match(p.codex_desktop.next,/caller/i);
  await host.call('task_close',{context_id:got.context_id});
});

test('UX60 receipt layer keeps successful stderr-only output and exposes raw spool when preview filters progress',async()=>{
  const {formatJobReceipt}=await import('../dist/host-run.js');
  const xml='#< CLIXML\r\n<Objs><Obj S="progress" RefId="0"><MS><S N="Record">progress</S></MS></Obj></Objs>';
  const result=(executable,text,exit_code,stdout,stderr)=>{
    const state={store:{readPreview:(_,stream)=>({text:stream==='stdout'?text.slice(0,stdout):stream==='stderr'?text.slice(stdout):text,truncated:false,total_bytes:stream==='stdout'?stdout:stream==='stderr'?stderr:stdout+stderr}),getOperation:()=>undefined}};
    const job={executable,exit_code,status:exit_code?'failed':'completed',dispatch_state:'completed',stream_bytes:{stdout,stderr,combined:stdout+stderr},spool_files:{combined:import.meta.filename}};
    return formatJobReceipt(state,job);
  };
  const ps=result('powershell.exe','OK\r\n'+xml,0,4,xml.length);
  assert.equal(ps.output.preview,'OK\r\n');assert.equal(ps.output.preview_filtered,true);assert.match(ps.output.raw_output,/job.read/);
  // Windows PowerShell can emit a local code page for progress text. Decoding it
  // to UTF-8 changes byte length, but the complete spool still identifies its source.
  const local=xml.replace('>progress<','>�<');
  assert.equal(result('powershell.exe','OK\r\n'+local,0,4,local.length).output.preview,'OK\r\n');
  const ego=result('ego-browser.exe','printed to stderr',0,0,17);
  assert.equal(ego.output.preview_stream,'stderr');assert.equal(ego.exit_code,0);
  const err=result('powershell.exe',xml.replace('S="progress"','S="Error"'),1,0,xml.length);
  assert.equal(err.exit_code,1);assert.match(err.output.preview,/S="Error"/);
});
