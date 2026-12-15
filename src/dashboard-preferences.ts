import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as z from 'zod/v4';
import { writeAtomicUtf8 } from './dashboard-channel-files.js';
import { UnionError } from './errors.js';

const languageSchema = z.strictObject({ language: z.enum(['system', 'en', 'zh-TW', 'zh-CN', 'ja']) });
const themeSchema = z.strictObject({ theme: z.enum(['system', 'light', 'dark']) });

export function supportedLanguage(tag: string) {
  try {
    const locale = new Intl.Locale(tag);
    if (locale.language === 'ja') return 'ja';
    if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-TW' : 'zh-CN';
  } catch { /* Missing or invalid UI culture. */ }
  return 'en';
}

async function detectLanguage() {
  if (process.platform !== 'win32') return supportedLanguage(Intl.DateTimeFormat().resolvedOptions().locale);
  // Windows regional formatting and display languages can differ.
  try {
    const { stdout } = await promisify(execFile)(
      'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Globalization.CultureInfo]::CurrentUICulture.Name'],
      { windowsHide: true, timeout: 5000 },
    );
    return supportedLanguage(stdout.trim());
  } catch { return 'en' as const; }
}

let detected: ReturnType<typeof detectLanguage> | undefined;

function save(authPath: string, file: string, value: object) {
  const target = path.join(realpathSync(path.dirname(file)), path.basename(file));
  if (!path.relative(authPath, file) || !path.relative(realpathSync(authPath), target)) {
    throw new Error('Reserved authentication path.');
  }
  writeAtomicUtf8(file, JSON.stringify(value) + '\n');
}

export function systemLanguage() {
  return detected ??= detectLanguage();
}

export async function dashboardLanguage(authPath: string, body?: unknown) {
  const file = path.join(path.dirname(authPath), 'language.json');
  const input = body === undefined ? undefined : languageSchema.safeParse(body);
  if (input && !input.success) throw new UnionError('INVALID_LANGUAGE', 'Choose a supported language.');
  const system = await systemLanguage();
  let language: z.infer<typeof languageSchema>['language'] = 'system';
  if (input) {
    language = input.data.language;
    try { save(authPath, file, {language}); }
    catch { throw new UnionError('LANGUAGE_WRITE_FAILED', 'Could not save the language preference.'); }
  } else {
    try { language = languageSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).language; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new UnionError('LANGUAGE_READ_FAILED', 'Could not read the language preference.');
      }
    }
  }
  return { language, resolved: language === 'system' ? system : language };
}

export function saveSiteTheme(authPath: string, body: unknown) {
  const preference = themeSchema.parse(body);
  try { save(authPath, path.join(path.dirname(authPath), 'site-theme.json'), preference); }
  catch { throw new UnionError('THEME_WRITE_FAILED', 'Could not save the website theme.'); }
  return preference;
}

export function readSiteTheme(authPath: string) {
  try {
    const file = path.join(path.dirname(authPath), 'site-theme.json');
    return themeSchema.parse(JSON.parse(readFileSync(file, 'utf8'))).theme;
  } catch { return undefined; }
}
