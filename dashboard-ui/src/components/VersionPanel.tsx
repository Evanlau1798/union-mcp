import { label as setup } from '@/onboarding/words';
import { isolatedPreview } from '@/features';
import { t } from '@/i18n';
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
  get available() { return t('有更新可安裝'); },
  get current() { return t('已是最新版本'); },
  get local_ahead() { return t('本機版本較 GitHub 正式版新'); },
  get diverged() { return t('本機與遠端版本已分歧'); },
  get unavailable() { return t('目前無法確認更新'); },
  get unknown_revision() { return t('本機工作版本，尚無可驗證的更新識別'); },
  get disabled() { return t('更新檢查已停用'); },
};
const stages: Record<string, string> = {
  get configuration() { return t('核對設定'); },
  get local_commit() { return t('核對本機版本'); },
  get preflight() { return t('檢查服務與工作'); },
  get release() { return t('驗證正式版本'); },
  get prepare() { return t('建置 MCP 服務'); },
  get dashboard_build() { return t('建置控制台'); },
  get dashboard_switch() { return t('重新啟動並驗證控制台'); },
  get drain() { return t('等待工作完成'); },
  get switch() { return t('切換啟動入口'); },
  get startup() { return t('啟動服務'); },
  get health() { return t('健康檢查'); },
  get rollback() { return t('回復服務'); },
};
const reasons: Record<string, string> = {
  get tunnel_failed() { return t('Tunnel 啟動失敗，請檢查客戶端與連線設定'); },
  get service_identity() { return t('無法驗證服務身分，請檢查是否有重複程序'); },
  get startup_failed() { return t('無法啟動服務，請檢查服務紀錄'); },
  get health_failed() { return t('服務未通過健康檢查'); },
  get launcher_failed() { return t('無法切換啟動器，請檢查檔案權限'); },
  get active_work() { return t('仍有工作在執行，請稍後再試'); },
  get invalid_state() { return t('無法確認工作狀態，請檢查服務紀錄'); },
  get invalid_build() { return t('無法驗證目前服務建置'); },
  get release_changed() { return t('正式版本已變更，請重新檢查更新'); },
  get update_locked() { return t('其他更新正在執行'); },
};
const jobs: Record<string, string> = {
  get running() { return t('更新進行中'); },
  get current() { return t('已是指定版本'); },
  get rolled_back() { return t('新版啟動失敗，已回復原版本'); },
  get rollback_failed() { return t('回復未完成，請檢查本機更新紀錄'); },
  get failed() { return t('更新未完成，請檢查本機更新紀錄'); },
  get unknown() { return t('更新結果尚未確認，請先核對本機紀錄'); },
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
  const outcome = job && [jobs[job.status], reasons[job.reason ?? '']].filter(Boolean).join(' · ');
  const stage = stages[job?.stage ?? ''];
  const tag = dialog === 'notes' ? ticket?.tag : version?.check.latest_release ?? ticket?.tag;
  const notes = ticket?.notes || version?.release_notes;
  const target = tag || (ticket?.commit ?? version?.check.latest_commit)?.slice(0, 12);
  return (
    <section className="min-w-0 space-y-2">
      <h2 className="px-1 text-xs font-semibold text-[#86868B]">{t('版本與更新')}</h2>
      <div className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <img src="/union.svg?v=2" width={36} height={36} alt="" />
            <div className="min-w-0 break-words">
              <h3 className="font-semibold">
                Union MCP <span className="font-mono text-sm">{!version ? t('讀取中…') : 'v' + version.version}</span>
              </h3>
              {version && (split || !version.versions_match) && <p className="muted mt-1 text-xs">
                {split ? t('部分元件版本不一致') : !online.length ? setup('noServices') : t('服務版本待確認')}
              </p>}
            </div>
          </div>
          <GlassButton size="sm" material="tinted" className="chip link" disabled={busy || pending} onClick={check}>
            {busy ? t('處理中…') : t('檢查更新')}
          </GlassButton>
        </div>
        <p role="status" className="break-all text-xs text-[#86868B]">
          {busy && !open ? t('正在檢查更新…') : pending ? t('正在確認更新結果…') : error ? t('目前無法確認更新') : split && version?.check.status === 'current' ? t('已找到對應的正式版本') : version
            ? version.check.reason === 'no_published_release'
              ? t('尚無正式 Release')
              : isolatedPreview && version.check.status === 'available' ? setup('previewAvailable') : checks[version.check.status]
            : t('目前無法確認更新')}
          {!error && !isolatedPreview && version?.can_install && version.check.latest_release ? ` · Release ${version.check.latest_release}` : ''}
        </p>
        {!isolatedPreview && version?.can_install && !busy && (!error || open) && (
          <GlassButton
            size="sm"
            material="tinted"
            className="chip primary"
            onClick={confirm}
          >
            {version.can_migrate ? t('轉換為免編譯版') : t('更新 Union MCP')}
          </GlassButton>
        )}
        {job && !['updated', 'current'].includes(job.status) && (
          <p role="status" className="text-xs font-medium" data-update={job.status}>
            {outcome}{stage && ' · ' + stage}
          </p>
        )}
        {version && (
          <details className="border-t border-black/5 pt-3 text-xs dark:border-white/10" open={split || undefined}>
            <summary className="muted cursor-pointer">{t('建置資訊')}</summary>
            <dl className="mt-3 space-y-2">
              <div className="flex justify-between gap-2">
                <dt>{t('控制台')}</dt><dd className="font-mono">{version.commit?.slice(0,12) ?? t('未確認')}{version.dirty && t(' · 含本機修改')}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt>{t('服務')}</dt><dd className="font-mono">{version.service_version && 'v' + version.service_version + ' · '}{installed?.slice(0,12) ?? t('未確認')}</dd>
              </div>
              {version.check.latest_release && <div className="flex justify-between gap-2">
                <dt>{t('GitHub 正式版')}</dt><dd className="font-mono">{version.check.latest_release}</dd>
              </div>}
              {online.map(instance => (
                <div key={instance.backend_instance} className="flex justify-between gap-2">
                  <dt className="muted min-w-0 break-all">{instance.channel_name}</dt>
                  <dd className="shrink-0 font-mono">{typeof instance.update_status?.installed_commit === 'string'
                    ? instance.update_status.installed_commit.slice(0,12) : t('未回報')}</dd>
                </div>
              ))}
            </dl>
            {split && <p className="mt-3">{t('重新啟動會沿用已安裝的版本。請使用同一筆建置更新控制台與服務。')}</p>}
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
              <GlassDialogTitle>Union MCP {target} {t('更新內容')}</GlassDialogTitle>
              <GlassDialogDescription>{t('已安裝版本 ·')} {ticket?.commit.slice(0, 12)}</GlassDialogDescription>
              {notes ? <ReleaseNotes body={notes} /> : <p className="text-sm">{t('暫時無法顯示更新說明。')}</p>}
              {tag && (
                <a className="text-sm text-blue-500 hover:underline" target="_blank" rel="noopener noreferrer"
                  href={'https://github.com/Evanlau1798/union-mcp/releases/tag/' + encodeURIComponent(tag)}>
                  {t('在 GitHub 查看完整說明 ↗')}
                </a>
              )}
              <GlassDialogFooter><GlassDialogClose variant="solid">{t('完成')}</GlassDialogClose></GlassDialogFooter>
            </>
          ) : locked ? (
            <>
              <GlassDialogTitle>{t('正在更新 Union MCP')} {target}</GlassDialogTitle>
              <GlassDialogDescription>{t('控制台重新啟動後，請重新登入以查看更新內容。')}</GlassDialogDescription>
              <div role="status" className="mb-2 flex items-center gap-3 text-sm">
                <span aria-hidden className="size-4 shrink-0 rounded-full border-2 border-blue-500 border-t-transparent motion-safe:animate-spin" />
                {error || (job?.status === 'unknown' ? t('正在核對更新結果…') : job?.status === 'running' ? stage || t('正在安裝…') : t('正在確認版本…'))}
              </div>
            </>
          ) : dialog === 'result' ? (
            <>
              <GlassDialogTitle>{t('Union MCP 更新結果')}</GlassDialogTitle>
              <GlassDialogDescription>{[outcome, error].filter(Boolean).join(' · ') || t('請核對本機更新紀錄。')}</GlassDialogDescription>
              <GlassDialogFooter><GlassDialogClose variant="solid">{t('關閉')}</GlassDialogClose></GlassDialogFooter>
            </>
          ) : dialog === 'confirm' ? (
            <>
              <GlassDialogTitle>{version?.can_migrate ? t('轉換為免編譯版 {0}？', target ?? '') : t('更新 Union MCP 至 {0}？', target ?? '')}</GlassDialogTitle>
              <GlassDialogDescription>
                {version?.can_migrate?t('保留帳密與紀錄，改用已簽署的 Windows 發行包。'):t('控制台與 MCP 服務會一起更新。')}{t('連線將短暫中斷，更新後需重新登入。「永不」會在原私人網路恢復連入，限時連入將關閉。')}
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
                  {t('再次輸入控制台密碼')}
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
                  <GlassDialogClose disabled={busy}>{t('取消')}</GlassDialogClose>
                  <GlassDialogClose type="submit" variant="solid" disabled={busy || !password}>
                    {t('確認更新')}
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
