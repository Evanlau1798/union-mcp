import { createServer as createHttpServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { accessKeys, accessOwner, authorized, type HttpConfig } from './http-access.js';
import { openWorkEvents } from './work-events.js';
import { type UnionHost } from './host.js';
import { type HostObserver } from './host-observer.js';
import { createServer } from './server-runtime.js';

export async function serveHttp(host: UnionHost, config: HttpConfig, observer?: HostObserver) {
  const loadKeys = accessKeys(config);
  const events = openWorkEvents(accessOwner(config));
  const active = new Map<AbortController, WebStandardStreamableHTTPServerTransport | undefined>();
  let closing: Promise<void> | undefined;
  const server = createHttpServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (incoming, outgoing) => {
    if (closing) { outgoing.writeHead(503).end(); return; }
    let connection: WebStandardStreamableHTTPServerTransport | undefined;
    const abort = new AbortController();
    active.set(abort, undefined);
    observer?.setHttpInFlight(active.size);
    outgoing.once('close', () => { if (!outgoing.writableFinished) abort.abort(); });
    try {
      if (incoming.url !== '/mcp') { outgoing.writeHead(404).end(); return; }
      const validHost = [new URL(config.public_url).host, `127.0.0.1:${config.port}`].includes(incoming.headers.host ?? '');
      const origin = incoming.headers.origin;
      if (!validHost || (origin !== undefined && origin !== config.public_url) ||
        !await authorized(incoming.headers['cf-access-jwt-assertion'], config, loadKeys)) {
        observer?.recordHttpAuthFailure();
        outgoing.writeHead(403).end(); return;
      }
      if (incoming.method !== 'POST') { outgoing.writeHead(405, { Allow: 'POST' }).end(); return; }
      let size = 0;
      const pieces: Buffer[] = [];
      for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) { outgoing.writeHead(413).end(); incoming.resume(); return; }
        pieces.push(chunk);
      }
      if (abort.signal.aborted) return;
      const headers = new Headers();
      for (const key of ['accept', 'content-type', 'mcp-protocol-version']) {
        if (typeof incoming.headers[key] === 'string') headers.set(key, incoming.headers[key]);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(pieces).toString('utf8')); }
      catch {
        outgoing.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' },
        }));
        return;
      }
      connection = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined, enableJsonResponse: body?.params?._meta?.progressToken === undefined,
        maxRequestBodySize: 8 * 1024 * 1024,
      });
      active.set(abort, connection);
      const mcp = createServer(host, abort.signal);
      events?.register(mcp, abort.signal);
      await mcp.connect(connection);
      const request = new Request(config.public_url + '/mcp', {
        method: 'POST', headers, signal: abort.signal,
      });
      const response = await connection.handleRequest(request, { parsedBody: body });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), outgoing);
      else outgoing.end();
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    } finally { active.delete(abort); observer?.setHttpInFlight(active.size); await connection?.close(); }
  });
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(config.port, '127.0.0.1', resolve));
  } catch (error) { events?.close(); throw error; }
  return { close: () => {
    closing ??= (async () => {
      const drained = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      for (const abort of active.keys()) abort.abort();
      events?.close();
      server.closeAllConnections();
      await Promise.all([drained, ...[...active.values()].map(connection => connection?.close())]);
    })();
    return closing;
  } };
}
