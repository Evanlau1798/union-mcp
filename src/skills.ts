import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { canonicalPath, directoryPath, isWithin, readUtf8 } from './native.js';

export type SkillSourceConfig = {
  source: string;
  root: string;
  scope: 'global' | 'project';
};

export type SkillMetadata = {
  id: string;
  name: string;
  description: string;
  source: string;
  scope: 'global' | 'project';
  locator: string;
  skill_root: string;
  revision: string;
  bytes: number;
  references: string[];
};

export type SkillCollision = {
  name: string;
  skill_ids: string[];
  sources: string[];
  precedence: string;
};

export type SkillCatalog = {
  revision: string;
  sources: Array<{ source: string; root: string; scope: 'global' | 'project'; available: boolean }>;
  skills: SkillMetadata[];
  collisions: SkillCollision[];
};

const MAX_SKILL_SCAN_BYTES = 512 * 1024;

function parseFrontmatter(text: string): { name?: string; description?: string } {
  const clean = text.replace(/^\uFEFF/, '');
  if (!clean.startsWith('---')) return {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(clean);
  if (!match) return {};
  const block = match[1];
  const result: { name?: string; description?: string } = {};
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description)\s*:\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();
    if (/^[>|][+-]?$/.test(val)) {
      const folded = val.startsWith('>');
      const body: string[] = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1])) body.push(lines[++i].trim());
      val = folded ? body.join('\n').replace(/(?<=\S)\n(?=\S)/g, ' ') : body.join('\n');
      val = val.trimEnd();
    } else if (val.startsWith('"') && val.endsWith('"')) {
      try { val = JSON.parse(val) as string; } catch { val = val.slice(1, -1); }
    } else if (val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1).replace(/''/g, "'");
    }
    if (key === 'name' && val) result.name = val;
    if (key === 'description' && val) result.description = val;
  }
  return result;
}

function listRelativeReferences(skillRoot: string): string[] {
  const refs: string[] = [];
  const visited = new Set<string>();
  for (const sub of ['references', 'templates']) {
    const dir = path.join(skillRoot, sub);
    if (!existsSync(dir)) continue;
    let stat;
    try { stat = statSync(dir); } catch { continue; }
    if (!stat.isDirectory()) continue;
    const stack = [dir];
    while (stack.length > 0 && refs.length < 128) {
      let current: string;
      try { current = canonicalPath(stack.pop()!); } catch { continue; }
      if (!isWithin(current, skillRoot) || visited.has(current)) continue;
      visited.add(current);
      let entries;
      try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (refs.length >= 128) break;
        const full = path.join(current, entry.name);
        let real: string;
        try { real = canonicalPath(full); } catch { continue; }
        if (!isWithin(real, skillRoot)) continue;
        let entryStat;
        try { entryStat = statSync(real); } catch { continue; }
        if (entryStat.isDirectory()) {
          stack.push(real);
        } else if (entryStat.isFile()) {
          refs.push(path.relative(skillRoot, real).replace(/\\/g, '/'));
        }
      }
    }
  }
  return refs.sort();
}

export function scanSkillCatalog(sources: SkillSourceConfig[], projectCwd?: string): SkillCatalog {
  const allSources: SkillSourceConfig[] = [...sources];
  if (projectCwd) {
    const projectSkillsDir = path.join(projectCwd, '.agents', 'skills');
    if (existsSync(projectSkillsDir)) {
      allSources.push({ source: 'project', root: projectSkillsDir, scope: 'project' });
    }
  }

  const sourceStatuses: SkillCatalog['sources'] = [];
  const skills: SkillMetadata[] = [];
  const seenRoots = new Set<string>();

  for (const src of allSources) {
    let canonicalRoot: string;
    try {
      canonicalRoot = directoryPath(src.root);
    } catch {
      sourceStatuses.push({ source: src.source, root: src.root, scope: src.scope, available: false });
      continue;
    }
    const dedupKey = `${src.source}\0${canonicalRoot}`;
    if (seenRoots.has(dedupKey)) continue;
    seenRoots.add(dedupKey);
    sourceStatuses.push({ source: src.source, root: canonicalRoot, scope: src.scope, available: true });

    const queue: string[] = [canonicalRoot];
    const visitedDirs = new Set<string>([canonicalRoot]);
    while (queue.length > 0 && skills.length < 512) {
      const dir = queue.shift()!;
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const skillFile = entries.find(e => e.name === 'SKILL.md');
      if (skillFile) {
        const full = path.join(dir, 'SKILL.md');
        try {
          const real = canonicalPath(full);
          if (isWithin(real, canonicalRoot)) {
            const body = readUtf8(real, MAX_SKILL_SCAN_BYTES, real);
            const fm = parseFrontmatter(body.toString('utf8'));
            const relDir = path.relative(canonicalRoot, dir).replace(/\\/g, '/') || path.basename(dir);
            const name = fm.name ?? path.basename(dir);
            const id = `skill:${src.source}:${relDir}`;
            skills.push({
              id,
              name,
              description: fm.description ?? '',
              source: src.source,
              scope: src.scope,
              locator: real,
              skill_root: dir,
              revision: sha256(body),
              bytes: body.length,
              references: listRelativeReferences(dir),
            });
          }
        } catch {
          // Skip unreadable or oversized SKILL.md without failing entire catalog.
        }
        continue;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') && entry.name !== '.system') continue;
        const next = path.join(dir, entry.name);
        try {
          const real = canonicalPath(next);
          if (!isWithin(real, canonicalRoot)) continue;
          if (statSync(real).isDirectory() && !visitedDirs.has(real)) {
            visitedDirs.add(real);
            queue.push(real);
          }
        } catch {
          continue;
        }
      }
    }
  }

  skills.sort((a, b) => a.id.localeCompare(b.id));

  // Detect same-name collisions across sources without overwriting or merging.
  const byName = new Map<string, SkillMetadata[]>();
  for (const skill of skills) {
    const list = byName.get(skill.name) ?? [];
    list.push(skill);
    byName.set(skill.name, list);
  }
  const collisions: SkillCollision[] = [];
  for (const [name, list] of byName.entries()) {
    if (list.length > 1) {
      collisions.push({
        name,
        skill_ids: list.map(s => s.id),
        sources: list.map(s => s.source),
        precedence: 'Use the exact source-qualified skill_id; project scope takes precedence over global scope when disambiguating by name.',
      });
    }
  }

  const revision = sha256(JSON.stringify(skills.map(s => [s.id, s.locator, s.revision, s.references])));
  return { revision, sources: sourceStatuses, skills, collisions };
}

export function resolveSkillReference(skill: SkillMetadata, relativeRef: string): string {
  if (!relativeRef || relativeRef.includes('\0') || path.isAbsolute(relativeRef)) {
    throw new UnionError('INVALID_PATH', 'Skill references must be relative paths inside the skill root.');
  }
  const candidate = path.resolve(skill.skill_root, relativeRef);
  const resolved = canonicalPath(candidate);
  if (!isWithin(resolved, skill.skill_root)) {
    throw new UnionError('SCOPE_CHANGED', 'Skill reference resolves outside the skill root.', {
      skill_id: skill.id,
      reference: relativeRef,
    });
  }
  if (!statSync(resolved).isFile()) {
    throw new UnionError('INVALID_PATH', 'Skill reference must be a regular file.', {
      skill_id: skill.id,
      reference: relativeRef,
    });
  }
  return resolved;
}
