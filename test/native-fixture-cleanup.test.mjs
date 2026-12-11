import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
test('native range fixture removes its owned directory even when compilation fails before child launch',{skip:process.platform!=='win32'},async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'union-native-cleanup-'));t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
 const preload=path.join(dir,'fail-compiler.mjs');
 await writeFile(preload,"import cp from 'node:child_process';import{promisify}from'node:util';import{syncBuiltinESMExports}from'node:module';const fail=()=>{};fail[promisify.custom]=async()=>{throw Error('Synthetic compiler failure');};cp.execFile=fail;syncBuiltinESMExports();");
 const root=fileURLToPath(new URL('../',import.meta.url));let outcome;
 const env={...process.env,TEMP:dir,TMP:dir};delete env.NODE_TEST_CONTEXT;
 try{const result=await promisify(execFile)(process.execPath,['--import',pathToFileURL(preload).href,'--test',path.join(root,'test','desktop-range.test.mjs')],{cwd:root,windowsHide:true,env,timeout:10000});assert.fail('Compiler failure must fail the nested test: '+result.stdout);}
 catch(error){outcome=error;}
 assert.equal(outcome.code,1);assert.match(outcome.stdout,/Synthetic compiler failure/);
 assert.deepEqual((await readdir(dir)).filter(name=>name.startsWith('union-range-')),[],'failed compilation must not leave an owned fixture directory');
});
