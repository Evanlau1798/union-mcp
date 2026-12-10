import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import * as z from 'zod/v4';
import {
  DashboardAuthManager,
  isValidLocalHostHeader,
  verifyMutationHeaders,
} from './dashboard-auth.js';
import { DashboardChannelManager } from './dashboard-channels.js';
import { type ServiceController, WindowsServiceController } from './dashboard-services.js';
import { UnionError } from './errors.js';
import { isWithin } from './native.js';
import { TelemetryStore, type RequestStatus } from './telemetry-store.js';

export type DashboardServerOptions = {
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

const execFileAsync = promisify(execFile);
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const MAX_BODY_BYTES = 256 * 1024;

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

export async function signalTrayShutdown(customEventName?: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const eventExpr = customEventName
    ? `'${customEventName.replaceAll("'", "''")}'`
    : "'Local\\UnionMcp.Tray.Shutdown.' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value";
  const command = `$name = ${eventExpr}; try { $ev = [Threading.EventWaitHandle]::OpenExisting($name); [void]$ev.Set(); $ev.Dispose(); 'signaled' } catch { 'not_running' }`;
  try {
    const { stdout } = await execFileAsync(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 8000 },
    );
    return stdout.trim() === 'signaled';
  } catch {
    return false;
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

const loginSchema = z.object({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
}).strict();

const freezeSchema = z.object({
  frozen: z.boolean(),
  reason: z.string().max(256).optional(),
}).strict();

const pauseSchema = z.object({
  paused: z.boolean(),
}).strict();

const cancelJobSchema = z.object({
  backend_instance: z.string().min(1).max(128),
}).strict();

const closeContextSchema = z.object({
  backend_instance: z.string().min(1).max(128),
  cancel_jobs: z.boolean().default(true),
}).strict();

const disconnectMcpSchema = z.object({
  backend_instance: z.string().min(1).max(128),
  server_id: z.string().min(1).max(128),
  instance_id: z.string().min(1).max(128).default('default'),
}).strict();

function baseSecurityHeaders(isHtml = false): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...(isHtml
      ? {
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'",
      }
      : {}),
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...baseSecurityHeaders(false),
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new UnionError('PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB limit.');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new UnionError('INVALID_ARGUMENT', 'Request body must be valid JSON.');
  }
}

