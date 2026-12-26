import { connectText } from './components/connectionCopy';
import { cfLabel } from './onboarding/cfAutoWords';
import { t, type Language, type LanguageState } from '@/i18n';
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
    public readonly diagnostic?: string,
    public readonly offsets?: string[],
  ) {
    super(message);
  }
}

function fieldLabels(): Record<string, string> { return {
  name: t('通道名稱'),
  slug: t('通道識別碼（Slug）'),
  port: t('本機監聽連接埠'),
  public_url: t('對外網址（Public URL）'),
  issuer: 'Cloudflare Access Issuer',
  audience: 'Access Audience（AUD）',
  allowed_email: t('允許登入信箱'),
  cloudflared_executable: t('cloudflared 執行檔路徑'),
  tunnel_id: 'Tunnel ID',
  openai_tunnel_executable: t('OpenAI Tunnel 執行檔路徑'),
  cloudflare_tunnel_token: 'Cloudflare Tunnel Token',
  openai_api_key: 'OpenAI API Key',
  username: t('帳號'),
  password: t('密碼'),
}; }

function formatApiErrorMessage(data: Record<string, unknown>, fallbackStatus: number): { message: string; issues?: ValidationIssue[] } {
  const rawIssues = Array.isArray(data.issues) ? (data.issues as ValidationIssue[]) : undefined;
  if (rawIssues && rawIssues.length > 0) {
    const parts = rawIssues.slice(0, 3).map(issue => {
      const key = Array.isArray(issue.path) && issue.path.length > 0 ? String(issue.path[issue.path.length - 1]) : '';
      const label = fieldLabels()[key] ?? key;
      const msg = typeof issue.message === 'string' ? issue.message : t('格式不正確');
      return label ? `${label}：${msg}` : msg;
    });
    return { message: t('欄位格式驗證失敗（{0}）', parts.join('；')), issues: rawIssues };
  }
  switch (data.code) {
    case 'INVALID_CREDENTIALS': return { message: t('帳號或密碼不正確') };
    case 'AUTH_LOCKED': return { message: typeof data.retry_after_ms === 'number'
      ? t('登入失敗次數過多，請於 {0} 秒後再試', Math.ceil(data.retry_after_ms / 1000))
      : t('密碼驗證失敗過多，請稍後重試。') };
    case 'PASSWORD_REQUIRED': return { message: t('請重新輸入密碼以確認修改。') };
    case 'CHANNEL_BUSY': return { message: t('通道設定或更新正在處理，請稍後重試。') };
    case 'CHECKPOINT_BUSY': return { message: t('已移除圖片，資料庫仍在使用中，稍後將自動重試清理。') };
    case 'LOCAL_ONLY': return { message: t('請在主機上進行此操作。') };
    case 'AUTH_NOT_CONFIGURED': return { message: t('請先在主機設定登入帳密。') };
    case 'AUTH_CORRUPTED': return { message: t('認證設定無法讀取，請在主機重設帳密。') };
    case 'TUNNEL_IN_USE': return { message: connectText('inUse') };
    case 'CHANNEL_EXISTS': return { message: t('通道已存在，請使用其他識別碼。') };
    case 'CHANNEL_NOT_FOUND': return { message: t('找不到通道，請重新整理。') };
    case 'PORT_CONFLICT': return { message: t('其他通道已使用此連接埠。') };
    case 'INSTALL_FAILED': return { message: t('下載或驗證失敗，請檢查網路，或手動指定官方用戶端。') };
    case 'SERVICE_BUSY': return { message: t('服務正在啟動，請稍後重試。') };
    case 'UPDATE_BUSY': return { message: t('另有更新正在執行，或上次更新結果未確認。') };
    case 'UPDATE_NOT_AVAILABLE': return { message: t('目前無法安裝更新，請重新檢查。') };
    case 'PAYLOAD_TOO_LARGE': return { message: t('請求超過大小限制。') };
    case 'INVALID_CSRF': return { message: t('驗證資訊失效，請重新整理後再試。') };
    case 'RESTART_FAILED': return { message: t('無法完成重新啟動，請檢查服務設定與本機紀錄。') };
    case 'INTERNAL_ERROR': return { message: t('控制台發生錯誤，請檢查本機紀錄。') };
    case 'SERVICE_ERROR': return { message: [t('服務操作失敗'), data.message].filter(Boolean).join(' · ') };
    case 'SERVICE_TIMEOUT': return { message: [t('服務回應逾時'), data.message].filter(Boolean).join(' · ') };
    case 'INVALID_PATH': return { message: [t('路徑無效'), data.message].filter(Boolean).join(' · ') };
    case 'SECRET_WRITE_FAILED': return { message: [t('無法儲存憑證'), data.message].filter(Boolean).join(' · ') };
    case 'CONFIG_ROLLBACK_FAILED': return { message: [t('無法還原設定'), data.message].filter(Boolean).join(' · ') };
    case 'INVALID_ARGUMENT': return { message: [t('請檢查輸入內容'), data.message].filter(Boolean).join(' · ') };
    case 'UNAUTHORIZED':
    case 'REAUTH_FAILED': return { message: t('登入已過期，請重新登入') };
    case 'INVALID_LANGUAGE': return { message: t('請選擇支援的語言') };
    case 'LANGUAGE_READ_FAILED': return { message: t('無法讀取語言偏好') };
    case 'LANGUAGE_WRITE_FAILED': return { message: t('無法儲存語言偏好') };
    case 'CF_TOKEN_MISSING': return { message: cfLabel('missingBanner') };
    case 'CF_TOKEN_EXPIRED': return { message: cfLabel('expiredBanner') };
  }
  const msg = typeof data.message === 'string' ? data.message : `HTTP ${fallbackStatus}`;
  return { message: msg, issues: rawIssues };
}

