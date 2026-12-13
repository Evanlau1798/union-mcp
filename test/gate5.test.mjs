import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { UnionHost } from '../dist/host.js';

const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const footer = '[ego-browser:skill] end of guide v2.2.1';
const installedGuide = '[ego-browser:skill] ego-browser usage guide v2.2.1 (windows)\n\n' + '原生測試文件😀\n'.repeat(400) + footer + '\n';

async function fixture(t, {maxSpoolBytes}={}) {
  const root = await mkdtemp(path.join(tmpdir(), 'union-ego-'));
  const bin = path.join(root, 'ego-browser.exe');
  const project = path.join(root, 'project');
  const calls = path.join(root, 'calls.txt');
  const installed = path.join(root, 'installed-guide.txt');
  const spaces = path.join(root, 'spaces.json');
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  await Promise.all([copyFile(process.execPath, bin), mkdir(project), writeFile(calls, ''), writeFile(installed, installedGuide), writeFile(spaces, '[]')]);
  await writeFile(path.join(root, 'skill'), `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(calls)}, 'skill\\n');
    process.stderr.write(fs.readFileSync(${JSON.stringify(installed)}));
  `);
  await writeFile(path.join(root, 'nodejs'), `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(calls)}, 'nodejs\\n');
    const workspace = ${JSON.stringify(spaces)};
    const entries = JSON.parse(fs.readFileSync(workspace, 'utf8'));
    function save() { fs.writeFileSync(workspace, JSON.stringify(entries)); }
    function task(entry) {
      const page = () => ({
        spaceId: entry.id, targetId:'fixture-tab-'+entry.id, label:entry.label, title: async () => entry.title,
        goto: async value => { entry.title = value; save(); },
        waitForTimeout: ms => new Promise(resolve => setTimeout(resolve,ms)),
        setInputFiles: async (_selector, files) => { entry.uploads = files; save(); },
        fetch: async (_url, options) => {
          if (options?.saveAs) fs.writeFileSync(options.saveAs, 'Fixture download');
          return {status:200};
        },
        click: async () => {
          const error = Object.assign(Error('Two actionable matches'),{code:'EGO_AMBIGUOUS'});
          Object.defineProperty(error,'name',{value:'ElementResolutionError'});
          Object.defineProperty(error,'stack',{value:'ElementResolutionError: Two actionable matches\\n    at resolve (fixture-page.js:19:7)'});
          throw error;
        },
        close: async () => { entries.splice(entries.indexOf(entry),1); save(); },
        screenshot: async ({path}) => fs.writeFileSync(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII=', 'base64')),
      });
      return {
        spaceId: entry.id,
        tabs: async () => {
          if(entry.badTabs)throw Object.assign(Error('Unexpected tabs failure'),{code:'EGO_TABS_FAILED'});
          return [{label:entry.label,targetId:'fixture-tab-'+entry.id,page:page()}];
        },
        page,
        adopt: async () => { entry.label='p2'; save(); return page(); },
        finish: async ({keep}) => {
          if (keep.includes(entry.label)) {
            entry.ownership = 'user'; entry.label=null;
          } else entries.splice(entries.indexOf(entry), 1);
          save();
        },
        handOff: async () => { entry.ownership = 'agentDelegatedToUser'; save(); },
      };
    }
    Object.assign(globalThis, {
      ego: {},
      listTaskSpaces: async () => entries,
      taskSpace: async id => {
        if (typeof id === 'number') return task(entries.find(entry => entry.id === id));
        const entry = { id: 1 + Math.max(0, ...entries.map(space => space.id)), name:id, title:'', ownership:'agent', label:'p1' };
        entries.push(entry); save();
        return task(entry);
      },
      takeOverTaskSpace: async id => {
        const entry = entries.find(space => space.id === id);
        entry.ownership = 'agent'; save(); return task(entry);
      },
      claimTaskSpace: async id => {
        const entry = entries.find(space => space.id === id);
        entry.ownership = 'agent'; entry.label=null; save(); return task(entry);
      },
    });
    console.error('Fixture provider diagnostic');
    console.log = console.error.bind(console);
    process.stdout.write = process.stderr.write.bind(process.stderr);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    new AsyncFunction(fs.readFileSync(0, 'utf8'))().catch(error => { console.error(error); process.exitCode = 1; });
  `);
  const newHost = () => new UnionHost({ harnessDirectory, stateDirectory: path.join(root, 'union-state'), egoBrowser: { executable: bin }, pageBytes: 1024, maxSpoolBytes });
  const host = newHost();
  async function open(active = host) {
    const opened = await active.call('context', { action: 'open', task: 'Ego installed guide fixture', cwd: project });
    for (const { doc_id } of opened.required_documents) await readDoc(active, opened.context_id, doc_id);
    return opened.context_id;
  }
  return { host, context_id: await open(), open, newHost, calls, installed, spaces, root, project, bin };
}

