import {serveActivity} from './dashboard-activity.js';
import {channelScope} from './channel-impact.js';
import {previewAllows,type Preview} from './dashboard-preview.js';
import {serveCloudflare} from './dashboard-cloudflare.js';
import {createCloudflareTokenStore,type CloudflareTokenStore} from './dashboard-cloudflare-token.js';
import {serveSystemUninstall} from './dashboard-uninstall.js';
import {serveConnectionCheck} from './dashboard-check.js';
import type {WorkStore} from './work-store.js';
import {serveWork} from './dashboard-work.js';
import type {DashboardMail} from './dashboard-mail.js';
import {psSingleQuote} from './dashboard-channel-files.js';
import type { ReportRestart, RestartProgress } from './dashboard-restart.js';
import {lanDurations, type DashboardLan} from './dashboard-lan.js';
import {policySchema} from './dashboard-media.js';
import {dashboardLanguage,saveSiteTheme} from './dashboard-preferences.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import path from 'node:path';
import {existsSync} from 'node:fs';
import * as z from 'zod/v4';
import {verifyMutationHeaders,type DashboardAuthManager} from './dashboard-auth.js';
import type {DashboardChannelManager} from './dashboard-channels.js';
import type {TelemetryStore,RequestStatus} from './telemetry-store.js';
import {sendJson,readJsonBody,baseSecurityHeaders} from './dashboard-http.js';
import type {DashboardUpdates} from './dashboard-updates.js';
import {UnionError} from './errors.js';
import {sanitizeRequestPreviews} from './telemetry-display-redact.js';
import { requestBots } from './dashboard-requests.js';
const loginSchema = z.object({ username: z.string().min(1).max(128), password: z.string().min(1).max(256) }).strict();
const freezeSchema = z.object({ frozen: z.boolean(), reason: z.string().max(256).optional() }).strict();
const pauseSchema = z.object({ paused: z.boolean() }).strict();
const cancelJobSchema = z.object({ backend_instance: z.string().min(1).max(128) }).strict();
const closeContextSchema = z.object({ backend_instance: z.string().min(1).max(128), cancel_jobs: z.boolean().default(true) }).strict();
const disconnectMcpSchema = z.object({ backend_instance: z.string().min(1).max(128), server_id: z.string().min(1).max(128), instance_id: z.string().min(1).max(128).default('default') }).strict();


type Dependencies={isolatedScheduler?:boolean;canSchedule?:()=>boolean;preview?:Preview;work?:WorkStore;mail?:DashboardMail;lan:DashboardLan;auth:DashboardAuthManager;store:TelemetryStore;channels:DashboardChannelManager;updates:DashboardUpdates;repoRoot:string;artifactsRoot?:string;runChannelMutation?:<T>(work:()=>Promise<T>|T)=>Promise<T>;
 port:()=>number;overview:()=>Promise<Record<string,unknown>>;sseClients:Set<ServerResponse>;invalidateServices:()=>void;
 writeTrayStatus:()=>void;broadcast:()=>void;signalTrayShutdown:()=>Promise<boolean>;shutdown:()=>void;restart:(report:ReportRestart)=>Promise<number>;uninstall?:(removeData:boolean)=>Promise<Record<string,unknown>>};
