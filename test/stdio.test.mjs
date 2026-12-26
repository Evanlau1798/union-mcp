import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverPath = fileURLToPath(new URL('../dist/server.js', import.meta.url));
const hash = (value) => createHash('sha256').update(value).digest('hex');

function data(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.ok(result.structuredContent && typeof result.structuredContent === 'object');
  return result.structuredContent;
}

function errorCode(result) {
  assert.equal(result.isError, true, 'a gate refusal must be a tool error');
  const bodies = [result.structuredContent];
  for (const block of result.content ?? []) {
    if (block.type === 'text') {
      try { bodies.push(JSON.parse(block.text)); } catch { /* Non-JSON diagnostics are not error evidence. */ }
    }
  }
  for (const body of bodies) {
    if (typeof body?.error?.code === 'string') return body.error.code;
    if (typeof body?.code === 'string') return body.code;
  }
  assert.fail('the MCP error result did not preserve a structured error code');
}

async function pages(client, args, initial) {
  let page = initial ?? data(await client.callTool({ name: 'read', arguments: args }));
  const pieces = [];
  const digest = page.sha256;
  const snapshot = page.snapshot_id;
  let expectedByte = page.byte_start;
  for (let count = 0; count < 8192; count += 1) {
    assert.equal(page.sha256, digest);
    assert.equal(page.snapshot_id, snapshot);
    assert.equal(page.byte_start, expectedByte);
    assert.equal(Buffer.byteLength(page.text), page.byte_end - page.byte_start);
    assert.ok(!page.text.includes('\uFFFD'));
    pieces.push(page.text);
    expectedByte = page.byte_end;
    if (page.eof) {
      assert.equal(page.next_cursor, null);
      const text = pieces.join('');
      assert.equal(hash(Buffer.from(text)), digest);
      return text;
    }
    assert.ok(page.byte_end > page.byte_start);
    assert.equal(typeof page.next_cursor, 'string');
    page = data(await client.callTool({
      name: 'read', arguments: { ...args, cursor: page.next_cursor },
    }));
  }
  assert.fail('MCP document/file pagination did not reach EOF');
}

