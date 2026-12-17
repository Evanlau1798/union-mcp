import type { DatabaseSync } from 'node:sqlite';
import { botNames } from './dashboard-connections.js';
import { redactStoredPreview } from './telemetry-display-redact.js';

// Use roster-wide numbering, but only disclose the names on this page.
export function requestBots(db: DatabaseSync, items: {bot_id?: string}[]) {
  const ids = new Set(items.flatMap(r => r.bot_id ? [r.bot_id] : []));
  if (!ids.size) return;
  const roster = db.prepare('SELECT id,name FROM agents').all();
  const names = botNames(roster.map(r => ({id: String(r.id), name: String(r.name)})));
  return [...ids].flatMap(id => {
    const name = names.get(id);
    if (!name || /[a-f0-9]{48}/i.test(name)) return [];
    return [{ id, name: redactStoredPreview(name) }];
  });
}
