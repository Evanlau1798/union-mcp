import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { serveHttp } from '../dist/http-server.js';
import { historyTextPage } from '../dist/antigravity-proto.js';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const harnessDirectory = fileURLToPath(new URL('../harness/', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function varint(value) {
  let n = BigInt(value); const bytes = [];
  do { bytes.push(Number(n & 127n) | (n > 127n ? 128 : 0)); n >>= 7n; } while (n);
  return Buffer.from(bytes);
}
function field(number, value) {
  if (typeof value === 'number') return Buffer.concat([varint(number * 8), varint(value)]);
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
}
const metadata = field(1, field(1, 1700000000));
function payload(kind, text) {
  const publicField = field(kind === 82 ? 2 : kind === 15 ? 8 : 1, text);
  const branch = Buffer.concat([publicField, field(3, 'PRIVATE_THINKING'), field(16, 'PRIVATE_CONFIG')]);
  return Buffer.concat([field(1, kind), field({14:19,15:20,82:94}[kind], branch)]);
}
async function database(root, source = 'antigravity', title = '繁體測試') {
  const folder = path.join(root, source);
  await mkdir(path.join(folder, 'conversations'), { recursive: true });
  const file = path.join(folder, 'conversations', id + '.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT,cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB,step_payload BLOB,step_format INTEGER)');
  db.prepare('INSERT INTO trajectory_meta VALUES (?,?)').run(id, id);
  const insert = (idx, kind, text) => db.prepare('INSERT INTO steps VALUES (?,?,?,?,?,0)').run(idx, kind, 3, metadata, payload(kind, text));
  insert(0, 14, '你好'); insert(1, 15, '公開回答😀'); insert(2, 82, '完成通知');
  const indexPath = path.join(folder, 'conversation_summaries.db');
  const index = new DatabaseSync(indexPath);
  index.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,status TEXT,step_count INTEGER,last_modified_time TEXT,last_user_input_time TEXT,not_fully_idle INTEGER,killed INTEGER)');
  index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)').run(id, title, 'RUNNING', 3, '2023-11-14T22:13:20Z', '2023-11-14T22:13:20Z', 1, 0);
  index.close();
  return { db, file, folder, indexPath, insert };
}
async function document(host, context_id, doc_id) {
  let cursor;
  do {
    const page = await host.call('read', { context_id, source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
    cursor = page.next_cursor;
  } while (cursor);
}
async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'union-antigravity-'));
  const root = path.join(dir, 'history'); const cwd = path.join(dir, 'project');
  await mkdir(cwd);
  const data = await database(root);
  const host = new UnionHost({ harnessDirectory, stateDirectory: path.join(dir, 'state'), antigravityRoot: root, ...options });
  t.after(async () => { await host.shutdown(); data.db.close(); await rm(dir, { recursive: true, force: true }); });
  async function context(ready = true) {
    const opened = await host.call('context', { action: 'open', cwd, task: 'Synthetic Antigravity read-only acceptance' });
    if (ready) {
      for (const doc of opened.required_documents) await document(host, opened.context_id, doc.doc_id);
      if (opened.manifest.documents.some(doc => doc.doc_id === 'guide:antigravity')) await document(host, opened.context_id, 'guide:antigravity');
    }
    return opened.context_id;
  }
  return { ...data, dir, root, cwd, host, context, context_id: await context() };
}

test('Antigravity exposes three closed read-only tools and gates history before dispatch', async t => {
  const f = await fixture(t);
  const tools = await f.host.call('discover', { context_id: f.context_id, kind: 'tools', query: 'antigravity_' });
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['antigravity_list','antigravity_read','antigravity_status']);
  assert.equal(tools.catalog_revision, 'union-mcp-0.7.0');
  for (const tool of tools.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
  }
  const unread = await f.context(false);
  await assert.rejects(f.host.call('antigravity_read', { context_id: unread, conversation_id: id }), { code: 'READ_REQUIRED' });
  await document(f.host, unread, 'core');
  await assert.rejects(f.host.call('antigravity_list', { context_id: unread }), { code: 'READ_REQUIRED' });
  await assert.rejects(f.host.call('antigravity_list', { context_id: f.context_id, root: f.dir }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: '../private' }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, text_offset: 1 }), { code: 'INVALID_ARGUMENT' });
});

