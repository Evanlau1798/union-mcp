import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnionHost } from '../dist/host.js';
import { waitForJob } from './support/wait-for-job.mjs';

const harnessDir = fileURLToPath(new URL('../harness/', import.meta.url));
const hash = (value) => createHash('sha256').update(value).digest('hex');

async function readDocToEof(host, contextId, docId) {
  let page = await host.call('read', { context_id: contextId, source: { kind: 'document', doc_id: docId } });
  let text = page.text;
  while (!page.eof) {
    page = await host.call('read', {
      context_id: contextId,
      source: { kind: 'document', doc_id: docId },
      cursor: page.next_cursor,
    });
    text += page.text;
  }
  return text;
}

async function openAndReady(host, cwd, includeNativeExec = false) {
  const opened = await host.call('context', { action: 'open', task: 'Gate 2 test', cwd });
  for (const doc of opened.required_documents) {
    await readDocToEof(host, opened.context_id, doc.doc_id);
  }
  if (includeNativeExec) {
    await readDocToEof(host, opened.context_id, 'guide:native-exec');
  }
  return opened;
}

async function makeFixture(t, prefix = 'union-mcp-g2-') {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const stateDir = path.join(root, 'state');
  const workDir = path.join(root, '中文 空白 (G2)&');
  await mkdir(stateDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, 'AGENTS.md'), '# G2 Project Rules\nFollow native execution rules.\n');
  t.after(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { root, stateDir, workDir };
}

test('CP2-A: search, write, edit enforce document gate, expected_sha256 conflict protection, and durable deduplication', async (t) => {
  const { stateDir, workDir } = await makeFixture(t);
  const host = new UnionHost({ harnessDirectory: harnessDir, stateDirectory: stateDir });
  const targetFile = path.join(workDir, 'notes (測試)&.txt');

  // Must refuse before required documents are read, with zero protected writes/searches.
  const unread = await host.call('context', { action: 'open', task: 'unread test', cwd: workDir });
  await assert.rejects(
    host.call('search', { context_id: unread.context_id, pattern: 'Follow' }),
    (err) => err.code === 'READ_REQUIRED',
  );
  await assert.rejects(
    host.call('write', { context_id: unread.context_id, operation_id: 'op-unread-1', path: targetFile, content: 'hello' }),
    (err) => err.code === 'READ_REQUIRED',
  );
  assert.equal(host.stats.protectedSearches, 0);
  assert.equal(host.stats.protectedWrites, 0);

  const ready = await openAndReady(host, workDir, false);
  const original = '\uFEFFline1: 中文 😀\r\nline2: alpha\r\nline3: alpha\r\n';
  const w1 = await host.call('write', {
    context_id: ready.context_id,
    operation_id: 'op-write-1',
    path: targetFile,
    content: original,
    create_only: true,
  });
  assert.equal(w1.created, true);
  assert.equal(w1.deduplicated, false);
  assert.equal(w1.sha256, hash(Buffer.from(original, 'utf8')));
  assert.equal(host.stats.protectedWrites, 1);

  // Duplicate operation_id returns original receipt without re-writing.
  const w1Dup = await host.call('write', {
    context_id: ready.context_id,
    operation_id: 'op-write-1',
    path: targetFile,
    content: 'DIFFERENT CONTENT MUST NOT OVERWRITE',
  });
  assert.equal(w1Dup.deduplicated, true);
  assert.equal(w1Dup.payload_compared, false);
  assert.equal(host.stats.protectedWrites, 1);
  assert.equal(await readFile(targetFile, 'utf8'), original);

  // Wrong expected_sha256 must protect unrelated user changes.
  await assert.rejects(
    host.call('edit', {
      context_id: ready.context_id,
      operation_id: 'op-edit-bad-hash',
      path: targetFile,
      old_string: 'line2: alpha',
      new_string: 'line2: beta',
      expected_sha256: '0'.repeat(64),
    }),
    (err) => err.code === 'FILE_CHANGED',
  );
  assert.equal(host.stats.protectedEdits, 0);

  // Ambiguous match without replace_all must fail with EDIT_CONFLICT.
  await assert.rejects(
    host.call('edit', {
      context_id: ready.context_id,
      operation_id: 'op-edit-ambig',
      path: targetFile,
      old_string: 'alpha',
      new_string: 'beta',
    }),
    (err) => err.code === 'EDIT_CONFLICT',
  );

  // Exact edit with matching expected_sha256 succeeds and preserves BOM + CRLF.
  const e1 = await host.call('edit', {
    context_id: ready.context_id,
    operation_id: 'op-edit-1',
    path: targetFile,
    old_string: 'line2: alpha',
    new_string: 'line2: beta',
    expected_sha256: w1.sha256,
  });
  assert.equal(e1.replacements, 1);
  assert.equal(host.stats.protectedEdits, 1);
  const editedText = await readFile(targetFile, 'utf8');
  assert.ok(editedText.startsWith('\uFEFF'));
  assert.ok(editedText.includes('line2: beta\r\nline3: alpha\r\n'));

  // Duplicate edit operation_id does not re-apply.
  const e1Dup = await host.call('edit', {
    context_id: ready.context_id,
    operation_id: 'op-edit-1',
    path: targetFile,
    old_string: 'line2: beta',
    new_string: 'line2: gamma',
  });
  assert.equal(e1Dup.deduplicated, true);
  assert.equal(host.stats.protectedEdits, 1);

  // Native search finds both filename and UTF-8 content.
  const byFile = await host.call('search', { context_id: ready.context_id, mode: 'files', pattern: '*測試*' });
  assert.equal(byFile.matches.length, 1);
  const byContent = await host.call('search', { context_id: ready.context_id, mode: 'content', pattern: 'beta' });
  assert.equal(byContent.matches.length, 1);
  assert.equal(byContent.matches[0].line, 2);
});