async function readDoc(host, context_id, doc_id) {
  const chunks = [];
  let cursor;
  do {
    const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
    chunks.push(page.text);
    cursor = page.next_cursor;
  } while (cursor);
  return chunks.join('');
}

test('Ego uses fixed guide acquisition, requires complete delivery, and refuses a guide without its native footer', { skip: process.platform !== 'win32' }, async t => {
  const { host, context_id, calls, installed } = await fixture(t);
  const guide = { action: 'guide', context_id };
  await assert.rejects(host.call('browser_use', guide), { code: 'READ_REQUIRED' });
  assert.equal(await readFile(calls, 'utf8'), '');
  await readDoc(host, context_id, 'guide:browser');
  await assert.rejects(host.call('browser_use', guide), { code: 'READ_REQUIRED' });
  assert.equal(await readFile(calls, 'utf8'), '');
  await readDoc(host, context_id, 'guide:native-exec');
  const acquired = await host.call('browser_use', guide);
  assert.equal(acquired.guide_version, '2.2.1');
  assert.equal(acquired.text, undefined);
  assert.equal(await readFile(calls, 'utf8'), 'skill\n');
  const run = { action: 'run', context_id, operation_id: 'fixture-browser-round', provider_instance_id: acquired.provider_instance_id,
    target: { kind: 'new', name: 'fixture space' }, source: 'console.log("should not dispatch yet")' };
  await assert.rejects(host.call('browser_use', run), { code: 'READ_REQUIRED' });
  assert.equal(await readFile(calls, 'utf8'), 'skill\n');
  assert.equal(await readDoc(host, context_id, acquired.doc_id), installedGuide);
  await writeFile(installed, installedGuide.replace(footer, ''));
  await assert.rejects(host.call('browser_use', guide), { code: 'EGO_GUIDE_INCOMPLETE' });
});
async function prepare(host, context_id) {
  for (const doc of ['guide:browser', 'guide:native-exec']) await readDoc(host, context_id, doc);
  const guide = await host.call('browser_use', { action: 'guide', context_id });
  await readDoc(host, context_id, guide.doc_id);
  return { action: 'run', context_id, provider_instance_id: guide.provider_instance_id, operation_id: guide.next_operation_id, yield_time_ms: 30000 };
}
test('Ego round retains UTF-8 output and typed images and replays only its original receipt', { skip: process.platform !== 'win32' }, async t => {
  const { host, context_id, calls } = await fixture(t);
  const req = { ...await prepare(host, context_id), operation_id: 'round-a', target: { kind: 'new', name: 'Task A' },
    source: 'const page=task.page("p1"); await page.goto("合成 A"); await captureImage(page); console.log("中文😀".repeat(800));' };
  const result = await host.call('browser_use', req);
  assert.equal(result.round_state, 'completed');
  assert.equal(result.space_id, 1);
  assert.equal(result.created_by_context, true);
  assert.equal(result.content?.find(block => block.type === 'image')?.mimeType, 'image/png');
  const parts = [];
  let cursor;
  do {
    const output = await host.call('job', { action: 'read', job_id: result.job_id, stream: 'stdout', ...(cursor ? { cursor } : {}) });
    parts.push(output.text);
    cursor = output.next_cursor;
  } while (cursor);
  assert.ok(parts.join('').includes('中文😀'.repeat(800)));
  const diagnostic=await host.call('job',{action:'read',job_id:result.job_id,stream:'stderr'});
  assert.match(diagnostic.text,/Fixture provider diagnostic/);
  assert.doesNotMatch(diagnostic.text,/中文😀/);
  const duplicate = await host.call('browser_use', { ...req, source: 'throw new Error("must not run")' });
  assert.equal(duplicate.deduplicated, true);
  const image = {action:'image',job_id:result.job_id};
  assert.deepEqual((await host.call('job',image)).content,result.content);
  await assert.rejects(host.call('job',{...image,index:1}),{code:'IMAGE_UNAVAILABLE'});
  await assert.rejects(host.call('job',{...image,job_id:'missing'}),{code:'JOB_NOT_FOUND'});
  assert.equal(duplicate.job_id, result.job_id);
  assert.equal(typeof result.next_operation_id, 'string');
  assert.notEqual(result.next_operation_id, req.operation_id);
  assert.equal(duplicate.next_operation_id, result.next_operation_id);
  assert.equal(await readFile(calls, 'utf8'), 'skill\nnodejs\n');
});

