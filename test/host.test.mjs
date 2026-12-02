import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { readUtf8 } from '../dist/native.js';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const coreText = '# G1 core MARKER_A\n' + '完整閱讀中文與 emoji 😀，保留原生路徑。\n'.repeat(48);
const ruleText = '# Project RULE_A\nRead the actual applicable rules before file access.\n';

async function fixture(t, contents = {}) {
  const artifacts = path.join(repoRoot, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, 'g1-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const harnessDirectory = path.join(root, 'harness');
  const project = path.join(root, '中文 專案 (fixture)&');
  await Promise.all([
    mkdir(harnessDirectory, { recursive: true }),
    mkdir(project, { recursive: true }),
  ]);
  const core = path.join(harnessDirectory, 'core.md');
  const rules = path.join(project, 'AGENTS.md');
  const file = path.join(project, '資料 (中文)&.txt');
  const fileText = contents.fileText ?? '真實原生檔案 😀\r\nsecond line\r\n';
  await Promise.all([
    writeFile(path.join(harnessDirectory, 'manifest.json'), JSON.stringify({
      version: 1,
      documents: [{ id: 'core', path: 'core.md', requires: [] }],
    })),
    writeFile(core, contents.coreText ?? coreText),
    writeFile(rules, contents.ruleText ?? ruleText),
    writeFile(file, fileText),
  ]);
  return { root, harnessDirectory, project, core, rules, file, fileText };
}

function hostFor(f, options = {}) {
  return new UnionHost({
    harnessDirectory: f.harnessDirectory,
    owner: 'g1-test-owner',
    pageBytes: 256,
    ttlMs: 60_000,
    maxBytes: 1024 * 1024,
    maxContexts: 32,
    ...options,
  });
}

function open(host, cwd, targets) {
  return host.call('context', {
    action: 'open', task: 'Verify the G1 native reading contract', cwd,
    ...(targets ? { targets } : {}),
  });
}

function fileRequest(contextId, file, extra = {}) {
  return { context_id: contextId, source: { kind: 'file', path: file }, ...extra };
}

async function rejectWithoutFileRead(host, tool, args, code) {
  const before = host.stats.protectedFileReads;
  await assert.rejects(() => host.call(tool, args), { name: 'UnionError', code });
  assert.equal(host.stats.protectedFileReads, before, code + ' must precede target-body entry');
}

async function collectPages(first, next) {
  const pages = [];
  const digest = first.sha256;
  const snapshot = first.snapshot_id;
  let page = first;
  let expectedByte = first.byte_start;
  for (let count = 0; count < 8192; count += 1) {
    assert.equal(typeof page.text, 'string');
    assert.equal(typeof page.snapshot_id, 'string');
    assert.ok(page.snapshot_id.length > 0);
    assert.match(page.sha256, /^[a-f0-9]{64}$/);
    assert.equal(page.sha256, digest);
    assert.equal(page.snapshot_id, snapshot);
    assert.equal(page.byte_start, expectedByte, 'pages must be contiguous');
    assert.equal(Buffer.byteLength(page.text), page.byte_end - page.byte_start);
    assert.ok(!page.text.includes('\uFFFD'), 'a UTF-8 page must not split a character');
    pages.push(page);
    expectedByte = page.byte_end;
    if (page.eof) {
      assert.equal(page.next_cursor, null);
      return { text: pages.map((value) => value.text).join(''), pages, sha256: digest };
    }
    assert.equal(typeof page.next_cursor, 'string');
    assert.ok(page.next_cursor.length > 0);
    assert.ok(page.byte_end > page.byte_start, 'continuations must make progress');
    page = await next(page.next_cursor);
  }
  assert.fail('pagination did not reach EOF');
}

async function document(host, contextId, docId) {
  const request = { context_id: contextId, source: { kind: 'document', doc_id: docId } };
  const result = await collectPages(
    await host.call('read', request),
    (cursor) => host.call('read', { ...request, cursor }),
  );
  assert.equal(result.pages[0].byte_start, 0);
  assert.equal(hash(Buffer.from(result.text)), result.sha256);
  return result;
}

async function deliverRequired(host, contextId) {
  for (let round = 0; round < 64; round += 1) {
    const current = await host.call('context', { action: 'status', context_id: contextId });
    const pending = current.required_documents.filter((value) => !value.complete);
    if (pending.length === 0) {
      assert.ok(current.ready_capabilities.includes('read.file'));
      return current;
    }
    for (const required of pending) await document(host, contextId, required.doc_id);
  }
  assert.fail('required documents never became complete');
}

async function fileContents(host, contextId, file, first) {
  const request = fileRequest(contextId, file);
  return collectPages(
    first ?? await host.call('read', request),
    (cursor) => host.call('read', { ...request, cursor }),
  );
}

test('G1 delivers every page before protected reads; schemas, contexts and cursors cannot forge coverage', async (t) => {
  const f = await fixture(t);
  const optionalGuide = path.join(f.harnessDirectory, 'optional.md');
  await Promise.all([
    writeFile(optionalGuide, '# Optional guide\nReading this as a file is not document delivery.\n'),
    writeFile(path.join(f.harnessDirectory, 'manifest.json'), JSON.stringify({
      version: 1,
      documents: [
        { id: 'core', path: 'core.md', requires: [] },
        { id: 'guide:optional', path: 'optional.md', requires: ['core'] },
      ],
    })),
  ]);
  const host = hostFor(f);
  const a = await open(host, f.project, [f.harnessDirectory]);
  const b = await open(host, f.project);
  assert.equal(a.host_environment.os, process.platform);
  assert.equal(a.host_environment.arch, process.arch);
  assert.equal(a.host_environment.path_style, process.platform === 'win32' ? 'windows' : 'posix');
  assert.equal(a.cwd, await realpath(f.project));
  assert.equal(a.host_environment.cwd, a.cwd);
  assert.equal(typeof a.host_environment.temp_directory, 'string');
  assert.equal(Object.hasOwn(a.host_environment, 'env'), false);
  assert.equal(Object.hasOwn(a.host_environment, 'PATH'), false);
  assert.deepEqual(a.ready_capabilities, []);

  await rejectWithoutFileRead(host, 'read', fileRequest(a.context_id, f.file), 'READ_REQUIRED');
  await rejectWithoutFileRead(host, 'read', fileRequest('missing-context', f.file), 'CONTEXT_REQUIRED');

  const malformed = [
    { source: { kind: 'file', path: f.file } },
    { ...fileRequest(a.context_id, f.file), owner: 'pretend-owner' },
    { context_id: a.context_id, source: { kind: 'document', doc_id: 'core', path: f.file } },
    { context_id: a.context_id, source: { kind: 'file', path: f.file, doc_id: 'core' } },
    fileRequest(a.context_id, f.file, { cursor: 'invented', offset: 1 }),
    fileRequest(a.context_id, f.file, { cursor: 'invented', limit: 1 }),
    { context_id: a.context_id, source: { kind: 'document', doc_id: 'core' }, read: true },
  ];
  for (const args of malformed) await rejectWithoutFileRead(host, 'read', args, 'INVALID_ARGUMENT');
  const beforeUnknownDoc = host.stats.protectedFileReads;
  await assert.rejects(
    () => host.call('read', { context_id: a.context_id, source: { kind: 'document', doc_id: f.file } }),
    (error) => error.name === 'UnionError',
  );
  assert.equal(host.stats.protectedFileReads, beforeUnknownDoc);

  const first = await host.call('read', {
    context_id: a.context_id, source: { kind: 'document', doc_id: 'core' },
  });
  assert.equal(first.eof, false, 'this fixture must exercise a partial document');
  await rejectWithoutFileRead(host, 'read', fileRequest(a.context_id, f.rules), 'READ_REQUIRED');
  await rejectWithoutFileRead(host, 'read', {
    context_id: a.context_id, source: { kind: 'document', doc_id: 'core' }, cursor: 'forged',
  }, 'INVALID_CURSOR');
  await rejectWithoutFileRead(host, 'read', {
    context_id: b.context_id, source: { kind: 'document', doc_id: 'core' }, cursor: first.next_cursor,
  }, 'INVALID_CURSOR');
  const anotherOwner = hostFor(f, { owner: 'another-authenticated-owner' });
  await rejectWithoutFileRead(
    anotherOwner, 'read', fileRequest(a.context_id, f.file), 'CONTEXT_REQUIRED',
  );
  const partial = await host.call('context', { action: 'status', context_id: a.context_id });
  assert.equal(partial.required_documents.find((value) => value.doc_id === 'core').complete, false);
  assert.equal(host.stats.protectedFileReads, 0);

  await deliverRequired(host, a.context_id);
  assert.equal((await fileContents(host, a.context_id, f.file)).text, f.fileText);
  assert.equal(host.stats.protectedFileReads, 1);
  await fileContents(host, a.context_id, optionalGuide);
  const afterOrdinaryRead = await host.call('context', { action: 'status', context_id: a.context_id });
  assert.equal(
    afterOrdinaryRead.manifest.documents.find((value) => value.doc_id === 'guide:optional').complete,
    false,
    'an ordinary file read must not mark a registered document as delivered',
  );
  const untouched = await host.call('context', { action: 'status', context_id: b.context_id });
  assert.equal(untouched.required_documents.find((value) => value.doc_id === 'core').complete, false);
});

test('G1 detects document changes with identical size and mtime, including partially delivered versions', async (t) => {
  const f = await fixture(t);
  const fixedTime = new Date('2025-01-01T00:00:00.000Z');
  await utimes(f.core, fixedTime, fixedTime);
  const host = hostFor(f);
  const a = await open(host, f.project);
  const b = await open(host, f.project);
  await deliverRequired(host, a.context_id);
  await deliverRequired(host, b.context_id);
  const reading = await open(host, f.project);
  const first = await host.call('read', {
    context_id: reading.context_id, source: { kind: 'document', doc_id: 'core' },
  });
  const before = await stat(f.core);
  const changed = coreText.replace('MARKER_A', 'MARKER_B');
  await writeFile(f.core, changed);
  await utimes(f.core, fixedTime, fixedTime);
  const after = await stat(f.core);
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeMs, before.mtimeMs);

  await rejectWithoutFileRead(host, 'read', {
    context_id: reading.context_id, source: { kind: 'document', doc_id: 'core' }, cursor: first.next_cursor,
  }, 'DOCUMENT_STALE');
  for (const context of [a, b]) {
    const current = await host.call('context', { action: 'status', context_id: context.context_id });
    const core = current.required_documents.find((value) => value.doc_id === 'core');
    assert.equal(core.complete, false);
    assert.equal(core.sha256, hash(changed));
    await rejectWithoutFileRead(host, 'read', fileRequest(context.context_id, f.file), 'READ_REQUIRED');
  }
  const reread = await document(host, reading.context_id, 'core');
  assert.equal(reread.text, changed);
  assert.notEqual(reread.sha256, first.sha256);
  await deliverRequired(host, reading.context_id);
  assert.equal((await fileContents(host, reading.context_id, f.file)).text, f.fileText);
});

