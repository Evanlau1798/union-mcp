import { HugeiconsIcon } from '@hugeicons/react';
import {
  Activity01Icon,
  Add01Icon,
  Alert02Icon,
  DashboardSquare01Icon,
  Layers01Icon,
  Logout01Icon,
  Moon02Icon,
  ServerStack01Icon,
  Settings02Icon,
  Sun03Icon,
} from '@hugeicons/core-free-icons';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  GlassButton,
  GlassButtonGroup,
  GlassButtonGroupItem,
  GlassButtonGroupSeparator,
  GlassTabs,
} from '@/components/liquid-glass';
import {
  createConfirm,
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog';
import type { ThemeMode } from '@/theme';

export type TabKey = 'overview' | 'traffic' | 'sessions' | 'channels' | 'settings';

const tabs = [
  { value: 'overview', label: '總覽', icon: <HugeiconsIcon icon={DashboardSquare01Icon} /> },
  { value: 'traffic', label: '流量', icon: <HugeiconsIcon icon={Activity01Icon} /> },
  { value: 'sessions', label: '連線', icon: <HugeiconsIcon icon={Layers01Icon} /> },
  { value: 'channels', label: '通道', icon: <HugeiconsIcon icon={ServerStack01Icon} /> },
  { value: 'settings', label: '設定', icon: <HugeiconsIcon icon={Settings02Icon} /> },
];

type Props = {
  tab: TabKey;
  onTabChange: (tab: TabKey) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  username?: string;
  frozen: boolean;
  freezeReason?: string | null;
  connected: boolean;
  onUnfreeze: () => Promise<void>;
  onOpenAddChannel: () => void;
  onLogout: () => Promise<void>;
};

export function TopBar({
  tab,
  onTabChange,
  theme,
  onToggleTheme,
  username,
  frozen,
  freezeReason,
  connected,
  onUnfreeze,
  onOpenAddChannel,
  onLogout,
}: Props) {
  const mobileNav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = mobileNav.current!;
    const positions = new WeakMap<HTMLElement, number>();
    const show = () => nav.removeAttribute('data-hidden');
    const media = matchMedia('(max-width: 767px)');
    function scroll(event: Event) {
      const el = event.target;
      if (!media.matches || !(el instanceof HTMLElement) || !el.closest('main') || el.scrollHeight <= el.clientHeight) return;
      const top = Math.max(0, Math.min(el.scrollTop, el.scrollHeight - el.clientHeight));
      const delta = top - (positions.get(el) ?? 0);
      if (top > 8 && Math.abs(delta) < 12) return;
      positions.set(el, top);
      nav.toggleAttribute('data-hidden', top > 8 && delta > 0 && !nav.querySelector(':focus-visible'));
    }
    show();
    document.addEventListener('scroll', scroll, true);
    nav.addEventListener('focusin', show);
    media.addEventListener('change', show);
    return () => {
      document.removeEventListener('scroll', scroll, true);
      nav.removeEventListener('focusin', show);
      media.removeEventListener('change', show);
    };
  }, [tab]);
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const style = document.documentElement.style;
    const previous = style.getPropertyValue('--nav-offset');
    const measure = () => style.setProperty('--nav-offset', `${Math.ceil(header.getBoundingClientRect().bottom) + 14}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      if (previous) style.setProperty('--nav-offset', previous);
      else style.removeProperty('--nav-offset');
    };
  }, []);
  const [confirmUnfreeze] = useState(() => createConfirm());
  const [unfreezing, setUnfreezing] = useState(false);

  const handleUnfreezeClick = async () => {
    if (unfreezing) return;
    if (await confirmUnfreeze()) {
      setUnfreezing(true);
      try {
        await onUnfreeze();
      } finally {
        setUnfreezing(false);
      }
    }
  };

  return (
    <>
      <header ref={headerRef} className="pointer-events-none fixed inset-x-0 top-0 z-30 px-4 sm:px-6 md:pt-3.5 md:pb-2">
        <div className="mx-auto hidden max-w-[1760px] flex-wrap items-center justify-between gap-3 md:grid md:grid-cols-[1fr_auto_1fr]">
          <div
            className="pointer-events-auto w-fit order-1 flex h-10 shrink-0 items-center gap-2.5 rounded-full bg-white/85 px-4 text-sm font-semibold tracking-tight text-[#1D1D1F] shadow-[0_2px_12px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.06] backdrop-blur-xl md:order-none dark:bg-[#1C1C1E]/85 dark:text-[#F5F5F7] dark:shadow-[0_4px_16px_rgba(0,0,0,0.35)] dark:ring-white/[0.1]"
            title={
              frozen
                ? '全域急停凍結中'
                : connected
                  ? `已連線${username ? ` · ${username}` : ''}`
                  : '即時串流重新連線中'
            }
          >
            <span
              className={`size-2 shrink-0 rounded-full ${
                frozen ? 'bg-[#FF3B30] dark:bg-[#FF453A]' : connected ? 'bg-[#34C759]' : 'bg-[#FF9500]'
              }`}
            />
            <span>Union MCP</span>
            {!connected && !frozen ? (
              <span className="hidden lg:inline text-[11px] font-normal text-[#6E6E73] dark:text-[#98989D]">連線中</span>
            ) : null}
          </div>

          <div className="pointer-events-auto order-3 flex basis-full justify-center md:order-none md:basis-auto">
            <GlassTabs
              aria-label="主導覽"
              size="md"
              className="max-w-full [&_[role=radio]]:px-2 lg:[&_[role=radio]]:px-3.5"
              value={tab}
              onValueChange={val => onTabChange(val as TabKey)}
              staticOptions options={tabs}
            />
          </div>

          <div className="pointer-events-auto justify-self-end order-2 shrink-0 md:order-none">
            <GlassButtonGroup aria-label="控制台動作" size="md" material="clear" tint={0.4} className="text-[#1D1D1F] dark:text-[#F5F5F7]">
              <GlassButtonGroupItem
                aria-label={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
                title={theme === 'dark' ? '切換為淺色模式' : '切換為深色模式'}
                reveal="切換外觀"
                onClick={onToggleTheme}
              >
                <HugeiconsIcon icon={theme === 'dark' ? Sun03Icon : Moon02Icon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              <GlassButtonGroupItem
                aria-label="新增通道"
                title="新增 MCP 通道"
                reveal="新增通道"
                onClick={onOpenAddChannel}
              >
                <HugeiconsIcon icon={Add01Icon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupItem
                aria-label="登出"
                title={username ? `登出（${username}）` : '登出控制台'}
                reveal="登出"
                onClick={() => void onLogout()}
              >
                <HugeiconsIcon icon={Logout01Icon} />
              </GlassButtonGroupItem>
            </GlassButtonGroup>
          </div>
        </div>

        {frozen ? (
          <div className="mx-auto mt-2.5 max-w-[1760px]">
            <div
              role="alert"
              className="pointer-events-auto flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/95 px-4 py-2.5 text-xs text-[#1D1D1F] shadow-[0_4px_20px_rgba(0,0,0,0.08)] ring-1 ring-[#FF3B30]/30 backdrop-blur-xl dark:bg-[#1C1C1E]/95 dark:text-[#F5F5F7] dark:ring-[#FF453A]/35"
            >
              <div className="flex items-center gap-2.5">
                <span className="size-2 shrink-0 rounded-full bg-[#FF3B30] dark:bg-[#FF453A]" />
                <span>
                  <strong className="font-semibold">全域急停已啟動</strong>
                  <span className="text-[#6E6E73] dark:text-[#98989D]">
                    {' · '}所有 MCP 通道目前均已阻擋新工具呼叫
                    {freezeReason ? `（${freezeReason}）` : ''}
                  </span>
                </span>
              </div>
              <GlassButton
                size="sm"
                material="tinted"
                disabled={unfreezing}
                className="bg-[#007AFF] text-white dark:bg-[#0A84FF]"
                onClick={() => void handleUnfreezeClick()}
              >
                {unfreezing ? '解除中...' : '解除全域急停'}
              </GlassButton>
            </div>
          </div>
        ) : null}
      </header>

      <nav ref={mobileNav} aria-label="行動版主導覽" className="fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))] md:hidden">
        <GlassTabs aria-label="主導覽" size="md" value={tab} onValueChange={value=>onTabChange(value as TabKey)}
          className="max-w-full [&_[role=radio]]:px-2"
          staticOptions options={tabs}/>
      </nav>

      <GlassDialog alert controller={confirmUnfreeze.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Alert02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>解除全域急停？</GlassDialogTitle>
          <GlassDialogDescription>
            解除後，未個別熔斷的 MCP 通道將立即恢復接受新的工具呼叫。
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>取消</GlassDialogClose>
            <GlassDialogClose variant="solid" value="confirm">確認解除</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