test('Ego output reaches the spool while running and remains bounded without diagnostic filtering', {skip:process.platform!=='win32'},async t=>{
  const {host,context_id}=await fixture(t,{maxSpoolBytes:128}),base=await prepare(host,context_id);
  const result=await host.call('browser_use',{...base,operation_id:'streaming-log',target:{kind:'new',name:'streaming'},
    source:'console.log("stream-prefix"); console.log("x".repeat(400)); await task.page("p1").waitForTimeout(4000);',yield_time_ms:0});
  t.after(()=>host.call('job',{action:'cancel',job_id:result.job_id}).catch(()=>{}));
  let output;
  for(let i=0;i<40;i++){
    output=await host.call('job',{action:'read',job_id:result.job_id,stream:'stdout'});
    if(output.text.includes('stream-prefix'))break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(output.text.startsWith('stream-prefix'));
  assert.equal(Buffer.byteLength(output.text),128);
  assert.equal((await host.call('job',{action:'status',job_id:result.job_id})).status,'running');
  await host.call('job',{action:'cancel',job_id:result.job_id});
  assert.equal((await host.call('job',{action:'read',job_id:result.job_id,stream:'stdout'})).truncated,true);
});

test('Ego keeps two contexts on distinct native spaces and honors handoff before entering source', { skip: process.platform !== 'win32' }, async t => {
  const { host, context_id, open, spaces } = await fixture(t);
  const a = await prepare(host, context_id);
  const b = await prepare(host, await open());
  assert.equal(typeof a.operation_id, 'string');
  assert.notEqual(a.operation_id, b.operation_id);
  const first = await host.call('browser_use', { ...a, target: {kind:'new',name:'A'}, source: 'await task.page("p1").goto("A")' });
  await assert.rejects(host.call('browser_use', { ...b, operation_id: a.operation_id,
    target: {kind:'new',name:'A'}, source:'console.log("crossed")' }), { code: 'OPERATION_CONFLICT' });
  const second = await host.call('browser_use', { ...b, target: {kind:'new',name:'B'}, source: 'await task.page("p1").goto("B")' });
  assert.notEqual(first.space_id, second.space_id);
  const target = { kind: 'existing', space_id: first.space_id };
  await assert.rejects(host.call('browser_use', { ...b, operation_id: 'crossed', target, source: 'await task.page("p1").goto("Crossed")' }),
    { code: 'EGO_SPACE_CONTEXT_MISMATCH' });
  await host.call('browser_use', { ...a, operation_id: first.next_operation_id, target, source: 'await task.handOff()' });
  const rejected = await host.call('browser_use', { ...a, operation_id: 'must-stay-handed-off', target, source: 'await task.page("p1").goto("Bypass")' });
  assert.equal(rejected.round_state, 'not-sent');
  assert.equal(rejected.error_code, 'EGO_CONTROL_UNAVAILABLE');
  await host.call('browser_use', { ...a, operation_id: 'take-over', target: { ...target, access: 'resume' }, source: 'await task.page("p1").goto("A again")' });
  assert.deepEqual(JSON.parse(await readFile(spaces,'utf8')).map(space => space.title), ['A again', 'B']);
});

test('finish retains a pre-existing tab that acquired a new label after a claim', { skip: process.platform !== 'win32' }, async t => {
  const { host, context_id, spaces } = await fixture(t);
  await writeFile(spaces, JSON.stringify([{id:33,name:'Borrowed space',title:'Keep me',ownership:'user',label:null}]));
  const ready = await prepare(host, context_id);
  const result = await host.call('browser_use', {
    ...ready, operation_id: 'claim-and-finish', target: {kind:'existing',space_id:33,access:'claim'},
    source: 'await task.adopt((await task.tabs())[0].page); await task.finish({keep:[]});',
  });
  assert.equal(result.created_by_context, false);
  assert.equal(result.native_control_owner, 'user');
  assert.deepEqual(JSON.parse(await readFile(spaces,'utf8')).map(space => space.title), ['Keep me']);
});

test('cancel kills only the Ego wrapper, leaves native effects unknown and preserves its receipt', { skip: process.platform !== 'win32' }, async t => {
  const { host, context_id, calls } = await fixture(t);
  const ready = await prepare(host, context_id);
  const run = {
    ...ready, operation_id:'cancel-wrapper', target:{kind:'new',name:'slow fixture'}, yield_time_ms:0,
    source:'await task.page("p1").waitForTimeout(25000);',
  };
  const job = await host.call('browser_use', run);
  assert.equal(job.cancel_scope, 'ego_wrapper_only');
  assert.equal(job.round_state, 'running');
  const stopped = await host.call('job', { action:'cancel', job_id:job.job_id });
  assert.equal(stopped.stop_observed, true);
  assert.equal(stopped.round_state, 'unknown');
  assert.equal(stopped.next_operation_id, undefined);
  assert.equal(stopped.automatic_retry_safe, false);
  assert.equal((await host.call('job', {action:'status',operation_id:run.operation_id})).round_state, 'unknown');
  const duplicate = await host.call('browser_use',run);
  assert.equal(duplicate.deduplicated, true);
  assert.ok((await readFile(calls,'utf8')).split('\n').filter(line=>line==='nodejs').length<=1);
});

test('public stdio reports native script failure as an MCP error with the original diagnostic type and output locator', { skip: process.platform !== 'win32' }, async t => {
  const { root, project, bin } = await fixture(t);
  const client = new Client({ name: 'union-ego-error-test', version: '1.0.0' }, { protocolMode:'legacy' });
  const transport = new StdioClientTransport({
    command:process.execPath, args:[fileURLToPath(new URL('../dist/server.js',import.meta.url))], stderr:'pipe',
    env:{...process.env,UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR:path.join(root,'stdio-state'),UNION_EGO_BROWSER_EXECUTABLE:bin},
  });
  const mcp = { async call(name, args) {
    const reply = await client.callTool({name,arguments:args});
    assert.notEqual(reply.isError,true,JSON.stringify(reply.structuredContent));
    return reply.structuredContent;
  } };
  try {
    await client.connect(transport);
    const rules = '# Rules\r\n保留完整內容 🧭';
    await writeFile(path.join(project,'AGENTS.md'), rules);
    const opened = await mcp.call('context',{action:'open',cwd:project,task:'Ego native diagnostic test',include_guides:['guide:browser']});
    const {context_id,inline_documents} = opened;
    assert.deepEqual(opened.pending_document_ids, []);
    assert.deepEqual(inline_documents.map(d => d.text), [
      await readFile(path.join(harnessDirectory,'core.md'),'utf8'), rules,
      await readFile(path.join(harnessDirectory,'guides/browser.md'),'utf8'),
      await readFile(path.join(harnessDirectory,'guides/native-exec.md'),'utf8'),
    ]);
    assert.ok(inline_documents.every(d => d.eof && d.byte_end === Buffer.byteLength(d.text)));
    const guide = await mcp.call('browser_use',{action:'guide',context_id,inline:true});
    assert.equal(guide.inline_documents[0].text, installedGuide);
    assert.equal(guide.inline_documents[0].doc_id, guide.doc_id);
    const ready = {action:'run',context_id,provider_instance_id:guide.provider_instance_id,yield_time_ms:30000};
    const result = await client.callTool({name:'browser_use',arguments:{
      ...ready,operation_id:'native-diagnostic',target:{kind:'new',name:'Diagnostic fixture'},
      source:'await task.page("p1").click("#ambiguous");',
    }});
    assert.equal(result.isError,true);
    assert.equal(result.structuredContent.error_name,'ElementResolutionError');
    assert.equal(result.structuredContent.error_code,'EGO_AMBIGUOUS');
    assert.equal(result.structuredContent.round_state,'unknown');
    const output=await client.callTool({name:'job',arguments:{action:'read',job_id:result.structuredContent.job_id,stream:'stderr'}});
    assert.match(output.structuredContent.text,/fixture-page\.js:19:7/);
    assert.ok(result.structuredContent.output.output_id);
  } finally { await client.close(); }
});

test('a restart requires the durable origin receipt before recovering an agent-owned space', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,open,newHost,spaces}=await fixture(t);
  const base=await prepare(host,context_id);
  const first=await host.call('browser_use',{...base,operation_id:'old-agent-space',target:{kind:'new',name:'Durable fixture'},
    source:'await task.page("p1").goto("Original")'});
  const restarted=newHost();
  const next=await prepare(restarted,await open(restarted));
  const target={kind:'existing',space_id:first.space_id};
  await assert.rejects(restarted.call('browser_use',{...next,operation_id:'cross-restart',target,source:'await task.page("p1").goto("Crossed")'}),
    {code:'EGO_SPACE_CONTEXT_MISMATCH'});
  const recovered=await restarted.call('browser_use',{...next,operation_id:'recover-original',target:{...target,origin_operation_id:'old-agent-space'},
    source:'await task.page("p1").goto("Recovered")'});
  assert.equal(recovered.created_by_context,true);
  assert.equal(JSON.parse(await readFile(spaces,'utf8'))[0].title,'Recovered');
});

