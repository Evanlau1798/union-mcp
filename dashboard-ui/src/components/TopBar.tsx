import { canManageChannels } from '@/features';
import { t, languageState } from '@/i18n';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Alert02Icon,
  Logout01Icon,
  Moon02Icon,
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
import { w } from '../work/words';
import { tabs as tabOrder } from '../navigation';

export type TabKey = 'overview' | 'traffic' | 'sessions' | 'channels' | 'settings' | 'work';

const tabs = () => [
  { value: 'overview', label: t('總覽'), glyph: <>
    <rect x="2.5" y="2.5" width="8" height="10.5" rx="2.5" />
    <rect x="13.5" y="11" width="8" height="10.5" rx="2.5" />
    <rect x="13.5" y="2.5" width="8" height="5.5" rx="2.5" />
    <rect x="2.5" y="16" width="8" height="5.5" rx="2.5" />
  </> },
  { value: 'traffic', label: t('流量'), glyph: <path d="M3 10V9a3 3 0 0 1 3-3h14m-4-4 4 4-4 4M21 14v1a3 3 0 0 1-3 3H4m4-4-4 4 4 4" /> },
  { value: 'sessions', label: t('連線'), glyph: <path d="m10 7 3-3a5 5 0 0 1 7 7l-3 3M7 10l-3 3a5 5 0 0 0 7 7l3-3M8.5 15.5l7-7" /> },
  { value: 'work', label: w('工作區'), glyph: <>
    <path d="M6 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7l-6 4zM7 9h10M7 13h6" />
  </> },
  { value: 'channels', label: t('通道'), glyph: <>
    <path d="M8 12h1a3 3 0 0 0 3-3V8a3 3 0 0 1 3-3h1M9 12a3 3 0 0 1 3 3v1a3 3 0 0 0 3 3h1" />
    <circle cx="5" cy="12" r="3" /><circle cx="19" cy="5" r="2.7" /><circle cx="19" cy="19" r="2.7" />
  </> },
  { value: 'settings', label: t('設定'), glyph: <>
    <path d="M2 7h3m6 0h11M2 17h11m6 0h3" />
    <circle cx="8" cy="7" r="3" /><circle cx="16" cy="17" r="3" />
  </> },
].filter(item => tabOrder.includes(item.value as TabKey))
  .sort((a,b) => tabOrder.indexOf(a.value as TabKey) - tabOrder.indexOf(b.value as TabKey)).map(({ glyph, ...option }) => ({
  ...option,
  icon: <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round">{glyph}</svg>,
}));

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
  const locale = languageState().resolved;
  const mobileNav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    function focusSearch(e: KeyboardEvent) {
      if (e.key !== '/' || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey ||
          !(e.target instanceof HTMLElement) || e.target.isContentEditable || e.target.closest('textarea,input,select') ||
          document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]')) return;
      const field = document.querySelector<HTMLInputElement>('[data-current] input[type="search"]');
      if (field?.getClientRects().length && !field.disabled) {
        e.preventDefault();
        field.focus();
        field.select();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);
  useLayoutEffect(() => {
    const nav = mobileNav.current!;
    const positions = new WeakMap<HTMLElement, number>();
    const show = () => nav.removeAttribute('data-hidden');
    const media = matchMedia('(max-width: 767px)');
    function scroll(event: Event) {
      const el = event.target;
      if (!media.matches || !(el instanceof HTMLElement) || el.closest('.settings-view') || !el.matches('main .page-scroll')) return;
      // A category change can reset the scroll position and remove all overflow at once.
      if (el.scrollHeight <= el.clientHeight) {
        positions.delete(el);
        if (el.closest('[data-current]')) show();
        return;
      }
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
        <div className="mx-auto max-w-[1760px] items-center justify-between gap-3 md:grid md:grid-cols-[1fr_auto_1fr]">
          <div className="pointer-events-auto hidden md:flex w-fit items-center gap-2">
          <a
            href="https://union-mcp.evanlau1798.com/"
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('Union MCP 官網（在新分頁開啟）')}
            className="pointer-events-auto w-fit hidden md:flex h-10 shrink-0 items-center gap-2.5 rounded-full bg-white/85 px-4 text-sm font-semibold tracking-tight text-[#1D1D1F] shadow-[0_2px_12px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.06] backdrop-blur-xl hover:ring-blue-400/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 md:order-none dark:bg-[#1C1C1E]/85 dark:text-[#F5F5F7] dark:shadow-[0_4px_16px_rgba(0,0,0,0.35)] dark:ring-white/[0.1] dark:hover:ring-blue-400/60"
            title={
              frozen
                ? t('全域急停凍結中')
                : connected
                  ? t('已連線{0}', username ? ` · ${username}` : '')
                  : t('即時串流重新連線中')
            }
          >
            <span className="relative shrink-0">
              <img src="/union.svg?v=2" alt="" width="24" height="24" />
              <span className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-white dark:border-[#1C1C1E] ${
                frozen ? 'bg-[#FF3B30]' : connected ? 'bg-[#34C759]' : 'bg-[#FF9500]'
              }`} />
            </span>
            <span>Union MCP</span>
            {!connected && !frozen ? (
              <span className="hidden lg:inline text-[11px] font-normal text-[#6E6E73] dark:text-[#98989D]">{t('連線中')}</span>
            ) : null}
          </a>
          </div>

          <nav ref={mobileNav} aria-label={t('主導覽')} className="fixed inset-x-0 bottom-0 flex justify-center px-1 pt-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))] md:static md:p-0 md:pointer-events-auto">
            <GlassTabs
              aria-label={t('主導覽')}
              size="md"
              className={`max-w-full max-md:gap-0 max-md:[&_[role=radio]]:px-0 md:[&_[role=radio]]:px-2 xl:[&_[role=radio]]:px-3.5 md:max-lg:[&_svg]:hidden md:max-lg:[&_[role=radio]]:gap-0 ${locale === 'en'
                ? 'max-md:[&_[role=radio]]:text-[10px] max-[360px]:[&_[role=radio]]:tracking-[-.035em] max-[360px]:[&_[role=radio]]:flex-auto md:max-[850px]:[&_[role=radio]]:text-[12px]' : ''}`}
              value={tab}
              onValueChange={val => onTabChange(val as TabKey)}
              key={locale} staticOptions options={tabs()}
            />
          </nav>

          <div className="pointer-events-auto hidden justify-self-end md:block">
            <GlassButtonGroup aria-label={t('控制台動作')} size="md" material="clear" tint={0.4} className="text-[#1D1D1F] dark:text-[#F5F5F7]">
              <GlassButtonGroupItem
                aria-label={theme === 'dark' ? t('切換為淺色模式') : t('切換為深色模式')}
                title={theme === 'dark' ? t('切換為淺色模式') : t('切換為深色模式')}
                reveal={t('切換外觀')}
                onClick={onToggleTheme}
              >
                <HugeiconsIcon icon={theme === 'dark' ? Sun03Icon : Moon02Icon} />
              </GlassButtonGroupItem>
              <GlassButtonGroupSeparator />
              {canManageChannels && <GlassButtonGroupItem
                aria-label={t('新增通道')}
                title={t('新增 MCP 通道')}
                reveal={t('新增通道')}
                onClick={onOpenAddChannel}
              >
                <HugeiconsIcon icon={Add01Icon} />
              </GlassButtonGroupItem>}
              <GlassButtonGroupItem
                aria-label={t('登出')}
                title={username ? t('登出（{0}）', username) : t('登出控制台')}
                reveal={t('登出')}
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
                  <strong className="font-semibold">{t('全域急停已啟動')}</strong>
                  <span className="text-[#6E6E73] dark:text-[#98989D]">
                    {' · '}{t('所有 MCP 通道目前均已阻擋新工具呼叫')}
                    {freezeReason ? `（${freezeReason === '管理員於設定頁啟動全域急停' ? t(freezeReason) : freezeReason}）` : ''}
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
                {unfreezing ? t('解除中...') : t('解除全域急停')}
              </GlassButton>
            </div>
          </div>
        ) : null}
      </header>

      <GlassDialog alert controller={confirmUnfreeze.controller}>
        <GlassDialogContent>
          <GlassDialogIcon>
            <HugeiconsIcon icon={Alert02Icon} />
          </GlassDialogIcon>
          <GlassDialogTitle>{t('解除全域急停？')}</GlassDialogTitle>
          <GlassDialogDescription>
            {t('解除後，未個別熔斷的 MCP 通道將立即恢復接受新的工具呼叫。')}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>{t('取消')}</GlassDialogClose>
            <GlassDialogClose variant="solid" value="confirm">{t('確認解除')}</GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
}