test('Antigravity returns only persisted public fields without modifying either database', async t => {
  const f = await fixture(t);
  const before = [hash(await readFile(f.file)), hash(await readFile(f.indexPath))];
  const listed = await f.host.call('antigravity_list', { context_id: f.context_id, query: '繁體' });
  assert.equal(listed.conversations[0].conversation_id, id);
  assert.equal(listed.conversations[0].persisted_run_status, 'RUNNING');
  assert.equal(listed.conversations[0].state, 'unknown');
  const status = await f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id });
  assert.equal(status.is_live, false); assert.equal(status.state, 'unknown');
  assert.equal(status.conversation.latest_step.index, 2);
  const read = await f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, limit: 2 });
  assert.deepEqual(read.steps.map(step => step.text), ['完成通知','公開回答😀']);
  assert.equal(read.next_before_step, 1); assert.equal(read.data_source, 'app');
  assert.equal(read.is_live, false); assert.equal(read.context_id, f.context_id);
  assert.ok(!JSON.stringify(read).includes('PRIVATE'));
  assert.deepEqual([hash(await readFile(f.file)), hash(await readFile(f.indexPath))], before);
});

test('Antigravity separates app/ide/cli and keeps missing and legacy history explicit', async t => {
  const f = await fixture(t);
  const ide = await database(f.root, 'antigravity-ide', 'IDE only'); ide.db.close();
  const cli = await database(f.root, 'antigravity-cli', 'CLI only'); cli.db.close();
  for (const [source, title] of [['ide','IDE only'],['cli','CLI only']]) {
    const listed = await f.host.call('antigravity_list', { context_id: f.context_id, source });
    assert.equal(listed.conversations[0].title, title); assert.equal(listed.data_source, source);
  }
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: other }), { code: 'CONVERSATION_NOT_FOUND' });
  await writeFile(path.join(f.folder, 'conversations', other + '.pb'), 'not decrypted');
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: other }), { code: 'UNSUPPORTED_HISTORY_FORMAT' });
  f.db.prepare('UPDATE trajectory_meta SET trajectory_id=?,cascade_id=?').run(other, other);
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  f.db.prepare('UPDATE trajectory_meta SET trajectory_id=?,cascade_id=?').run(id + '\0different', other);
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
});

test('Antigravity text pagination preserves Unicode and completes the same step before older history', async t => {
  const f = await fixture(t); const text = '繁體😀 English\n'.repeat(120);
  f.db.prepare('UPDATE steps SET step_payload=? WHERE idx=2').run(payload(82, text));
  let args = { context_id: f.context_id, conversation_id: id, limit: 2, max_chars: 97 };
  let actual = '', final;
  for (let page = 0; page < 100; page++) {
    const result = await f.host.call('antigravity_read', args);
    const step = result.steps[0];
    assert.equal(step.index, 2); assert.ok(!step.text.includes('\uFFFD'));
    assert.ok(Array.from(step.text).length <= 97);
    actual += step.text;
    if (!step.text_truncated) { final = result; break; }
    assert.equal(step.next_action.tool, 'antigravity_read');
    assert.equal(step.next_action.arguments.context_id, f.context_id);
    args = step.next_action.arguments;
  }
  assert.equal(actual, text); assert.equal(final.next_before_step, 2);
  const older = await f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, before_step: final.next_before_step });
  assert.equal(older.steps[0].index, 1);
});

test('Antigravity sees committed WAL updates, excludes uncommitted rows and ignores raw tool payloads', async t => {
  const f = await fixture(t);
  f.db.exec('PRAGMA journal_mode=WAL');
  f.db.exec('BEGIN'); f.insert(3, 15, 'not committed');
  let status = await f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id });
  assert.equal(status.conversation.latest_step.index, 2);
  f.db.exec('COMMIT');
  status = await f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id });
  assert.equal(status.conversation.latest_step.index, 3);
  f.db.prepare('INSERT INTO steps VALUES (?,?,?,?,?,0)').run(4, 1, 3, metadata, Buffer.alloc(9 * 1024 * 1024, 80));
  const result = await f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, limit: 1 });
  assert.equal(result.steps[0].type, 1);
  assert.equal(result.steps[0].text, undefined); assert.equal(result.next_before_step, 4);
});

