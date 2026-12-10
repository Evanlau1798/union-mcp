import { HugeiconsIcon } from '@hugeicons/react';
import {
  ComputerTerminal01Icon,
  Copy01Icon,
  LockPasswordIcon,
  RefreshIcon,
  Shield01Icon,
  User02Icon,
} from '@hugeicons/core-free-icons';
import { useRef, useState } from 'react';
import { api, ApiError } from '@/api';
import { GlassActionButton, GlassButton, GlassCard } from '@/components/liquid-glass';
import { GlassInput } from '@/components/liquid-glass/glass-input';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { AuthState } from '@/types';

const BLUE_SWEEP = ['#0b3fb8', '#0a6cff', '#5aa9ff', '#d6e9ff'];
const FALLBACK_INIT_COMMAND = 'node dist/dashboard.js init-auth';

type Props = {
  auth: AuthState;
  onAuthenticated: (username: string) => void;
  onRecheck: () => Promise<AuthState>;
};

export function LoginView({ auth, onAuthenticated, onRecheck }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [checking, setChecking] = useState(false);
  const actionWrapRef = useRef<HTMLDivElement>(null);

  const handleLogin = async () => {
    setError(null);
    if (!username.trim() || !password) {
      setError('請輸入管理員帳號與密碼');
      throw new Error('Missing credentials');
    }
    try {
      const res = await api.login(username.trim(), password);
      setPassword('');
      return res;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '登入失敗';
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
      toast.success('已複製初始化指令，可直接貼到終端機執行');
    } catch {
      toast.error('無法存取剪貼簿，請手動選取指令複製');
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    try {
      const next = await onRecheck();
      if (next.configured) {
        toast.success('已偵測到管理員設定，請輸入帳密登入');
      } else {
        toast.info('尚未偵測到初始化設定，請先於終端機執行上方指令');
      }
    } finally {
      setChecking(false);
    }
  };

  const lockoutSeconds = Math.ceil((auth.lockout_remaining_ms ?? 0) / 1000);

  return (
    <div className="relative grid min-h-dvh place-items-center p-6">
      <GlassCard className="flex w-full max-w-md flex-col gap-5 p-7">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-2xl border border-sky-400/25 bg-sky-500/15 text-[#38A1FF]">
              <HugeiconsIcon icon={Shield01Icon} className="size-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-white">Union MCP Dashboard</h1>
              <p className="mt-0.5 text-xs text-white/55">本機 MCP 監控、即時流量與通道控制中心</p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              auth.configured
                ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200'
                : 'border-amber-400/35 bg-amber-500/15 text-amber-200'
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${auth.configured ? 'bg-emerald-400' : 'bg-amber-400'}`}
            />
            {auth.configured ? '本機驗證' : '尚未初始化'}
          </span>
        </div>

        {!auth.configured ? (
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <div className="text-sm font-medium text-white">首次使用前，請先在本機設定登入帳密</div>
              <p className="mt-1.5 text-xs leading-relaxed text-white/65">
                為保護本機 MCP 工具與金鑰安全，控制台僅監聽 <code className="font-mono text-white/85">127.0.0.1</code> 且不提供預設密碼。
                請先透過本機終端機建立一組管理員帳號與密碼，完成後即可進入監控與控制介面。
              </p>
            </div>

            <ol className="flex flex-col gap-3 text-xs text-white/75">
              <li className="flex flex-col gap-2">
                <div className="flex items-center gap-2 font-medium text-white/90">
                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/25 font-mono text-[11px] text-sky-200">1</span>
                  <span>開啟任意 PowerShell 或命令提示字元（無須切換目錄），貼上並執行：</span>
                </div>
                <div className="flex items-start justify-between gap-2 rounded-2xl border border-white/12 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-sky-200">
                  <div className="flex min-w-0 items-start gap-2 pt-0.5">
                    <HugeiconsIcon icon={ComputerTerminal01Icon} className="mt-0.5 size-4 shrink-0 text-white/45" />
                    <code className="select-all break-all leading-relaxed">{initCommand}</code>
                  </div>
                  <GlassButton
                    size="sm"
                    aria-label="複製初始化指令"
                    className="w-8 shrink-0 !px-0"
                    icon={<HugeiconsIcon icon={Copy01Icon} />}
                    onClick={() => void copyCommand(initCommand)}
                  />
                </div>
                <p className="pl-7 text-[11px] leading-relaxed text-white/45">
                  或於 PowerShell 執行：<code className="select-all break-all font-mono text-white/65">{cdNpmCommand}</code>
                </p>
              </li>

              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#0A84FF]/25 font-mono text-[11px] text-sky-200">2</span>
                <span className="leading-relaxed">
                  設定完成後會立即生效（無須重啟背景服務），點擊下方按鈕即可進入登入畫面。
                </span>
              </li>
            </ol>

            <GlassButton
              size="md"
              material="tinted"
              disabled={checking}
              icon={<HugeiconsIcon icon={RefreshIcon} />}
              className="w-full bg-[#0A84FF]/85 text-white"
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
              actionWrapRef.current?.querySelector('button')?.click();
            }}
          >
            <p className="text-xs leading-relaxed text-white/65">
              請輸入本機管理員帳號與密碼以檢視即時連線狀態、工具流量與通道控制。
            </p>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="dash-username" className="text-xs font-medium text-white/75">
                管理員帳號
              </label>
              <GlassInput
                id="dash-username"
                size="lg"
                name="username"
                autoComplete="username"
                placeholder="請輸入帳號"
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
              <label htmlFor="dash-password" className="text-xs font-medium text-white/75">
                管理員密碼
              </label>
              <GlassInput
                id="dash-password"
                size="lg"
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="請輸入密碼"
                value={password}
                onValueChange={val => {
                  setPassword(val);
                  if (error) { setError(null); setResetKey(n => n + 1); }
                }}
                start={<HugeiconsIcon icon={LockPasswordIcon} />}
                className="w-full"
              />
            </div>

            {lockoutSeconds > 0 ? (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-200">
                登入失敗次數過多，請於 {lockoutSeconds} 秒後再試。
              </div>
            ) : null}

            {error ? (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200">
                {error}
              </div>
            ) : null}

            <div ref={actionWrapRef}>
              <GlassActionButton
                resetKey={resetKey}
                size="lg"
                material="tinted"
                className="w-full bg-[#0A84FF] text-white"
                pendingLabel="驗證中"
                successLabel="已登入"
                errorLabel="重試"
                onAction={async () => {
                  const res = await handleLogin();
                  return res;
                }}
                sweep={{
                  from: 'center',
                  colors: BLUE_SWEEP,
                  change: () => onAuthenticated(username.trim()),
                }}
              >
                登入控制台
              </GlassActionButton>
            </div>

            <div className="flex flex-col items-center gap-1 text-center text-[11px] text-white/45">
              <span>忘記帳密？可於本機任意終端機執行以下指令重設：</span>
              <button
                type="button"
                className="max-w-full cursor-pointer break-all rounded-lg px-2 py-0.5 font-mono text-white/65 transition hover:bg-white/8 hover:text-sky-200"
                onClick={() => void copyCommand(initCommand)}
                title="點擊複製重設指令"
              >
                {initCommand}
              </button>
            </div>
          </form>
        )}
      </GlassCard>
    </div>
  );
}