export async function serveDashboard(options: DashboardServerOptions): Promise<DashboardServerHandle> {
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
      const instances = store.listInstances(false);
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

  const buildOverview = async (includeServiceStatus = true) => {
    const controlState = store.getControlState();
    const instances = store.listInstances(true);
    const activeContexts = store.listActiveContexts();
    const activeJobs = store.listActiveJobs();
    const downstream = store.listDownstreamConnections();
    const recentCommands = store.listRecentCommands(25);
    const channelData = includeServiceStatus
      ? await channels.listChannelViews()
      : {
        channels: store.listChannels().map(ch => ({
          ...ch,
          service_names: channels.getServiceNames(ch),
          service_statuses: [],
          secret_status: null,
          client_snippet: channels.buildClientSnippet(ch),
        })),
        services: [],
      };
    const onlineInstances = instances.filter(item => item.status !== 'offline');
    const onlineChannelIds = new Set(onlineInstances.map(item => item.channel_id));
    const inFlightTools = onlineInstances.reduce((sum, item) => sum + item.metrics.in_flight_tools, 0);
    return {
      timestamp: now(),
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
      instances,
      active_contexts: activeContexts,
      active_jobs: activeJobs,
      downstream_connections: downstream,
      recent_commands: recentCommands,
    };
  };

  let lastBroadcastDigest = '';
  let lastServiceStatusAt = 0;
  let cachedServices: Awaited<ReturnType<typeof channels.listChannelViews>> | null = null;

  const broadcastSnapshot = async (force = false) => {
    if (sseClients.size === 0) return;
    try {
      const ts = now();
      if (!cachedServices || ts - lastServiceStatusAt >= 5000 || force) {
        cachedServices = await channels.listChannelViews();
        lastServiceStatusAt = ts;
      }
      const overview = await buildOverview(false);
      if (cachedServices) {
        const statusByName = new Map(cachedServices.services.map(item => [item.name, item]));
        const secretByChannel = new Map(cachedServices.channels.map(item => [item.channel_id, item.secret_status]));
        overview.channels = overview.channels.map(ch => ({
          ...ch,
          secret_status: secretByChannel.get(ch.channel_id) ?? ch.secret_status,
          service_statuses: ch.service_names.map(name => statusByName.get(name) ?? {
            name, running: false, pid: null, ambiguous: false, ready_port: null,
          }),
        }));
        overview.services = cachedServices.services;
      }
      const recentRequests = store.listRequests({ limit: 80 });
      const payload = { ...overview, recent_requests: recentRequests };
      const digest = JSON.stringify([
        overview.control_state.revision,
        overview.summary,
        overview.instances.map(i => [i.backend_instance, i.status, i.last_heartbeat_at, i.metrics.in_flight_tools, i.http_in_flight]),
        overview.channels.map(c => [c.channel_id, c.paused, c.autostart, c.name, c.service_statuses.map(s => s.running)]),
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
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    const body = readFileSync(target);
    const cache = ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cache,
      ...baseSecurityHeaders(ext === '.html'),
    }).end(body);
  };

  const handleApi = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const method = req.method ?? 'GET';
    const pathname = url.pathname;
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);

    if (pathname === '/api/auth/me' && method === 'GET') {
      const session = auth.getSession(req);
      const configured = auth.isConfigured();
      const resolvedRoot = path.resolve(options.repoRoot);
      const initCommand = `node "${path.join(resolvedRoot, 'dist', 'dashboard.js')}" init-auth`;
      sendJson(res, 200, {
        configured,
        authenticated: Boolean(session),
        lockout_remaining_ms: auth.getLockoutRemainingMs(),
        project_root: resolvedRoot,
        init_command: initCommand,
        ...(session ? { username: session.username, csrf_token: session.csrfToken } : {}),
      });
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const headerCheck = verifyMutationHeaders(req, boundPort);
      if (!headerCheck.ok) {
        sendJson(res, headerCheck.status, { code: headerCheck.code, message: headerCheck.message });
        return;
      }
      const body = loginSchema.parse(await readJsonBody(req));
      const result = auth.login(body.username, body.password);
      if (!result.ok) {
        sendJson(res, result.status, {
          code: result.code,
          message: result.message,
          ...(result.retryAfterMs ? { retry_after_ms: result.retryAfterMs } : {}),
        });
        return;
      }
      sendJson(res, 200, {
        authenticated: true,
        username: result.session.username,
        csrf_token: result.session.csrfToken,
      }, { 'Set-Cookie': result.setCookie });
      return;
    }

    const session = auth.getSession(req);
    if (!session) {
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }

    if (isMutation) {
      const check = verifyMutationHeaders(req, boundPort, session);
      if (!check.ok) {
        sendJson(res, check.status, { code: check.code, message: check.message });
        return;
      }
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const clearCookie = auth.logout(req);
      sendJson(res, 200, { authenticated: false }, { 'Set-Cookie': clearCookie });
      return;
    }

    if (pathname === '/api/stream' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...baseSecurityHeaders(false),
      });
      sseClients.add(res);
      req.once('close', () => { sseClients.delete(res); });
      const overview = await buildOverview(true);
      const recentRequests = store.listRequests({ limit: 80 });
      res.write(`event: snapshot\ndata: ${JSON.stringify({ ...overview, recent_requests: recentRequests })}\n\n`);
      return;
    }

    if (pathname === '/api/overview' && method === 'GET') {
      const overview = await buildOverview(true);
      sendJson(res, 200, overview);
      return;
    }

    if (pathname === '/api/requests' && method === 'GET') {
      const statusParam = url.searchParams.get('status') ?? undefined;
      const validStatuses = new Set(['running', 'completed', 'error', 'blocked_paused', 'blocked_frozen', 'aborted', 'errors']);
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const beforeSeqRaw = url.searchParams.get('before_seq');
      const afterSeqRaw = url.searchParams.get('after_seq');
      const items = store.listRequests({
        channelId: url.searchParams.get('channel_id') || undefined,
        status: statusParam && validStatuses.has(statusParam) ? statusParam as RequestStatus | 'errors' : undefined,
        tool: url.searchParams.get('tool') || undefined,
        search: url.searchParams.get('search') || undefined,
        limit: Number.isFinite(limit) ? limit : 100,
        beforeSeq: beforeSeqRaw && /^\d+$/.test(beforeSeqRaw) ? Number(beforeSeqRaw) : undefined,
        afterSeq: afterSeqRaw && /^\d+$/.test(afterSeqRaw) ? Number(afterSeqRaw) : undefined,
      });
      sendJson(res, 200, { requests: items, total: store.countRequests() });
      return;
    }

    const reqMatch = /^\/api\/requests\/([^/]+)$/.exec(pathname);
    if (reqMatch && method === 'GET') {
      const item = store.getRequest(decodeURIComponent(reqMatch[1]!));
      if (!item) { sendJson(res, 404, { code: 'NOT_FOUND', message: 'Request record not found.' }); return; }
      sendJson(res, 200, item);
      return;
    }

    if (pathname === '/api/control/freeze' && method === 'POST') {
      const body = freezeSchema.parse(await readJsonBody(req));
      const state = store.setGlobalFreeze(body.frozen, body.reason);
      const dispatched: string[] = [];
      if (body.frozen) {
        for (const inst of store.listInstances(false)) {
          const cmd = store.enqueueCommand(inst.backend_instance, 'cancel_all_jobs', { reason: state.freeze_reason });
          dispatched.push(cmd.command_id);
        }
      }
      sendJson(res, 200, { control_state: state, dispatched_commands: dispatched });
      writeTrayStatus(true);
      void broadcastSnapshot(true);
      return;
    }

    const pauseMatch = /^\/api\/channels\/([^/]+)\/pause$/.exec(pathname);
    if (pauseMatch && method === 'POST') {
      const channelId = decodeURIComponent(pauseMatch[1]!);
      const body = pauseSchema.parse(await readJsonBody(req));
      const channel = store.setChannelPaused(channelId, body.paused);
      const dispatched: string[] = [];
      if (body.paused) {
        for (const inst of store.listInstances(false)) {
          if (inst.channel_id === channelId) {
            const cmd = store.enqueueCommand(inst.backend_instance, 'cancel_all_jobs', { reason: 'Channel paused' });
            dispatched.push(cmd.command_id);
          }
        }
      }
      sendJson(res, 200, { channel, dispatched_commands: dispatched });
      writeTrayStatus(true);
      void broadcastSnapshot(true);
      return;
    }

    const jobCancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
    if (jobCancelMatch && method === 'POST') {
      const jobId = decodeURIComponent(jobCancelMatch[1]!);
      const body = cancelJobSchema.parse(await readJsonBody(req));
      const cmd = store.enqueueCommand(body.backend_instance, 'cancel_job', { job_id: jobId });
      sendJson(res, 202, { command: cmd });
      void broadcastSnapshot(true);
      return;
    }

    const ctxCloseMatch = /^\/api\/contexts\/([^/]+)\/close$/.exec(pathname);
    if (ctxCloseMatch && method === 'POST') {
      const contextId = decodeURIComponent(ctxCloseMatch[1]!);
      const body = closeContextSchema.parse(await readJsonBody(req));
      const cmd = store.enqueueCommand(body.backend_instance, 'close_context', {
        context_id: contextId,
        cancel_jobs: body.cancel_jobs,
      });
      sendJson(res, 202, { command: cmd });
      void broadcastSnapshot(true);
      return;
    }

    if (pathname === '/api/downstream/disconnect' && method === 'POST') {
      const body = disconnectMcpSchema.parse(await readJsonBody(req));
      const cmd = store.enqueueCommand(body.backend_instance, 'disconnect_mcp', {
        server_id: body.server_id,
        instance_id: body.instance_id,
      });
      sendJson(res, 202, { command: cmd });
      void broadcastSnapshot(true);
      return;
    }

    const shutdownMatch = /^\/api\/instances\/([^/]+)\/shutdown$/.exec(pathname);
    if (shutdownMatch && method === 'POST') {
      const backendInstance = decodeURIComponent(shutdownMatch[1]!);
      const cmd = store.enqueueCommand(backendInstance, 'shutdown_instance', {});
      sendJson(res, 202, { command: cmd });
      void broadcastSnapshot(true);
      return;
    }

    if (pathname === '/api/system/shutdown' && method === 'POST') {
      const traySignaled = await signalTrayShutdown(options.trayShutdownEventName);
      sendJson(res, 200, { shutting_down: true, tray_signaled: traySignaled });
      const timer = setTimeout(() => {
        if (options.onSystemShutdown) options.onSystemShutdown();
        else void handleClose();
      }, 200);
      timer.unref?.();
      return;
    }

    if (pathname === '/api/channels' && method === 'GET') {
      const data = await channels.listChannelViews();
      sendJson(res, 200, data);
      return;
    }

    if (pathname === '/api/channels' && method === 'POST') {
      const body = await readJsonBody(req);
      const created = await channels.createChannel(body);
      cachedServices = null;
      sendJson(res, 201, created);
      void broadcastSnapshot(true);
      return;
    }

    if (pathname === '/api/channels/import-autostart' && method === 'POST') {
      const imported = channels.importFromAutostart();
      cachedServices = null;
      sendJson(res, 200, imported);
      void broadcastSnapshot(true);
      return;
    }

    const svcActionMatch = /^\/api\/channels\/([^/]+)\/service\/(start|stop|restart)$/.exec(pathname);
    if (svcActionMatch && method === 'POST') {
      const channelId = decodeURIComponent(svcActionMatch[1]!);
      const action = svcActionMatch[2] as 'start' | 'stop' | 'restart';
      const results = await channels.controlChannelServices(channelId, action);
      cachedServices = null;
      sendJson(res, 200, { channel_id: channelId, action, results });
      void broadcastSnapshot(true);
      return;
    }

    const channelMatch = /^\/api\/channels\/([^/]+)$/.exec(pathname);
    if (channelMatch && method === 'PATCH') {
      const channelId = decodeURIComponent(channelMatch[1]!);
      const body = await readJsonBody(req);
      const updated = await channels.updateChannel(channelId, body);
      cachedServices = null;
      sendJson(res, 200, { channel: updated });
      void broadcastSnapshot(true);
      return;
    }

    if (channelMatch && method === 'DELETE') {
      const channelId = decodeURIComponent(channelMatch[1]!);
      const result = await channels.deleteChannel(channelId);
      cachedServices = null;
      sendJson(res, 200, result);
      void broadcastSnapshot(true);
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', message: 'API route not found.' });
  };

  const server = createHttpServer({ requestTimeout: 60_000, headersTimeout: 10_000 }, async (req, res) => {
    if (closing) { res.writeHead(503).end(); return; }
    if (!isValidLocalHostHeader(req.headers.host, boundPort)) {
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
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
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
            : error.code === 'CHANNEL_EXISTS' || error.code === 'PORT_CONFLICT' ? 409
              : error.code === 'INVALID_ARGUMENT' || error.code === 'INVALID_PATH' ? 400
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
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', resolve);
  });
  boundPort = (server.address() as AddressInfo).port;

  // Initial prune, tray status export, and background timers
  try { store.prune(); } catch { /* Best-effort startup prune. */ }
  writeTrayStatus(true);
  const pruneTimer = setInterval(() => {
    try { store.prune(); } catch { /* Best-effort prune. */ }
  }, options.pruneIntervalMs ?? 5 * 60 * 1000);
  pruneTimer.unref?.();

  const streamTimer = setInterval(() => {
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
      store.close();
    })();
    return closing;
  };

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    store,
    close: handleClose,
  };
}
