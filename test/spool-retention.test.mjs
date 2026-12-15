import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DurableStore } from '../dist/store.js';

test('expired streams stop being inspected after cleanup, retry failed removals and preserve receipts', t => {
  const dir = mkdtempSync(path.join(tmpdir(),'union-expiry-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let time = 0;
  const open = () => new DurableStore({stateDirectory:dir,backendInstance:'a',retentionMs:50,now:()=>time});
  const store = open();
  const job = store.createJob({jobId:'j',owner:'a',outputId:'o',operationId:'op',backendInstance:'a'});
  const { stdout, stderr } = job.spool_files;
  time = 100;
  store.cleanupExpiredSpools();
  assert.ok(existsSync(stdout));
  assert.deepEqual(store.listActiveJobs('a'),[job]);
  store.updateJob('j',{status:'completed'});
  assert.deepEqual(store.listActiveJobs('a'),[]);
  rmSync(stderr);
  mkdirSync(stderr);
  time = 151;
  store.cleanupExpiredSpools();
  assert.ok(!existsSync(stdout));
  rmdirSync(stderr);
  time += 61000;
  store.cleanupExpiredSpools();
  const restored = open();
  restored.cleanupExpiredSpools();
  const record = restored.getJob('a','j');
  assert.equal(record.status,'completed');
  let lookups = 0;
  record.spool_files = new Proxy(record.spool_files,{get(target,key){ lookups++;return target[key]; }});
  for (let i=0;i<20;i++){ time+=1000; restored.cleanupExpiredSpools(); }
  assert.equal(lookups,0);
});

test('a corrupt expiry cannot cause cleanup to discard output on restart', t => {
  const stateDirectory = mkdtempSync(path.join(tmpdir(),'union-bad-expiry-'));
  t.after(()=>rmSync(stateDirectory,{recursive:true,force:true}));
  const open = () => new DurableStore({stateDirectory,backendInstance:'a'});
  const store = open();
  const job = store.createJob({jobId:'j',owner:'a',outputId:'o',operationId:'op',backendInstance:'a'});
  store.updateJob('j',{status:'completed'});
  const file = path.join(stateDirectory,'state.json');
  const state = JSON.parse(readFileSync(file));
  delete state.jobs.j.expires_at;
  writeFileSync(file,JSON.stringify(state));
  assert.throws(open,{code:'STATE_CORRUPTED'});
  assert.ok(existsSync(job.spool_files.stdout));
});
