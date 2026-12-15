import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installTunnel } from '../dist/dashboard-tunnels.js';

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
