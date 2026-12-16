import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { UnionError } from './errors.js';
import { canonicalPath, directoryPath } from './native.js';

type Frame = Record<string, unknown>;
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };
const unavailable = () => new UnionError('CODEX_UNAVAILABLE', 'Local Codex App Server unavailable or disconnected.');
const maxFrame = 8 * 1024 * 1024;

function executable() {
  const configured = process.env.UNION_CODEX_DAEMON_EXECUTABLE;
  if (configured !== undefined) return canonicalPath(configured);
  const windows = process.platform === 'win32';
  const candidates = [process.env.CODEX_APP_RUNTIME_CLI_PATH];
  if (windows && process.env.APPDATA) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    candidates.push(path.join(process.env.APPDATA, 'npm/node_modules/@openai/codex/node_modules/@openai',
      'codex-win32-' + process.arch, 'vendor', arch + '-pc-windows-msvc', 'bin/codex.exe'));
  }
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (path.isAbsolute(dir)) candidates.push(path.join(dir, windows ? 'codex.exe' : 'codex'));
  }
  for (const candidate of candidates) {
    if (candidate && path.isAbsolute(candidate) && existsSync(candidate)) return canonicalPath(candidate);
  }
  throw unavailable();
}

function denial(method: string) {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval': return { result: { decision: 'decline' } };
    case 'item/permissions/requestApproval': return { result: { permissions: {}, scope: 'turn' } };
    case 'mcpServer/elicitation/request': return { result: { action: 'decline', content: null, _meta: null } };
    default: return { error: { code: -32601, message: 'Unsupported client request.' } };
  }
}

