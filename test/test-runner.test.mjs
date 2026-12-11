import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readdir,writeFile,rm} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {tmpdir} from 'node:os';
const exec=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url));
test('native GUI and DPAPI suites are serialized while all mode retains every regression exactly once',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'union-test-plan-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const preload=path.join(dir,'record.mjs');
 await writeFile(preload,"import cp from 'node:child_process';import{syncBuiltinESMExports}from'node:module';cp.spawnSync=(_exe,args)=>{console.log(JSON.stringify(args));return{status:0};};syncBuiltinESMExports();");
 const plan=async mode=>{const result=await exec(process.execPath,['--import',pathToFileURL(preload).href,path.join(root,'scripts','run-tests.mjs'),mode],{cwd:root,windowsHide:true});return result.stdout.trim().split(/\r?\n/).map(line=>{const args=JSON.parse(line);return {files:args.filter(arg=>arg.endsWith('.test.mjs')).map(file=>path.basename(file)),concurrency:args.find(arg=>arg.startsWith('--test-concurrency='))};});};
 const fast=(await plan('fast')).flatMap(p=>p.files),opsPlan=await plan('ops'),ops=opsPlan.flatMap(p=>p.files);
 const native=['autostart.test.mjs','daemon-startup.test.mjs','dashboard-dpapi.test.mjs','desktop-range.test.mjs','run-gui.test.mjs','dashboard-api.test.mjs','updater.test.mjs','gate4-daemon.test.mjs','gate2.test.mjs','tray.test.mjs'];
 assert.ok(opsPlan.every(p=>p.concurrency==='--test-concurrency=1'));
 for(const name of native){assert.ok(!fast.includes(name),name+' must not compete in the fast pool');assert.ok(ops.includes(name));}
 const allPlan=await plan('all'),all=allPlan.flatMap(p=>p.files);assert.ok(allPlan.filter(p=>p.files.some(name=>native.includes(name))).every(p=>p.concurrency==='--test-concurrency=1'));
 const expected=(await readdir(path.join(root,'test'))).filter(name=>name.endsWith('.test.mjs')).sort();
 assert.deepEqual([...all].sort(),expected);assert.equal(new Set(all).size,all.length);assert.ok(fast.every(name=>!ops.includes(name)));
});