export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = init.body instanceof Blob ? 'application/octet-stream' : 'application/json';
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
      typeof data.message === 'string' ? data.message : undefined,
      Array.isArray(data.offsets)&&data.offsets.every(v=>typeof v==='string'&&/^[+-]\d\d:\d\d$/.test(v)) ? data.offsets : undefined,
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

export type CfTokenStatus = {
  configured: boolean;
  status: 'missing' | 'configured' | 'valid' | 'expired' | 'invalid' | 'forbidden' | 'unreachable';
  updated_at: number | null;
  expires_on: string | null;
};

export const api = {
  language: (language?: Language) => request<LanguageState>('/api/language',
    language ? { method: 'PUT', body: JSON.stringify({ language }) } : undefined),
  siteTheme: (theme: 'light' | 'dark' | 'system') => request('/api/site-theme', {
    method: 'PUT', body: JSON.stringify({ theme }),
  }),
  lan: (change?: {enabled:true; address:string; password:string; auto_close_minutes:number | 'never'} | {enabled:false}) =>
    request<LanStatus>('/api/lan', change ? {method:'POST', body:JSON.stringify(change)} : {}),
  monitoring:(policy?:Policy|'clear',password?:string)=>request<Policy&{used:number}>('/api/monitoring'+(policy==='clear'?'/clear':''),policy?{method:policy==='clear'?'POST':'PATCH',body:JSON.stringify({password,...(policy==='clear'?{}:policy)})}:{}),
  images:(id:string)=>request<{images:{ordinal:number;direction:string;mime:string;bytes:number}[]}>('/api/requests/'+encodeURIComponent(id)+'/images'),
  detail:(id:string)=>request<RequestView>('/api/requests/'+encodeURIComponent(id)),
  timeline:(minutes:number,signal:AbortSignal,bots=false)=>request<{requests:Activity[];total:number;timestamp?:number;bots?:{id:string;name:string}[]}>('/api/requests?timeline='+minutes+'&limit=2000'+(bots?'&bots=1':''),{signal}),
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

  requests(params: { bots?:boolean;slow?:boolean;images?:boolean;minutes?:number;before?:number;channelId?: string; status?: string; tool?: string; search?: string; limit?: number }, signal?: AbortSignal): Promise<{ requests: RequestView[]; total: number; bots?:{id:string;name:string}[] }> {
    const qs = new URLSearchParams();
    if(params.bots)qs.set('bots','1');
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

  setChannelPaused(channelId: string, paused: boolean, scope?: string): Promise<{ channel: ChannelView }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}/pause`, {
      headers:scope?{'x-union-channel-scope':scope}:{},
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

  tunnelClients:()=>request<{openai:string|null;cloudflared:string|null;ego?:string|null;ego_status?:'installed'|'missing'|'unknown'}>('/api/tunnel-clients'),
  installTunnel:(client:string)=>request<{path:string}>('/api/tunnel-clients',{method:'POST',body:JSON.stringify({client})}),
  cfTokenStatus:(opts?:{verify?:boolean;force?:boolean})=>{
    const qs=new URLSearchParams();
    if(opts?.verify)qs.set('verify','1');
    if(opts?.force)qs.set('force','1');
    const suffix=qs.toString()?`?${qs.toString()}`:'';
    return request<CfTokenStatus>(`/api/cloudflare/token${suffix}`);
  },
  cfTokenSave:(api_token:string)=>request<CfTokenStatus>('/api/cloudflare/token',{method:'POST',body:JSON.stringify({api_token})}),
  cfTokenDelete:()=>request<CfTokenStatus&{deleted:boolean}>('/api/cloudflare/token',{method:'DELETE'}),
  cfInspect:(api_token?:string)=>request<{
    accounts:{id:string;name:string;team_domain:string|null;organization_status?:string;suggested_email?:string|null;email_source?:string|null}[];
    zones:{id:string;name:string;account_id:string}[];
    suggested_email:string|null;
  }>('/api/cloudflare/inspect',{method:'POST',body:JSON.stringify(api_token?{api_token}:{})}),
  cfProvision:(payload:Record<string,unknown>)=>request<{
    channel:ChannelView;
    started:boolean;
    cloudflare:{account_id:string;app_id:string;tunnel_id:string;hostname:string;team_domain:string;preconfigured_redirect_uris:string[]};
  }>('/api/cloudflare/provision',{method:'POST',body:JSON.stringify(payload)}),
  cfRedirectUri:(payload:{channel_id:string;created_at:number;api_token?:string;redirect_uri:string;account_id?:string;app_id?:string;hostname:string})=>request<{
    app_id:string;allowed_uris:string[];
  }>('/api/cloudflare/redirect-uri',{method:'POST',body:JSON.stringify(payload)}),
  createChannel(payload: Record<string, unknown>): Promise<{ channel: ChannelView }> {
    return request('/api/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateChannel(channelId: string, payload: Record<string, unknown>): Promise<{ channel: ChannelView }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteChannel(channelId: string, scope?: string): Promise<{ deleted: boolean }> {
    return request(`/api/channels/${encodeURIComponent(channelId)}`, {
      headers:scope?{'x-union-channel-scope':scope}:{},
      method: 'DELETE',
    });
  },

  importAutostart(): Promise<{ imported: ChannelView[]; skipped: string[] }> {
    return request('/api/channels/import-autostart', { method: 'POST', body: '{}' });
  },

  controlService(channelId: string, action: 'start' | 'stop' | 'restart', scope?: string): Promise<Record<string, unknown>> {
    return request(`/api/channels/${encodeURIComponent(channelId)}/service/${action}`, {
      headers:scope?{'x-union-channel-scope':scope}:{},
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

  systemUninstall(password: string, remove_data: boolean): Promise<{ uninstalling: boolean; state: 'accepted'; remove_data: boolean; portable: boolean }> {
    return request('/api/system/uninstall', {
      method: 'POST',
      body: JSON.stringify({ password, remove_data }),
      signal: AbortSignal.timeout(15000),
    });
  },
};
