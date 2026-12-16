import type { ReactNode } from 'react';
import type { Agent } from './data';
import './composer.css';

const before = /[\s([{「『【（，。！？、：；]/;
const after = /[\s,.!?:;)}\]」』】），。！？、：；]/;

// Keep ambiguous and ineligible names in the lookup so a shorter prefix cannot win.
export function mentionDirectory(names: Map<string,string>, recipients: string[], saved?: Record<string,string>, labels = names) {
  const lookup = new Map<string,string | null>();
  const handles = new Map<string,string>();
  const qualified = new Map<string,string>();
  function register(name: string, id: string) {
    if (!name) return;
    lookup.set(name, lookup.has(name) && lookup.get(name) !== id ? null : id);
  }
  for (const [id,name] of names) {
    // Reserve UUIDs for actual identities, including after a member leaves.
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(name)) register(name,id);
    const label = labels.get(id);
    if (label && label !== name) register(label,id);
    if (id.length === 36) register(id,id);
    register(name + '·' + id.slice(0,8),id);
    register(name + '·' + id,id);
  }
  // An old draft can reserve a spelling, but cannot grant it to a renamed agent.
  for (const [id,handle] of Object.entries(saved ?? {})) {
    if (lookup.get(handle) !== id) lookup.set(handle,null);
  }
  for (const id of recipients) {
    const name = names.get(id);
    if (!name) continue;
    const short = name + '·' + id.slice(0,8);
    const alias = lookup.get(short) === id ? short : name + '·' + id;
    if (lookup.get(alias) === id) qualified.set(id,alias);
    const label = labels.get(id) ?? name;
    const handle = lookup.get(label) === id ? label : alias;
    if (lookup.get(handle) === id) handles.set(id,handle);
  }
  return { lookup, handles, qualified };
}

type Hit = { start: number; end: number; id: string };

export function mentionHits(text: string, directory: ReturnType<typeof mentionDirectory>) {
  const hits: Hit[] = [];
  for (const { index: start } of text.matchAll(/@/g)) {
    if (start && !before.test(text[start-1])) continue;
    let end = start;
    let id: string | null = null;
    for (const [name,recipient] of directory.lookup) {
      const next = start + 1 + name.length;
      if (next <= end || !text.startsWith(name,start+1) || !after.test(text[next] ?? ' ')) continue;
      end = next;
      id = recipient;
    }
    if (id && directory.handles.has(id) && start >= (hits.at(-1)?.end ?? 0)) hits.push({ start, end, id });
  }
  return hits;
}

export function Highlight({ text, hits }: { text: string; hits: Hit[] }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end } of hits) {
    parts.push(text.slice(cursor,start), <mark className="wk-mention" key={start}>{text.slice(start,end)}</mark>);
    cursor = end;
  }
  return <>{parts}{text.slice(cursor)}</>;
}

type Props = { text: string; mentions: string[]; names: Map<string,string>; originals: Map<string,string> };

export function MentionText({ text, mentions, names, originals }: Props) {
  if (!mentions.length || !text.includes('@')) return <>{text}</>;
  return <Highlight text={text} hits={mentionHits(text,mentionDirectory(originals,mentions,undefined,names))}/>;
}

export type Position = { start: number; end: number; typing?: boolean; manual?: boolean };
type Trigger = Position & { query: string };

export function mentionTrigger(value: string, { start:caret, end:selectionEnd, typing }: Position, hits: Hit[]): Trigger | null {
  if (caret !== selectionEnd || !caret) return null;
  const start = value.lastIndexOf('@',caret-1);
  if (start < 0 || (start && !before.test(value[start-1]))) return null;
  const query = value.slice(start+1,caret);
  if (/[\r\n]|\s$/.test(query)) return null;
  // Typing before existing prose must not consume the text to the right of the caret.
  if (typing) return { start, end:caret, query };
  const hit = hits.find(h => h.start === start);
  let end = caret;
  while (end < value.length && !after.test(value[end]) && value[end] !== '@') end++;
  return { start, end: Math.max(end,hit?.end ?? 0), query };
}

export function mentionOptions(members: Agent[], handles: Map<string,string>, query: string) {
  const search = query.toLowerCase();
  const ranked: { agent: Agent; rank: number }[] = [];
  for (const agent of members) {
    const handle = handles.get(agent.id)?.toLowerCase();
    if (!handle) continue;
    if (!search || handle === search) ranked.push({ agent, rank:0 });
    else if (handle.startsWith(search)) ranked.push({ agent, rank:1 });
    else if (handle.includes(search)) ranked.push({ agent, rank:2 });
    else if (agent.id.toLowerCase().startsWith(search) || agent.platform.toLowerCase().includes(search))
      ranked.push({ agent, rank:3 });
  }
  return ranked.sort((a,b) => a.rank-b.rank).map(item => item.agent);
}

export function completeMention(text: string, { start, end }: Trigger, id: string, directory: ReturnType<typeof mentionDirectory>) {
  const query = text.slice(start+1,end).toLowerCase();
  const prefix = text.slice(0,start) + (start && !before.test(text[start-1]) ? ' ' : '');
  const suffix = text.slice(end);
  const gap = !suffix || !after.test(suffix[0]) ? ' ' : '';
  // Existing prose after the caret may turn a short name into a different, longer name.
  const preferred = query.length >= 8 && id.startsWith(query) ? id : directory.handles.get(id);
  for (const handle of [preferred,directory.qualified.get(id)]) {
    if (!handle) continue;
    const inserted = prefix + '@' + handle + gap;
    const value = inserted + suffix;
    if (mentionHits(value,directory).some(hit => hit.start === prefix.length && hit.id === id)) {
      return { text:value, handle, caret:inserted.length + (suffix.startsWith(' ') ? 1 : 0) };
    }
  }
}
