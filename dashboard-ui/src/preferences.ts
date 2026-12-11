const defaults = { reduced: false, compact: false, glass: 70, polls: false, minutes: 5 };
export function readPreferences(): typeof defaults {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem('union-display') ?? '{}') };
  } catch {
    return defaults;
  }
}
export function display(prefs: typeof defaults) {
  const root = document.documentElement;
  root.dataset.reduced = String(prefs.reduced);
  root.dataset.compact = String(prefs.compact);
  root.style.setProperty('--glass-alpha', 100 - prefs.glass * 0.42 + '%');
}
display(readPreferences());
