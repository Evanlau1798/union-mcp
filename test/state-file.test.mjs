import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StateFile } from '../dist/state-file.js';

test('a killed writer releases its lock while an active writer remains protected', { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'union-state-crash-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'state.json');
  const state = new StateFile(filename); state.load(); state.write('committed receipt');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    import {StateFile} from ${JSON.stringify(new URL('../dist/state-file.js', import.meta.url).href)};
    const write=fs.writeFileSync;
    fs.writeFileSync=(file,...args)=>{write(file,...args);if(typeof file==='string'&&file.endsWith('.tmp')){
      process.stdout.write('before-replace');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
    }};
    syncBuiltinESMExports();const state=new StateFile(${JSON.stringify(filename)});state.load();state.write('not committed');
  `], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  });
  assert.match(String((await once(child.stdout, 'data'))[0]), /before-replace/);
  const active = new StateFile(filename); active.load();
  assert.throws(() => active.write('cannot steal active lock'), { code: 'STATE_CONFLICT' });
  const exited = once(child, 'exit'); child.kill(); await exited;
  const restarted = new StateFile(filename);
  assert.equal(restarted.load(), 'committed receipt');
  assert.doesNotThrow(() => restarted.write('next committed receipt'), 'a dead writer must not block future durable operations');
  assert.equal(await readFile(filename, 'utf8'), 'next committed receipt');
});

test('legacy lock migration preserves live or unknown owners and recovers a proven dead owner', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'union-state-legacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'state.json');
  const state = new StateFile(filename); state.load();
  for (const owner of [String(process.pid), '', 'not-a-pid']) {
    await writeFile(filename + '.lock', owner);
    assert.throws(() => state.write('must not steal'), { code: 'STATE_CONFLICT' });
    assert.equal(await readFile(filename + '.lock', 'utf8'), owner);
  }
  const child = spawn(process.execPath, ['-e', ''], { windowsHide: true });
  await once(child, 'exit');
  await writeFile(filename + '.lock', String(child.pid));
  assert.doesNotThrow(() => state.write('recovered legacy state'));
  assert.equal(await readFile(filename, 'utf8'), 'recovered legacy state');
  await assert.rejects(readFile(filename + '.lock'), { code: 'ENOENT' });
});

test('a lock-handle close error cannot turn an already committed state write into a rollback', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'union-committed-state-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'state.json');
  const state = new StateFile(filename);
  const original = DatabaseSync.prototype.close;
  const close = t.mock.method(DatabaseSync.prototype, 'close', function () {
    original.call(this);
    throw Error('Injected post-commit lock handle close error');
  });
  try { assert.doesNotThrow(() => state.write('first committed state')); }
  finally { close.mock.restore(); }
  assert.equal(close.mock.callCount(), 1, 'the injected close failure must actually occur');
  assert.equal(await readFile(filename, 'utf8'), 'first committed state');
  await assert.rejects(readFile(filename + '.lock'), { code: 'ENOENT' });
  state.write('second committed state');
  assert.equal(await readFile(filename, 'utf8'), 'second committed state');
});