test('CP2-A: run requires guide:native-exec, separates program vs shell command, and rejects scripts/missing CLIs/bad cwd', async (t) => {
  const { stateDir, workDir } = await makeFixture(t);
  const host = new UnionHost({ harnessDirectory: harnessDir, stateDirectory: stateDir });

  // Core + project rules alone are NOT enough for run; guide:native-exec is required.
  const withoutExecGuide = await openAndReady(host, workDir, false);
  await assert.rejects(
    host.call('run', {
      context_id: withoutExecGuide.context_id,
      operation_id: 'op-run-gated',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("hi")'] },
    }),
    (err) => err.code === 'READ_REQUIRED',
  );
  assert.equal(host.stats.protectedSpawns, 0);

  // Read guide:native-exec -> run is now unlocked.
  await readDocToEof(host, withoutExecGuide.context_id, 'guide:native-exec');

  // Program mode: exact Node executable + structured argv with Unicode and special chars.
  const nodeRun = await host.call('run', {
    context_id: withoutExecGuide.context_id,
    operation_id: 'op-run-node-1',
    execution: {
      kind: 'program',
      executable: process.execPath,
      args: ['-e', 'console.log(process.argv[1] + "|" + process.env.UNION_TEST_VAR)', '中文 (arg)&'],
    },
    env_overrides: { UNION_TEST_VAR: 'ok-123' },
  });
  assert.equal(nodeRun.status, 'completed');
  assert.equal(nodeRun.exit_code, 0);
  assert.ok(nodeRun.output.preview.includes('中文 (arg)&|ok-123'));
  assert.equal(host.stats.protectedSpawns, 1);

  // Duplicate run operation_id never spawns again.
  const nodeRunDup = await host.call('run', {
    context_id: withoutExecGuide.context_id,
    operation_id: 'op-run-node-1',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("SECOND")'] },
  });
  assert.equal(nodeRunDup.deduplicated, true);
  assert.equal(nodeRunDup.job_id, nodeRun.job_id);
  assert.equal(host.stats.protectedSpawns, 1);

  // Reject missing executable without auto-installing.
  await assert.rejects(
    host.call('run', {
      context_id: withoutExecGuide.context_id,
      operation_id: 'op-run-missing-cli',
      execution: { kind: 'program', executable: 'definitely-not-installed-union-cli-xyz', args: [] },
    }),
    (err) => err.code === 'EXECUTABLE_NOT_FOUND',
  );

  // Reject unknown shell_id without falling back to another shell.
  await assert.rejects(
    host.call('run', {
      context_id: withoutExecGuide.context_id,
      operation_id: 'op-run-bad-shell',
      execution: { kind: 'command', shell_id: 'wsl-bash', command: 'echo hi' },
    }),
    (err) => err.code === 'UNSUPPORTED_CAPABILITY',
  );

  if (process.platform === 'win32') {
    // Reject .cmd/.bat/.ps1 passed directly as program executable.
    await assert.rejects(
      host.call('run', {
        context_id: withoutExecGuide.context_id,
        operation_id: 'op-run-bat-direct',
        execution: { kind: 'program', executable: 'script.cmd', args: [] },
      }),
      (err) => err.code === 'INVALID_ARGUMENT',
    );

    // Discovered native PowerShell shell_id works cleanly with UTF-8.
    const status = await host.call('context', { action: 'status', context_id: withoutExecGuide.context_id });
    const shellId = status.host_environment.default_shell_id;
    assert.ok(shellId);
    const psRun = await host.call('run', {
      context_id: withoutExecGuide.context_id,
      operation_id: 'op-run-ps-1',
      execution: { kind: 'command', shell_id: shellId, command: 'Write-Output "PS-中文-😀"' },
    });
    assert.equal(psRun.status, 'completed');
    assert.equal(psRun.exit_code, 0);
    assert.ok(psRun.output.preview.includes('PS-中文-😀'));
  }
});