test('Antigravity rejects linked roots and malformed public payloads', async t => {
  const f = await fixture(t);
  await symlink(f.folder, path.join(f.root, 'antigravity-ide'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.host.call('antigravity_list', { context_id: f.context_id, source: 'ide' }), { code: 'HISTORY_FORMAT_ERROR' });
  for (const bytes of [Buffer.from([0x80]), payload(15, 'wrong kind'), payload(82, Buffer.from([0xff])), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    f.db.prepare('UPDATE steps SET step_payload=? WHERE idx=2').run(bytes);
    await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  }
});

test('Antigravity refuses linked SQLite sidecars before opening history', async t => {
  for (const suffix of ['-shm', '-wal', '-journal']) {
    const f = await fixture(t);
    await symlink(f.cwd, f.file + suffix, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' }, suffix);
  }
});

test('Antigravity preserves a 500-code-point title including astral Unicode', async t => {
  const f = await fixture(t); const title = '😀'.repeat(500);
  const index = new DatabaseSync(f.indexPath);
  try { index.prepare('UPDATE conversation_summaries SET title=?').run(title); } finally { index.close(); }
  const result = await f.host.call('antigravity_list', { context_id: f.context_id });
  assert.equal(result.conversations[0].title, title);
});

test('Antigravity rejects oversized metadata and index timestamp fields before returning history', async t => {
  const f = await fixture(t);
  let loadedString = 0, loadedBlob = 0, lengthOnText = 0; const watched = new WeakSet();
  const original = DatabaseSync.prototype.prepare;
  const capture = row => {
    if (row) for (const value of Object.values(row)) {
      if (typeof value === 'string') loadedString = Math.max(loadedString, value.length);
      if (value instanceof Uint8Array) loadedBlob = Math.max(loadedBlob, value.length);
    }
    return row;
  };
  DatabaseSync.prototype.prepare = function (...args) {
    if (!watched.has(this)) {
      this.function('length', value => {
        if (typeof value === 'string') { lengthOnText++; return Array.from(value.split('\0')[0]).length; }
        return value instanceof Uint8Array ? value.length : null;
      });
      watched.add(this);
    }
    const statement = original.apply(this, args);
    const get = statement.get.bind(statement), all = statement.all.bind(statement), iterate = statement.iterate.bind(statement);
    statement.get = (...values) => capture(get(...values));
    statement.all = (...values) => all(...values).map(capture);
    statement.iterate = function* (...values) { for (const row of iterate(...values)) yield capture(row); };
    return statement;
  };
  t.after(() => { DatabaseSync.prototype.prepare = original; });
  const index = new DatabaseSync(f.indexPath);
  try {
    for (const column of ['status', 'last_modified_time', 'last_user_input_time']) {
      index.prepare(`UPDATE conversation_summaries SET ${column}=?`).run('X'.repeat(1024 * 1024));
      await assert.rejects(f.host.call('antigravity_list', { context_id: f.context_id }), { code: 'HISTORY_FORMAT_ERROR' });
      index.prepare(`UPDATE conversation_summaries SET ${column}=?`).run('2026-12-01');
    }
  } finally { index.close(); }
  for (const [column, restored] of [['step_type',82],['status',3]]) {
    f.db.prepare(`UPDATE steps SET ${column}=? WHERE idx=2`).run('x'.repeat(9 * 1024 * 1024));
    await assert.rejects(f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
    f.db.prepare(`UPDATE steps SET ${column}=? WHERE idx=2`).run(restored);
  }
  f.db.prepare('UPDATE steps SET step_format=? WHERE idx=2').run('x'.repeat(9 * 1024 * 1024));
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  f.db.exec('UPDATE steps SET step_format=0 WHERE idx=2');
  f.db.prepare('UPDATE steps SET metadata=? WHERE idx=2').run(Buffer.alloc(9 * 1024 * 1024));
  await assert.rejects(f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  f.db.prepare('UPDATE steps SET metadata=? WHERE idx=2').run('\0' + 'x'.repeat(9 * 1024 * 1024));
  await assert.rejects(f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  f.db.prepare('UPDATE steps SET metadata=?,step_payload=? WHERE idx=2').run(metadata, '\0' + 'x'.repeat(9 * 1024 * 1024));
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id }), { code: 'HISTORY_FORMAT_ERROR' });
  assert.ok(loadedString <= 1000, 'oversized text must be excluded before SQLite materializes the response');
  assert.ok(loadedBlob <= 8 * 1024 * 1024, 'oversized metadata must be excluded before SQLite materializes the response');
  assert.equal(lengthOnText, 0, 'unexpected TEXT storage must be refused before character-length evaluation');
});

test('Antigravity bounds index titles before lower/search and still searches beyond the display prefix', async t => {
  const f = await fixture(t); const index = new DatabaseSync(f.indexPath);
  let lowered = 0; const seen = new WeakSet(), original = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (...args) {
    if (!seen.has(this)) {
      this.function('lower', value => { lowered = Math.max(lowered, typeof value === 'string' ? value.length : 0); return typeof value === 'string' ? value.toLowerCase() : null; });
      seen.add(this);
    }
    return original.apply(this, args);
  };
  t.after(() => { DatabaseSync.prototype.prepare = original; });
  try {
    index.prepare('UPDATE conversation_summaries SET title=?').run('前'.repeat(2048) + 'TAIL');
    const normal = await f.host.call('antigravity_list', { context_id: f.context_id, query: 'TAIL' });
    assert.equal(normal.total, 1); assert.equal(normal.conversations[0].title, '前'.repeat(500));
    index.prepare('UPDATE conversation_summaries SET title=?').run('\0' + 'x'.repeat(9 * 1024 * 1024) + 'TAIL');
    await assert.rejects(f.host.call('antigravity_list', { context_id: f.context_id, query: 'TAIL' }), { code: 'HISTORY_FORMAT_ERROR' });
    assert.ok(lowered <= 65536, 'lower must never receive an oversized index title');
  } finally { index.close(); }
});

test('Antigravity preserves BOM characters in every public message kind', async t => {
  const f = await fixture(t); const text = '\uFEFF public 😀';
  for (const [idx, kind] of [[0,14],[1,15],[2,82]]) f.db.prepare('UPDATE steps SET step_payload=? WHERE idx=?').run(payload(kind, text), idx);
  const read = await f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id });
  assert.deepEqual(read.steps.map(step => step.text), [text,text,text]);
});

test('near-limit public text pages advance from their prior native position with complete Unicode', () => {
  const text = '😀' + 'a'.repeat(8 * 1024 * 1024 - 128);
  let offset = 0, position = 0, pages = 0; const actual = createHash('sha256');
  do {
    const page = historyTextPage(text, offset, 6000, position);
    assert.ok(Number.isSafeInteger(page.utf16_end), 'the reader needs a reusable native position');
    assert.equal(page.text.includes('\uFFFD'), false);
    actual.update(page.text); offset += page.count; position = page.utf16_end;
    assert.ok(++pages < 2000);
    if (!page.truncated) break;
  } while (true);
  assert.ok(pages > 1000); assert.equal(position, text.length);
  assert.equal(actual.digest('hex'), hash(Buffer.from(text)));
});

test('Antigravity fast text continuations reject tampering, another context and changed payloads', async t => {
  const f = await fixture(t);
  f.db.prepare('UPDATE steps SET step_payload=? WHERE idx=2').run(payload(82, '😀' + 'a'.repeat(10000)));
  const first = await f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, max_chars: 300 });
  const next = first.steps[0].next_action.arguments;
  assert.equal(typeof next.text_cursor, 'string');
  const second = await f.host.call('antigravity_read', next);
  assert.equal(second.steps[0].text_offset, 300); assert.equal(second.steps[0].text.length, 300);
  const replay = await f.host.call('antigravity_read', next);
  assert.deepEqual(replay.steps, second.steps);
  await assert.rejects(f.host.call('antigravity_read', { ...next, text_cursor: next.text_cursor.slice(0, -1) + (next.text_cursor.endsWith('0') ? '1' : '0') }), { code: 'INVALID_CURSOR' });
  const otherContext = await f.context();
  await assert.rejects(f.host.call('antigravity_read', { ...next, context_id: otherContext }), { code: 'INVALID_CURSOR' });
  f.db.prepare('UPDATE steps SET step_type=14,step_payload=? WHERE idx=2').run(payload(14, '😀' + 'a'.repeat(10000)));
  await assert.rejects(f.host.call('antigravity_read', next), { code: 'INVALID_CURSOR' });
  f.db.prepare('UPDATE steps SET step_type=82,step_payload=? WHERE idx=2').run(payload(82, '😀' + 'b'.repeat(10000)));
  await assert.rejects(f.host.call('antigravity_read', next), { code: 'INVALID_CURSOR' });
  f.db.exec('DELETE FROM steps WHERE idx=2; UPDATE steps SET step_type=1 WHERE idx=1');
  await assert.rejects(f.host.call('antigravity_read', next), { code: 'INVALID_CURSOR' });
  f.db.exec('DELETE FROM steps');
  await assert.rejects(f.host.call('antigravity_read', next), { code: 'INVALID_CURSOR' });
  f.db.prepare('INSERT INTO steps VALUES (?,82,3,?,?,0)').run(Number.MAX_SAFE_INTEGER, metadata, payload(82, 'long text'));
  await assert.rejects(f.host.call('antigravity_read', { context_id: f.context_id, conversation_id: id, max_chars: 1 }), { code: 'HISTORY_FORMAT_ERROR' });
});