test('a queued round exposes a cancellable job and expires while the earlier wrapper is still active', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,calls}=await fixture(t);
  const base=await prepare(host,context_id);
  const input=(operation_id,source,timeout_ms=10000)=>({...base,operation_id,source,timeout_ms,yield_time_ms:0,target:{kind:'new',name:operation_id}});
  const first=await host.call('browser_use',input('queue-holder','await task.page("p1").waitForTimeout(5000)'));
  const pending=host.call('browser_use',input('queue-cancel','console.log("must not start")')).catch(error=>error);
  try {
    await new Promise(resolve=>setTimeout(resolve,150));
    const status=await host.call('job',{action:'status',operation_id:'queue-cancel'});
    assert.ok(status.job_id,'queue receipt must expose a job without waiting for the earlier wrapper');
    assert.equal(status.round_state,'queued');
    const stopped=await host.call('job',{action:'cancel',job_id:status.job_id});
    assert.equal(stopped.round_state,'not-sent');
    assert.equal(stopped.status,'cancelled');
    await pending;
    const timed=await host.call('browser_use',input('queue-timeout','console.log("must never start")',150));
    const expired=await host.call('job',{action:'status',job_id:timed.job_id,wait_ms:1500});
    assert.equal(expired.round_state,'not-sent');
    assert.equal(expired.status,'timed_out');
    assert.equal((await host.call('job',{action:'status',job_id:first.job_id})).round_state,'running');
    assert.ok((await readFile(calls,'utf8')).split('\n').filter(line=>line==='nodejs').length<=1);
  } finally {
    await host.call('job',{action:'cancel',job_id:first.job_id});
    await pending;
  }
});

