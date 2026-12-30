import { recordHandshake,timingEnabled } from './work-timing.js';
import { beginBotRpc, describeBotRpc, rpcArrival } from './bot-rpc-timing.js';
import { join } from 'node:path';
import { bindLegacyOwner,botRequest,connectionIssue,paired,connections } from './work-connections.js';
import { readFileSync } from 'node:fs';
import { sha256 } from './documents.js';
import { createServer as createHttpServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { accessKeys, accessOwner, authorized, connectorProof, type HttpConfig } from './http-access.js';
import { openWorkEvents } from './work-events.js';
import { startWake } from './work-wake.js';
import { workEnabled } from './work-enabled.js';
import { type UnionHost } from './host.js';
import { type HostObserver } from './host-observer.js';
import { createHost, createServer } from './server-runtime.js';

const maxRequestBodySize = 8 * 1024 * 1024;
type HttpExchange = { close(): Promise<void> };
export async function serveHttp(host: UnionHost, config: HttpConfig, observer?: HostObserver) {
  const loadKeys = accessKeys(config);
  let closing: Promise<void> | undefined;
  const events = workEnabled() ? openWorkEvents(accessOwner(config), () => {
    if (!closing) loadKeys.prefetch();
  }) : undefined;
  if(events){
    connections(events.db);
    const legacy=events.db.prepare(`SELECT id FROM work_connections LEFT JOIN work_identity USING(id)
      WHERE origin=? AND paired_at IS NOT NULL AND account IS NULL`).all(config.public_url);
    for(const {id} of legacy)try{
      const key=sha256(String(id));
      const log=JSON.parse(readFileSync(join(config.state_directory,'bots',key,'state.json'),'utf8'));
      const entries=Object.values(log.operations) as {owner:string}[];
      const owner=accessOwner(config);
      if(entries.length&&entries.every(x=>x.owner===owner+':'+key))bindLegacyOwner(events.db,String(id),owner);
    }catch{ /* No historical identity evidence. Require the original connector proof. */ }
  }
  const bots=new Map<string,UnionHost>();
  const sweep=events && setInterval(()=>{
    for(const [key,child] of bots)try{
      if(!paired(events.db,child.bot!.actor,key,child.bot!.generation)){
        bots.delete(key);
        void host.detachBot(child,true).catch(()=>console.error('union-mcp: Bot cleanup failed.'));
      }
    }catch{ /* Retry after the current database writer completes. */ }
  },2000).unref();
  const active = new Map<AbortController, HttpExchange | undefined>();
  const server = createHttpServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (incoming, outgoing) => {
    const arrived = rpcArrival();
    if (closing) { outgoing.writeHead(503).end(); return; }
    let connection: HttpExchange | undefined;
    const abort = new AbortController();
    active.set(abort, undefined);
    observer?.setHttpInFlight(active.size);
    outgoing.once('close', () => { if (!outgoing.writableFinished) abort.abort(); });
    try {
      const id=/^\/bots\/([a-f0-9]{48})\/mcp$/.exec(incoming.url??'')?.[1];
      if (incoming.url !== '/mcp' && !(id && events)) { outgoing.writeHead(404).end(); return; }
      const timing = id && arrived !== undefined ? beginBotRpc(arrived, outgoing) : undefined;
      const validHost = [new URL(config.public_url).host, `127.0.0.1:${config.port}`].includes(incoming.headers.host ?? '');
      const origin = incoming.headers.origin;
      const denied=!validHost?'HOST_REJECTED':origin!==undefined&&origin!==config.public_url?'ORIGIN_REJECTED':
        !await authorized(incoming.headers['cf-access-jwt-assertion'], config, loadKeys)?'ACCESS_REJECTED':undefined;
      if (denied) {
        observer?.recordHttpAuthFailure();
        if(id&&events)connectionIssue(events.db,id,denied);
        outgoing.writeHead(403).end(); return;
      }
      if (timing) timing.access_verified = Date.now();
      if (incoming.method !== 'POST') { outgoing.writeHead(405, { Allow: 'POST' }).end(); return; }
      let size = 0;
      const pieces: Buffer[] = [];
      for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxRequestBodySize) { outgoing.writeHead(413).end(); incoming.resume(); return; }
        pieces.push(chunk);
      }
      if (abort.signal.aborted) return;
      const headers = new Headers();
      for (const key of ['accept', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name']) {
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
      if (timing) timing.body_parsed = Date.now();
      let target=host, actor:string|undefined,guard:(()=>boolean)|undefined;
      let claim:((code:string)=>boolean)|undefined;
      if(id && events){
        const proof=connectorProof(incoming.headers['cf-access-jwt-assertion'] as string,config),owner=accessOwner(config);
        const bot=botRequest(events.db,id,config.public_url,proof,owner);
        if(bot?.claimable&&body?.method==='tools/call'&&body.params?.name==='context'&&body.params?.arguments?.action==='claim')
          claim=code=>!!botRequest(events.db,id,config.public_url,proof,owner,code)?.claimed;
        if(timing){
          timing.start=Date.now();
          timing.actor=bot?.actor;
          describeBotRpc(timing,body?.method,body?.params?.name,host.tools);
          if(bot?.confirmed){
            timing.bot_verified=timing.start;
            timing.identity={actor:bot.actor,id,generation:bot.generation};
          }
        }
        if(!bot||(!bot.confirmed&&!claim&&!['initialize','notifications/initialized','server/discover','tools/list','events/list','ping'].includes(body?.method))){
          if(bot)connectionIssue(events.db,id,'PAIRING_REQUIRED');
          outgoing.writeHead(403).end();return;
        }
        actor=bot.actor;
        guard=()=>bot.confirmed&&paired(events.db,bot.actor,id,bot.generation);
        const method=body?.method;
        if(timingEnabled()&&(method==='server/discover'||method==='initialize')){
          const start=Date.now();
          outgoing.once('finish',()=>recordHandshake(events.db,bot.actor,id,bot.generation,bot.confirmed,method,start,outgoing.statusCode));
        }
        if(bot.confirmed){
          let child=bots.get(id);
          if(child&&child.bot?.generation!==bot.generation){
            bots.delete(id);
            void host.detachBot(child,true).catch(()=>console.error('union-mcp: Bot cleanup failed.'));
            child=undefined;
          }
          if(!child){
            const key=sha256(bot.generation?id+':'+bot.generation:id);
            child=createHost({owner:accessOwner(config)+':'+key,stateDirectory:join(config.state_directory,'bots',key)},{...bot,guard});
            host.attachBot(child);
            bots.set(id,child);
          }
          target=child;
        }
      }
      const request = new Request(config.public_url + incoming.url, {
        method: 'POST', headers, signal: abort.signal,
      });
      const legacy = await isLegacyRequest(request, body, { maxRequestBodySize });
      if (abort.signal.aborted) return;
      if(target.bot&&guard&&!guard()){outgoing.writeHead(403).end();return}
      const factory = () => {
        abort.signal.throwIfAborted();
        if (target.bot && guard && !guard()) throw new Error('Bot connection revoked');
        const mcp = createServer(target,abort.signal,!!actor,claim,timing);
        events?.register(mcp,abort.signal,actor,guard);
        return mcp;
      };
      const progress = body?.params?._meta?.progressToken !== undefined;
      let response: Response;
      if (legacy) {
        // Keep the established stateless JSON/SSE behavior for 2025 clients.
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined, enableJsonResponse: !progress, maxRequestBodySize,
        });
        connection = transport;
        active.set(abort, connection);
        await factory().connect(transport);
        if(target.bot&&guard&&!guard()){outgoing.writeHead(403).end();return}
        if (timing) timing.dispatched = Date.now();
        response = await transport.handleRequest(request, { parsedBody: body });
      } else {
        const handler = createMcpHandler(factory, { legacy: 'reject', maxRequestBodySize,
          responseMode: progress ? 'sse' : 'auto' });
        connection = handler;
        active.set(abort, connection);
        if (timing) timing.dispatched = Date.now();
        response = await handler.fetch(request, { parsedBody: body });
      }
      if (timing) timing.responded = Date.now();
      if(target.bot&&guard&&!guard()){outgoing.writeHead(403).end();return}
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
  } catch (error) { clearInterval(sweep);events?.close(); throw error; }
  const stopWake=events&&await startWake(events.db).catch(()=>{
    console.error('union-mcp: Work wake listener unavailable.');
  });
  return { close: () => {
    closing ??= (async () => {
      const drained = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      for (const abort of active.keys()) abort.abort();
      clearInterval(sweep);
      await stopWake?.();
      server.closeAllConnections();
      await Promise.all([drained, ...[...active.values()].map(connection => connection?.close())]);
      events?.close();
      await Promise.all([...bots.values()].map(child=>host.detachBot(child)));
    })();
    return closing;
  } };
}