export function createDashboardRoutes(deps:Dependencies){
 const {store,channels,sseClients}=deps;
 let cfTokenStore: CloudflareTokenStore | undefined;
 const getCfTokenStore = () => cfTokenStore ??= createCloudflareTokenStore(
   deps.artifactsRoot ?? (typeof deps.auth?.authPath === 'string' ? path.dirname(path.dirname(deps.auth.authPath)) : path.resolve(deps.repoRoot || process.cwd(), '.artifacts')),
 );
 const inspectOnly=process.env.UNION_MCP_WORK_PREVIEW==='1';
 const externalScheduler=!deps.isolatedScheduler&&!deps.preview&&!inspectOnly;
 const boot_id=crypto.randomUUID();
 const socketAuthSources=new WeakMap<IncomingMessage['socket'],string>();
 const authSourceFor=(req:IncomingMessage):string=>{
   if(req.socket.remoteAddress)return req.socket.remoteAddress;
   let source=socketAuthSources.get(req.socket);
   if(!source){source=`socket:${crypto.randomUUID()}`;socketAuthSources.set(req.socket,source);}
   return source;
 };
 let channelBusy=false;
 let lifecycleBusy=false;
 let restart: RestartProgress | null = null;
 const mutateChannel=async<T>(work:()=>Promise<T>|T):Promise<T>=>{
   if(lifecycleBusy||channelBusy||['running','unknown','rollback_failed'].includes(deps.updates.read().job?.status??''))throw new UnionError('CHANNEL_BUSY','通道設定或更新正在處理，請稍後重試。');
   channelBusy=true;try{return await (deps.runChannelMutation?deps.runChannelMutation(work):work());}finally{channelBusy=false;}
 };
  return async (req: IncomingMessage, res: ServerResponse, url: URL, remote?: DashboardAuthManager): Promise<void> => {
    const checkScope=(id:string)=>{
      const expected=req.headers['x-union-channel-scope'];
      if(expected===undefined)return;
      const ch=store.getChannel(id);
      if(!ch||expected!==channelScope({...ch,service_names:channels.getServiceNames(ch),
        setup_checks:ch.managed?store.checks.history().get(id)??[]:[]}))
        throw new UnionError('CHANNEL_CHANGED','連線資料已變更，請重新確認。');
    };
    const auth = remote ?? deps.auth;
    const authSource = authSourceFor(req);
    const httpsHost = remote ? req.headers.host : undefined;
    const cookie = (value: string) => remote ? value + '; Secure' : value;
    const boundPort = deps.port();
    const method = req.method ?? 'GET';
    const pathname = url.pathname;
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);

    if (pathname === '/api/auth/me' && method === 'GET') {
      const session = auth.getSession(req);
      const configured = auth.isConfigured();
      const resolvedRoot = path.resolve(deps.repoRoot);
      const parent = path.dirname(resolvedRoot);
      const versioned = /^[a-f0-9]{40}$/.test(path.basename(parent)) && path.basename(path.dirname(parent)) === 'versions';
      const launcher = path.resolve(parent, versioned ? '../..' : '.', 'Union MCP.exe');
      const initCommand = path.basename(resolvedRoot) === 'runtime' && existsSync(launcher)
        ? `& ${psSingleQuote(launcher)} init-auth`
        : `& ${psSingleQuote(process.execPath)} ${psSingleQuote(path.join(resolvedRoot, 'dist', 'dashboard.js'))} init-auth --auth-path ${psSingleQuote(auth.authPath)}`;
      sendJson(res, 200, {
        configured, boot_id,
        authenticated: Boolean(session),
        lockout_remaining_ms: auth.getLockoutRemainingMs(authSource),
        ...(remote && !session ? {} : {project_root: resolvedRoot, init_command: initCommand}),
        ...(session ? { username: session.username, csrf_token: session.csrfToken } : {}),
      });
      return;
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      const headerCheck = verifyMutationHeaders(req, boundPort, undefined, httpsHost);
      if (!headerCheck.ok) {
        sendJson(res, headerCheck.status, { code: headerCheck.code, message: headerCheck.message });
        return;
      }
      const body = loginSchema.parse(await readJsonBody(req));
      const result = auth.login(body.username, body.password, authSource);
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
      }, { 'Set-Cookie': cookie(result.setCookie) });
      return;
    }

    const session = auth.getSession(req);
    if (!session) {
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }

    if (isMutation) {
      const check = verifyMutationHeaders(req, boundPort, session, httpsHost);
      if (!check.ok) {
        sendJson(res, check.status, { code: check.code, message: check.message });
        return;
      }
    }

    if(isMutation&&((inspectOnly&&pathname.startsWith('/api/work/automations'))||!previewAllows(deps.preview,pathname,method))){
      sendJson(res,403,{code:'PREVIEW_ONLY',message:'This operation is unavailable in the preview.'});
      return;
    }
    if (pathname === '/api/language' && (method === 'GET' || method === 'PUT')) {
      const value = await dashboardLanguage(auth.authPath, isMutation ? await readJsonBody(req) : undefined);
      if (isMutation) {
        const event = `event: language\ndata: ${JSON.stringify(value)}\n\n`;
        for (const client of sseClients) {
          if (!client.writableEnded && !client.destroyed) client.write(event);
        }
      }
      sendJson(res, 200, value);
      return;
    }
    if (pathname === '/api/site-theme' && method === 'PUT') {
      if (remote) sendJson(res, 403, {code:'LOCAL_ONLY', message:'Change the website theme on the host computer.'});
      else sendJson(res, 200, saveSiteTheme(auth.authPath, await readJsonBody(req)));
      return;
    }

    const confirmPassword=(body:unknown):boolean=>{
      const password=body&&typeof body==='object'&&'password' in body?body.password:undefined;
      if(typeof password!=='string'||password.length>256||password.length===0){sendJson(res,403,{code:'PASSWORD_REQUIRED',message:'請重新輸入密碼以確認修改。'});return false;}
      const result=auth.reauthenticate(session,password);
      if(!result.ok){sendJson(res,result.status,{code:result.code,message:result.status===429?'密碼驗證失敗過多，請稍後重試。':'密碼不正確，未套用修改。'});return false;}
      return true;
    };
    if (pathname.startsWith('/api/work/mail') && await deps.mail?.serve(pathname,req,res,!remote&&!deps.preview,confirmPassword,
      session,()=>auth.isActive(session))) return;
    if (deps.work && pathname.startsWith('/api/work') && await serveWork(deps.work,url,req,res,!remote,confirmPassword,()=>!lifecycleBusy&&(deps.canSchedule?.()??true),externalScheduler)) return;
    if (pathname === '/api/lan') {
      if (remote) {
        if (method === 'GET') sendJson(res, 200, {remote:true});
        else sendJson(res, 403, {code:'LOCAL_ONLY',message:'請在主機上變更區網設定。'});
        return;
      }
      if (method === 'GET') { sendJson(res, 200, await deps.lan.status()); return; }
      if (method === 'POST') {
        const body = z.discriminatedUnion('enabled', [
          z.object({enabled:z.literal(true), address:z.ipv4(), password:z.string().max(256), auto_close_minutes:z.literal(lanDurations).optional()}).strict(),
          z.object({enabled:z.literal(false)}).strict(),
        ]).parse(await readJsonBody(req));
        if (body.enabled && !confirmPassword(body)) return;
        sendJson(res, 200, await (body.enabled ? deps.lan.change(body.address, body.auto_close_minutes) : deps.lan.change()));
        return;
      }
    }
    if (pathname === '/api/version' && method === 'GET') {
      const notesFor = z.uuidv4().optional().parse(url.searchParams.get('notes_for') ?? undefined);
      sendJson(res, 200, deps.updates.read(notesFor));
      return;
    }
    if(pathname==='/api/version/check'&&method==='POST'){
      z.object({}).strict().parse(await readJsonBody(req));sendJson(res,200,await deps.updates.check());return;
    }
    if(pathname==='/api/version/install'&&method==='POST'){
      const body = z.object({
        password: z.string().max(256).optional(),
        expected_commit: z.string().regex(/^[a-f0-9]{40}$/),
        request_id: z.uuidv4(),
      }).strict().parse(await readJsonBody(req));
      if(!confirmPassword(body))return;
      if(lifecycleBusy||channelBusy){sendJson(res,409,{code:'CHANNEL_BUSY',message:'通道設定正在儲存，請稍後更新。'});return;}
      sendJson(res,202,await deps.updates.install(body.expected_commit, body.request_id));return;
    }
    if (pathname.startsWith('/api/cloudflare/') && ['GET', 'POST', 'DELETE'].includes(method)) return serveCloudflare(url,req,res,auth,session,store,channels,getCfTokenStore(),mutateChannel,boundPort,!remote,()=>{deps.invalidateServices();deps.broadcast();},externalScheduler && deps.work ? {db:deps.work.db}:undefined);
    if (pathname==='/api/connection-check' && method==='POST') return serveConnectionCheck(req,res,auth,session,store,channels,
      async work=>{const result=await mutateChannel(work);deps.invalidateServices();deps.broadcast();return result;},deps.work,!remote);
    if (pathname === '/api/auth/logout' && method === 'POST') {
      store.checks.cancel(session.sessionId);
      const clearCookie = auth.logout(req);
      sendJson(res, 200, { authenticated: false }, { 'Set-Cookie': cookie(clearCookie) });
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
      const expiry = setInterval(() => { if (!auth.isActive(session)) res.end(); }, 15000);
      req.once('close', () => { clearInterval(expiry); sseClients.delete(res); });
      const overview = await deps.overview();
      const recentRequests = store.listRequests({ limit: 80 }).map(sanitizeRequestPreviews);
      res.write(`event: snapshot\ndata: ${JSON.stringify({ ...overview, recent_requests: recentRequests })}\n\n`);
      return;
    }
    if(pathname==='/api/activity/query'&&method==='POST')
      return await serveActivity(req,res,store,deps.work,()=>auth.isActive(session));
    if (pathname === '/api/overview' && method === 'GET') {
      const overview = await deps.overview();
      sendJson(res, 200, overview);
      return;
    }

    if(pathname==='/api/monitoring'&&['GET','PATCH'].includes(method)||pathname==='/api/monitoring/clear'&&method==='POST'){
      if(method!=='GET'){
        const body=await readJsonBody(req);
        if(!confirmPassword(body))return;
        if(method==='PATCH'){
          const {password:_,...policy}=body as Record<string,unknown>;
          store.media.update(policySchema.parse(policy));
          deps.work?.media.update(store.media.policy());
        }else{
          const workClean=deps.work?.media.clear()??true;
          if(!store.media.clear()||!workClean){
            sendJson(res,503,{code:'CHECKPOINT_BUSY',message:'已移除圖片，資料庫仍在使用中，稍後將自動重試清理。'});return;
          }
        }
      }
      sendJson(res,200,{...store.media.policy(),used:store.media.usage()+(deps.work?.media.usage()??0)});return;
    }
    const media=/^\/api\/requests\/([^/]+)\/images(?:\/(\d+))?$/.exec(pathname);
    if(media&&method==='GET'){
      const id=decodeURIComponent(media[1]!);
      if(!media[2]){sendJson(res,200,{images:store.media.list(id)});return;}
      const image=await store.media.get(id,Number(media[2])).catch(()=>null);
      if(!image){sendJson(res,404,{code:'NOT_FOUND',message:'圖片未保存或已過期'});return;}
      res.writeHead(200,{...baseSecurityHeaders(),'Content-Type':image.mime,'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin'});
      res.end(image.data);return;
    }
    if (pathname === '/api/requests' && method === 'GET') {
      const statusParam = url.searchParams.get('status') ?? undefined;
      const validStatuses = new Set(['running', 'completed', 'error', 'blocked_paused', 'blocked_frozen', 'aborted', 'errors']);
      const limit = Number(url.searchParams.get('limit') ?? 100);
      const beforeSeqRaw = url.searchParams.get('before_seq');
      const afterSeqRaw = url.searchParams.get('after_seq');
      const timeline=Number(url.searchParams.get('timeline'));
      const minutes=Number(url.searchParams.get('minutes'));
      const filter={
        bots:url.searchParams.get('bots')==='1',
        slow:url.searchParams.get('slow')==='1',images:url.searchParams.get('images')==='1',
        timeline:[1,5,15,60].includes(timeline),
        activity:url.searchParams.get('activity')==='1' && !timeline,
        since:[1,5,15,60].includes(timeline)?Date.now()-timeline*60000:
          [5,15,60,1440].includes(minutes)?Date.now()-minutes*60000:undefined,
        channelId: url.searchParams.get('channel_id') || undefined,
        status: statusParam && validStatuses.has(statusParam) ? statusParam as RequestStatus | 'errors' : undefined,
        tool: url.searchParams.get('tool') || undefined,
        search: url.searchParams.get('search') || undefined,
        limit: Number.isFinite(limit) ? limit : 100,
        beforeSeq: beforeSeqRaw && /^\d+$/.test(beforeSeqRaw) ? Number(beforeSeqRaw) : undefined,
        afterSeq: afterSeqRaw && /^\d+$/.test(afterSeqRaw) ? Number(afterSeqRaw) : undefined,
      };
      const items=store.listRequests(filter);
      const requests=filter.timeline?store.timelineRows(items):items.map(sanitizeRequestPreviews);
      const bots = deps.work && requestBots(deps.work.db, items);
      sendJson(res,200,{requests,bots,...(filter.timeline ? {timestamp: Date.now()} : {}),total:store.countRequests({...filter,beforeSeq:undefined,afterSeq:undefined})});
      return;
    }

    const reqMatch = /^\/api\/requests\/([^/]+)$/.exec(pathname);
    if (reqMatch && method === 'GET') {
      const item = store.getRequest(decodeURIComponent(reqMatch[1]!));
      if (!item) { sendJson(res, 404, { code: 'NOT_FOUND', message: 'Request record not found.' }); return; }
      sendJson(res, 200, sanitizeRequestPreviews(item));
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
      deps.writeTrayStatus();
      deps.broadcast();
      return;
    }

    const pauseMatch = /^\/api\/channels\/([^/]+)\/pause$/.exec(pathname);
    if (pauseMatch && method === 'POST') {
      const channelId = decodeURIComponent(pauseMatch[1]!);
      const body = pauseSchema.parse(await readJsonBody(req));
      checkScope(channelId);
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
      deps.writeTrayStatus();
      deps.broadcast();
      return;
    }

    const jobCancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(pathname);
    if (jobCancelMatch && method === 'POST') {
      const jobId = decodeURIComponent(jobCancelMatch[1]!);
      const body = cancelJobSchema.parse(await readJsonBody(req));
      const cmd = store.enqueueCommand(body.backend_instance, 'cancel_job', { job_id: jobId });
      sendJson(res, 202, { command: cmd });
      deps.broadcast();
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
      deps.broadcast();
      return;
    }
    if (pathname === '/api/downstream/disconnect' && method === 'POST') {
      const body = disconnectMcpSchema.parse(await readJsonBody(req));
      const cmd = store.enqueueCommand(body.backend_instance, 'disconnect_mcp', {
        server_id: body.server_id,
        instance_id: body.instance_id,
      });
      sendJson(res, 202, { command: cmd });
      deps.broadcast();
      return;
    }

    const shutdownMatch = /^\/api\/instances\/([^/]+)\/shutdown$/.exec(pathname);
    if (shutdownMatch && method === 'POST') {
      const backendInstance = decodeURIComponent(shutdownMatch[1]!);
      const cmd = store.enqueueCommand(backendInstance, 'shutdown_instance', {});
      sendJson(res, 202, { command: cmd });
      deps.broadcast();
      return;
    }
    if (pathname === '/api/system/restart' && method === 'GET') {
      sendJson(res, 200, {restart, boot_id, now: Date.now()});
      return;
    }
    if (pathname === '/api/system/restart' && method === 'POST') {
      const body = z.object({ password: z.string().max(256), request_id: z.uuidv4().optional() }).strict().parse(await readJsonBody(req));
      if (!confirmPassword(body)) return;
      const id = body.request_id ?? crypto.randomUUID();
      if (restart?.request_id === id) {
        sendJson(res, 202, {restart, boot_id, now:Date.now()});
        return;
      }
      const result = await mutateChannel(async () => {
        lifecycleBusy = true;
        const started = Date.now();
        restart = {request_id:id, started_at:started, stage_at:started, stage:'inspect', completed:0, total:0};
        const report: ReportRestart = step => {
          restart = {...step, request_id:id, started_at:started, stage_at:Date.now()};
        };
        const work = deps.restart(report).then(count => {
          setTimeout(deps.shutdown, 1200).unref();
          return count;
        }).catch(err => {
          lifecycleBusy = false;
          deps.invalidateServices();
          const failure = err instanceof UnionError && ['CHANNEL_BUSY','SERVICE_ERROR'].includes(err.code)
            ? err : new UnionError('RESTART_FAILED','無法完成重新啟動，請檢查服務設定與本機紀錄。');
          report({...restart!, stage:'failed', error:failure.message});
          throw failure;
        });
        // Earlier dashboards expect an HTTP error on failure and wait for the handoff.
        if (!body.request_id) return {restarting:true, services:await work};
        void work.catch(() => { /* The authenticated status endpoint owns the result. */ });
        return {restart, boot_id, now:Date.now()};
      });
      sendJson(res, 202, result);
      return;
    }
    if (pathname === '/api/system/uninstall' && method === 'POST') {
      await serveSystemUninstall(req, res, {
        remote: Boolean(remote), busy: () => lifecycleBusy || channelBusy ||
          ['running','unknown','rollback_failed'].includes(deps.updates.read().job?.status??'') ||
          deps.canSchedule?.() === false,
        confirmPassword, markLifecycleBusy: () => { lifecycleBusy = true; }, clearLifecycleBusy: () => { lifecycleBusy = false; },
        uninstall: deps.uninstall, shutdown: deps.shutdown,
      });
      return;
    }
    if (pathname === '/api/system/shutdown' && method === 'POST') {
      if (lifecycleBusy || channelBusy || deps.updates.read().job?.status === 'running') throw new UnionError('CHANNEL_BUSY', '控制台正在處理其他操作。');
      lifecycleBusy = true;
      const traySignaled = await deps.signalTrayShutdown().catch(() => false);
      sendJson(res, 200, { shutting_down: true, tray_signaled: traySignaled });
      const timer = setTimeout(() => { deps.shutdown(); }, 200);
      timer.unref?.();
      return;
    }
    if (pathname === '/api/tunnel-clients') {
      if (remote) { sendJson(res,403,{code:'LOCAL_ONLY',message:'請在主機安裝用戶端。'});return; }
      if (method === 'GET') { sendJson(res,200,channels.tunnelClients());return; }
      if (method === 'POST') {
        const body=z.object({client:z.enum(['cloudflared','openai']),password:z.string().max(256).optional()}).strict().parse(await readJsonBody(req));
        const installed = await mutateChannel(()=>channels.installTunnel(body.client).catch(()=>null));
        if(installed)sendJson(res,200,{path:installed});
        else sendJson(res,502,{code:'INSTALL_FAILED',message:'下載或驗證失敗，請檢查網路，或手動指定官方用戶端。'});
        return;
      }
    }
    if (pathname === '/api/channels' && method === 'GET') {
      const overview = await deps.overview();
      sendJson(res, 200, {channels:overview.channels,services:overview.services});
      return;
    }
    if (pathname === '/api/channels' && method === 'POST') {
      const {password:_,...input}=z.record(z.string(),z.unknown()).parse(await readJsonBody(req));
      const created = await mutateChannel(()=>channels.createChannel(input));
      deps.invalidateServices();
      sendJson(res, 201, created);
      deps.broadcast();
      return;
    }
    if (pathname === '/api/channels/import-autostart' && method === 'POST') {
      const imported = await mutateChannel(()=>channels.importFromAutostart());
      deps.invalidateServices();
      sendJson(res, 200, imported);
      deps.broadcast();
      return;
    }

    const svcActionMatch = /^\/api\/channels\/([^/]+)\/service\/(start|stop|restart)$/.exec(pathname);
    if (svcActionMatch && method === 'POST') {
      const channelId = decodeURIComponent(svcActionMatch[1]!);
      const action = svcActionMatch[2] as 'start' | 'stop' | 'restart';
      const results = await mutateChannel(()=>{checkScope(channelId);return channels.controlChannelServices(channelId, action);});
      deps.invalidateServices();
      sendJson(res, 200, { channel_id: channelId, action, results });
      deps.broadcast();
      return;
    }

    const channelMatch = /^\/api\/channels\/([^/]+)$/.exec(pathname);
    const configMatch=/^\/api\/channels\/([^/]+)\/configuration$/.exec(pathname);
    if(configMatch&&method==='GET'){sendJson(res,200,{configuration:channels.getConfiguration(decodeURIComponent(configMatch[1]!))});return;}
    if (channelMatch && method === 'PATCH') {
      const channelId = decodeURIComponent(channelMatch[1]!);
      const {password:_,...patch}=z.record(z.string(),z.unknown()).parse(await readJsonBody(req));
      const updated = await mutateChannel(()=>channels.updateChannel(channelId, patch));
      deps.invalidateServices();
      sendJson(res, 200, { channel: updated });
      deps.broadcast();
      return;
    }

    if (channelMatch && method === 'DELETE') {
      const channelId = decodeURIComponent(channelMatch[1]!);
      const result = await mutateChannel(()=>{checkScope(channelId);return channels.deleteChannel(channelId);});
      deps.invalidateServices();
      sendJson(res, 200, result);
      deps.broadcast();
      return;
    }

    sendJson(res, 404, { code: 'NOT_FOUND', message: 'API route not found.' });
  };
}