test('G1 discovers deeper rules and same-layer overrides; refreshing one scope preserves another context', async (t) => {
  const f = await fixture(t, { fileText: 'A long native snapshot 中文😀\n'.repeat(80) });
  const override = path.join(f.project, 'AGENTS.override.md');
  const deep = path.join(f.project, 'deep');
  const deepRules = path.join(deep, 'AGENTS.md');
  const deepFile = path.join(deep, 'child.txt');
  const outside = path.join(f.root, '另個 專案');
  const outsideRules = path.join(outside, 'AGENTS.md');
  await Promise.all([mkdir(deep), mkdir(outside)]);
  await Promise.all([
    writeFile(override, '# Override\nUse this instead of sibling AGENTS.md.\n'),
    writeFile(deepRules, '# Deep rules\nRead this before the child.\n'),
    writeFile(deepFile, 'deep target'),
    writeFile(outsideRules, '# Different project\nA separate scope.\n'),
    writeFile(path.join(outside, 'outside.txt'), 'outside target'),
  ]);
  const host = hostFor(f);
  const a = await open(host, f.project);
  const b = await open(host, f.project);
  assert.ok(a.required_documents.some((value) => value.path === override));
  assert.ok(!a.required_documents.some((value) => value.path === f.rules));
  await deliverRequired(host, a.context_id);
  await deliverRequired(host, b.context_id);
  const bFirst = await host.call('read', fileRequest(b.context_id, f.file));

  await rejectWithoutFileRead(host, 'read', fileRequest(a.context_id, deepFile), 'READ_REQUIRED');
  const withDeepRules = await host.call('context', { action: 'status', context_id: a.context_id });
  assert.ok(withDeepRules.required_documents.some((value) => value.path === deepRules && !value.complete));
  await deliverRequired(host, a.context_id);
  assert.equal((await fileContents(host, a.context_id, deepFile)).text, 'deep target');
  await rejectWithoutFileRead(
    host, 'read', fileRequest(a.context_id, path.join(outside, 'outside.txt')), 'SCOPE_CHANGED',
  );

  const refreshed = await host.call('context', {
    action: 'refresh', context_id: a.context_id, cwd: outside,
  });
  assert.equal(refreshed.required_documents.find((value) => value.doc_id === 'core').complete, true);
  assert.ok(refreshed.required_documents.some((value) => value.path === outsideRules && !value.complete));
  const bAfter = await host.call('context', { action: 'status', context_id: b.context_id });
  assert.ok(bAfter.required_documents.every((value) => value.complete));
  assert.ok(bAfter.ready_capabilities.includes('read.file'));
  assert.equal((await fileContents(host, b.context_id, f.file, bFirst)).text, f.fileText);
});