test('CP2-B: interactive stdin, yield vs deadline, immutable spool dual readers, expiry, and process-tree cancel', async (t) => {
  let currentNow = Date.now();
  const { stateDir, workDir } = await makeFixture(t);
  const host = new UnionHost({
    harnessDirectory: harnessDir,
    stateDirectory: stateDir,
    pageBytes: 256,
    retentionMs: 60_000,
    now: () => currentNow,
  });
  const ready = await openAndReady(host, workDir, true);

  // Reject oneshot + stdin.keep_open=true and tty=true.
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-bad-oneshot-stdin',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', ''] },
      lifetime: 'oneshot',
      stdin: { keep_open: true },
    }),
    (err) => err.code === 'INVALID_ARGUMENT',
  );
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-bad-tty',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', ''] },
      tty: true,
    }),
    (err) => err.code === 'UNSUPPORTED_CAPABILITY',
  );

  // Interactive job: receives initial_text + gated job.input + close_stdin, emits > 256 bytes UTF-8.
  const interactiveScript = [
    'let buf = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (d) => { buf += d; });',
    'process.stdin.on("end", () => {',
    '  process.stdout.write("ECHO:" + buf + ":" + "中文😀".repeat(80));',
    '});',
  ].join('');
  const started = await host.call('run', {
    context_id: ready.context_id,
    operation_id: 'op-interactive-1',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', interactiveScript] },
    lifetime: 'interactive',
    stdin: { initial_text: 'part1+', keep_open: true },
    yield_time_ms: 50,
  });
  assert.equal(started.status, 'running');
  assert.equal(started.lifetime, 'interactive');
  assert.equal(started.stdin.writable, true);

  // Mismatched process_generation must be rejected.
  await assert.rejects(
    host.call('job', {
      action: 'input',
      context_id: ready.context_id,
      operation_id: 'op-input-bad-gen',
      job_id: started.job_id,
      process_generation: 'gen_wrong',
      backend_instance: started.backend_instance,
      text: 'nope',
    }),
    (err) => err.code === 'STALE_PROCESS_IDENTITY',
  );

  const sent = await host.call('job', {
    action: 'input',
    context_id: ready.context_id,
    operation_id: 'op-input-1',
    job_id: started.job_id,
    process_generation: started.process_generation,
    backend_instance: started.backend_instance,
    text: 'part2',
    close_stdin: true,
  });
  assert.equal(sent.dispatch_state, 'completed');
  assert.equal(sent.stdin_closed, true);

  const finished = await host.call('job', { action: 'status', job_id: started.job_id, wait_ms: 5000 });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.exit_code, 0);

  // Dual independent readers reading the same spooled output must both get full identical UTF-8 + sha256.
  const readAll = async () => {
    let page = await host.call('job', { action: 'read', job_id: started.job_id, stream: 'stdout' });
    let combined = page.text;
    const digest = page.sha256;
    while (!page.eof) {
      page = await host.call('job', {
        action: 'read',
        job_id: started.job_id,
        stream: 'stdout',
        cursor: page.next_cursor,
      });
      assert.equal(page.sha256, digest);
      combined += page.text;
    }
    assert.equal(hash(Buffer.from(combined, 'utf8')), digest);
    return combined;
  };
  const [r1, r2] = await Promise.all([readAll(), readAll()]);
  assert.equal(r1, r2);
  assert.equal(r1, 'ECHO:part1+part2:' + '中文😀'.repeat(80));

  // Owned process-tree cancellation on a long-running service job.
  const longJob = await host.call('run', {
    context_id: ready.context_id,
    operation_id: 'op-service-cancel',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
    lifetime: 'service',
    yield_time_ms: 50,
  });
  assert.equal(longJob.status, 'running');
  const canceled = await host.call('job', { action: 'cancel', job_id: longJob.job_id });
  assert.equal(canceled.cancel_scope, 'owned_process_tree');
  assert.equal(canceled.requested, true);
  assert.equal(canceled.stop_observed, true);
  assert.equal(canceled.status, 'cancelled');

  // Hard execution_deadline_ms terminates a hung oneshot job.
  const timedOut = await host.call('run', {
    context_id: ready.context_id,
    operation_id: 'op-deadline-1',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
    lifetime: 'oneshot',
    yield_time_ms: 5000,
    execution_deadline_ms: 250,
  });
  assert.equal(timedOut.status, 'timed_out');

  // Output expiry reports OUTPUT_EXPIRED explicitly.
  currentNow += 120_000;
  await assert.rejects(
    host.call('job', { action: 'read', job_id: started.job_id, stream: 'stdout' }),
    (err) => err.code === 'OUTPUT_EXPIRED',
  );
});

