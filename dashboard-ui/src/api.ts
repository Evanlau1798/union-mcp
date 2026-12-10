import type { AuthState, ChannelView, OverviewSnapshot, RequestView } from './types';

let currentCsrf = '';

export function setCsrfToken(token: string | undefined): void {
  currentCsrf = token ?? '';
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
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
    throw new ApiError(
      response.status,
      typeof data.code === 'string' ? data.code : 'REQUEST_FAILED',
      typeof data.message === 'string' ? data.message : `HTTP ${response.status}`,
    );
  }
  return data as T;
}

export const api = {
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

  requests(params: { channelId?: string; status?: string; search?: string; limit?: number }): Promise<{ requests: RequestView[]; total: number }> {
    const qs = new URLSearchParams();
    if (params.channelId) qs.set('channel_id', params.channelId);
    if (params.status) qs.set('status', params.status);
    if (params.search) qs.set('search', params.search);
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ requests: RequestView[]; total: number }>(`/api/requests${suffix}`);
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

  systemShutdown(): Promise<{ shutting_down: boolean; tray_signaled: boolean }> {
    return request('/api/system/shutdown', { method: 'POST', body: '{}' });
  },
};
