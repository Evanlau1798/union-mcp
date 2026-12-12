import { useEffect, useState } from 'react';
import { api, ApiError } from '@/api';
import type { DashboardVersion } from '../../../src/dashboard-updates';
import type { InstanceView } from '@/types';
import { GlassButton } from './liquid-glass';
import { GlassInput } from './liquid-glass/glass-input';
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogTitle,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogClose,
} from './liquid-glass/glass-dialog';

const checks: Record<string, string> = {
  available: '有更新可安裝',
  current: 'MCP 服務已是最新版本',
  local_ahead: '本機版本較新',
  diverged: '本機與遠端版本已分歧',
  unavailable: '目前無法確認更新',
  unknown_revision: '本機工作版本，尚無可驗證的更新識別',
  disabled: '更新檢查已停用',
};
const stages: Record<string, string> = {
  configuration: '核對設定',
  preflight: '檢查服務與工作',
  release: '驗證正式版本',
  prepare: '建置隔離版本',
  drain: '等待工作完成',
  switch: '切換啟動入口',
  startup: '啟動服務',
  health: '健康檢查',
  rollback: '回復服務',
};
const reasons: Record<string, string> = {
  active_work: '仍有工作在執行，請稍後再試',
  invalid_state: '無法確認工作狀態，請檢查服務紀錄',
  invalid_build: '無法驗證目前服務建置',
  release_changed: '正式版本已變更，請重新檢查更新',
  update_locked: '其他更新正在執行',
};
const jobs: Record<string, string> = {
  running: '更新進行中',
  updated: 'MCP 服務更新完成',
  current: 'MCP 服務已是指定版本',
  rolled_back: '新版啟動失敗，已回復原版本',
  rollback_failed: '回復未完成，請檢查本機更新紀錄',
  failed: '更新未完成，請檢查本機更新紀錄',
  unknown: '更新結果尚未確認，請先核對本機紀錄',
};
const updating = (data: DashboardVersion | null) => ['running', 'unknown'].includes(data?.job?.status ?? '');

