import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('../', import.meta.url));

test('image-producing MCP tools expose a local viewer that renders only the current host result', async t => {
  const artifacts = path.join(root, '.artifacts');
  await mkdir(artifacts, { recursive: true });
  const state = await mkdtemp(path.join(artifacts, 'g7-image-ui-'));
  const client = new Client({ name: 'image-ui-regression', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await rm(state, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'dist/server.js')],
    cwd: root,
    env: { UNION_MCP_TELEMETRY: 'off', UNION_MCP_STATE_DIR: state },
    stderr: 'inherit',
  }));
  const catalog = await client.listTools();
  assert.equal(catalog.tools.length, 22);
  const imageTools = catalog.tools.filter(tool => ['browser_use', 'computer_use', 'mcp', 'job', 'message'].includes(tool.name));
  const uri = imageTools[0]._meta?.ui?.resourceUri;
  assert.match(uri ?? '', /^ui:\/\//, 'a native PNG needs a user-visible image resource');
  for (const tool of imageTools) assert.equal(tool._meta.ui.resourceUri, uri);
  assert.equal(catalog.tools.find(tool => tool.name === 'run')._meta?.ui?.resourceUri, undefined);

  const resource = await client.readResource({ uri });
  const html = resource.contents[0];
  assert.equal(html.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(html._meta.ui.csp.connectDomains, []);
  assert.deepEqual(html._meta.ui.csp.resourceDomains, ['data:'],
    'hosts that do not implicitly allow data URLs need the embedded image scheme declared');
  await assert.rejects(client.readResource({ uri: 'ui://union-mcp/private-file.html' }));

  const script = html.text.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'the viewer must include its own code without fetching a remote script');
  const listeners = new Map();
  const sent = [];
  const images = { children: [], replaceChildren(...nodes) { this.children = nodes; }, append(node) { this.children.push(node); },
    getBoundingClientRect() { return { height: this.children.length * 120 }; } };
  const parent = { postMessage(message) { sent.push(message); } };
  const window = {
    parent,
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const document = {
    body: { scrollHeight: 480 },
    getElementById() { return images; },
    createElement(tagName) { return { tagName, style: {}, events: {}, addEventListener(name, listener) { this.events[name] = listener; } }; },
  };
  runInNewContext(script, {
    window, document,
    ResizeObserver: class { constructor(callback) { this.callback = callback; } observe() { this.callback(); } disconnect() {} },
  });
  const receive = (message, source = parent) => listeners.get('message')?.({ source, data: { jsonrpc: '2.0', ...message } });
  assert.equal(sent[0].method, 'ui/initialize');
  receive({ id: sent[0].id, result: { protocolVersion: '2026-01-26' } });
  assert.ok(sent.some(message => message.method === 'ui/notifications/initialized'));
  const height = () => sent.filter(message => message.method === 'ui/notifications/size-changed').at(-1)?.params.height;
  assert.equal(height(), 1, 'initialization must collapse an empty viewer even before a tool result arrives');
  receive({ method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'No image in this result' }] } });
  assert.equal(height(), 1, 'an empty viewer must not retain the host iframe viewport height');
  const png = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  const output = { method: 'ui/notifications/tool-result', params: { content: [png] } };
  receive(output, {});
  assert.equal(images.children.length, 0, 'other frames cannot supply image results');
  receive(output);
  assert.equal(images.children.length, 1);
  assert.equal(images.children[0].src, 'data:image/png;base64,' + png.data);
  assert.ok(images.children[0].alt);
  assert.equal(height(), 120, 'measure content rather than the viewport floor');
  const displayedImage = images.children[0];
  receive({ method: 'ui/notifications/tool-result', params: { structuredContent: { status: 'completed' } } });
  assert.equal(images.children.length, 0);
  assert.equal(height(), 1, 'a content-less result must clear and shrink an earlier image');
  receive({ method: 'ui/notifications/tool-result', params: { content: [{ ...png, mimeType: 'image/svg+xml' }] } });
  assert.equal(images.children.length, 0, 'executable formats must not become a viewer image');
  receive({ method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: '<img src="https://example.invalid/private">' }] } });
  assert.equal(images.children.length, 0, 'tool text stays text rather than creating remote image requests');
  receive({ id: 9, method: 'ui/resource-teardown', params: {} });
  assert.ok(sent.some(message => message.id === 9 && message.result));
  receive(output);
  assert.equal(images.children.length, 0, 'a torn-down viewer cannot receive later results');
  const messagesAfterTeardown = sent.length;
  displayedImage.events.load();
  displayedImage.events.error();
  assert.equal(sent.length, messagesAfterTeardown, 'late image callbacks must not send messages after teardown');
});
