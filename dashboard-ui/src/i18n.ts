import { useSyncExternalStore } from 'react';
import general from './locales/console';
import monitoring from './locales/monitoring';

const messages = { ...general, ...monitoring };
export type Message = keyof typeof messages;
export type Locale = 'en' | 'zh-TW' | 'zh-CN' | 'ja';
export type Language = Locale | 'system';
export type LanguageState = { language: Language; resolved: Locale };
const columns = { en: 0, 'zh-CN': 1, ja: 2 } as const;

// Check every translation's placeholders during the regular TypeScript build.
type Slots<S extends string> = S extends `${string}{${infer N}}${infer Tail}` ? N | Slots<Tail> : never;
type Matches<K extends string, V extends string> =
  [Slots<K>, Slots<V>] extends [Slots<V>, Slots<K>] ? V : never;
type Checked<T extends Record<string, readonly [string, string, string]>> = {
  [K in keyof T & string]: readonly [Matches<K,T[K][0]>, Matches<K,T[K][1]>, Matches<K,T[K][2]>]
};
const catalog: Checked<typeof messages> = messages;

export function browserLocale(language: string): Locale {
  try {
    const tag = new Intl.Locale(language);
    if (tag.language === 'zh') return tag.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN';
    if (tag.language === 'ja') return 'ja';
  } catch { /* Ignore unknown browser locales. */ }
  return 'en';
}

function browserState(): LanguageState {
  return { language: 'system', resolved: browserLocale(navigator.language) };
}
let current = browserState();
const subscriptions = new Set<() => void>();
function subscribe(listener: () => void) {
  subscriptions.add(listener);
  return () => { subscriptions.delete(listener); };
}
export function languageState() { return current; }
export function useLanguage() {
  return useSyncExternalStore(subscribe, languageState, languageState);
}
export function applyLanguage(input?: LanguageState) {
  const state = input === undefined ? browserState() : input;
  if (!state || typeof state.resolved !== 'string' || (state.resolved !== 'zh-TW' && !Object.hasOwn(columns, state.resolved))
    || (state.language !== 'system' && state.language !== state.resolved)) return;
  // Reset on sign-out even for identical values to invalidate late preferences requests.
  if (input && current.language === state.language && current.resolved === state.resolved) return;
  current = state;
  subscriptions.forEach(notify => notify());
}

export function t<K extends Message>(key: K, ...args: K extends `${string}{1}${string}`
  ? [unknown, unknown] : K extends `${string}{0}${string}` ? [unknown] : []): string {
  return render(key, args);
}

function render(key: Message, args: unknown[]) {
  const { resolved } = current;
  const label = resolved === 'zh-TW' ? key : catalog[key][columns[resolved]];
  return args.length ? label.replace(/\{(\d+)\}/g, (_, index) => String(args[index])) : label;
}

// Only for known labels coming from shared presentation helpers, never user content.
export function translateLabel(key: string, ...args: unknown[]): string {
  if (!Object.hasOwn(catalog, key)) return key;
  return render(key as Message, args);
}
