import {previewMode} from './dashboard-preview.js';
import {pruneNotifications} from './work-events.js';
import {cleanupAttachments} from './work-attachments.js';
import {WorkStore} from './work-store.js';
import {dashboardWorkEnabled} from './work-enabled.js';
import {managedWorkSource,invalidateWorkSource} from './work-wake.js';
import {WorkDispatch} from './work-dispatch.js';
import {DashboardMail} from './dashboard-mail.js';
import { DashboardLan, type LanInterface } from './dashboard-lan.js';
import { restartDashboardStack, type DashboardLauncher } from './dashboard-restart.js';
import { uninstallGuard } from './dashboard-uninstall.js';
import { startAutostartChannels } from './dashboard-autostart.js';
import {createDashboardRoutes} from './dashboard-routes.js';
import {readSiteTheme} from './dashboard-preferences.js';
import {sanitizeRequestPreviews} from './telemetry-display-redact.js';
import {DashboardUpdateService,type DashboardUpdates} from './dashboard-updates.js';
import {sendJson,streamTutorial,baseSecurityHeaders,signalTrayShutdown} from './dashboard-http.js';
export {signalTrayShutdown} from './dashboard-http.js';
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import path from 'node:path';
import * as z from 'zod/v4';
import {
  DashboardAuthManager,
  isValidLocalHostHeader,
} from './dashboard-auth.js';
import { DashboardChannelManager } from './dashboard-channels.js';
import { type ServiceController, WindowsServiceController } from './dashboard-services.js';
import { UnionError } from './errors.js';
import { isWithin } from './native.js';
import { TelemetryStore, type RequestStatus } from './telemetry-store.js';

export type DashboardServerOptions = {
  updates?: DashboardUpdates;
  lanInterfaces?: () => Promise<LanInterface[]>;
  port: number;
  repoRoot: string;
  artifactsRoot: string;
  dbPath: string;
  authPath: string;
  autostartPath: string;
  managedServicesPath: string;
  staticDir: string;
  trayStatusPath?: string;
  trayShutdownEventName?: string;
  autoStartChannels?: boolean;
  localRecovery?: boolean;
  onSystemRestart?: (launcher?: DashboardLauncher) => Promise<void>;
  onSystemShutdown?: () => void;
  nodeExecutable?: string;
  services?: ServiceController;
  now?: () => number;
  pruneIntervalMs?: number;
  streamIntervalMs?: number;
};

export type DashboardServerHandle = {
  port: number;
  url: string;
  store: TelemetryStore;
  close(): Promise<void>;
};

