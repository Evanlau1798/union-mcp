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