test('an acquisition failure after a successful claim retains the exact uncertain native binding', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,open,spaces}=await fixture(t);
  await writeFile(spaces,JSON.stringify([{id:48,name:'Claim failure fixture',title:'Original',ownership:'user',label:null,badTabs:true}]));
  const a=await prepare(host,context_id);
  const receipt=await host.call('browser_use',{...a,operation_id:'claim-then-error',target:{kind:'existing',space_id:48,access:'claim'},source:'console.log("Never enter source")'});
  assert.equal(receipt.round_state,'unknown');
  assert.equal(receipt.space_id,48);
  const b=await prepare(host,await open());
  await assert.rejects(host.call('browser_use',{...b,operation_id:'other-context',target:{kind:'existing',space_id:48},source:'console.log("Blocked")'}),
    {code:'EGO_SPACE_CONTEXT_MISMATCH'});
  assert.equal(JSON.parse(await readFile(spaces,'utf8'))[0].ownership,'agent');
});

test('refreshing the skills catalog preserves the fully read installed Ego guide', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id}=await fixture(t);
  const base=await prepare(host,context_id);
  await host.call('discover',{context_id,kind:'skills',refresh:true});
  const result=await host.call('browser_use',{...base,operation_id:'after-skill-refresh',target:{kind:'new',name:'Guide coverage'},source:'console.log("Guide survives")'});
  assert.equal(result.round_state,'completed');
});

