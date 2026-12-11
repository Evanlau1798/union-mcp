import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,realpath,symlink} from 'node:fs/promises';
import path from 'node:path';
import {Client,InMemoryTransport} from '@modelcontextprotocol/client';
import {createServer} from '../dist/server-runtime.js';
import {queryCoverage} from '../dist/codex-snapshot.js';
import {queryFixture,readDocs} from './support/codex-query-fixture.mjs';

const ids=Array.from({length:8},()=>randomUUID());
const target=i=>({thread_id:ids[i],execution_backend:'desktop'});
const turn=(id,items=[],extra={})=>({id,status:'completed',items,nextItemCursor:null,...extra});
const message=text=>({id:randomUUID(),type:'agentMessage',phase:'commentary',text});
function view(id,cwd,turns=[],status='active'){return {thread:{id,cwd,kind:'codex',hostId:'local',title:'Synthetic query',status:{type:status},updatedAt:123},turns,page:{hasMore:false,nextCursor:null}};}

test('batch snapshot reports exact native states, text coverage and old-turn references without control',async t=>{
  const cases=[
    {status:'active',turns:[turn('new',[message('new progress')],{status:'inProgress'}),turn('old',[message('old')])]},
    {status:'notLoaded',turns:[turn('saved',[message('history')])]},
    {status:'unknown',turns:[turn('empty',[])]},
    {status:'idle',turns:[turn('done',[]),turn('old',[message('previous result')])]},
    {status:'active',turns:[turn('partial',[],{nextItemCursor:'older-items'})]},
    {status:'idle',turns:[{id:'missing-items',status:'completed'}]},
  ];
  const f=await queryFixture(t,(args,cwd)=>{const c=cases[ids.indexOf(args.threadId)];return view(args.threadId,cwd,c.turns,c.status);});
  const result=await f.host.call('codex_status',{context_id:f.context_id,targets:cases.map((_,i)=>target(i))});
  assert.equal(result.results.length,6);
  assert.equal(result.results[0].snapshot.latest_assistant.text,'new progress');
  assert.equal(result.results[0].snapshot.latest_assistant.turn_id,'new');
  assert.equal(result.results[0].snapshot.native_state,'live');
  assert.equal(result.results[1].snapshot.native_state,'notLoaded');
  assert.equal(result.results[1].snapshot.evidence,'history_only');
  assert.equal(result.results[2].snapshot.native_state,'unknown');
  assert.equal(result.results[3].snapshot.public_text_state,'none');
  assert.equal(result.results[3].snapshot.latest_assistant,null);
  assert.equal(result.results[3].snapshot.previous_turn_reference.turn_id,'old');
  assert.equal(result.results[4].snapshot.public_text_state,'not_observed');
  assert.equal(result.results[4].snapshot.continuation.turns[0].item_cursor,'older-items');
  assert.equal(result.results[5].snapshot.public_text_state,'unavailable');
  assert.equal(result.product_acceptance,'not_evaluated');
  assert.ok(f.requests.every(r=>r.method==='tools/list'||r.params.tool==='read_thread'));
});