type Approval = (params: Frame, signal: AbortSignal, expires: number) => Promise<boolean>;
export type BeforeReply = (check:()=>boolean)=>void;
type Tool = (params:Frame,beforeReply:BeforeReply)=>unknown;
export function openCodex(notify: (method: string, params: Frame) => void, lost: () => void, approve?: Approval, tool?:Tool, project=false) {
  const home = directoryPath(process.env.CODEX_HOME ?? process.env.UNION_CODEX_DAEMON_HOME ?? path.join(homedir(), '.codex'));
  const env = { ...process.env, CODEX_HOME: home };
  // This new CLI process is not the packaged Core that launched the dashboard.
  for (const name of Object.keys(env)) {
    if (/^(UNION_|CODEX_(WINDOWS_REGISTERED_CORE$|WINDOWS_SANDBOX_PACKAGE_FAMILY$|THREAD_|SESSION_|DAEMON_|APP_TOOLS_|TOOL_CALL_|PERMISSION_PROFILE))/i.test(name)) {
      delete (env as NodeJS.ProcessEnv)[name];
    }
  }
  // A cold app-server can connect built-in plugins before thread/start receives its config.
  const defaults=project?['-c','features.plugins=false','-c','features.apps=false']:[];
  const child = spawn(executable(), ['app-server', '--stdio', '-c', 'analytics.enabled=false',...defaults], {
    cwd: home, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map<number, Pending>();
  const tools = new Map<string | number, Frame>();
  const approvals = new Map<string | number, { control: AbortController; threadId: unknown; turnId: unknown }>();
  function cancelApprovals() {
    for (const {control} of approvals.values()) control.abort();
  }
  function awaitingApproval(threadId: string | null, turnId: string) {
    return [...approvals.values()].some(a => a.threadId === threadId && a.turnId === turnId);
  }
  let sequence = 0, buffer = '', closed = false;
  let killTimer: NodeJS.Timeout | undefined;
  const exited = new Promise<void>(resolve => child.once('close', () => {
    clearTimeout(killTimer);
    resolve();
    if (!closed) fail(unavailable());
  }));

  function close(reason: Error = unavailable()) {
    if (!closed) {
      closed = true;
      tools.clear();
      cancelApprovals();
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(reason);
      }
      pending.clear();
      if (child.exitCode === null && child.signalCode === null) {
        killTimer = setTimeout(() => child.kill(), 2000);
        child.stdin.end();
      }
    }
    return exited;
  }

  function fail(reason: Error) {
    if (closed) return;
    void close(reason);
    lost();
  }

  function send(frame: Frame) {
    if (closed) throw unavailable();
    child.stdin.write(JSON.stringify(frame) + '\n');
  }

  function review(id: string | number, params: Frame, check: Approval) {
    const control = new AbortController();
    approvals.set(id, {control,threadId:params.threadId,turnId:params.turnId});
    const expires = Date.now() + 120000;
    const timer = setTimeout(() => control.abort(), 120000);
    function finish(accepted: boolean) {
      if (approvals.get(id)?.control !== control) return;
      approvals.delete(id);
      clearTimeout(timer);
      if (closed || control.signal.reason === 'resolved') return;
      try {
        const ok = accepted === true && !control.signal.aborted && Date.now() < expires;
        send({ id, result: { decision: ok ? 'accept' : 'decline' } });
        if (!ok) notify('denied', params);
      } catch { fail(unavailable()); }
    }
    control.signal.addEventListener('abort', () => finish(false), { once: true });
    void check(params, control.signal, expires).then(finish, () => finish(false));
  }

  async function callTool(id:string|number, params:Frame) {
    let text:string | undefined;
    if (tools.size < 4) {
      tools.set(id,params);
      try {
        const checks:(()=>boolean)[]=[];
        const result=tool!(params,check=>checks.push(check));
        const output=result instanceof Promise ? await result : result;
        if(output && tools.get(id)===params && checks.every(check=>check()))text=JSON.stringify(output);
      } catch { /* Never expose native, database or attachment errors. */ }
      if(tools.get(id)!==params)return;
      tools.delete(id);
    }
    send({id,result:{success:!!text,contentItems:[{type:'inputText',text:text ||
      'Tool unavailable or access denied. Check the arguments and current permissions.'}]}});
  }

  function receive(frame: Frame) {
    const { id, method, params, result, error } = frame;
    if (typeof method === 'string') {
      if (id !== undefined) {
        if (typeof id !== 'string' && typeof id !== 'number') throw unavailable();
        if (approvals.has(id) || tools.has(id)) throw unavailable();
        if (tool && method==='item/tool/call' && params && typeof params==='object'){
          void callTool(id,params as Frame).catch(()=>fail(unavailable()));
          return;
        }
        if (approve && method === 'item/commandExecution/requestApproval' && params && typeof params === 'object'
          && approvals.size < 8) return review(id, params as Frame, approve);
        send({ id, ...denial(method) });
      } else if (method === 'serverRequest/resolved' && params && typeof params === 'object') {
        const {requestId,threadId} = params as Frame;
        if (typeof requestId !== 'string' && typeof requestId !== 'number') return;
        const approval = approvals.get(requestId);
        if (approval && approval.threadId === threadId) approval.control.abort('resolved');
        if (tools.get(requestId)?.threadId === threadId) tools.delete(requestId);
        return;
      }
      if (params && typeof params === 'object') notify(id === undefined ? method : 'denied', params as Frame);
      return;
    }
    const request = typeof id === 'number' && pending.get(id);
    if (!request || (result === undefined) === (error === undefined)) throw unavailable();
    pending.delete(id as number);
    clearTimeout(request.timer);
    if (!error) request.resolve(result);
    else if (typeof error === 'object' && 'code' in error && error.code === -32601) {
      request.reject(new UnionError('UNSUPPORTED_CAPABILITY', 'This Codex version does not support the requested operation.'));
    } else request.reject(new UnionError('CODEX_REQUEST_REJECTED', 'Local Codex rejected the request.'));
  }

  child.on('error', () => fail(unavailable()));
  child.stdin.on('error', () => fail(unavailable()));
  child.stdout.on('error', () => fail(unavailable()));
  child.stdout.on('end', () => fail(unavailable()));
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (closed) return;
    try {
      buffer += chunk;
      let end;
      while (!closed && (end = buffer.indexOf('\n')) >= 0) {
        if (end > maxFrame) throw unavailable();
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (frame.trim()) receive(JSON.parse(frame));
      }
      if (buffer.length > maxFrame) throw unavailable();
    } catch {
      fail(new UnionError('CODEX_PROTOCOL_ERROR', 'Invalid Codex App Server response.'));
    }
  });
  return {
    home, close, send, cancelApprovals, awaitingApproval,
    request(method: string, params: Frame, timeout = 30000) {
      return new Promise<unknown>((resolve, reject) => {
        if (closed) throw unavailable();
        const id = ++sequence;
        const timer = setTimeout(() => fail(new UnionError('CODEX_TIMEOUT', 'Codex request timed out.')), timeout);
        pending.set(id, { resolve, reject, timer });
        send({ id, method, params });
      });
    },
  };
}