test('G1 rechecks the gate after admission and before the protected body starts', async (t) => {
  const f = await fixture(t);
  let armed = false;
  let barrierCalls = 0;
  const host = hostFor(f, {
    beforeStart: async () => {
      barrierCalls += 1;
      if (armed) {
        armed = false;
        await writeFile(f.rules, ruleText.replace('RULE_A', 'RULE_B'));
      }
    },
  });
  const context = await open(host, f.project);
  await deliverRequired(host, context.context_id);
  armed = true;
  await rejectWithoutFileRead(host, 'read', fileRequest(context.context_id, f.file), 'DOCUMENT_STALE');
  assert.equal(barrierCalls, 1, 'the request must have reached the admission/start boundary');
  assert.equal(host.stats.protectedFileReads, 0);
  await deliverRequired(host, context.context_id);
  assert.equal((await fileContents(host, context.context_id, f.file)).text, f.fileText);
  assert.equal(host.stats.protectedFileReads, 1);
});

test('G1 preserves BOM and long UTF-8 lines in immutable snapshots, independent readers and explicit expiry', async (t) => {
  const original = '\uFEFF{"message":"' + '中文😀()&反斜線\\\\'.repeat(800) + '"}\r\n尾端\r\n';
  const f = await fixture(t, { fileText: original });
  let now = 0;
  const host = hostFor(f, { ttlMs: 1000, now: () => now });
  const a = await open(host, f.project);
  const b = await open(host, f.project);
  await deliverRequired(host, a.context_id);
  await deliverRequired(host, b.context_id);
  const firstA = await host.call('read', fileRequest(a.context_id, f.file));
  const firstB = await host.call('read', fileRequest(a.context_id, f.file));
  assert.equal(firstA.eof, false);
  assert.ok(firstA.text.startsWith('\uFEFF'), 'the BOM is part of the original bytes');
  assert.equal(firstA.sha256, hash(Buffer.from(original)));
  const selectedLine = await host.call('read', fileRequest(a.context_id, f.file, { offset: 2, limit: 1 }));
  assert.equal(selectedLine.text, '尾端\r\n');
  assert.equal(selectedLine.eof, true);
  assert.equal(selectedLine.sha256, firstA.sha256, 'a range still identifies the original full snapshot');
  await rejectWithoutFileRead(
    host, 'read', fileRequest(b.context_id, f.file, { cursor: firstA.next_cursor }), 'INVALID_CURSOR',
  );
  await rejectWithoutFileRead(
    host, 'read', fileRequest(a.context_id, f.file, { cursor: firstA.next_cursor, offset: 1 }),
    'INVALID_ARGUMENT',
  );

  const continuation = fileRequest(a.context_id, f.file, { cursor: firstA.next_cursor });
  const page = await host.call('read', continuation);
  const samePage = await host.call('read', continuation);
  for (const field of ['text', 'sha256', 'snapshot_id', 'byte_start', 'byte_end', 'eof']) {
    assert.equal(samePage[field], page[field], 'reading a cursor must not consume it: ' + field);
  }
  await writeFile(f.file, 'replacement content after both snapshots were captured');
  const [readerA, readerB] = await Promise.all([
    fileContents(host, a.context_id, f.file, firstA),
    fileContents(host, a.context_id, f.file, firstB),
  ]);
  assert.equal(readerA.text, original);
  assert.equal(readerB.text, original);
  assert.equal(hash(Buffer.from(readerA.text)), firstA.sha256);
  assert.equal(hash(Buffer.from(readerB.text)), firstB.sha256);
  const latest = await fileContents(host, a.context_id, f.file);
  assert.equal(latest.text, 'replacement content after both snapshots were captured');
  assert.notEqual(latest.sha256, firstA.sha256);

  now = 600;
  await host.call('context', { action: 'status', context_id: a.context_id });
  now = 1001;
  await rejectWithoutFileRead(host, 'read', continuation, 'OUTPUT_EXPIRED');
  now = 2002;
  await rejectWithoutFileRead(host, 'read', fileRequest(a.context_id, f.file), 'CONTEXT_EXPIRED');
});