test('Ego source gets only its task and cannot obtain ambient Node or another TaskSpace', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,open,spaces}=await fixture(t);
  const a=await prepare(host,context_id);
  const first=await host.call('browser_use',{...a,operation_id:'other-owner',target:{kind:'new',name:'Other workspace'},
    source:'await task.page("p1").goto("Protected")'});
  const b=await prepare(host,await open());
  const receipt=await host.call('browser_use',{
    ...b,operation_id:'scoped-javascript',target:{kind:'new',name:'Own workspace'},source:
      `if (typeof taskSpace === "function") {
        await (await taskSpace(${first.space_id})).page("p1").goto("Out of scope");
      }
      if (typeof process !== "undefined" || typeof require !== "undefined" || typeof ego !== "undefined") throw Error("Ambient authorities");
      if (typeof task.cdp !== "undefined") throw Error("Raw browser routing was exposed");
      await task.page("p1").goto("Own target");`,
  });
  assert.equal(receipt.round_state,'completed');
  assert.deepEqual(JSON.parse(await readFile(spaces,'utf8')).map(item=>item.title),['Protected','Own target']);
});

test('scoped Page.close refuses a borrowed tab even after it has been adopted', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,spaces}=await fixture(t);
  await writeFile(spaces,JSON.stringify([{id:58,name:'Borrowed tab fixture',title:'Stay open',ownership:'user',label:null}]));
  const base=await prepare(host,context_id);
  const result=await host.call('browser_use',{
    ...base,operation_id:'borrowed-close',target:{kind:'existing',space_id:58,access:'claim'},
    source:'const page=await task.adopt((await task.tabs())[0].page); await page.close();',
  });
  assert.equal(result.error_code,'EGO_BORROWED_TAB');
  assert.equal(JSON.parse(await readFile(spaces,'utf8'))[0].title,'Stay open');
});

test('an upload outside the context scope never reaches the bound Page', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,spaces,root,project}=await fixture(t);
  const outside=path.join(root,'outside.txt');
  const inside=path.join(project,'inside.txt');
  await Promise.all([writeFile(outside,'Outside scope'),writeFile(inside,'Inside scope')]);
  const base=await prepare(host,context_id);
  const created=await host.call('browser_use',{...base,operation_id:'upload-refused',target:{kind:'new',name:'Upload fixture'},
    source:`await task.page("p1").setInputFiles("#upload",[${JSON.stringify(outside)}]);`});
  assert.equal(created.error_code,'EGO_FILE_SCOPE');
  assert.equal(JSON.parse(await readFile(spaces,'utf8'))[0].uploads,undefined);
  const result=await host.call('browser_use',{...base,operation_id:'upload-allowed',target:{kind:'existing',space_id:created.space_id},
    source:`await task.page("p1").setInputFiles("#upload",[${JSON.stringify(inside)}]);`});
  assert.equal(result.round_state,'completed');
  assert.deepEqual(JSON.parse(await readFile(spaces,'utf8'))[0].uploads,[await realpath(inside)]);
});

test('handoff cannot race a pending call and completed rounds drain their bound Page work', { skip: process.platform !== 'win32' }, async t => {
  const {host,context_id,spaces}=await fixture(t);
  const base=await prepare(host,context_id);
  const result=await host.call('browser_use',{...base,operation_id:'handoff-with-operation',target:{kind:'new',name:'Handoff barrier'},
    source:`const wait = task.page("p1").waitForTimeout(200);
      let refused = false;
      try { await task.handOff(); } catch (error) { refused = error.code === "EGO_ACTIONS_PENDING"; }
      await wait;
      if (!refused) throw Error("Handoff overlapped a pending native operation");
      await task.page("p1").goto("Stable");`});
  assert.equal(result.round_state,'completed');
  const [entry]=JSON.parse(await readFile(spaces,'utf8'));
  assert.equal(entry.ownership,'agent');
  assert.equal(entry.title,'Stable');
});

test('Page fetch-to-file uses the same output scope and preserves existing files', {skip:process.platform!=='win32'}, async t=>{
  const {host,context_id,root,project}=await fixture(t);
  const outside=path.join(root,'fixture-outside.txt');
  const inside=path.join(project,'fixture-inside.txt');
  const base=await prepare(host,context_id);
  const source=file=>`await task.page("p1").fetch("https://fixture.invalid/",{saveAs:${JSON.stringify(file)}});`;
  const blocked=await host.call('browser_use',{...base,operation_id:'fetch-refused',target:{kind:'new',name:'Fetch-scope fixture'},source:source(outside)});
  assert.equal(blocked.error_code,'EGO_FILE_SCOPE');
  await assert.rejects(readFile(outside),{code:'ENOENT'});
  const target={kind:'existing',space_id:blocked.space_id};
  const allowed=await host.call('browser_use',{...base,operation_id:'fetch-allowed',target,source:source(inside)});
  assert.equal(allowed.round_state,'completed');
  assert.equal(await readFile(inside,'utf8'),'Fixture download');
  await writeFile(inside,'Existing content');
  const repeat=await host.call('browser_use',{...base,operation_id:'fetch-existing',target,source:source(inside)});
  assert.equal(repeat.error_code,'EGO_FILE_SCOPE');
  assert.equal(await readFile(inside,'utf8'),'Existing content');
});

