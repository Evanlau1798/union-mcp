import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync,existsSync,copyFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {rewriteTunnel} from '../scripts/portable-update.mjs';

test('Tunnel Client launches the portable stdio command from a Windows directory with spaces',{skip:!process.env.UNION_TEST_TUNNEL && !(process.platform==='win32' && process.env.GITHUB_ACTIONS==='true')},async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'union tunnel '));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:300}));
  const app=path.join(root,'versions','a'.repeat(40),'runtime');
  mkdirSync(path.join(app,'scripts'),{recursive:true});
  mkdirSync(path.join(app,'dist'));
  copyFileSync(process.execPath,path.join(app,'node.exe'));
  copyFileSync('scripts/profile.mjs',path.join(app,'scripts/profile.mjs'));
  const profile=path.join(root,'start-stdio.ps1');
  writeFileSync(profile,"& 'node.exe' '"+path.join(app,'dist/server.js')+"'");
  writeFileSync(path.join(app,'dist/server.js'),"process.stdin.on('data',d=>{for(const l of d.toString().trim().split('\\n')){const q=JSON.parse(l);if(q.id!=null)console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result:q.method==='initialize'?{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[]}}))}})");
  const yaml='command: '+JSON.stringify('"C:/Windows/powershell.exe" -NoProfile -File "'+profile+'"');
  const command=JSON.parse(rewriteTunnel(yaml,profile,app).slice(9));
  const url=path.join(root,'ready.json');
  const exe=process.env.UNION_TEST_TUNNEL??await (await import('../dist/dashboard-tunnels.js')).installTunnel(root,'openai');
  const child=spawn(exe,['dev','proxy','--backend','go','--url-file',url,'--readiness-timeout','6s','--mcp-command',command],{cwd:root,windowsHide:true});
  let log='';
  for(const pipe of [child.stdout,child.stderr])pipe.on('data',d=>log+=d);
  try{
    for(let i=0;i<100 && child.exitCode===null&&!existsSync(url);i++)await delay(100);
    assert.ok(existsSync(url),log.slice(-1300));
  }finally{
    if(child.exitCode===null){const done=once(child,'exit');child.kill();await done;}
    await delay(500);
  }
});