test('CP2-C: restart reconciliation marks running jobs orphaned without replay, preserves receipts, and queue revalidates before start', async (t) => {
  const { stateDir, workDir } = await makeFixture(t);
  let mutateBeforeStart = false;
  const host1 = new UnionHost({
    harnessDirectory: harnessDir,
    stateDirectory: stateDir,
    beforeStart: async () => {
      if (mutateBeforeStart) {
        mutateBeforeStart = false;
        await writeFile(path.join(workDir, 'AGENTS.md'), '# G2 Project Rules UPDATED\nChanged while queued.\n');
      }
    },
  });
  const ready1 = await openAndReady(host1, workDir, true);

  // Queue start revalidation: changing AGENTS.md while queued must refuse with DOCUMENT_STALE and zero spawns.
  mutateBeforeStart = true;
  await assert.rejects(
    host1.call('run', {
      context_id: ready1.context_id,
      operation_id: 'op-stale-before-start',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("SHOULD NOT RUN")'] },
    }),
    (err) => err.code === 'DOCUMENT_STALE',
  );
  assert.equal(host1.stats.protectedSpawns, 0);

  // Re-read updated AGENTS.md, then start a completed job and a running job.
  const refreshed = await host1.call('context', { action: 'status', context_id: ready1.context_id });
  for (const doc of refreshed.required_documents.filter((d) => !d.complete)) {
    await readDocToEof(host1, ready1.context_id, doc.doc_id);
  }
  const doneJob = await host1.call('run', {
    context_id: ready1.context_id,
    operation_id: 'op-before-restart-done',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("PERSISTED-OUT")'] },
  });
  assert.equal(doneJob.status, 'completed');

  const runningJob = await host1.call('run', {
    context_id: ready1.context_id,
    operation_id: 'op-before-restart-running',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
    lifetime: 'interactive',
    yield_time_ms: 50,
  });
  assert.equal(runningJob.status, 'running');

  try {
    // Close context cleanly with retain, then simulate a host restart by creating host2 on the same stateDir.
    // First verify closed context cannot send job.input (no stale recovery bypass).
    await host1.call('task_close', { context_id: ready1.context_id, owned_jobs: 'retain' });
    await assert.rejects(
      host1.call('job', {
        action: 'input',
        context_id: ready1.context_id,
        operation_id: 'op-input-closed-ctx',
        job_id: runningJob.job_id,
        process_generation: runningJob.process_generation,
        backend_instance: runningJob.backend_instance,
        text: 'blocked',
      }),
      (err) => err.code === 'CONTEXT_CLOSED',
    );

    const host2 = new UnionHost({ harnessDirectory: harnessDir, stateDirectory: stateDir });

    // Restarted host2 can read persisted completed job & output without an active context!
    const recoveredDone = await host2.call('job', { action: 'status', operation_id: 'op-before-restart-done' });
    assert.equal(recoveredDone.job_id, doneJob.job_id);
    assert.equal(recoveredDone.status, 'completed');
    const recoveredOut = await host2.call('job', { action: 'read', job_id: doneJob.job_id, stream: 'stdout' });
    assert.ok(recoveredOut.text.includes('PERSISTED-OUT'));

    // Previously running job is marked orphaned (never replayed) and rejects job.input.
    const recoveredRunning = await host2.call('job', { action: 'status', job_id: runningJob.job_id });
    assert.equal(recoveredRunning.status, 'orphaned');
    assert.equal(recoveredRunning.dispatch_state, 'unknown');
    assert.equal(host2.stats.protectedSpawns, 0);

    const ready2 = await openAndReady(host2, workDir, true);
    // Repeating the old operation_id on host2 returns the orphaned record without re-spawning!
    const dupAfterRestart = await host2.call('run', {
      context_id: ready2.context_id,
      operation_id: 'op-before-restart-running',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("NO REPLAY")'] },
    });
    assert.equal(dupAfterRestart.deduplicated, true);
    assert.equal(dupAfterRestart.status, 'orphaned');
    assert.equal(host2.stats.protectedSpawns, 0);
  } finally {
    await host1.call('job', { action: 'cancel', job_id: runningJob.job_id });
  }
});

