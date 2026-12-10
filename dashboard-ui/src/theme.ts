import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { sweepPage } from './components/liquid-glass/glass-sweep';

export type ThemeMode = 'dark' | 'light';

const STORAGE_KEY = 'union-mcp-theme';
let switchRevision = 0;
// Liquid Glass's theme-demo turn, scoped to this call rather than changing global sweep defaults.
const THEME_TURN = {
  look: 'band', gather: 140, hold: 0, strike: 0, snap: 100, release: 120,
  run: 850, tight: 28, curve: 0.12, alpha: 0.75, brightness: 1,
  dim: 0, swell: 0, tones: 0, soft: 1.2, dusk: 0,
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

  const setTheme = useCallback((next: ThemeMode) => {
    requestedTheme.current = next;
    const revision = ++requestRevision.current;
    const change = () => {
      if (revision !== requestRevision.current) return;
      flushSync(() => { applyTheme(next); setThemeState(next); });
    };
    if (document.documentElement.dataset.theme === next) { change(); return; }
    // Both controls turn the whole page; a shared toolbar must never become a kept hole.
    if (!sweepPage({ at:{x:innerWidth/2,y:0},from:'top',under:null,tune:THEME_TURN,work:Promise.resolve(),change })) change();
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(requestedTheme.current === 'dark' ? 'light' : 'dark');
  }, [setTheme]);

  return { theme, setTheme, toggleTheme };
}
