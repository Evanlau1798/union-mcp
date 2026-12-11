import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess,{execFile} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {UnionHost} from '../dist/host.js';

test('Windows programs request hidden startup by default and allow explicit GUI visibility', {skip:process.platform!=='win32'},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'union-run-gui-')),cwd=path.join(root,'project');let host,context_id;const jobs=[];
 t.after(async()=>{try{if(host){for(const job_id of jobs)await host.call('job',{action:'cancel',job_id});if(context_id)await host.call('task_close',{context_id});await host.shutdown();}}finally{await rm(root,{recursive:true,force:true,maxRetries:5});}});
 await mkdir(cwd);
 const exe=path.join(root,'GuiFixture.exe');
 const source=String.raw`using System;using System.IO;using System.Windows.Forms;using System.Runtime.InteropServices;
class Fixture:Form{
 protected override bool ShowWithoutActivation{get{return true;}}
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
 [STAThread]static void Main(string[] args){var f=new Fixture{Text="Union owned GUI launch test",ShowInTaskbar=false};bool written=false;
 Application.Idle+=delegate{if(!written&&f.IsHandleCreated){written=true;File.WriteAllText(args[0],IsWindowVisible(f.Handle).ToString());}};Application.Run(f);}
}`;
 const config=Buffer.from(JSON.stringify({source,exe}),'utf8').toString('base64');
 const script="$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';$c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+config+"'))|ConvertFrom-Json;Add-Type -TypeDefinition $c.source -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputAssembly $c.exe -OutputType WindowsApplication";
 await promisify(execFile)(path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:15000});
 host=new UnionHost({harnessDirectory:fileURLToPath(new URL('../harness/',import.meta.url)),stateDirectory:path.join(root,'state')});
 const canonicalExe=await realpath(exe);
 const spawn=childProcess.spawn,options=[];childProcess.spawn=(...args)=>{if(args[0]===canonicalExe)options.push(args[2]);return spawn(...args);};syncBuiltinESMExports();
 t.after(()=>{childProcess.spawn=spawn;syncBuiltinESMExports();});
 const opened=await host.call('context',{action:'open',cwd,task:'Explicit owned GUI visibility'});context_id=opened.context_id;
 for(const doc_id of new Set([...opened.required_documents.map(d=>d.doc_id),'guide:native-exec'])){let cursor;do{const page=await host.call('read',{context_id,source:{kind:'document',doc_id},...(cursor?{cursor}:{})});cursor=page.next_cursor;}while(cursor);}
 await assert.rejects(host.call('run',{context_id,operation_id:'shell-show-refused',execution:{kind:'command',shell_id:'not-a-shell',command:'echo forbidden',show_window:true}}),{code:'INVALID_ARGUMENT'});
 async function visible(file){for(let i=0;i<60;i++){try{return await readFile(file,'utf8');}catch{}await delay(50);}throw Error('Owned GUI fixture did not report native visibility');}
 for(const show_window of [undefined,true]){
  const output=path.join(root,show_window?'normal.txt':'hidden.txt');
  const result=await host.call('run',{context_id,operation_id:show_window?'show-gui':'default-hidden',execution:{kind:'program',executable:exe,args:[output],...(show_window?{show_window}: {})},yield_time_ms:250});jobs.push(result.job_id);
  assert.equal(result.status,'running');assert.equal(options.at(-1).windowsHide,!show_window);if(show_window)assert.equal(await visible(output),'True');
 }
 const closed=await host.call('task_close',{context_id});assert.equal(closed.closed,true);context_id=undefined;
});