test('G1 closes stale contexts idempotently without affecting another reader; restart never restores readiness', async (t) => {
  const f = await fixture(t, { fileText: 'persistent user fixture 中文😀\n'.repeat(80) });
  const host = hostFor(f);
  const a = await open(host, f.project);
  const b = await open(host, f.project);
  await deliverRequired(host, a.context_id);
  await deliverRequired(host, b.context_id);
  const firstA = await host.call('read', fileRequest(a.context_id, f.file));
  const firstB = await host.call('read', fileRequest(b.context_id, f.file));
  const userBytes = await readFile(f.file);
  await writeFile(f.rules, ruleText.replace('RULE_A', 'RULE_B'));
  await host.call('task_close', { context_id: a.context_id, owned_jobs: 'retain' });
  await host.call('task_close', { context_id: a.context_id, owned_jobs: 'retain' });
  await rejectWithoutFileRead(
    host, 'read', fileRequest(a.context_id, f.file, { cursor: firstA.next_cursor }), 'CONTEXT_CLOSED',
  );
  await deliverRequired(host, b.context_id);
  assert.equal((await fileContents(host, b.context_id, f.file, firstB)).text, f.fileText);
  assert.deepEqual(await readFile(f.file), userBytes);
  const reopened = await open(host, f.project);
  assert.notEqual(reopened.context_id, a.context_id);
  assert.equal(reopened.required_documents.find((value) => value.doc_id === 'core').complete, false);

  const restarted = hostFor(f);
  await rejectWithoutFileRead(
    restarted, 'read', fileRequest(b.context_id, f.file, { cursor: firstB.next_cursor }), 'CONTEXT_REQUIRED',
  );
  const fresh = await open(restarted, f.project);
  await deliverRequired(restarted, fresh.context_id);
  await rejectWithoutFileRead(
    restarted, 'read', fileRequest(fresh.context_id, f.file, { cursor: firstB.next_cursor }), 'INVALID_CURSOR',
  );
});