test('incremental snapshots see new long-turn progress and unchanged, never reuse another scope or document revision',async t=>{
  let text='first',now=1000;
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('long',[{type:'agentMessage',text,phase:'commentary'}],{status:'inProgress',nextItemCursor:'older'})]),{now:()=>now});
  const query={context_id:f.context_id,targets:[target(0)]};
  const first=await f.host.call('codex_status',query);
  now++;
  const second=await f.host.call('codex_status',{...query,observation_revision:first.observation_revision});
  assert.equal(second.revision_state,'valid');assert.equal(second.results[0].change,'unchanged');assert.equal(second.results[0].snapshot,undefined);
  text='new public progress';
  const third=await f.host.call('codex_status',{...query,observation_revision:second.observation_revision});
  assert.equal(third.results[0].change,'changed');assert.equal(third.results[0].snapshot.latest_assistant.text,text);
  const other=await f.host.call('context',{action:'open',cwd:f.cwd,task:'Different owner scope lease'});
  await readDocs(f.host,other.context_id,[...other.required_documents.map(d=>d.doc_id),'guide:codex']);
  assert.equal((await f.host.call('codex_status',{...query,context_id:other.context_id,observation_revision:third.observation_revision})).revision_state,'invalidated');
  const refreshed=await f.host.call('context',{action:'refresh',context_id:f.context_id,targets:[]});
  await readDocs(f.host,f.context_id,refreshed.required_documents.map(d=>d.doc_id));
  assert.equal((await f.host.call('codex_status',{...query,observation_revision:third.observation_revision})).revision_state,'invalidated');
  const baseline=await f.host.call('codex_status',query);
  await writeFile(path.join(f.cwd,'AGENTS.md'),'Changed fixture rule.');
  await assert.rejects(f.host.call('codex_status',{...query,observation_revision:baseline.observation_revision}),{code:'READ_REQUIRED'});
  const status=await f.host.call('context',{action:'status',context_id:f.context_id});
  await readDocs(f.host,f.context_id,status.required_documents.map(d=>d.doc_id));
  assert.equal((await f.host.call('codex_status',{...query,observation_revision:baseline.observation_revision})).revision_state,'invalidated');
  now+=16*60*1000;
  const renewed=await f.host.call('context',{action:'open',cwd:f.cwd,task:'Expired observation'});await readDocs(f.host,renewed.context_id,[...renewed.required_documents.map(d=>d.doc_id),'guide:codex']);
  assert.equal((await f.host.call('codex_status',{...query,context_id:renewed.context_id,observation_revision:baseline.observation_revision})).revision_state,'invalidated');
});

test('one offline or outside-scope target cannot hide healthy rows or leak private fields',async t=>{
  const f=await queryFixture(t,(args,cwd,_tool,socket,root)=>{
    if(args.threadId===ids[1]){socket.destroy();return;}
    return view(args.threadId,args.threadId===ids[2]?root:cwd,[turn('turn',[message(args.threadId===ids[2]?'DO_NOT_DISCLOSE':'visible')])]);
  });
  const result=await f.host.call('codex_status',{context_id:f.context_id,targets:[target(0),target(1),target(2)]});
  assert.equal(result.results[0].snapshot.latest_assistant.text,'visible');
  assert.equal(result.results[1].observation_state,'unavailable');
  assert.equal(result.results[2].observation_state,'not_visible');
  assert.ok(!JSON.stringify(result).includes('DO_NOT_DISCLOSE'));
  const foreign=await f.host.call('codex_status',{context_id:f.context_id,targets:[{...target(0),backend_instance_id:'stale'}]});
  assert.equal(foreign.results[0].error.code,'CODEX_BACKEND_CHANGED');
});

test('list coverage names declared roots, candidate window and unqueried backend; no full-machine claim',async t=>{
  const f=await queryFixture(t,(_args,cwd,tool)=>tool==='list_threads'?{threads:[view(ids[0],cwd).thread,view(ids[1],path.dirname(cwd)).thread],pinnedThreads:[]}:null);
  const listed=await f.host.call('codex_list',{context_id:f.context_id});
  assert.equal(listed.coverage.full_machine_scan,false);
  assert.equal(listed.coverage.scopes[0].path,await realpath(f.cwd));
  assert.equal(listed.coverage.scopes[0].returned,1);
  assert.equal(listed.coverage.candidate_window.recent_limit,50);
  assert.equal(listed.coverage.backends.find(b=>b.execution_backend==='daemon').state,'not_queried');
  assert.equal(listed.threads.length,1);
});

