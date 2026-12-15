import type { McpServer } from '@modelcontextprotocol/server';

export const imageResourceUri = 'ui://union-mcp/images-v2.html';
export const imageToolNames = new Set(['browser_use', 'computer_use', 'mcp', 'job', 'message']);

export function registerImageResource(server: McpServer): void {
  server.registerResource('tool-images', imageResourceUri, {
    mimeType: 'text/html;profile=mcp-app',
    description: 'Display the images in the current tool result.',
  }, async () => ({
    contents: [{
      uri: imageResourceUri,
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: ['data:'] } } },
      text: String.raw`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Tool images</title>
<style>body{margin:0}img{display:block;max-width:100%;height:auto}</style>
<body><main id="images" aria-label="Images returned by Union MCP"></main>
<script>
const images = document.getElementById('images');
const parent = window.parent;
let initialized = false;
const send = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const resize = () => {
  if (initialized) send({ method: 'ui/notifications/size-changed', params: { height: Math.max(1, Math.ceil(images.getBoundingClientRect().height)) } });
};
const observer = new ResizeObserver(resize);
observer.observe(images);
function receive(event) {
  if (event.source !== parent || event.data?.jsonrpc !== '2.0') return;
  const message = event.data;
  if (message.id === 1 && message.result && !initialized) {
    initialized = true;
    send({ method: 'ui/notifications/initialized', params: {} });
    resize();
  }
  if (message.method === 'ui/resource-teardown') {
    initialized = false;
    observer.disconnect();
    window.removeEventListener('message', receive);
    send({ id: message.id, result: {} });
    return;
  }
  if (!initialized || message.method !== 'ui/notifications/tool-result') return;
  images.replaceChildren();
  const content = Array.isArray(message.params?.content) ? message.params.content : [];
  for (const block of content) {
    if (block?.type !== 'image' || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(block.mimeType) ||
        typeof block.data !== 'string' || !block.data) continue;
    const image = document.createElement('img');
    image.alt = 'Image returned by Union MCP';
    image.src = 'data:' + block.mimeType + ';base64,' + block.data;
    image.addEventListener('load', resize);
    image.addEventListener('error', () => { image.alt = 'The returned image could not be displayed.'; resize(); });
    images.append(image);
  }
  resize();
}
window.addEventListener('message', receive);
send({ id: 1, method: 'ui/initialize', params: {
  appInfo: { name: 'union-mcp-images', version: '1.0.0' },
  appCapabilities: { availableDisplayModes: ['inline'] },
  protocolVersion: '2026-01-26'
} });
</script></body></html>`,
    }],
  }));
}