test('Antigravity index pagination works beyond ten thousand rows without clipping history', async t => {
  const f = await fixture(t); const index = new DatabaseSync(f.indexPath);
  try {
    const insert = index.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?)');
    index.exec('BEGIN');
    for (let i = 0; i < 10002; i++) insert.run(other, 'row-' + i, 'DONE', 0, '2023-11-15', '', 0, 0);
    index.exec('COMMIT');
  } finally { index.close(); }
  const result = await f.host.call('antigravity_list', { context_id: f.context_id, offset: 10000, limit: 2 });
  assert.equal(result.total, 10003); assert.equal(result.conversations.length, 2); assert.equal(result.next_offset, 10002);
});

test('a held Antigravity admission does not block another context and closing it prevents late reads', async t => {
  let enter, release; const entered = new Promise(resolve => { enter = resolve; });
  const barrier = new Promise(resolve => { release = resolve; }); let calls = 0;
  const f = await fixture(t, { beforeStart: async () => { if (++calls === 1) { enter(); await barrier; } } });
  t.after(release);
  const a = f.host.call('antigravity_status', { context_id: f.context_id, conversation_id: id });
  const rejected = assert.rejects(a, { code: 'CONTEXT_CLOSED' });
  await entered;
  const b = await f.context();
  const result = await f.host.call('antigravity_status', { context_id: b, conversation_id: id });
  assert.equal(result.context_id, b);
  await f.host.call('task_close', { context_id: f.context_id });
  release(); await rejected;
});

