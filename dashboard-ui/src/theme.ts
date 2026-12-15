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

}

export function turnTheme(next: ThemeMode, change: () => void) {
  if (document.documentElement.dataset.reduced==='true'||matchMedia('(prefers-reduced-motion: reduce)').matches||document.documentElement.dataset.theme === next) { change(); return; }
  // Both controls turn the whole page; a shared toolbar must never become a kept hole.
  if (!sweepPage({ at:{x:innerWidth/2,y:0},from:'top',under:null,tune:THEME_TURN,work:Promise.resolve(),change })) change();
}

export type Preference=ThemeMode|'system';
export function useTheme() {
  const [preference,setPreference]=useState<Preference>(()=>{
    try{return ['light','dark'].includes(localStorage.getItem(STORAGE_KEY)??'')?getInitialTheme():'system';}catch{return 'system';}
  });
  const [theme, setThemeState] = useState<ThemeMode>(() => getInitialTheme());
  const requestedTheme = useRef(theme);
  const requestRevision = useRef(0);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => () => { requestRevision.current += 1; }, []);

  const setTheme = useCallback((choice: Preference) => {
    const next=choice==='system'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):choice;
    requestedTheme.current = next;
    const revision = ++requestRevision.current;
    const change = () => {
      if (revision !== requestRevision.current) return;
      try{localStorage.setItem(STORAGE_KEY,choice);}catch{}
      flushSync(() => { setPreference(choice);applyTheme(next); setThemeState(next); });
    };
    turnTheme(next, change);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(requestedTheme.current === 'dark' ? 'light' : 'dark');
  }, [setTheme]);

  useEffect(()=>{
    if(preference!=='system')return;
    const media=matchMedia('(prefers-color-scheme: light)');
    const onChange=()=>setTheme('system');
    media.addEventListener('change',onChange);return()=>media.removeEventListener('change',onChange);
  },[preference,setTheme]);
  return { theme, preference, setTheme, toggleTheme };
}
