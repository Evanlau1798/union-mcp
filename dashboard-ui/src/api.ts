import type { RestartProgress } from '../../src/dashboard-restart';
import type { Policy, Activity, AuthState, ChannelView, OverviewSnapshot, RequestView } from './types';
import type {DashboardInstallation, DashboardVersion} from '../../src/dashboard-updates';

let currentCsrf = '';

export function setCsrfToken(token: string | undefined): void {
  currentCsrf = token ?? '';
}

export type ValidationIssue = {
  path?: Array<string | number>;
  message?: string;
};

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfterMs?: number,
    public readonly issues?: ValidationIssue[],
  ) {
    super(message);
  }
}

const FIELD_LABELS: Record<string, string> = {
  name: '通道名稱',
  slug: '通道識別碼（Slug）',
  port: '本機監聽連接埠',
  public_url: '對外網址（Public URL）',
  issuer: 'Cloudflare Access Issuer',
  audience: 'Access Audience（AUD）',
  allowed_email: '允許登入信箱',
  cloudflared_executable: 'cloudflared 執行檔路徑',
  tunnel_id: 'Tunnel ID',
  openai_tunnel_executable: 'OpenAI Tunnel 執行檔路徑',
  cloudflare_tunnel_token: 'Cloudflare Tunnel Token',
  openai_api_key: 'OpenAI API Key',
  username: '帳號',
  password: '密碼',
};

function formatApiErrorMessage(data: Record<string, unknown>, fallbackStatus: number): { message: string; issues?: ValidationIssue[] } {
  const rawIssues = Array.isArray(data.issues) ? (data.issues as ValidationIssue[]) : undefined;
  if (rawIssues && rawIssues.length > 0) {
    const parts = rawIssues.slice(0, 3).map(issue => {
      const key = Array.isArray(issue.path) && issue.path.length > 0 ? String(issue.path[issue.path.length - 1]) : '';
      const label = FIELD_LABELS[key] ?? key;
      const msg = typeof issue.message === 'string' ? issue.message : '格式不正確';
      return label ? `${label}：${msg}` : msg;
    });
    return { message: `欄位格式驗證失敗（${parts.join('；')}）`, issues: rawIssues };
  }
  const msg = typeof data.message === 'string' ? data.message : `HTTP ${fallbackStatus}`;
  return { message: msg, issues: rawIssues };
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    if (currentCsrf) headers['X-Union-CSRF'] = currentCsrf;
  }
  const response = await fetch(url, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try { data = JSON.parse(text) as Record<string, unknown>; }
    catch { data = { message: text }; }
  }
  if (!response.ok) {
    const { message, issues } = formatApiErrorMessage(data, response.status);
    const retryAfterMs = typeof data.retry_after_ms === 'number' ? data.retry_after_ms : undefined;
    throw new ApiError(
      response.status,
      typeof data.code === 'string' ? data.code : 'REQUEST_FAILED',
      message,
      retryAfterMs,
      issues,
    );
  }
  return data as T;
}

export type LanStatus = {
  remote?: boolean;
  enabled: boolean;
  interfaces: { address: string; prefix: number; name: string }[];
  port: number;
  url?: string;
  fingerprint?: string;
  until?: number | null;
};