test('list canonicalizes an authorized directory alias before reporting scope counts',async t=>{
  let reported;
  const f=await queryFixture(t,(_args,cwd,tool)=>tool==='list_threads'?{threads:[view(ids[0],reported??cwd).thread],pinnedThreads:[]}:null);
  reported=path.join(f.root,'project-alias');await symlink(f.cwd,reported,'junction');
  const result=await f.host.call('codex_list',{context_id:f.context_id});
  assert.equal(result.threads[0].cwd,await realpath(f.cwd));assert.equal(result.coverage.scopes[0].candidate_count,1);assert.equal(result.coverage.scopes[0].returned,1);
});

test('batch schema is closed and bounded through the real MCP entry point, preserving scalar calls',async t=>{
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('one',[message('safe')])]));
  const client=new Client({name:'snapshot-contract',version:'1'}),server=createServer(f.host),[a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(b);await client.connect(a);t.after(async()=>{await client.close();await server.close();});
  const tools=(await client.listTools()).tools;assert.equal(tools.length,22);assert.equal(tools.find(t=>t.name==='codex_status').annotations.readOnlyHint,true);
  const scalar=await client.callTool({name:'codex_status',arguments:{context_id:f.context_id,...target(0)}});assert.equal(scalar.structuredContent.thread.id,ids[0]);
  const query={context_id:f.context_id,targets:[target(0)]};
  const batch=await client.callTool({name:'codex_status',arguments:query});assert.notEqual(batch.isError,true);assert.equal(batch.structuredContent.results.length,1);
  for(const args of [{...query,targets:[]},{...query,targets:Array(9).fill(target(0))},{...query,thread_id:ids[0]},{...query,targets:[{thread_id:ids[0]}]}]){
    assert.equal((await client.callTool({name:'codex_status',arguments:args})).isError,true);
  }
});

test('read-unavailable preserves independently readable native status and never claims no public text',async t=>{
  const f=await queryFixture(t,(args,cwd,_tool,socket)=>{
    if(args.itemLimit>1){socket.destroy();return;}
    return view(args.threadId,cwd,[turn('still-running',[],{status:'inProgress'})]);
  });
  const r=await f.host.call('codex_status',{context_id:f.context_id,targets:[target(0)]});
  assert.equal(r.results[0].snapshot.latest_turn.id,'still-running');
  assert.equal(r.results[0].snapshot.public_text_state,'unavailable');
  assert.equal(r.results[0].snapshot.read_error.code,'CODEX_DISCONNECTED');
});

test('changes beyond the delivered text prefix are detected and redaction remains intact',async t=>{
  let suffix='one';
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('long',[{type:'agentMessage',text:'same prefix '.repeat(100)+suffix}])]));
  const query={context_id:f.context_id,targets:[target(0)],max_chars:30};
  const a=await f.host.call('codex_status',query);suffix='two';
  const b=await f.host.call('codex_status',{...query,observation_revision:a.observation_revision});
  assert.equal(b.results[0].change,'changed');assert.equal(b.results[0].snapshot.latest_assistant.text_truncated,true);
  assert.ok(!JSON.stringify(b).includes('text_revision'),'private clipping fingerprints must never be delivered');
});

test('inconsistent snapshots remain coverage-limited and cannot claim absence or unchanged',async t=>{
  let calls=0;
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('turn-'+ ++calls,[])]));
  const query={context_id:f.context_id,targets:[target(0)]};
  const a=await f.host.call('codex_status',query),b=await f.host.call('codex_status',{...query,observation_revision:a.observation_revision});
  assert.equal(a.results[0].snapshot.coverage.consistent,false);
  assert.equal(a.results[0].snapshot.public_text_state,'unavailable');assert.equal(b.results[0].change,'changed');
  assert.equal(a.results[0].snapshot.previous_turn_reference,null);
});

test('list unavailable keeps its existing error contract and attaches bounded coverage',async t=>{
  const f=await queryFixture(t,(_args,_cwd,_tool,socket)=>{socket.destroy();});
  await assert.rejects(f.host.call('codex_list',{context_id:f.context_id}),e=>e.code==='CODEX_DISCONNECTED'&&e.details.coverage.backends[0].state==='unavailable');
});

