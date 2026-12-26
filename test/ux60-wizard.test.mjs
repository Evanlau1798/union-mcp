import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const mock='data:text/javascript,'+encodeURIComponent('export const request=()=>{},clientSettings=()=>true,clientPath=x=>x.trim(),normalizeIssuer=x=>x,normalizeCloudflareTunnelToken=x=>x,label=k=>k;');
async function load(name) {
  const code=readFileSync(new URL('../dashboard-ui/src/onboarding/'+name+'.ts',import.meta.url),'utf8');
  // The persisted-draft unit tests use no IO, UI renderer or networking. Replace only static imports.
  const js=stripTypeScriptTypes(code).replace(/^(\s*import\s+[^;]*?\sfrom\s+)(['"])[^'"]+\2;/gm,(_s,p)=>p+JSON.stringify(mock)+';');
  return import('data:text/javascript,'+encodeURIComponent(js));
}
test('UX60 new-platform exploration preserves a legacy draft and closing a different slot cannot remove it',async()=>{
  const mem=new Map();
  global.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};
  global.sessionStorage={removeItem(){}};
  try {
    const f=await load('flow'), a=f.makeDraft('chatgpt','stdio_openai_tunnel',['platform','route','id'],f.initial());
    global.localStorage.setItem('union-setup-checkpoint-v2',JSON.stringify(a));
    const b=f.makeDraft('gemini','http_cloudflare',['platform','cf_config'],f.initial());
    f.saveCheckpoint(b);
    assert.deepEqual(f.loadCheckpoints([]).map(c=>c.draft.p).sort(),['chatgpt','gemini']);
    f.clearCheckpoint(b);
    assert.deepEqual(f.loadCheckpoints([]).map(c=>c.draft.p),['chatgpt']);
  } finally {delete global.localStorage;delete global.sessionStorage;}
});
test('UX60 cloudflared failure or unknown must never initiate provisioning; explicit and detected paths are supported',async()=>{
  const {verifiedClientForProvision}=await load('cfReceipt');let calls=0;
  const provision=()=>calls++;
  for(const candidate of [null,undefined,'']) {
    const p=await verifiedClientForProvision('',undefined,async()=>candidate);if(p)provision();
  }
  assert.equal(calls,0);
  assert.equal(await verifiedClientForProvision('chosen.exe',null,async()=>assert.fail()),'chosen.exe');
  assert.equal(await verifiedClientForProvision('','found.exe',async()=>assert.fail()),'found.exe');
  assert.equal(await verifiedClientForProvision('',null,async()=>'installed.exe'),'installed.exe');
});
test('UX60 callback summary distinguishes accepted wildcard, exact only, empty, and unverified older channels',async()=>{
  const {callbackMode}=await load('cfReceipt');
  assert.equal(callbackMode(['https://chatgpt.com/connector/oauth/*']),'wildcard');
  assert.equal(callbackMode(['https://chatgpt.com/connector_platform_oauth_redirect']),'exact');
  assert.equal(callbackMode([]),'none');
  assert.equal(callbackMode(undefined),'unknown');
});
