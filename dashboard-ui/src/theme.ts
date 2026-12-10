import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { sweepFrom, sweepPage } from './components/liquid-glass/glass-sweep';

export type ThemeMode = 'dark' | 'light';

const STORAGE_KEY = 'union-mcp-theme';
let switchRevision = 0;
// Liquid Glass's theme-demo turn, scoped to this call rather than changing global sweep defaults.
const THEME_TURN = {
  look: 'band', gather: 620, hold: 1, strike: 1, snap: 440, release: 220,
  run: 2700, tight: 28, curve: 0.12, alpha: 1.1, brightness: 1.15,
  dim: 1.15, swell: 0.15, tones: 0, soft: 1.2, dusk: 0.09,
} as const;

export function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* Ignore storage restrictions. */ }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

export function applyTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (root.dataset.theme !== theme) {
    const revision = ++switchRevision;
    root.setAttribute('data-theme-switching', '');
    // Flush the transition guard before changing colors sampled by the glass renderer.
    void root.offsetWidth;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (revision === switchRevision) root.removeAttribute('data-theme-switching');
    }));
  }
  root.classList.toggle('dark', theme === 'dark');
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch { /* Ignore storage restrictions. */ }
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeMode>(() => getInitialTheme());
  const requestedTheme = useRef(theme);
  const requestRevision = useRef(0);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => () => { requestRevision.current += 1; }, []);

  const setTheme = useCallback((next: ThemeMode, control: Element | null = document.activeElement) => {
    requestedTheme.current = next;
    const revision = ++requestRevision.current;
    const change = () => {
      if (revision !== requestRevision.current) return;
      flushSync(() => { applyTheme(next); setThemeState(next); });
    };
    if (document.documentElement.dataset.theme === next) { change(); return; }
    const origin = control?.isConnected && control !== document.body
      ? sweepFrom(control, 'top')
      : { at: { x: innerWidth / 2, y: 0 }, from: 'top' as const };
    // A toolbar shares one glass body; keeping a single item cuts a hole in that body.
    const {keep: _keep,under: _under,...pageOrigin}=origin as typeof origin & {keep?:Element;under?:Element|null};
    if (!sweepPage({ ...pageOrigin, tune: THEME_TURN, work: Promise.resolve(), change })) change();
  }, []);

  const toggleTheme = useCallback((event?: { currentTarget: HTMLElement }) => {
    setTheme(requestedTheme.current === 'dark' ? 'light' : 'dark', event?.currentTarget);
  }, [setTheme]);

  return { theme, setTheme, toggleTheme };
}
