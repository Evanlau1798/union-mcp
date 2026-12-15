export type Locale = 'en' | 'zh-TW' | 'zh-CN' | 'ja';

export function browserLocale(language: string): Locale {
  try {
    const tag = new Intl.Locale(language);
    if (tag.language === 'zh') return tag.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN';
    if (tag.language === 'ja') return 'ja';
  } catch { /* Ignore unknown browser locales. */ }
  return 'en';
}