test('G1 refuses invalid native cwd and Windows ambiguous paths without changing destination', async (t) => {
  const f = await fixture(t);
  const host = hostFor(f);
  await rejectWithoutFileRead(
    host, 'context', { action: 'open', task: 'bad cwd', cwd: path.join(f.root, 'missing') }, 'INVALID_PATH',
  );
  await rejectWithoutFileRead(
    host, 'context', { action: 'open', task: 'file is not cwd', cwd: f.file }, 'INVALID_PATH',
  );
  const context = await open(host, f.project);
  await deliverRequired(host, context.context_id);
  assert.equal((await fileContents(host, context.context_id, path.basename(f.file))).text, f.fileText);
  if (process.platform !== 'win32') {
    t.diagnostic('Windows path cases are not verified by this POSIX run.');
    return;
  }
  const drive = path.parse(f.project).root.slice(0, 2);
  const invalid = [
    drive + 'implicit-drive-cwd', '\\implicit-root', '/mnt/g/project', '/g/project', '/workspace/cloud',
  ];
  for (const cwd of invalid) {
    await rejectWithoutFileRead(
      host, 'context', { action: 'open', task: 'reject ambiguous Windows path', cwd }, 'INVALID_PATH',
    );
    await rejectWithoutFileRead(host, 'read', fileRequest(context.context_id, cwd), 'INVALID_PATH');
  }
  assert.equal(
    (await fileContents(host, context.context_id, f.file.replaceAll('\\', '/'))).text,
    f.fileText,
  );
  const current = await host.call('context', { action: 'status', context_id: context.context_id });
  assert.equal(current.cwd, await realpath(f.project));
});