function writeAtomicJson(filePath: string, payload: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(payload), { encoding: 'utf8', flush: true });
    renameSync(temp, filePath);
  } finally {
    try { unlinkSync(temp); } catch { /* Consumed by rename. */ }
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export async function serveDashboard(options: DashboardServerOptions): Promise<DashboardServerHandle> {
  const preview=previewMode(options);
  const inspectOnly=process.env.UNION_MCP_WORK_PREVIEW==='1';
  if(inspectOnly&&!preview)throw Error('Invalid isolated preview configuration');
  const isolatedScheduler=!!preview;
  const now = options.now ?? Date.now;
  const store = new TelemetryStore({ dbPath: options.dbPath, now });
  const auth = new DashboardAuthManager(options.authPath, { now });
  const services = options.services ?? new WindowsServiceController();
  const channels = new DashboardChannelManager({
    repoRoot: options.repoRoot,
    artifactsRoot: options.artifactsRoot,
    autostartPath: options.autostartPath,
    managedServicesPath: options.managedServicesPath,
    dbPath: options.dbPath,
    dashboardPort:()=>boundPort,
    invalidateWork:(origin,wakeOnly)=>{if(work)invalidateWorkSource(work.db,origin,wakeOnly)},
    nodeExecutable: options.nodeExecutable,
    store,
    services,
  });

  const staticDir = path.resolve(options.staticDir);
  const trayStatusPath = path.resolve(options.trayStatusPath ?? path.join(path.dirname(options.dbPath), 'tray-status.json'));
  const sseClients = new Set<ServerResponse>();
  let boundPort = options.port;
  let closing: Promise<void> | undefined;
  let lastTrayDigest = '';

  const writeTrayStatus = (force = false) => {
    if (closing) return;
    try {
      const control = store.getControlState();
      const instances = store.refreshLiveInstances(force);
      const channelsById = new Map(store.listChannels().map(ch => [ch.channel_id, ch.name]));
      const contexts = store.listActiveContexts().filter(ctx => ctx.state === 'active');
      const jobs = store.listActiveJobs().filter(job => job.status === 'running' || job.status === 'queued');
      const jobsByContext = new Map<string, number>();
      for (const job of jobs) {
        jobsByContext.set(job.context_id, (jobsByContext.get(job.context_id) ?? 0) + 1);
      }
      const onlineChannelIds = new Set(instances.map(item => item.channel_id));
      const inFlightTools = instances.reduce((sum, item) => sum + item.metrics.in_flight_tools, 0);
      const activeSessions = contexts.slice(0, 16).map(ctx => ({
        context_id: ctx.context_id,
        channel_name: channelsById.get(ctx.channel_id) ?? ctx.channel_id,
        task: ctx.task.slice(0, 80),
        docs_complete: ctx.docs_complete,
        docs_required: ctx.docs_required,
        running_jobs: jobsByContext.get(ctx.context_id) ?? 0,
      }));
      const digest = JSON.stringify([
        control.global_freeze,
        onlineChannelIds.size,
        inFlightTools,
        jobs.length,
        activeSessions,
      ]);
      const ts = now();
      if (!force && digest === lastTrayDigest) {
        // Still refresh heartbeat timestamp roughly every ~6s if unchanged
        try {
          const st = statSync(trayStatusPath);
          if (ts - st.mtimeMs < 6000) return;
        } catch { /* File missing; write now. */ }
      }
      lastTrayDigest = digest;
      writeAtomicJson(trayStatusPath, {
        updated_at: ts,
        dashboard_pid: process.pid,
        dashboard_url: `http://127.0.0.1:${boundPort}`,
        global_freeze: control.global_freeze,
        online_channels: onlineChannelIds.size,
        in_flight_tools: inFlightTools,
        running_jobs: jobs.length,
        active_sessions: activeSessions,
      });
    } catch { /* Best-effort tray status export. */ }
  };

  let lastServiceStatusAt = 0;
  let lastServiceAttemptAt = -Infinity;
  let cachedServices: Awaited<ReturnType<typeof channels.listChannelViews>> | null = null;
  let restarting = false;
  let serviceRefresh: Promise<void> | null = null;
  let refreshAgain = false;
  let serviceRevision = 0;
  const refreshServices = (force = false): void => {
    if (closing || restarting) return;
    if (serviceRefresh) { refreshAgain ||= force; return; }
    if (!force && (now() - lastServiceAttemptAt < 5000 || (cachedServices && now() - lastServiceStatusAt < 5000))) return;
    const revision = serviceRevision;
    lastServiceAttemptAt = now();
    serviceRefresh = channels.listChannelViews().then(result => {
      if (closing) return;
      if (revision !== serviceRevision) { refreshAgain = true; return; }
      cachedServices = result;
      lastServiceStatusAt = now();
    }).catch(() => { /* Retain telemetry even when native inspection fails. */ }).finally(() => {
      serviceRefresh = null;
      if (refreshAgain && !closing) { refreshAgain = false; refreshServices(true); }
      else if (!closing) { void broadcastSnapshot(true); }
    });
  };

  const buildOverview = async () => {
    refreshServices();
    const controlState = store.getControlState();
    const instances = store.listInstances(true);
    const activeContexts = store.listActiveContexts();
    const activeJobs = store.listActiveJobs();
    const downstream = store.listDownstreamConnections();
    const recentCommands = store.listRecentCommands(25);
    const statuses = new Map(cachedServices?.services.map(item => [item.name, item]) ?? []);
    const secrets = new Map(cachedServices?.channels.map(item => [item.channel_id, item.secret_status]) ?? []);
    const history = store.checks.history();
    const channelData = {
        channels: store.listChannels().map(ch => ({
          ...ch,
          ...(ch.managed && { setup_checks: history.get(ch.channel_id) ?? [] }),
          service_names: channels.getServiceNames(ch),
          service_statuses: channels.getServiceNames(ch).flatMap(name => statuses.has(name) ? [statuses.get(name)!] : []),
          secret_status: secrets.get(ch.channel_id) ?? null,
          client_snippet: channels.buildClientSnippet(ch),
        })),
        services: cachedServices?.services ?? [],
      };
    const onlineInstances = instances.filter(item => item.status !== 'offline');
    const onlineChannelIds = new Set(onlineInstances.map(item => item.channel_id));
    const inFlightTools = onlineInstances.reduce((sum, item) => sum + item.metrics.in_flight_tools, 0);
    return {
      timestamp: now(),
      monitoring:store.media.policy(),
      control_state: controlState,
      summary: {
        total_channels: channelData.channels.length,
        online_channels: onlineChannelIds.size,
        online_instances: onlineInstances.length,
        active_sessions: activeContexts.filter(item => item.state === 'active').length,
        in_flight_tools: inFlightTools,
        running_jobs: activeJobs.filter(item => item.status === 'running' || item.status === 'queued').length,
        downstream_connections: downstream.length,
        total_requests: store.countRequests(),
      },
      channels: channelData.channels,
      services: channelData.services,
      services_pending: serviceRefresh !== null,
      instances,
      active_contexts: activeContexts,
      active_jobs: activeJobs,
      active_requests: store.listRequests({status:'running',limit:200}).map(sanitizeRequestPreviews),
      downstream_connections: downstream,
      recent_commands: recentCommands,
    };
  };

  let lastBroadcastDigest = '';
  let broadcastPending = false;
  let broadcastForced = false;

  const broadcastSnapshot = async (force = false) => {
    if (sseClients.size === 0) return;
    if (broadcastPending) { broadcastForced ||= force; return; }
    broadcastPending = true;
    try {
      const overview = await buildOverview();
      const recentRequests = store.listRequests({ limit: 80 }).map(sanitizeRequestPreviews);
      const payload = { ...overview, recent_requests: recentRequests };
      const digest = JSON.stringify([
        overview.control_state.revision,overview.monitoring,
        overview.summary,
        overview.active_requests.map(r => [r.request_id, r.status]),
        overview.instances.map(i => [i.backend_instance, i.status, i.last_heartbeat_at, i.metrics.in_flight_tools, i.http_in_flight]),
        overview.channels.map(c => [c.channel_id, c.paused, c.autostart, c.name,c.config.monitoring, c.service_statuses.map(s => [s.running, s.pid, s.ambiguous, s.ready_port])]),
        recentRequests[0]?.seq ?? 0,
        recentRequests[0]?.status ?? '',
      ]);
      if (!force && digest === lastBroadcastDigest) return;
      lastBroadcastDigest = digest;
      const frame = `event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`;
      for (const client of [...sseClients]) {
        if (client.writableEnded || client.destroyed) {
          sseClients.delete(client);
          continue;
        }
        client.write(frame);
      }
    } catch { /* Keep SSE loop resilient. */ }
    finally {
      broadcastPending = false;
      if (broadcastForced) { broadcastForced = false; void broadcastSnapshot(true); }
    }
  };

  const serveStatic = (reqUrl: URL, res: ServerResponse): void => {
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/' || relPath === '') relPath = '/index.html';
    const candidate = path.resolve(staticDir, '.' + relPath);
    if (!isWithin(candidate, staticDir)) {
      res.writeHead(403, baseSecurityHeaders(false)).end();
      return;
    }
    let target = candidate;
    if (!existsSync(target) || !statSync(target).isFile()) {
      const fallback = path.join(staticDir, 'index.html');
      if (!reqUrl.pathname.startsWith('/assets/') && existsSync(fallback)) {
        target = fallback;
      } else if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        const html = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>Union MCP Dashboard</title></head><body style="font-family:system-ui;background:#090d16;color:#e5eefc;padding:40px"><h1>Union MCP Dashboard</h1><p>UI bundle not built yet. Run <code>npm.cmd run dashboard:build</code>.</p></body></html>';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...baseSecurityHeaders(true) }).end(html);
        return;
      } else {
        res.writeHead(404, baseSecurityHeaders(false)).end();
        return;
      }
    }
    const ext = path.extname(target).toLowerCase();
    if (ext === '.mp4') return streamTutorial(target, res);
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = ext === '.html' && (preview || !work)
      ? readFileSync(target, 'utf8').replace(/<html\b/i, `<html${work ? '' : ' data-work="off"'}${preview ? ` data-preview="${preview}"` : ''}`)
      : readFileSync(target);
    const cache = ext === '.html' || reqUrl.pathname.startsWith('/setup/') ? 'no-cache' : 'public, max-age=31536000, immutable';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cache,
      ...baseSecurityHeaders(ext === '.html'),
    }).end(body);
  };

  const lan = new DashboardLan(() => boundPort, () => {
    const remote = new DashboardAuthManager(options.authPath, { now });
    return (req, res) => { void serve(req, res, remote); };
  }, options.lanInterfaces);
  const lanHandoff = path.join(options.artifactsRoot, 'dashboard', 'lan-update.json');
  const work=dashboardWorkEnabled()?new WorkStore(channels.workDbPath):undefined;
  if(work)channels.flagLegacyWorkProfiles();
  if(work)managedWorkSource.set(work.db,(origin)=>{
    const list=store.listChannels().filter(c=>c.managed&&c.kind==='http_cloudflare'&&
      typeof c.config.public_url==='string'&&(!origin||origin===c.config.public_url));
    if(list.length!==1)return;
    const {public_url,wake_origin,wake_port}=list[0].config;
    if(typeof public_url==='string'&&public_url.startsWith('https://')&&URL.canParse(public_url)&&new URL(public_url).origin===public_url)
      return {public_url,wake_origin,wake_port,restart_required:list[0].config.work_restart_required===true};
  });
  let workRevision=-1;
  const mail=work && new DashboardMail(work.db,path.join(path.dirname(auth.authPath),'mail'));
  const updates=options.updates??new DashboardUpdateService({ ...options,
    onSystemShutdown: options.onSystemShutdown && (() => { lan.close(lanHandoff); options.onSystemShutdown!(); }),
  });
  const uninstall=uninstallGuard();
  const canSchedule=()=>!closing&&!restarting&&!uninstall.busy()&&!existsSync(options.autostartPath+'.update.lock')&&
    !['running','unknown','rollback_failed'].includes(updates.read().job?.status??'');
  let channelOp:Promise<unknown>=Promise.resolve();
  const runChannelMutation=<T>(work:()=>Promise<T>|T):Promise<T>=>{const next=channelOp.then(()=>work(),()=>work());channelOp=next.catch(()=>{});return next;};
  const handleApi=createDashboardRoutes({preview,isolatedScheduler,work,mail,lan,auth,store,channels,updates,canSchedule,runChannelMutation,
    repoRoot:options.repoRoot,artifactsRoot:options.artifactsRoot,port:()=>boundPort,
    overview:()=>buildOverview(),sseClients,invalidateServices:()=>{cachedServices=null;serviceRevision++;refreshServices(true);},
    writeTrayStatus:()=>writeTrayStatus(true),broadcast:()=>{void broadcastSnapshot(true);},
    restart:async report=>{
      restarting = true;
      try { return await restartDashboardStack(options, store, channels, services, report); }
      catch (error) { restarting = false; throw error; }
    },
    signalTrayShutdown:()=>preview ? Promise.resolve(false) : signalTrayShutdown(options.trayShutdownEventName),
    uninstall:removeData=>runChannelMutation(()=>uninstall.run(canSchedule,{...options,removeData,services,
      signalTrayShutdown:()=>preview ? Promise.resolve(false) : signalTrayShutdown(options.trayShutdownEventName)})),
    shutdown:()=>{if(options.onSystemShutdown)options.onSystemShutdown();else void handleClose();}});

  async function serve(req: IncomingMessage, res: ServerResponse, remote?: DashboardAuthManager) {
    if (closing) { res.writeHead(503).end(); return; }
    if (!remote && !isValidLocalHostHeader(req.headers.host, boundPort)) {
      sendJson(res, 403, { code: 'INVALID_HOST', message: 'Host header is not an allowed loopback address.' });
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    } catch {
      sendJson(res, 400, { code: 'INVALID_URL', message: 'Malformed request URL.' });
      return;
    }
    try {
      if (url.pathname === '/api/discovery') {
        const origin = 'https://union-mcp.evanlau1798.com';
        if (remote || req.headers.origin !== origin || !['GET','OPTIONS'].includes(req.method ?? '')) {
          res.writeHead(403).end();
          return;
        }
        res.setHeader('Vary', 'Origin');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Origin', origin);
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'GET');
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
          res.writeHead(204).end();
        } else sendJson(res, 200, {product:'union-mcp', theme:readSiteTheme(auth.authPath)});
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, remote);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(url, res);
      } else {
        res.writeHead(405, { Allow: 'GET, HEAD', ...baseSecurityHeaders(false) }).end();
      }
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof UnionError) {
        const status = error.code === 'PAYLOAD_TOO_LARGE' ? 413
          : error.code === 'CHANNEL_NOT_FOUND' ? 404
            : ['CHANNEL_EXISTS','TUNNEL_IN_USE','PORT_CONFLICT','CHANNEL_RUNNING','CHANNEL_CHANGED','CHANNEL_BUSY','UPDATE_BUSY','UPDATE_NOT_AVAILABLE'].includes(error.code) ? 409
              : ['INVALID_ARGUMENT','INVALID_PATH','INVALID_LANGUAGE'].includes(error.code) ? 400
                : 500;
        sendJson(res, status, { code: error.code, message: error.message, ...error.details });
        return;
      }
      if (error instanceof z.ZodError) {
        sendJson(res, 400, { code: 'INVALID_ARGUMENT', message: 'Request payload failed validation.', issues: error.issues.slice(0, 5) });
        return;
      }
      sendJson(res, 500, { code: 'INTERNAL_ERROR', message: 'Unexpected local dashboard error.' });
    }
  }
  const server = createHttpServer({ requestTimeout: 60_000, headersTimeout: 10_000 }, serve);

  let scheduler:ReturnType<typeof import('./scheduler/runner.js').startScheduler>|undefined;
  try{
    if(work&&!inspectOnly&&preview!=='onboarding')scheduler=(await import('./scheduler/runner.js')).startScheduler(channels.workDbPath,canSchedule,!isolatedScheduler);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, '127.0.0.1', resolve);
    });
  }catch(error){
    scheduler?.close();
    try{await mail?.close()}finally{work?.close();store.close()}
    throw error;
  }
  scheduler?.poll();
  const dispatch=work&&!preview?new WorkDispatch(work):undefined;
  if(!preview)mail?.start();
  boundPort = (server.address() as AddressInfo).port;
  if (!preview&&!options.localRecovery&&existsSync(lanHandoff)) void lan.resume(lanHandoff);
  if (options.autoStartChannels && !inspectOnly && preview !== 'work')
    void startAutostartChannels({ store, channels, isClosing: () => Boolean(closing), canRun: canSchedule, runExclusive: runChannelMutation, onChannelStarted: () => { cachedServices = null; serviceRevision++; refreshServices(true); } });

  // Initial prune, tray status export, and background timers
  const prune=()=>{
    store.prune();
    if(!work)return;
    cleanupAttachments(work.db);
    pruneNotifications(work.db);
    work.media.prune();
  };
  try { prune(); } catch { /* Best-effort startup prune. */ }
  writeTrayStatus(true);
  const pruneTimer = setInterval(() => {
    try { prune(); work?.media.checkpoint(); } catch { /* Best-effort prune. */ }
  }, options.pruneIntervalMs ?? 5 * 60 * 1000);
  pruneTimer.unref?.();

  const streamTimer = setInterval(() => {
    try {
      if(dispatch&&!existsSync(options.autostartPath+'.update.lock'))dispatch.poll();
      const revision=work?.revision();
      if(revision!==undefined&&revision!==workRevision){
        workRevision=revision;
        scheduler?.poll();
        for(const client of sseClients)if(!client.writableEnded&&!client.destroyed)
          client.write('event: work\ndata: '+JSON.stringify({revision})+'\n\n');
      }
    }catch{ /* retry on next tick */ }
    writeTrayStatus(false);
    void broadcastSnapshot(false);
  }, options.streamIntervalMs ?? 900);
  streamTimer.unref?.();

  const pingTimer = setInterval(() => {
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) { sseClients.delete(client); continue; }
      client.write(': ping\n\n');
    }
  }, 15_000);
  pingTimer.unref?.();

  const handleClose = (): Promise<void> => {
    closing ??= (async () => {
      lan.close();
      scheduler?.close();
      clearInterval(pruneTimer);
      clearInterval(streamTimer);
      clearInterval(pingTimer);
      try { unlinkSync(trayStatusPath); } catch { /* Best-effort tray status cleanup. */ }
      for (const client of sseClients) {
        try { client.end(); } catch { /* Ignore close errors. */ }
      }
      sseClients.clear();
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
        server.closeAllConnections();
      });
      await mail?.close();
      await dispatch?.close();
      work?.close();
      store.close();
    })();
    return closing;
  };

  return { port: boundPort, url: `http://127.0.0.1:${boundPort}`, store, close: handleClose };
}
