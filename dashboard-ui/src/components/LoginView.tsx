import { HugeiconsIcon } from '@hugeicons/react';
import {
  ComputerTerminal01Icon,
  Copy01Icon,
  LockPasswordIcon,
  Moon02Icon,
  RefreshIcon,
  Shield01Icon,
  Sun03Icon,
  User02Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { authSweepColors } from '../motion';
import { api, ApiError } from '@/api';
import { GlassActionButton, GlassButton, GlassCard } from '@/components/liquid-glass';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { ThemeMode } from '@/theme';
import type { AuthState } from '@/types';

const FALLBACK_INIT_COMMAND = 'node dist/dashboard.js init-auth';

type Props = {
  auth: AuthState;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onAuthenticated: (username: string) => void;
  onRecheck: () => Promise<AuthState | null>;
};

export function LoginView({ auth, theme, onToggleTheme, onAuthenticated, onRecheck }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [checking, setChecking] = useState(false);
  const [lockoutSeconds, setLockoutSeconds] = useState(() => Math.ceil((auth.lockout_remaining_ms ?? 0) / 1000));

  useEffect(() => {
    setLockoutSeconds(Math.ceil((auth.lockout_remaining_ms ?? 0) / 1000));
  }, [auth.lockout_remaining_ms]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutSeconds(prev => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds > 0]);

  const handleLogin = async () => {
    setError(null);
    if (lockoutSeconds > 0) {
      setError(`登入失敗次數過多，請於 ${lockoutSeconds} 秒後再試`);
      throw new Error('Locked out');
    }
    if (!username.trim() || !password) {
      setError('請輸入管理員帳號與密碼');
      throw new Error('Missing credentials');
    }
    // The glass renderer captures the form synchronously as soon as onAction returns.
    flushSync(() => {
      setSubmitting(true);
      setShowPassword(false);
    });
    try {
      const res = await api.login(username.trim(), password);
      setPassword('');
      return res;
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError && err.retryAfterMs && err.retryAfterMs > 0) {
        setLockoutSeconds(Math.ceil(err.retryAfterMs / 1000));
      }
      const msg = err instanceof ApiError ? err.message : '登入失敗，請稍後重試';
      setError(msg);
      throw err;
    }
  };

  const initCommand = auth.init_command || FALLBACK_INIT_COMMAND;
  const cdNpmCommand = auth.project_root
    ? `cd "${auth.project_root}"; npm.cmd run dashboard:init-auth`
    : 'npm.cmd run dashboard:init-auth';

  const copyCommand = async (text = initCommand) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('已複製指令，可直接貼到終端機執行');
    } catch {
      toast.error('無法存取剪貼簿，請手動選取指令複製');
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    try {
      const next = await onRecheck();
      if (!next) return;
      if (next.configured) {
        toast.success('已偵測到管理員設定，請輸入帳密登入');
      } else {
        toast.info('尚未偵測到初始化設定，請先於終端機執行上方指令');
      }
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="relative h-dvh overflow-x-hidden overflow-y-auto">
      <div className="fixed top-4 right-5 z-10 hidden md:block">
        <GlassButton
          size="sm"
          material="clear"
          aria-label={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
          title={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
          icon={<HugeiconsIcon icon={theme === 'dark' ? Sun03Icon : Moon02Icon} />}
          onClick={onToggleTheme}
        >
          {theme === 'dark' ? '淺色' : '深色'}
        </GlassButton>
      </div>

      <div className="flex min-h-full items-center justify-center p-6 pt-16">
        <GlassCard className="flex w-full min-w-0 max-w-md flex-col gap-6 p-5 sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-2xl bg-[#F2F2F7] text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]">
                <HugeiconsIcon icon={Shield01Icon} className="size-5" />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Union MCP
                </h1>
                <p className="mt-0.5 text-xs text-[#6E6E73] dark:text-[#98989D]">
                  本機監控、即時流量與通道控制中心
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 pt-1 text-xs text-[#6E6E73] dark:text-[#98989D]">
              <span className={`size-2 rounded-full ${auth.configured ? 'bg-[#34C759]' : 'bg-[#FF9500]'}`} />
              {auth.configured ? (location.protocol === 'https:' ? '區網驗證' : '本機驗證') : '尚未初始化'}
            </span>
          </div>

          {!auth.configured ? (
            <div className="flex flex-col gap-5">
              <div className="rounded-2xl bg-[#F2F2F7] p-4 dark:bg-[#2C2C2E]">
                <div className="text-sm font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  首次使用前，請先在本機設定登入帳密
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                  控制台僅監聽 <code className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">127.0.0.1</code> 且不提供預設密碼。
                  請於終端機建立管理員帳號與密碼，完成後即可登入。
                </p>
              </div>

              <ol className="flex flex-col gap-3.5 text-xs text-[#1D1D1F] dark:text-[#F5F5F7]">
                <li className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 font-medium">
                    <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#F2F2F7] font-mono text-[11px] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">1</span>
                    <span>開啟任意終端機（無須切換目錄），貼上並執行：</span>
                  </div>
                  <div className="flex items-start justify-between gap-2 rounded-2xl bg-[#F2F2F7] px-3.5 py-2.5 font-mono text-xs text-[#1D1D1F] dark:bg-[#161618] dark:text-[#F5F5F7]">
                    <div className="flex min-w-0 items-start gap-2 pt-0.5">
                      <HugeiconsIcon icon={ComputerTerminal01Icon} className="mt-0.5 size-4 shrink-0 text-[#6E6E73] dark:text-[#98989D]" />
                      <code className="select-all break-all leading-relaxed">{initCommand}</code>
                    </div>
                    <GlassButton size="sm" pull={false} material="tinted"
                      type="button"
                      aria-label="複製初始化指令"
                      title="複製初始化指令"
                      onClick={() => void copyCommand(initCommand)}
                      className="chip icon-control"
                    >
                      <HugeiconsIcon icon={Copy01Icon} className="size-4" />
                    </GlassButton>
                  </div>
                  <p className="pl-7 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                    或於 PowerShell 執行：<code className="select-all break-all font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">{cdNpmCommand}</code>
                  </p>
                </li>

                <li className="flex items-start gap-2">
                  <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#F2F2F7] font-mono text-[11px] text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">2</span>
                  <span className="leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                    設定完成後立即生效（無須重啟背景服務），按下「重新檢查狀態」即可登入。
                  </span>
                </li>
              </ol>

              <GlassButton
                size="md"
                material="tinted"
                disabled={checking}
                icon={<HugeiconsIcon icon={RefreshIcon} />}
                className="w-full bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                onClick={() => void handleRecheck()}
              >
                {checking ? '檢查中...' : '我已完成設定，重新檢查狀態'}
              </GlassButton>
            </div>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={event => {
                event.preventDefault();
                const submitBtn = event.currentTarget.querySelector<HTMLButtonElement>('button[data-login-submit]');
                submitBtn?.click();
              }}
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor="dash-username" className="px-1 text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                  管理員帳號
                </label>
                <GlassInput
                  readOnly={submitting}
                  id="dash-username"
                  size="lg"
                  name="username"
                  autoComplete="username"
                  placeholder="請輸入帳號"
                  clearLabel="清除"
                  value={username}
                  onValueChange={val => {
                    setUsername(val);
                    if (error) { setError(null); setResetKey(n => n + 1); }
                  }}
                  start={<HugeiconsIcon icon={User02Icon} />}
                  className="w-full"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="dash-password" className="px-1 text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                  管理員密碼
                </label>
                <GlassInput
                  readOnly={submitting}
                  id="dash-password"
                  size="lg"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="請輸入密碼"
                  clearLabel="清除"
                  value={password}
                  onValueChange={val => {
                    setPassword(val);
                    if (error) { setError(null); setResetKey(n => n + 1); }
                  }}
                  start={<HugeiconsIcon icon={LockPasswordIcon} />}
                  end={
                    <button
                      type="button"
                      disabled={submitting}
                      tabIndex={0}
                      aria-label={showPassword ? '隱藏密碼' : '顯示密碼'}
                      title={showPassword ? '隱藏密碼' : '顯示密碼'}
                      onClick={event => {
                        event.stopPropagation();
                        setShowPassword(prev => !prev);
                      }}
                      className="cursor-pointer rounded-full p-1 text-[#6E6E73] transition hover:text-[#1D1D1F] focus-visible:outline-2 focus-visible:outline-[#007AFF] dark:text-[#98989D] dark:hover:text-[#F5F5F7]"
                    >
                      <HugeiconsIcon icon={showPassword ? ViewOffSlashIcon : ViewIcon} className="size-4" />
                    </button>
                  }
                  className="w-full"
                />
              </div>

              {lockoutSeconds > 0 ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 text-xs text-[#1D1D1F] tabular-nums dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"
                >
                  <span className="size-2 shrink-0 rounded-full bg-[#FF9500]" />
                  <span>登入失敗次數過多，請於 {lockoutSeconds} 秒後再試。</span>
                </div>
              ) : null}

              {error ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl bg-[#F2F2F7] px-3.5 py-2.5 text-xs text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-[#F5F5F7]"
                >
                  <span className="size-2 shrink-0 rounded-full bg-[#FF3B30] dark:bg-[#FF453A]" />
                  <span>{error}</span>
                </div>
              ) : null}

              <div className="flex justify-center pt-1">
                <GlassActionButton
                  data-login-submit=""
                  type="button"
                  aria-label="登入控制台"
                  disabled={lockoutSeconds > 0}
                  resetKey={resetKey}
                  size="lg"
                  material="tinted"
                  className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                  pendingLabel="驗證中"
                  successLabel="已登入"
                  errorLabel="重試"
                  onAction={handleLogin}
                  sweep={{
                    from: 'center',
                    colors: authSweepColors,
                    tune: { gather: 330, hold: 0, strike: 0.48, snap: 180 },
                    change: () => onAuthenticated(username.trim()),
                  }}
                >
                  登入控制台
                </GlassActionButton>
                <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
              </div>

              <div className="login-help" inert={submitting}>
                <div className="min-h-0 overflow-hidden">
                  <div className="flex flex-col items-center gap-1.5 border-t border-black/[0.07] pt-3.5 text-center text-[11px] text-[#6E6E73] dark:border-white/[0.08] dark:text-[#98989D]">
                    {location.protocol === 'https:' ? (
                      <span>請先在主機核對憑證指紋，再登入控制台。</span>
                    ) : <>
                      <span>忘記帳密？點擊下方指令複製後於終端機執行重設</span>
                      <GlassButton size="sm" pull={false} material="tinted"
                        type="button"
                        className="reset-command w-full min-w-0 rounded-2xl font-mono"
                        onClick={() => void copyCommand(initCommand)}
                        title="點擊複製重設指令"
                      >
                        <HugeiconsIcon icon={Copy01Icon} className="size-3.5 shrink-0 text-[#6E6E73] dark:text-[#98989D]" />
                        <code className="min-w-0 flex-1 text-left whitespace-pre-wrap wrap-anywhere">{initCommand}</code>
                      </GlassButton>
                    </>}
                  </div>
                </div>
              </div>
            </form>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