test('G1 resolves a real Windows junction before scope and target-rule checks', {
  skip: process.platform !== 'win32' ? 'Requires native Windows junction semantics; not a Windows pass.' : false,
}, async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'junction 真實目標');
  const linked = path.join(f.project, 'linked');
  await mkdir(outside);
  const actualRules = path.join(outside, 'AGENTS.md');
  const actualFile = path.join(outside, 'target.txt');
  await Promise.all([
    writeFile(actualRules, '# Actual junction destination rules\nMust be delivered.\n'),
    writeFile(actualFile, 'junction destination 中文😀'),
  ]);
  await symlink(outside, linked, 'junction');
  const linkedFile = path.join(linked, 'target.txt');
  const host = hostFor(f);
  const context = await open(host, f.project);
  await deliverRequired(host, context.context_id);
  await rejectWithoutFileRead(host, 'read', fileRequest(context.context_id, linkedFile), 'SCOPE_CHANGED');
  const refreshed = await host.call('context', {
    action: 'refresh', context_id: context.context_id, targets: [outside],
  });
  assert.ok(refreshed.required_documents.some((value) => value.path === actualRules && !value.complete));
  await rejectWithoutFileRead(host, 'read', fileRequest(context.context_id, linkedFile), 'READ_REQUIRED');
  await deliverRequired(host, context.context_id);
  const result = await fileContents(host, context.context_id, linkedFile);
  assert.equal(result.text, 'junction destination 中文😀');
  assert.equal(result.pages[0].path, await realpath(actualFile));
});

