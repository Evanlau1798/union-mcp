import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installTunnel } from '../dist/dashboard-tunnels.js';
import { DashboardChannelManager } from '../dist/dashboard-channels.js';

test('channel detection finds the configured Ego CLI, the onboarding junction and quoted PATH without running binaries', {skip:process.platform!=='win32'}, t=>{
  const root=mkdtempSync(path.join(tmpdir(),'union-clients-'));
  const previous={USERPROFILE:process.env.USERPROFILE,PATH:process.env.PATH,UNION_EGO_BROWSER_EXECUTABLE:process.env.UNION_EGO_BROWSER_EXECUTABLE};
  t.after(()=>{
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
    rmSync(root,{recursive:true,force:true});
  });
  const bin=path.join(root,'local bin');
  const cli=path.join(bin,'ego-browser.exe');
  const home=path.join(root,'.local','share','ego');
  const active=path.join(home,'active_version_dir');
  const configured=path.join(root,'ego-browser.exe');
  mkdirSync(bin);
  mkdirSync(home,{recursive:true});
  Object.assign(process.env,{USERPROFILE:root,PATH:`.;relative;"${bin}"`,UNION_EGO_BROWSER_EXECUTABLE:configured});
  const manager=new DashboardChannelManager({repoRoot:root,artifactsRoot:root,dbPath:path.join(root,'test.db'),
    managedServicesPath:path.join(root,'managed.json'),autostartPath:path.join(root,'startup.json')});
  writeFileSync(cli,'fixture');
  writeFileSync(path.join(bin,'tunnel-client.exe'),'not a pinned release');
  writeFileSync(path.join(bin,'cloudflared.exe'),'not a pinned release');
  assert.equal(manager.tunnelClients().ego,cli);
  assert.equal(manager.tunnelClients().ego_status,'installed');
  assert.notEqual(manager.tunnelClients().openai,path.join(bin,'tunnel-client.exe'));
  assert.notEqual(manager.tunnelClients().cloudflared,path.join(bin,'cloudflared.exe'));
  symlinkSync(bin,active,'junction');
  assert.equal(manager.tunnelClients().ego,path.join(active,'ego-browser.exe'));
  writeFileSync(configured,'fixture');
  assert.equal(manager.tunnelClients().ego,configured);
  process.env.UNION_EGO_BROWSER_EXECUTABLE=path.join(bin,'tunnel-client.exe');
  assert.equal(manager.tunnelClients().ego,path.join(active,'ego-browser.exe'));
  rmSync(cli);
  mkdirSync(cli);
  assert.equal(manager.tunnelClients().ego,null);
  assert.equal(manager.tunnelClients().ego_status,'unknown','bad path or incomplete installation should not cause an install prompt');
  rmSync(cli,{recursive:true});
  rmSync(home,{recursive:true});
  delete process.env.UNION_EGO_BROWSER_EXECUTABLE;
  assert.equal(manager.tunnelClients().ego_status,'missing');
  process.env.UNION_EGO_BROWSER_EXECUTABLE=path.join(root,'missing','ego-browser.exe');
  assert.equal(manager.tunnelClients().ego_status,'unknown');
});

test('tunnel installer rejects unknown sources and tampered packages before writing an executable',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'union-tunnels-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let hits=0;
  const request=async url=>{
    hits++;
    assert.match(url,/^https:\/\/github.com\/cloudflare\/cloudflared\/releases\/download\//);
    return new Response('invalid');
  };
  await assert.rejects(installTunnel(dir,'__proto__',request));
  assert.equal(hits,0);
  await assert.rejects(installTunnel(dir,'cloudflared',request),/integrity/);
  assert.equal(hits,1);
  assert.deepEqual(readdirSync(dir),[]);
});