test('Windows Z: coverage includes only declared roots and does not invent a drive allowlist',{skip:process.platform!=='win32'},()=>{
  const context={cwd:'G:\\union-mcp',targets:[{canonical:'Z:\\fixture-project',file:false}]};
  const r=queryCoverage(context,'desktop',[{cwd:'Z:\\fixture-project'},{cwd:'Z:\\fixture-project\\child'}],{recent_limit:50});
  assert.deepEqual(r.scopes.map(s=>[s.path,s.returned]),[['G:\\union-mcp',0],['Z:\\fixture-project',2]]);
  assert.equal(r.scopes[0].state,'not_observed_in_candidate_window');assert.equal(r.full_machine_scan,false);
  assert.equal(queryCoverage({...context,targets:[]},'desktop',[],{}).scopes.length,1);
});

test('unknown native item types cannot justify a claim that a completed turn has no public text',async t=>{
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('completed',[
    {type:args.threadId===ids[0]?'futureAssistantMessage':'contextCompaction',text:'Unsupported native representation'},
  ])]));
  const r=await f.host.call('codex_status',{context_id:f.context_id,targets:[target(0),target(1)]});
  assert.equal(r.results[0].snapshot.public_text_state,'unavailable');
  assert.equal(r.results[0].snapshot.coverage.public_text_supported,false);
  assert.equal(r.results[1].snapshot.public_text_state,'none');
});

test('scope coverage describes the whole bounded window even when its candidates are on another page',async t=>{
  const f=await queryFixture(t,(_args,cwd,tool,_socket,root)=>tool==='list_threads'?{threads:[view(ids[0],cwd).thread,view(ids[1],path.join(root,'other')).thread],pinnedThreads:[]}:null);
  const other=path.join(f.root,'other');await mkdir(other);
  const refresh=await f.host.call('context',{action:'refresh',context_id:f.context_id,targets:[other]});await readDocs(f.host,f.context_id,refresh.required_documents.map(d=>d.doc_id));
  const r=await f.host.call('codex_list',{context_id:f.context_id,limit:1});
  const canonical=await realpath(other);const scope=r.coverage.scopes.find(s=>s.path===canonical);assert.equal(scope.state,'visible_candidates');assert.equal(scope.candidate_count,1);assert.equal(scope.returned,0);
});

test('last older-item page reports end of pagination without claiming complete turn coverage',async t=>{
  const f=await queryFixture(t,(args,cwd)=>args.itemCursor?{threadId:args.threadId,turnId:'t',items:[{type:'userMessage',text:'older user'}],nextItemCursor:null}:view(args.threadId,cwd,[turn('t',[message('new result')],{nextItemCursor:'older'})]));
  const r=await f.host.call('codex_read',{context_id:f.context_id,...target(0),turn_id:'t',item_cursor:'older'});
  assert.equal(r.turns[0].next_item_cursor,null);assert.equal(r.turns[0].items_complete,false);
});

test('a public assistant item with its body unavailable cannot establish absence of text',async t=>{
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,[turn('metadata-only',[{type:'agentMessage',phase:'final'}])]));
  const r=await f.host.call('codex_status',{context_id:f.context_id,targets:[target(0)]});
  assert.equal(r.results[0].snapshot.public_text_state,'unavailable');
  assert.equal(r.results[0].snapshot.coverage.public_text_supported,false);
});

test('a history page without a confirmed latest turn cannot be labeled a previous-turn reference',async t=>{
  const f=await queryFixture(t,(args,cwd)=>view(args.threadId,cwd,args.itemLimit===1?[]:[turn('history',[message('old result')])]));
  const r=await f.host.call('codex_status',{context_id:f.context_id,targets:[target(0)]});
  assert.equal(r.results[0].snapshot.latest_turn,null);
  assert.equal(r.results[0].snapshot.previous_turn_reference,null);
});