test('G1 continues a retained snapshot after source rename/delete while preserving cursor, rules and scope binding', async (t) => {
  const original = '\uFEFF原始 snapshot 中文😀\r\n'.repeat(120);
  const f = await fixture(t, { fileText: original });
  const host = hostFor(f);
  const context = await open(host, f.project);
  await deliverRequired(host, context.context_id);
  const first = await host.call('read', fileRequest(context.context_id, f.file));
  assert.equal(first.eof, false);
  assert.equal(host.stats.protectedFileReads, 1);
  const continuation = fileRequest(context.context_id, f.file, { cursor: first.next_cursor });
  const moved = path.join(f.project, '已改名的原檔.txt');
  await rename(f.file, moved);
  await rejectWithoutFileRead(
    host, 'read', fileRequest(context.context_id, moved, { cursor: first.next_cursor }), 'INVALID_CURSOR',
  );
  await rejectWithoutFileRead(host, 'read', {
    context_id: context.context_id,
    source: { kind: 'document', doc_id: 'core' },
    cursor: first.next_cursor,
  }, 'INVALID_CURSOR');
  const afterRename = await fileContents(host, context.context_id, f.file, first);
  assert.equal(afterRename.text, original);
  assert.equal(hash(Buffer.from(afterRename.text)), first.sha256);

  await rm(moved);
  const afterDelete = await fileContents(host, context.context_id, f.file, first);
  assert.equal(afterDelete.text, original);
  assert.equal(hash(Buffer.from(afterDelete.text)), first.sha256);
  assert.equal(host.stats.protectedFileReads, 1, 'continuation must use saved bytes without reopening the source');

  await writeFile(f.rules, ruleText.replace('RULE_A', 'RULE_B'));
  await rejectWithoutFileRead(host, 'read', continuation, 'DOCUMENT_STALE');
  await deliverRequired(host, context.context_id);
  assert.equal((await fileContents(host, context.context_id, f.file, first)).text, original);

  const otherScope = path.join(f.root, 'different-scope');
  await mkdir(otherScope);
  await host.call('context', { action: 'refresh', context_id: context.context_id, cwd: otherScope });
  const beforeChangedScope = host.stats.protectedFileReads;
  await assert.rejects(
    () => host.call('read', continuation),
    (error) => error.name === 'UnionError' && ['SCOPE_CHANGED', 'OUTPUT_EXPIRED'].includes(error.code),
    'refresh must either reject the former scope or invalidate its retained snapshot',
  );
  assert.equal(host.stats.protectedFileReads, beforeChangedScope);
  assert.equal(host.stats.protectedFileReads, 1);

  const externalDirectory = path.join(f.root, 'explicit-external-file');
  const externalFile = path.join(externalDirectory, 'declared.txt');
  const externalRules = path.join(externalDirectory, 'AGENTS.md');
  const sibling = path.join(externalDirectory, 'undeclared.txt');
  const externalBytes = 'explicit file target outside cwd 中文😀\r\n'.repeat(60);
  await mkdir(externalDirectory);
  await Promise.all([
    writeFile(externalFile, externalBytes),
    writeFile(externalRules, '# EXTERNAL_A\nRules for the declared external file.\n'),
    writeFile(sibling, 'a file target does not authorize its whole parent'),
  ]);
  const externalContext = await open(host, f.project, [externalFile]);
  await deliverRequired(host, externalContext.context_id);
  await rejectWithoutFileRead(
    host, 'read', fileRequest(externalContext.context_id, sibling), 'SCOPE_CHANGED',
  );
  const externalFirst = await host.call('read', fileRequest(externalContext.context_id, externalFile));
  assert.equal(externalFirst.eof, false);
  const externalContinuation = fileRequest(
    externalContext.context_id, externalFile, { cursor: externalFirst.next_cursor },
  );
  const externalMoved = path.join(externalDirectory, 'renamed.txt');
  await rename(externalFile, externalMoved);
  const afterExternalRename = await host.call('context', {
    action: 'status', context_id: externalContext.context_id,
  });
  assert.ok(afterExternalRename.required_documents.every((value) => value.complete));
  assert.equal(
    (await fileContents(host, externalContext.context_id, externalFile, externalFirst)).text,
    externalBytes,
  );
  await rm(externalMoved);
  await writeFile(externalRules, '# EXTERNAL_B\nRules for the declared external file.\n');
  const externalStale = await host.call('context', {
    action: 'status', context_id: externalContext.context_id,
  });
  assert.ok(externalStale.required_documents.some((value) => value.path === externalRules && !value.complete));
  await rejectWithoutFileRead(host, 'read', externalContinuation, 'READ_REQUIRED');
  await deliverRequired(host, externalContext.context_id);
  assert.equal(
    (await fileContents(host, externalContext.context_id, externalFile, externalFirst)).text,
    externalBytes,
  );
  assert.equal(host.stats.protectedFileReads, 2, 'both snapshots must survive missing source leaves without rereading them');

  await rename(externalDirectory, path.join(f.root, 'retired-external-parent'));
  await rejectWithoutFileRead(host, 'read', externalContinuation, 'SCOPE_CHANGED');
  if (process.platform === 'win32') {
    await symlink(otherScope, externalDirectory, 'junction');
    await rejectWithoutFileRead(host, 'read', externalContinuation, 'SCOPE_CHANGED');
  }
});

test('G1 native reader rejects an approved canonical target replaced by a Windows junction before reading its body', {
  skip: process.platform !== 'win32' ? 'Requires a real Windows junction replacement; not a Windows pass.' : false,
}, async (t) => {
  const f = await fixture(t);
  const approvedDirectory = path.join(f.project, 'approved-target');
  const retiredDirectory = path.join(f.project, 'retired-original-target');
  const outside = path.join(f.root, 'outside-target');
  await Promise.all([mkdir(approvedDirectory), mkdir(outside)]);
  const originalFile = path.join(approvedDirectory, 'target.txt');
  const outsideFile = path.join(outside, 'target.txt');
  const original = 'the approved original 中文😀';
  await Promise.all([
    writeFile(originalFile, original),
    writeFile(outsideFile, Buffer.alloc(4096, 0xff)),
  ]);
  const approved = await realpath(originalFile);
  assert.equal(readUtf8(approved, 1024, approved).toString('utf8'), original);
  await rename(approvedDirectory, retiredDirectory);
  await symlink(outside, approvedDirectory, 'junction');
  assert.equal(await realpath(approved), await realpath(outsideFile));
  assert.notEqual(await realpath(approved), approved, 'the fixture must really change native target identity');

  assert.throws(
    () => readUtf8(approved, 1024, approved),
    { name: 'UnionError', code: 'FILE_CHANGED' },
    'identity rejection must precede stat/size, open and UTF-8 body processing',
  );
  assert.equal(await readFile(path.join(retiredDirectory, 'target.txt'), 'utf8'), original);
});
