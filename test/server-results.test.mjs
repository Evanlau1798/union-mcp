import { PNG } from 'pngjs';
import { createHash, randomFillSync } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createServer } from '../dist/server-runtime.js';

test('all content results expose a text receipt while preserving provider blocks and errors', async t => {
  let response;
  const server = createServer({ call: async () => response });
  const client = new Client({ name: 'result-contract', version: '1.0.0' });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(remote); await client.connect(local);
  const png = { type: 'image', mimeType: 'image/png', data: 'c3ludGhldGlj' };
  response = {content:[png]};
  const image = await client.callTool({name:'job',arguments:{action:'image',job_id:'synthetic-job'}});
  assert.deepEqual(image.content,[png]);
  assert.equal(image.structuredContent,undefined);
  for (const content of [[png], [], [{ type: 'text', text: 'upstream message' }], [{ type: 'text', text: 'upstream message' }, png]]) {
    response = { content, isError: true, job_id: 'synthetic-job', round_state: 'unknown' };
    const result = await client.callTool({ name: 'job', arguments: { action: 'status', job_id: 'synthetic-job' } });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, { isError: true, job_id: 'synthetic-job', round_state: 'unknown' });
    assert.equal(result.content[0]?.type, 'text', 'clients that only read content need the structured receipt');
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.deepEqual(result.content.slice(1), content);
    assert.equal(response.content, content, 'the provider result must stay intact');
  }
});

test('Ego delivers bounded visual previews on run and status, while image recovers the exact original', async t => {
  const screenshot = new PNG({width:640,height:360});
  randomFillSync(screenshot.data);
  for (let i=0;i<screenshot.data.length;i+=4) {
    if (i < screenshot.data.length/2) screenshot.data.set([128,32,76],i);
    screenshot.data[i+3]=255;
  }
  const raw=PNG.sync.write(screenshot);
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const original={type:'image',mimeType:'image/png',data:raw.toString('base64')};
  const metadata={bytes:raw.length,sha256:hash(raw),mime_type:'image/png'};
  assert.ok(raw.length>216942);
  const server=createServer({call:async (_,args)=>args.action==='image'?{content:[original]}:{
    round_state:'completed',attachments_available:true,images:[metadata,metadata],content:[original,original],
  }});
  const client=new Client({name:'vision',version:'1.0.0'});
  const [local,remote]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close()});
  await server.connect(remote);await client.connect(local);
  for(const [name,args] of [['browser_use',{action:'run',operation_id:'vision',context_id:'ctx',provider_instance_id:'provider',
      target:{kind:'new',name:'vision'},source:'await captureImage(page)'}],['job',{action:'status',job_id:'vision'}]]){
    const res=await client.callTool({name,arguments:args});
    const images=res.content.filter(b=>b.type==='image').map(b=>Buffer.from(b.data,'base64'));
    assert.equal(images.length,2);
    assert.ok(images[0].length+images[1].length<=180*1024,'large PNGs must fit the combined inline budget');
    const preview=PNG.sync.read(images[0]);
    assert.deepEqual([...preview.data.subarray(0,4)],[128,32,76,255]);
    assert.deepEqual(res.structuredContent.images,[metadata,metadata]);
    assert.equal(res.structuredContent.image_previews[0].sha256,hash(images[0]));
    assert.equal(res.structuredContent.image_previews[0].width,preview.width);
    assert.equal(res.structuredContent.image_previews[0].original_width,640);
    assert.deepEqual(JSON.parse(res.content[0].text),res.structuredContent);
  }
  const res=await client.callTool({name:'job',arguments:{action:'image',job_id:'vision'}});
  assert.deepEqual(res.content,[original]);
});