test('the package entry configures Antigravity and discloses its persisted read-only capability', async t => {
  const f = await fixture(t);
  const client = new Client({ name: 'antigravity-entry', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
      env: { UNION_ANTIGRAVITY_ROOT: f.root, UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: path.join(f.dir, 'entry-state') }, stderr: 'pipe' }));
    assert.equal((await client.listTools()).tools.length, 22);
    assert.match(client.getInstructions(), /Antigravity persisted public history/);
    const opened = await client.callTool({ name: 'context', arguments: { action: 'open', cwd: f.cwd, task: 'Synthetic packaged history read' } });
    assert.notEqual(opened.isError, true);
    const context_id = opened.structuredContent.context_id;
    const call = async (name, args) => client.callTool({ name, arguments: { context_id, ...args } });
    const unread = await call('antigravity_status', { conversation_id: id });
    assert.equal(unread.isError, true); assert.equal(unread.structuredContent.code, 'READ_REQUIRED');
    for (const doc_id of [...opened.structuredContent.required_documents.map(doc => doc.doc_id), 'guide:antigravity']) {
      let cursor;
      do {
        const page = await call('read', { source: { kind: 'document', doc_id }, ...(cursor ? { cursor } : {}) });
        assert.notEqual(page.isError, true); cursor = page.structuredContent.next_cursor;
      } while (cursor);
    }
    const read = await call('antigravity_read', { conversation_id: id });
    assert.notEqual(read.isError, true); assert.equal(read.structuredContent.is_live, false);
    assert.equal(read.structuredContent.steps[0].text, '完成通知');
    assert.equal(JSON.parse(read.content[0].text).steps[0].text, '完成通知');
    const missing = await call('antigravity_status', { conversation_id: other });
    assert.equal(missing.isError, true); assert.equal(missing.structuredContent.code, 'CONVERSATION_NOT_FOUND');
    await call('task_close', {});
  } finally { await client.close(); }
});