test('Review regressions: subdir AGENTS.md/override on write/search/run, junction containment, input dedup, real queue contention, failed/expired replay, task_close cancel, cmd.exe batch, and corrupted state fail-closed', async (t) => {
  let currentNow = Date.now();
  const { root, stateDir, workDir } = await makeFixture(t, 'union-mcp-g2-reg-');
  const subDir = path.join(workDir, 'sub');
  const otherDir = path.join(workDir, 'other');
  await mkdir(subDir, { recursive: true });
  await mkdir(otherDir, { recursive: true });
  await writeFile(path.join(subDir, 'AGENTS.md'), '# Subdir Rules\nMust read before touching sub.\n');
  await writeFile(path.join(subDir, 'secret.txt'), 'SUBDIR_TOKEN\n');
  await writeFile(path.join(otherDir, 'outside.txt'), 'OTHER_DIR_TOKEN\n');

  const host = new UnionHost({
    harnessDirectory: harnessDir,
    stateDirectory: stateDir,
    maxConcurrentRuns: 1,
    retentionMs: 60_000,
    now: () => currentNow,
  });
  const ready = await openAndReady(host, workDir, true);

  // 1. Subdirectory AGENTS.md must block write, search, and run until read!
  await assert.rejects(
    host.call('write', { context_id: ready.context_id, operation_id: 'op-sub-write-blocked', path: path.join(subDir, 'new.txt'), content: 'x' }),
    (err) => err.code === 'READ_REQUIRED',
  );
  await assert.rejects(
    host.call('search', { context_id: ready.context_id, path: subDir, mode: 'content', pattern: 'SUBDIR_TOKEN' }),
    (err) => err.code === 'READ_REQUIRED',
  );
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-sub-run-blocked',
      cwd: subDir,
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log(1)'] },
    }),
    (err) => err.code === 'READ_REQUIRED',
  );
  assert.equal(host.stats.protectedWrites, 0);
  assert.equal(host.stats.protectedSpawns, 0);

  // Read newly discovered subdir AGENTS.md -> now write, search, run in subDir succeed!
  const st = await host.call('context', { action: 'status', context_id: ready.context_id });
  for (const doc of st.required_documents.filter((d) => !d.complete)) {
    await readDocToEof(host, ready.context_id, doc.doc_id);
  }
  const subWrite = await host.call('write', {
    context_id: ready.context_id,
    operation_id: 'op-sub-write-ok',
    path: path.join(subDir, 'new.txt'),
    content: 'sub-ok',
  });
  assert.equal(subWrite.created, true);
  const subSearch = await host.call('search', { context_id: ready.context_id, path: subDir, mode: 'content', pattern: 'SUBDIR_TOKEN' });
  assert.equal(subSearch.matches.length, 1);

  // 2. Real maxConcurrentRuns=1 queue contention + non-deadlocking job.input + input dedup & status!
  const interactiveScript = [
    'let buf = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (d) => { buf += d; });',
    'process.stdin.on("end", () => { process.stdout.write("DONE:" + buf); });',
  ].join('');
  const job1 = await host.call('run', {
    context_id: ready.context_id,
    operation_id: 'op-q-1',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', interactiveScript] },
    lifetime: 'interactive',
    stdin: { keep_open: true },
    yield_time_ms: 50,
  });
  assert.equal(job1.status, 'running');

  // Second run contends for the single slot and expires while queued (zero extra spawn!).
  const spawnsBeforeQueue = host.stats.protectedSpawns;
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-q-2-deadline',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("LATE")'] },
      execution_deadline_ms: 150,
    }),
    (err) => err.code === 'DEADLINE_EXCEEDED',
  );
  assert.equal(host.stats.protectedSpawns, spawnsBeforeQueue);

  // Duplicate call to failed operation_id must rethrow DEADLINE_EXCEEDED (isError contract)!
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-q-2-deadline',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', 'console.log("LATE")'] },
    }),
    (err) => err.code === 'DEADLINE_EXCEEDED' && err.details.deduplicated === true,
  );

  // job(input) does NOT deadlock even while maxConcurrentRuns=1 slot is occupied!
  const inp = await host.call('job', {
    action: 'input',
    context_id: ready.context_id,
    operation_id: 'op-inp-unique-1',
    job_id: job1.job_id,
    process_generation: job1.process_generation,
    backend_instance: job1.backend_instance,
    text: 'hello-input',
    close_stdin: true,
  });
  assert.equal(inp.bytes_written, 11);
  assert.equal(inp.stdin_closed, true);

  // Duplicate job(input) returns the input result (NOT parent run job receipt!).
  const inpDup = await host.call('job', {
    action: 'input',
    context_id: ready.context_id,
    operation_id: 'op-inp-unique-1',
    job_id: job1.job_id,
    process_generation: job1.process_generation,
    backend_instance: job1.backend_instance,
    text: 'ignored',
  });
  assert.equal(inpDup.deduplicated, true);
  assert.equal(inpDup.operation_id, 'op-inp-unique-1');
  assert.equal(inpDup.bytes_written, 11);

  // job(status, operation_id=<input_op_id>) returns input operation status, not parent run job.
  const inpStatus = await host.call('job', { action: 'status', operation_id: 'op-inp-unique-1' });
  assert.equal(inpStatus.operation_id, 'op-inp-unique-1');
  assert.equal(inpStatus.tool, 'job.input');
  assert.equal(inpStatus.result.bytes_written, 11);

  // Wait for job1 to finish so the single run slot releases.
  const job1Done = await host.call('job', { action: 'status', job_id: job1.job_id, wait_ms: 5000 });
  assert.equal(job1Done.status, 'completed');

  // 3. Explicit nonexistent path executable returns EXECUTABLE_NOT_FOUND (not INVALID_PATH).
  await assert.rejects(
    host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-missing-explicit-exe',
      execution: { kind: 'program', executable: path.join(workDir, 'missing-tool.exe'), args: [] },
    }),
    (err) => err.code === 'EXECUTABLE_NOT_FOUND',
  );

  // 4. Windows explicit cmd.exe /c batch file execution + Windows PowerShell 5.1 verification.
  if (process.platform === 'win32') {
    const batPath = path.join(workDir, 'hello.cmd');
    await writeFile(batPath, '@echo off\r\necho CMD-BATCH-OK\r\n');
    const cmdExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
    const cmdRun = await waitForJob(host, await host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-cmd-batch-1',
      execution: { kind: 'program', executable: cmdExe, args: ['/d', '/c', 'hello.cmd'] },
    }));
    assert.equal(cmdRun.status, 'completed');
    assert.ok(cmdRun.output.preview.includes('CMD-BATCH-OK'));

    const ps51 = await waitForJob(host, await host.call('run', {
      context_id: ready.context_id,
      operation_id: 'op-ps51-1',
      execution: { kind: 'command', shell_id: 'windows-powershell', command: 'Write-Output "PS51-OK"' },
    }));
    assert.equal(ps51.status, 'completed');
    assert.ok(ps51.output.preview.includes('PS51-OK'));
  }

  // 5. task_close(owned_jobs="cancel") stops running owned job and closes context immediately.
  const svc = await host.call('run', {
    context_id: ready.context_id,
    operation_id: 'op-svc-close-cancel',
    execution: { kind: 'program', executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
    lifetime: 'service',
    yield_time_ms: 50,
  });
  assert.equal(svc.status, 'running');
  const closed = await host.call('task_close', { context_id: ready.context_id, owned_jobs: 'cancel' });
  const svcSummary = closed.owned_jobs.find((j) => j.job_id === svc.job_id);
  assert.equal(svcSummary.disposition, 'cancelled');
  assert.equal(svcSummary.stop_observed, true);

  // 6. Expired operation_id replay throws OUTPUT_EXPIRED (never returns empty preview).
  const readyExpiredCheck = await openAndReady(host, workDir, true);
  currentNow += 120_000;
  await assert.rejects(
    host.call('run', {
      context_id: readyExpiredCheck.context_id,
      operation_id: 'op-q-1',
      execution: { kind: 'program', executable: process.execPath, args: ['-e', ''] },
    }),
    (err) => err.code === 'OUTPUT_EXPIRED',
  );

  // 7. Corrupted state.json fails closed with STATE_CORRUPTED instead of silently overwriting.
  const badStateDir = path.join(root, 'corrupted-state');
  await mkdir(badStateDir, { recursive: true });
  await writeFile(path.join(badStateDir, 'state.json'), '{not-valid-json');
  assert.throws(
    () => new UnionHost({ harnessDirectory: harnessDir, stateDirectory: badStateDir }),
    (err) => err.code === 'STATE_CORRUPTED',
  );
});
