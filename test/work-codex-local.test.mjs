import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { WorkCodex } from '../dist/work-codex.js';

// Opt-in native protocol check. The model endpoint is a loopback SSE fixture.
test('real App Server handles read-only turns, steering, interruption and isolated Windows write and failure',
  { skip: !process.env.UNION_TEST_WORK_CODEX, timeout: 60000 }, async t => {
    const env = process.env;
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'work-local-')));
    const home = path.join(root, 'codex'), cwd = path.join(root, 'empty'), temp = path.join(root, 'tmp');
    let hold;
    const commands = [];
    const server = createServer(async (req, res) => {
      if (req.url !== '/v1/responses' || req.method !== 'POST') return res.writeHead(404).end();
      for await (const _ of req) { /* Discard the synthetic prompt. */ }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = event => res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
      emit({ type: 'response.created', response: { id: 'r1' } });
      if (hold) return hold();
      if (commands.length) {
        const cmd = commands.shift();
        const item = { type: 'function_call', name: typeof cmd==='string'?'exec_command':'project_write', id: 'fc1', call_id: 'c1',
          arguments: JSON.stringify(typeof cmd==='string'?{cmd,login:false}:cmd) };
        emit({ type: 'response.output_item.added', item });
        emit({ type: 'response.output_item.done', item });
        emit({ type: 'response.completed', response: { id: 'r1', status: 'completed' } });
        return res.end();
      }
      for (const phase of ['commentary', 'final_answer']) {
        const item = { type: 'message', id: 'm_' + phase, role: 'assistant', phase };
        emit({ type: 'response.output_item.added', item: { ...item, content: [] } });
        emit({ type: 'response.output_item.done', item: { ...item, content: [{ type: 'output_text', text: phase }] } });
      }
      emit({ type: 'response.completed', response: { id: 'r1', status: 'completed' } });
      res.end();
    });
    const client = new WorkCodex();
    t.after(async () => {
      await client.close();
      process.env = env;
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10 });
    });
    await Promise.all([home, cwd, temp].map(folder => mkdir(folder)));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await writeFile(path.join(home, 'config.toml'), `
model = "local-test"
model_provider = "local_test"
check_for_update_on_startup = false
web_search = "disabled"
[analytics]
enabled = false
[feedback]
enabled = false
[model_providers.local_test]
name = "Local test"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
    const proxy = 'http://127.0.0.1:1';
    process.env = {
      CODEX_WINDOWS_REGISTERED_CORE: "1", PATH: env.PATH, SystemRoot: env.SystemRoot, TEMP: temp, TMP: temp, HOME: root, USERPROFILE: root,
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1',
      UNION_CODEX_DAEMON_EXECUTABLE: env.UNION_TEST_WORK_CODEX, CODEX_HOME: home,
    };
    const task = { id: 'new', title: 'Reply OK without using tools.', cwd, thread_id: null };
    for (const id of ['new', 'resume', 'interactive']) {
      const events = [];
      let done;
      const completed = new Promise(resolve => { done = resolve; });
      await client.start({ ...task, id, ...(id==='interactive'?{stream:true,approve:async()=>false}:{}) }, event => {
        events.push(event);
        if (['failed', 'unknown', 'completed', 'stopped'].includes(event.status)) done();
      });
      assert.equal(events[0]?.status, 'running');
      assert.match(events[0].text, /read-only/);
      await completed;
      assert.equal(events.at(-1).status, 'completed', JSON.stringify(events));
      assert.ok(events.some(event => event.kind === 'commentary' && event.text === 'commentary'));
      assert.ok(events.some(event => event.kind === 'result' && event.text === 'final_answer'));
      if (task.thread_id) assert.equal(events[0].thread_id, task.thread_id);
      task.thread_id = events[0].thread_id;
      assert.ok(task.thread_id);
    }
    const streaming = new Promise(resolve => { hold = resolve; });
    let finish;
    const interrupted = new Promise(resolve => { finish = resolve; });
    await client.start({ ...task, id: 'control' }, event => {
      if (event.status && event.status !== 'running') finish(event.status);
    });
    await streaming;
    await client.steer('control', 'Continue without using tools.');
    await client.stop('control');
    assert.equal(await interrupted, 'stopped');
    assert.deepEqual(await readdir(cwd), []);
    if (process.platform !== 'win32') return;

    hold = undefined;
    const local={...task,root:cwd,access:'project',authorized:()=>true,thread_id:null};
    for(const file of ['first.ts','second.ts']){
      commands.push({path:file,text:'hello',revision:'new'});
      const events=[];
      let end;
      const done=new Promise(resolve=>{end=resolve});
      await client.start(local,event=>{
        events.push(event);
        if(event.status && event.status!=='running')end();
      });
      await done;
      assert.equal(events.at(-1).status,'completed',JSON.stringify(events));
      assert.equal(await readFile(path.join(cwd,file),'utf8'),'hello');
      local.thread_id=events[0].thread_id;
    }
    const originalConfig = await readFile(path.join(home, 'config.toml'), 'utf8');
    process.env.UNION_MCP_WORK_ROOT = cwd;
    for (const id of ['write', 'failure']) {
      commands.push(id === 'write' ? 'Set-Content -LiteralPath ./demo.js -Value test -ErrorAction Stop'
        : 'Get-Content -LiteralPath ./missing.txt -ErrorAction Stop');
      const events = [];
      const completed = new Promise(resolve => { finish = resolve; });
      await client.start({ ...task, id, thread_id: null, title: 'Run the local test command.' }, event => {
        events.push(event);
        if (event.status && event.status !== 'running') finish(event.status);
      });
      const status = await completed;
      assert.match(events[0].text, /workspace-write/);
      assert.match(events.find(e => e.kind === 'tool')?.text ?? '', id === 'write' ? /success/i : /failed/i);
      assert.equal(status, id === 'write' ? 'completed' : 'unknown');
      assert.equal((await readFile(path.join(cwd, 'demo.js'), 'utf8')).trim(), 'test');
      assert.deepEqual(await readdir(cwd), ['demo.js','first.ts','second.ts']);
    }
    assert.equal(await readFile(path.join(home, 'config.toml'), 'utf8'), originalConfig);
  });