test('two authenticated HTTP sessions read independent Antigravity contexts during a held request', { timeout: 30000 }, async t => {
  let enter, release; const entered = new Promise(resolve => { enter = resolve; });
  const barrier = new Promise(resolve => { release = resolve; }); let starts = 0;
  const f = await fixture(t, { beforeStart: async () => { if (++starts === 1) { enter(); await barrier; } } });
  const reserve = createNetServer().listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://antigravity-fixture.cloudflareaccess.com';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'RS256', use: 'sig' };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + encode({ iss: issuer, aud: 'fixture-audience', email: 'owner@example.invalid', exp: Math.floor(Date.now() / 1000) + 600 });
  const jwt = body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (url, ...args) => url === issuer + '/cdn-cgi/access/certs'
    ? Promise.resolve(Response.json({ keys: [jwk] })) : savedFetch(url, ...args);
  const a = new Client({ name: 'history-http-a', version: '1.0.0' });
  const b = new Client({ name: 'history-http-b', version: '1.0.0' });
  let server;
  const call = async (client, name, args) => {
    const value = await client.callTool({ name, arguments: args });
    assert.notEqual(value.isError, true, JSON.stringify(value)); return value.structuredContent;
  };
  try {
    server = await serveHttp(f.host, { issuer, audience: 'fixture-audience', allowed_email: 'owner@example.invalid', public_url: 'https://union-fixture.example.invalid', port });
    for (const client of [a, b]) {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { 'Cf-Access-Jwt-Assertion': jwt } } }));
    }
    const contexts = [];
    for (const client of [a, b]) {
      const opened = await call(client, 'context', { action: 'open', cwd: f.cwd, task: 'Independent HTTP history context' });
      contexts.push(opened.context_id);
      const remote = { call: (name, args) => call(client, name, args) };
      for (const doc_id of [...opened.required_documents.map(doc => doc.doc_id), 'guide:antigravity']) await document(remote, opened.context_id, doc_id);
    }
    assert.notEqual(contexts[0], contexts[1]);
    const first = a.callTool({ name: 'antigravity_status', arguments: { context_id: contexts[0], conversation_id: id } });
    await entered;
    const second = await call(b, 'antigravity_read', { context_id: contexts[1], conversation_id: id });
    assert.equal(second.context_id, contexts[1]); assert.equal(second.steps[0].text, '完成通知');
    const piece = await call(b, 'antigravity_read', { context_id: contexts[1], conversation_id: id, limit: 1, max_chars: 2 });
    const rest = await call(b, 'antigravity_read', piece.steps[0].next_action.arguments);
    assert.equal(piece.steps[0].text + rest.steps[0].text, '完成通知', 'the signed continuation survives independent HTTP requests');
    await call(a, 'task_close', { context_id: contexts[0] });
    release();
    const closed = await first;
    assert.equal(closed.isError, true); assert.equal(closed.structuredContent.code, 'CONTEXT_CLOSED');
    assert.equal((await call(b, 'antigravity_status', { context_id: contexts[1], conversation_id: id })).context_id, contexts[1]);
    await call(b, 'task_close', { context_id: contexts[1] });
  } finally {
    release(); await a.close(); await b.close(); await server?.close(); globalThis.fetch = savedFetch;
  }
});
