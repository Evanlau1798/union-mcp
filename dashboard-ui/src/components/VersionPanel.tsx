import { useState } from 'react';
import { useServiceUpdate } from '@/useServiceUpdate';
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
  current: '已是最新版本',
  local_ahead: '本機版本較 GitHub 正式版新',
  diverged: '本機與遠端版本已分歧',
  unavailable: '目前無法確認更新',
  unknown_revision: '本機工作版本，尚無可驗證的更新識別',
  disabled: '更新檢查已停用',
};
const stages: Record<string, string> = {
  configuration: '核對設定',
  preflight: '檢查服務與工作',
  release: '驗證正式版本',
  prepare: '建置 MCP 服務',
  dashboard_build: '建置控制台',
  dashboard_switch: '重新啟動並驗證控制台',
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
  current: '已是指定版本',
  rolled_back: '新版啟動失敗，已回復原版本',
  rollback_failed: '回復未完成，請檢查本機更新紀錄',
  failed: '更新未完成，請檢查本機更新紀錄',
  unknown: '更新結果尚未確認，請先核對本機紀錄',
};
function ReleaseNotes({ body }: { body: string }) {
  // Render text only. Release Markdown can contain arbitrary HTML, images and links.
  return (
    <div tabIndex={0} className="min-h-0 max-h-[45dvh] space-y-1.5 overflow-y-auto overscroll-contain text-sm leading-relaxed [overflow-wrap:anywhere]">
      {body.split(/\r?\n/).map((line, index) => {
        if (/^#{1,6} /.test(line)) return <h3 key={index} className="pt-2 font-semibold first:pt-0">{line.replace(/^#+ /, '')}</h3>;
        return line && <p key={index}>{line.replace(/^[-*] /, '• ')}</p>;
      })}
    </div>
  );
}

export function VersionPanel({ instances }: { instances: InstanceView[] }) {
  const { version, busy, error, pending, check, install, dialog, locked, ticket, confirm, close } = useServiceUpdate();
  const [password, setPassword] = useState('');
  const online = instances.filter(instance => instance.status !== 'offline');
  const installed = version?.check.installed_commit;
  const mismatched = online.filter(instance => typeof instance.update_status?.installed_commit === 'string'
    && installed && instance.update_status.installed_commit !== installed);
  const split = version?.versions_match === false || !!mismatched.length;
  const open = dialog !== 'closed';
  const job = version?.job;
  const outcome = job && (reasons[job.reason ?? ''] ?? jobs[job.status]);
  const stage = stages[job?.stage ?? ''];
  const tag = dialog === 'notes' ? ticket?.tag : version?.check.latest_release ?? ticket?.tag;
  const notes = ticket?.notes || version?.release_notes;
  const target = tag || (ticket?.commit ?? version?.check.latest_commit)?.slice(0, 12);
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="px-1 text-xs font-semibold text-[#86868B]">版本與更新</h2>
      <div className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <img src="/union.svg" width={36} height={36} alt="" />
            <div className="min-w-0 break-words">
              <h3 className="font-semibold">
                Union MCP <span className="font-mono text-sm">{!version ? '讀取中…' : 'v' + version.version}</span>
              </h3>
              {version && (split || !version.versions_match) && <p className="muted mt-1 text-xs">
                {split ? '部分元件版本不一致' : '服務版本待確認'}
              </p>}
            </div>
          </div>
          <GlassButton size="sm" material="tinted" className="chip link" disabled={busy || pending} onClick={check}>
            {busy ? '處理中…' : '檢查更新'}
          </GlassButton>
        </div>
        <p role="status" className="break-all text-xs text-[#86868B]">
          {busy && !open ? '正在檢查更新…' : pending ? '正在確認更新結果…' : error ? '目前無法確認更新' : split && version?.check.status === 'current' ? '已找到對應的正式版本' : version
            ? version.check.reason === 'no_published_release'
              ? '尚無正式 Release'
              : checks[version.check.status]
            : '目前無法確認更新'}
          {!error && version?.can_install && version.check.latest_release ? ` · Release ${version.check.latest_release}` : ''}
        </p>
        {version?.can_install && !busy && (!error || open) && (
          <GlassButton
            size="sm"
            material="tinted"
            className="chip primary"
            onClick={confirm}
          >
            {version.can_migrate ? '轉換為免編譯版' : '更新 Union MCP'}
          </GlassButton>
        )}
        {job && !['updated', 'current'].includes(job.status) && (
          <p role="status" className="text-xs font-medium" data-update={job.status}>
            {outcome}{stage && ' · ' + stage}
          </p>
        )}
        {version && (
          <details className="border-t border-black/5 pt-3 text-xs dark:border-white/10" open={split || undefined}>
            <summary className="muted cursor-pointer">建置資訊</summary>
            <dl className="mt-3 space-y-2">
              <div className="flex justify-between gap-2">
                <dt>控制台</dt><dd className="font-mono">{version.commit?.slice(0,12) ?? '未確認'}{version.dirty && ' · 含本機修改'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>服務</dt><dd className="font-mono">{version.service_version && 'v' + version.service_version + ' · '}{installed?.slice(0,12) ?? '未確認'}</dd>
              </div>
              {version.check.latest_release && <div className="flex justify-between gap-2">
                <dt>GitHub 正式版</dt><dd className="font-mono">{version.check.latest_release}</dd>
              </div>}
              {online.map(instance => (
                <div key={instance.backend_instance} className="flex justify-between gap-2">
                  <dt className="muted min-w-0 break-all">{instance.channel_name}</dt>
                  <dd className="shrink-0 font-mono">{typeof instance.update_status?.installed_commit === 'string'
                    ? instance.update_status.installed_commit.slice(0,12) : '未回報'}</dd>
                </div>
              ))}
            </dl>
            {split && <p className="mt-3">重新啟動會沿用已安裝的版本。請使用同一筆建置更新控制台與服務。</p>}
          </details>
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
          if (!next && !locked) {
            close();
            setPassword('');
          }
        }}
      >
        <GlassDialogContent className="[overflow-wrap:anywhere]">
          {dialog === 'notes' ? (
            <>
              <GlassDialogTitle>Union MCP {target} 更新內容</GlassDialogTitle>
              <GlassDialogDescription>已安裝版本 · {ticket?.commit.slice(0, 12)}</GlassDialogDescription>
              {notes ? <ReleaseNotes body={notes} /> : <p className="text-sm">暫時無法顯示更新說明。</p>}
              {tag && (
                <a className="text-sm text-blue-500 hover:underline" target="_blank" rel="noopener noreferrer"
                  href={'https://github.com/Evanlau1798/union-mcp/releases/tag/' + encodeURIComponent(tag)}>
                  在 GitHub 查看完整說明 ↗
                </a>
              )}
              <GlassDialogFooter><GlassDialogClose variant="solid">完成</GlassDialogClose></GlassDialogFooter>
            </>
          ) : locked ? (
            <>
              <GlassDialogTitle>正在更新 Union MCP {target}</GlassDialogTitle>
              <GlassDialogDescription>控制台重新啟動後，請重新登入以查看更新內容。</GlassDialogDescription>
              <div role="status" className="mb-2 flex items-center gap-3 text-sm">
                <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-blue-500 border-t-transparent motion-safe:animate-spin" />
                {error || (job?.status === 'unknown' ? '正在核對更新結果…' : job?.status === 'running' ? stage || '正在安裝…' : '正在確認版本…')}
              </div>
            </>
          ) : dialog === 'result' ? (
            <>
              <GlassDialogTitle>Union MCP 更新結果</GlassDialogTitle>
              <GlassDialogDescription>{error || outcome || '請核對本機更新紀錄。'}</GlassDialogDescription>
              <GlassDialogFooter><GlassDialogClose variant="solid">關閉</GlassDialogClose></GlassDialogFooter>
            </>
          ) : dialog === 'confirm' ? (
            <>
              <GlassDialogTitle>{version?.can_migrate ? '轉換為免編譯版' : '更新 Union MCP 至'} {target}？</GlassDialogTitle>
              <GlassDialogDescription>
                {version?.can_migrate?'保留帳密與紀錄，改用已簽署的 Windows 發行包。':'控制台與 MCP 服務會一起更新。'}連線將短暫中斷，更新後需重新登入。「永不」會在原私人網路恢復連入，限時連入將關閉。
              </GlassDialogDescription>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void install(password);
                  setPassword('');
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
                    確認更新
                  </GlassDialogClose>
                </GlassDialogFooter>
              </form>
            </>
          ) : null}
        </GlassDialogContent>
      </GlassDialog>
    </section>
  );
}