export const api = {
  lan: (change?: {enabled:true; address:string; password:string; auto_close_minutes:number | 'never'} | {enabled:false}) =>
    request<LanStatus>('/api/lan', change ? {method:'POST', body:JSON.stringify(change)} : {}),
  monitoring:(policy?:Policy|'clear',password?:string)=>request<Policy&{used:number}>('/api/monitoring'+(policy==='clear'?'/clear':''),policy?{method:policy==='clear'?'POST':'PATCH',body:JSON.stringify({password,...(policy==='clear'?{}:policy)})}:{}),
  images:(id:string)=>request<{images:{ordinal:number;direction:string;mime:string;bytes:number}[]}>('/api/requests/'+encodeURIComponent(id)+'/images'),
  detail:(id:string)=>request<RequestView>('/api/requests/'+encodeURIComponent(id)),
  timeline:(minutes:number,signal:AbortSignal)=>request<{requests:Activity[];total:number;timestamp?:number}>('/api/requests?timeline='+minutes+'&limit=2000',{signal}),
  version:(notesFor?:string)=>request<DashboardVersion>('/api/version'+(notesFor?'?notes_for='+encodeURIComponent(notesFor):''),{signal:AbortSignal.timeout(10000)}),
  checkVersion:()=>request<DashboardVersion>('/api/version/check',{method:'POST',body:'{}'}),
  installVersion:(password:string,expected_commit:string,request_id:string)=>request<DashboardInstallation>('/api/version/install',{
    method:'POST',body:JSON.stringify({password,expected_commit,request_id}),signal:AbortSignal.timeout(15000),
  }),
  channelConfiguration:(id:string)=>request<{configuration:Record<string,unknown>}>(`/api/channels/${encodeURIComponent(id)}/configuration`),
  async me(): Promise<AuthState> {
    const res = await request<AuthState>('/api/auth/me');
    setCsrfToken(res.csrf_token);
    return res;
  },

  async login(username: string, password: string): Promise<{ authenticated: true; username: string; csrf_token: string }> {
    const res = await request<{ authenticated: true; username: string; csrf_token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setCsrfToken(res.csrf_token);
    return res;
  },

  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST', body: '{}' });
    setCsrfToken('');
  },

  overview(): Promise<OverviewSnapshot> {
    return request<OverviewSnapshot>('/api/overview');
  },

  requests(params: { slow?:boolean;images?:boolean;minutes?:number;before?:number;channelId?: string; status?: string; tool?: string; search?: string; limit?: number }, signal?: AbortSignal): Promise<{ requests: RequestView[]; total: number }> {
    const qs = new URLSearchParams();
    if (params.status === 'running' || params.slow) qs.set('activity','1');
    if(params.slow)qs.set('slow','1');
    if(params.images)qs.set('images','1');
    if(params.minutes)qs.set('minutes',String(params.minutes));
    if(params.before)qs.set('before_seq',String(params.before));
    if (params.channelId) qs.set('channel_id', params.channelId);
    if (params.tool) qs.set('tool', params.tool);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ requests: RequestView[]; total: number }>(`/api/requests${suffix}`, { signal });
  },

  setFreeze(frozen: boolean, reason?: string): Promise<Record<string, unknown>> {
    return request('/api/control/freeze', {
      method: 'POST',
      body: JSON.stringify({ frozen, ...(reason ? { reason } : {}) }),
    });
  },

  setChannelPaused(channelId: string, paused: boolean): Promise<{ channel: ChannelView }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}/pause`, {
      method: 'POST',
      body: JSON.stringify({ paused }),
    });
  },

  cancelJob(jobId: string, backendInstance: string): Promise<Record<string, unknown>> {
    return request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ backend_instance: backendInstance }),
    });
  },

  closeContext(contextId: string, backendInstance: string, cancelJobs = true): Promise<Record<string, unknown>> {
    return request(`/api/contexts/${encodeURIComponent(contextId)}/close`, {
      method: 'POST',
      body: JSON.stringify({ backend_instance: backendInstance, cancel_jobs: cancelJobs }),
    });
  },

  disconnectMcp(backendInstance: string, serverId: string, instanceId: string): Promise<Record<string, unknown>> {
    return request('/api/downstream/disconnect', {
      method: 'POST',
      body: JSON.stringify({ backend_instance: backendInstance, server_id: serverId, instance_id: instanceId }),
    });
  },

  shutdownInstance(backendInstance: string): Promise<Record<string, unknown>> {
    return request(`/api/instances/${encodeURIComponent(backendInstance)}/shutdown`, {
      method: 'POST',
      body: '{}',
    });
  },

  tunnelClients:()=>request<{openai:string|null;cloudflared:string|null}>('/api/tunnel-clients'),
  installTunnel:(client:string,password:string)=>request<{path:string}>('/api/tunnel-clients',{method:'POST',body:JSON.stringify({client,password})}),
  createChannel(payload: Record<string, unknown>, password: string): Promise<{ channel: ChannelView }> {
    return request('/api/channels', {
      method: 'POST',
      body: JSON.stringify({ ...payload, password }),
    });
  },

  updateChannel(channelId: string, payload: Record<string, unknown>): Promise<{ channel: ChannelView }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteChannel(channelId: string): Promise<{ deleted: boolean }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}`, {
      method: 'DELETE',
    });
  },

  importAutostart(): Promise<{ imported: ChannelView[]; skipped: string[] }> {
    return request('/api/channels/import-autostart', { method: 'POST', body: '{}' });
  },

  controlService(channelId: string, action: 'start' | 'stop' | 'restart'): Promise<Record<string, unknown>> {
    return request(`/api/channels/${encodeURIComponent(channelId)}/service/${action}`, {
      method: 'POST',
      body: '{}',
    });
  },

  systemRestart(password: string, request_id: string) {
    return request<{restart: RestartProgress; now: number}>('/api/system/restart', {
      method:'POST', body:JSON.stringify({password, request_id}), signal:AbortSignal.timeout(12000),
    });
  },
  restartProgress() {
    return request<{restart: RestartProgress | null; boot_id: string; now: number}>('/api/system/restart', {
      signal:AbortSignal.timeout(5000),
    });
  },

  systemShutdown(): Promise<{ shutting_down: boolean; tray_signaled: boolean }> {
    return request('/api/system/shutdown', { method: 'POST', body: '{}' });
  },
};