export function VersionPanel({ instances }: { instances: InstanceView[] }) {
  const [version, setVersion] = useState<DashboardVersion | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState('');
  const [open, setOpen] = useState(false),
    [password, setPassword] = useState('');
  const [request, reload] = useState<{ mode: 'open' | 'manual' | 'installed' }>({ mode: 'open' });
  const pending = updating(version);
  useEffect(() => {
    let disposed = false;
    let timer: number;
    let polling = request.mode === 'installed';
    const load = async () => {
      try {
        let data = await (request.mode === 'manual' && !polling ? api.checkVersion() : api.version());
        if (disposed) return;
        const age = Date.now() - Date.parse(data.check.checked_at ?? '');
        const ttl = data.check.status === 'unavailable' ? 60_000 : 3_600_000;
        if (!updating(data) && request.mode !== 'manual' && !(age >= 0 && age < ttl)) {
          setVersion(data);
          polling = false;
          data = await api.checkVersion();
        }
        if (!disposed) {
          polling = updating(data);
          setVersion(data);
          setError('');
        }
      } catch (err) {
        if (!disposed) setError(err instanceof ApiError ? err.message : '無法確認更新，請重試');
      } finally {
        if (!disposed) {
          setBusy(false);
          if (polling) timer = window.setTimeout(load, 2000);
        }
      }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [request]);
  const check = () => {
    if (busy || pending) return;
    setBusy(true);
    setError('');
    reload({ mode: 'manual' });
  };
  const install = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.installVersion(password);
      setOpen(false);
      setVersion(prev => prev && { ...prev, can_install: false });
      reload({ mode: 'installed' });
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法開始更新');
      setBusy(false);
    } finally {
      setPassword('');
    }
  };
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="px-1 text-xs font-semibold text-[#86868B]">版本與更新</h2>
      <div className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold">
              MCP 服務 <span className="font-mono text-sm">{!version ? '讀取中…' : version.service_version ?? version.check.installed_commit?.slice(0, 12) ?? '版本未確認'}</span>
            </h3>
            {version?.service_version && version.check.installed_commit && (
              <p className="mt-1 font-mono text-xs text-[#86868B]">{version.check.installed_commit.slice(0, 12)}</p>
            )}
          </div>
          <GlassButton size="sm" material="tinted" className="chip link" disabled={busy || pending} onClick={check}>
            {busy ? '處理中…' : '檢查更新'}
          </GlassButton>
        </div>
        <p role="status" className="text-xs text-[#86868B]">
          {busy && !open ? '正在檢查更新…' : pending ? '正在確認更新結果…' : error ? '目前無法確認更新' : version
            ? version.check.reason === 'no_published_release'
              ? '尚無正式 Release'
              : checks[version.check.status]
            : '目前無法確認更新'}
          {!error && version?.check.latest_release ? ` · Release ${version.check.latest_release}` : ''}
          {!error && version?.check.latest_commit ? ` (${version.check.latest_commit.slice(0, 12)})` : ''}
        </p>
        {instances
          .filter((i) => i.status !== 'offline')
          .map((instance) => (
            <p
              key={instance.backend_instance}
              className="flex flex-wrap justify-between gap-2 break-all border-t border-black/5 pt-3 text-xs dark:border-white/10"
            >
              <span className="muted min-w-0 flex-1 break-all">{instance.channel_name}</span>
              <code>
                {typeof instance.update_status?.installed_commit === 'string'
                  ? instance.update_status.installed_commit.slice(0, 12)
                  : '版本未回報'}
              </code>
            </p>
          ))}
        {version?.can_install && !busy && (!error || open) && (
          <GlassButton
            size="sm"
            material="tinted"
            className="chip primary"
            onClick={() => {
              setError('');
              setOpen(true);
            }}
          >
            安裝 MCP 服務更新
          </GlassButton>
        )}
        {version?.job && (
          <p role="status" className="text-xs font-medium" data-update={version.job.status}>
            {reasons[version.job.reason ?? ''] ?? jobs[version.job.status] ?? version.job.status}
            {version.job.stage && stages[version.job.stage] ? ' · ' + stages[version.job.stage] : ''}
          </p>
        )}
        {version && (
          <div className="space-y-1 border-t border-black/5 pt-3 text-xs dark:border-white/10">
            <p className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">控制台 {version.version}</span>
              <code className="muted">{version.commit?.slice(0, 12) ?? '建置未知'}{version.dirty ? ' · 含本機修改' : ''}</code>
            </p>
            {version.service_version && version.version !== version.service_version && (
              <p className="muted">服務與控制台版本不同。請在主機上另行建置並重新啟動控制台。</p>
            )}
          </div>
        )}
        {error && !open && (
          <p role="alert" className="text-xs text-red-500">
            {error}
          </p>
        )}
      </div>
      <GlassDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setPassword('');
        }}
      >
        <GlassDialogContent>
          <GlassDialogTitle>安裝 MCP 服務更新？</GlassDialogTitle>
          <GlassDialogDescription>
            只更新 MCP 服務，控制台版本維持不變。工具連線會短暫中斷，新版啟動失敗時會回復。
          </GlassDialogDescription>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void install();
            }}
            className="space-y-4"
          >
            <label className="block text-xs">
              再次輸入控制台密碼
              <GlassInput
                material="tinted"
                className="mt-2 w-full"
                type="password"
                autoComplete="current-password"
                value={password}
                onValueChange={setPassword}
                clearable={false}
                required
              />
            </label>
            {error && (
              <p role="alert" className="text-xs text-red-500">
                {error}
              </p>
            )}
            <GlassDialogFooter>
              <GlassDialogClose disabled={busy}>取消</GlassDialogClose>
              <GlassDialogClose type="submit" variant="solid" disabled={busy || !password}>
                {busy ? '啟動中…' : '確認更新'}
              </GlassDialogClose>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </section>
  );
}