test('G0/G1 native Windows stdio initializes, gates a multi-page core and returns actual Unicode bytes', {
  skip: process.platform !== 'win32' ? 'Requires the Windows Node host; POSIX cannot pass this gate.' : false,
  timeout: 30_000,
}, async (t) => {
  const artifacts = path.join(repoRoot, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const fixture = await mkdtemp(path.join(artifacts, 'g1-stdio-'));
  const cwd = path.join(fixture, '中文 空白 (MCP)&');
  await mkdir(cwd);
  const file = path.join(cwd, '資料 (snapshot)&.txt');
  const original = '\uFEFF{"data":"' + '原生中文😀()&\\\\'.repeat(512) + '"}\r\n';
  await Promise.all([
    writeFile(path.join(cwd, 'AGENTS.md'), '# Stdio fixture\nRead all applicable documents before this file.\n'),
    writeFile(file, original),
  ]);

  const secret = 'g1-fixture-secret-not-a-real-credential';
  const client = new Client({ name: 'union-mcp-g1-test', version: '1.0.0' });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    cwd: repoRoot,
    env: { ...process.env, UNION_MCP_G1_SECRET: secret, UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: path.join(fixture, 'state') },
    stderr: 'pipe',
  });
  let stderr = '';
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
    if (stderr) t.diagnostic('server stderr: ' + stderr);
  });
  await client.connect(transport);
  transport.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });

  const before = await client.listTools();
  const readArms=before.tools.find(tool=>tool.name==='read').inputSchema.anyOf;
  const fileArms=readArms.filter(a=>a.properties?.source?.properties?.kind?.const==='file');
  assert.equal(fileArms.length,1,'single unambiguous file schema on the real MCP wire');
  assert.ok(fileArms[0].properties.cursor && fileArms[0].properties.offset);
  assert.deepEqual(before.tools.map((tool) => tool.name).sort(), [
    'antigravity_list', 'antigravity_read', 'antigravity_status',
    'browser_use', 'codex_list', 'codex_read', 'codex_resume', 'codex_send', 'codex_status', 'codex_stop', 'codex_watch',
    'computer_use', 'context', 'discover', 'edit', 'job', 'mcp', 'read', 'run', 'search', 'task_close', 'write',
  ]);
  assert.doesNotMatch(client.getInstructions()+JSON.stringify(before.tools), /guide:work|work_token|inbox_message_id/);
  const opened = data(await client.callTool({
    name: 'context',
    arguments: { action: 'open', task: 'G1 real Windows stdio fixture', cwd },
  }));
  assert.equal(opened.cwd, await realpath(cwd));
  assert.equal(opened.host_environment.os, 'win32');
  assert.equal(opened.host_environment.path_style, 'windows');
  assert.equal(opened.host_environment.cwd, opened.cwd);
  assert.equal(
    opened.host_environment.executables.find((value) => value.id === 'node').path,
    await realpath(process.execPath),
  );
  assert.ok(!JSON.stringify(opened.host_environment).includes(secret));
  assert.equal(Object.hasOwn(opened.host_environment, 'env'), false);
  assert.equal(Object.hasOwn(opened.host_environment, 'PATH'), false);

  const fileArgs = { context_id: opened.context_id, source: { kind: 'file', path: file } };
  assert.equal(errorCode(await client.callTool({
    name: 'read', arguments: fileArgs,
  })), 'READ_REQUIRED');

  const coreArgs = { context_id: opened.context_id, source: { kind: 'document', doc_id: 'core' }, max_bytes: 4096 };
  const firstCore = data(await client.callTool({ name: 'read', arguments: coreArgs }));
  assert.equal(firstCore.eof, false, 'a constrained client can request smaller document pages');
  assert.equal(errorCode(await client.callTool({
    name: 'read', arguments: fileArgs,
  })), 'READ_REQUIRED');
  await pages(client, coreArgs, firstCore);

  for (let round = 0; round < 64; round += 1) {
    const state = data(await client.callTool({
      name: 'context', arguments: { action: 'status', context_id: opened.context_id },
    }));
    const pending = state.required_documents.filter((value) => !value.complete);
    if (pending.length === 0) break;
    for (const required of pending) {
      await pages(client, {
        context_id: opened.context_id, source: { kind: 'document', doc_id: required.doc_id },
      });
    }
    assert.ok(round < 63, 'all required project documents must become complete');
  }
  const ready = data(await client.callTool({
    name: 'context', arguments: { action: 'status', context_id: opened.context_id },
  }));
  assert.ok(ready.required_documents.every((value) => value.complete));
  assert.ok(ready.ready_capabilities.includes('read.file'));
  const bounded={...fileArgs,max_bytes:128};
  const firstFile=data(await client.callTool({name:'read',arguments:bounded}));
  const secondFile=data(await client.callTool({name:'read',arguments:{...bounded,cursor:firstFile.next_cursor}}));
  assert.equal(firstFile.byte_start,0);
  assert.equal(secondFile.snapshot_id,firstFile.snapshot_id);assert.equal(secondFile.byte_start,firstFile.byte_end);
  assert.notEqual(secondFile.next_cursor,firstFile.next_cursor);
  assert.equal(await pages(client,bounded,firstFile),original);
  const zero=data(await client.callTool({name:'read',arguments:{...fileArgs,offset:0,limit:1}}));
  assert.equal(zero.byte_start,0);
  const invalid=await client.callTool({name:'read',arguments:{...bounded,cursor:firstFile.next_cursor,offset:0}}).catch(()=>({isError:true}));
  assert.equal(invalid.isError,true,'cannot combine cursor with offset or limit on wire');

  const after = await client.listTools();
  assert.deepEqual(after.tools, before.tools, 'readiness must not change tools/list');
  data(await client.callTool({
    name: 'discover', arguments: { context_id: opened.context_id, kind: 'tools' },
  }));

  // Gate 2 stdio round-trip: write, edit, search, guide:native-exec gate, run, and job status.
  const g2File = path.join(cwd, 'g2-stdio (驗證)&.txt');
  const written = data(await client.callTool({
    name: 'write',
    arguments: { context_id: opened.context_id, operation_id: 'stdio-write-1', path: g2File, content: 'hello-g2\n' },
  }));
  assert.equal(written.created, true);
  const edited = data(await client.callTool({
    name: 'edit',
    arguments: { context_id: opened.context_id, operation_id: 'stdio-edit-1', path: g2File, old_string: 'hello-g2', new_string: 'updated-g2', expected_sha256: written.sha256 },
  }));
  assert.equal(edited.replacements, 1);
  const searched = data(await client.callTool({
    name: 'search',
    arguments: { context_id: opened.context_id, mode: 'content', pattern: 'updated-g2' },
  }));
  assert.equal(searched.matches.length, 1);

  assert.equal(errorCode(await client.callTool({
    name: 'run',
    arguments: {
      context_id: opened.context_id,
      operation_id: 'stdio-run-gated',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("G2-STDIO-OK")'] },
    },
  })), 'READ_REQUIRED');
  await pages(client, { context_id: opened.context_id, source: { kind: 'document', doc_id: 'guide:native-exec' } });
  const ran = data(await client.callTool({
    name: 'run',
    arguments: {
      context_id: opened.context_id,
      operation_id: 'stdio-run-1',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("G2-STDIO-OK")'] },
    },
  }));
  assert.equal(ran.status, 'completed');
  assert.ok(ran.output.preview.includes('G2-STDIO-OK'));
  const jobStatus = data(await client.callTool({
    name: 'job',
    arguments: { action: 'status', operation_id: 'stdio-run-1' },
  }));
  assert.equal(jobStatus.job_id, ran.job_id);
  assert.equal(jobStatus.status, 'completed');

  data(await client.callTool({
    name: 'task_close', arguments: { context_id: opened.context_id, owned_jobs: 'retain' },
  }));
  data(await client.callTool({
    name: 'task_close', arguments: { context_id: opened.context_id, owned_jobs: 'retain' },
  }));
  assert.deepEqual(protocolErrors, [], 'stdio must contain only valid MCP framing');
});