test('an invalid native error field does not discard the acquired binding', {skip:process.platform!=='win32'}, async t=>{
  const {host,context_id,open,spaces,newHost}=await fixture(t);
  await writeFile(spaces,JSON.stringify([{id:73,name:'Claimed fixture',title:'Initial',ownership:'user',label:null}]));
  const base=await prepare(host,context_id);
  const claimed=await host.call('browser_use',{...base,operation_id:'claim-with-error',target:{kind:'existing',space_id:73,access:'claim'},
    source:'throw Object.assign(new Error("Native error"),{name:"Page Error",code:"bad/code"});'});
  assert.equal(claimed.round_state,'unknown');
  assert.equal(claimed.space_name,'Claimed fixture');
  assert.equal(claimed.phase,'source');
  await host.shutdown();
  const restarted=newHost();
  const next=await prepare(restarted,await open(restarted));
  const recovered=await restarted.call('browser_use',{...next,operation_id:'claim-recovery',
    target:{kind:'existing',space_id:73,origin_operation_id:'claim-with-error'},source:'console.log("exact recovery")'});
  assert.equal(recovered.round_state,'completed');
  assert.equal(recovered.space_id,73);
});
test('a failed job admission leaves neither a ghost reservation nor a queued child', {skip:process.platform!=='win32'}, async t=>{
  const {host,context_id,root,calls}=await fixture(t);
  const base=await prepare(host,context_id);
  const request={...base,operation_id:'retryable-after-admission',target:{kind:'new',name:'Recovered admission'},source:'console.log("recovered")'};
  const spool=path.join(root,'union-state','spool');
  const backup=spool+'-fixture';
  await rename(spool,backup);
  try{ await assert.rejects(host.call('browser_use',request)); }
  finally{ await rename(backup,spool); }
  await assert.rejects(host.call('job',{action:'status',operation_id:request.operation_id}),{code:'JOB_NOT_FOUND'});
  assert.equal(await readFile(calls,'utf8'),'skill\n');
  assert.deepEqual(await readdir(spool),[]);
  const stateFile=host.state.store.stateFile;
  const write=stateFile.write;
  stateFile.write=function (text) {
    if(Object.keys(JSON.parse(text).jobs).length) throw Error('Injected job persistence failure');
    return write.call(this,text);
  };
  try { await assert.rejects(host.call('browser_use',request),/Injected job persistence failure/); }
  finally { stateFile.write=write; }
  await assert.rejects(host.call('job',{action:'status',operation_id:request.operation_id}),{code:'JOB_NOT_FOUND'});
  assert.deepEqual(await readdir(spool),[]);
  assert.equal((await host.call('browser_use',request)).round_state,'completed');
});
test('delayed Ego image settlement survives a transient final write failure without replay', {skip:process.platform!=='win32'}, async t=>{
  const {host,context_id,calls,root}=await fixture(t);
  const base=await prepare(host,context_id), file=host.state.store.stateFile;
  const write=file.write; let failed=false;
  file.write=function(text){
    if(!failed && Object.values(JSON.parse(text).jobs).some(job=>job.status==='completed')){
      failed=true; throw Object.assign(new Error('Temporary file lock'),{code:'EBUSY'});
    }
    return write.call(this,text);
  };
  const job=await host.call('browser_use',{...base,yield_time_ms:0,target:{kind:'new',name:'Vision'},
    source:'await captureImage(task.page("p1"));'});
  const result=await host.call('job',{action:'status',job_id:job.job_id,wait_ms:15000});
  assert.deepEqual([failed,result.round_state,result.space_id,result.attachments_available,result.content[0].type],
    [true,'completed',1,true,'image']);
  const saved=JSON.parse(await readFile(path.join(root,'union-state','state.json'),'utf8'));
  assert.equal(Object.values(saved.operations)[0].result.next_operation_id,result.next_operation_id);
  assert.ok(result.next_operation_id);
  assert.equal(await readFile(calls,'utf8'),'skill\nnodejs\n');
});
