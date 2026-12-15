import { createHash } from 'node:crypto';
import path from 'node:path';
import * as z from 'zod/v4';
import { UnionError } from './errors.js';
import { canonicalPath, isWithin, readUtf8 } from './native.js';

const identifier = z.string().min(1).max(512);
const manifestSchema = z.object({
  version: z.literal(1),
  documents: z.array(z.object({
    id: identifier,
    path: z.string().min(1).max(32767),
    requires: z.array(identifier).max(128).default([]),
  })).min(1).max(128),
});

export type LoadedDocument = {
  id: string;
  path: string;
  requires: string[];
  body: Buffer;
  sha256: string;
  required: boolean;
  project: boolean;
};

export function sha256(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

export function loadDocuments(harnessDirectory: string, rulePaths: string[], maxBytes: number, work = false): {
  documents: LoadedDocument[];
  revision: string;
} {
  const manifestBytes = readUtf8(path.join(harnessDirectory, 'manifest.json'), maxBytes);
  let manifest: z.infer<typeof manifestSchema>;
  try { manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8').replace(/^\uFEFF/, ''))); }
  catch { throw new UnionError('INVALID_MANIFEST', 'The harness manifest must contain version 1 documents with id, path, and requires.'); }
  const definitions = new Map(manifest.documents.map(document => [document.id, document]));
  if (definitions.size !== manifest.documents.length || !definitions.has('core')) {
    throw new UnionError('INVALID_MANIFEST', 'Document ids must be unique and include core.');
  }
  const visited = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new UnionError('INVALID_MANIFEST', 'Document dependencies contain a cycle.', { doc_id: id });
    if (visited.has(id)) return;
    const definition = definitions.get(id);
    if (!definition) throw new UnionError('INVALID_MANIFEST', 'A document dependency is missing.', { doc_id: id });
    visiting.add(id);
    for (const dependency of definition.requires) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of definitions.keys()) visit(id);
  const required = new Set<string>();
  const requireDocument = (id: string): void => {
    if (required.has(id)) return;
    required.add(id);
    for (const dependency of definitions.get(id)!.requires) requireDocument(dependency);
  };
  requireDocument('core');
  if (work) {
    if (!definitions.has('guide:work')) throw new UnionError('INVALID_MANIFEST', 'Work requires guide:work.');
    requireDocument('guide:work');
  }

  const documents: LoadedDocument[] = [];
  let total = 0;
  const add = (id: string, file: string, requires: string[], isRequired: boolean, project: boolean): void => {
    const body = readUtf8(file, maxBytes, file);
    total += body.length;
    if (total > maxBytes) throw new UnionError('LIMIT_EXCEEDED', 'Complete document snapshots exceed the host byte limit; documents are never truncated.', { max_bytes: maxBytes });
    documents.push({ id, path: file, requires, body, sha256: sha256(body), required: isRequired, project });
  };
  for (const definition of definitions.values()) {
    if (definition.id === 'guide:work' && !work) continue;
    const file = canonicalPath(definition.path, harnessDirectory);
    if (!isWithin(file, harnessDirectory)) throw new UnionError('INVALID_MANIFEST', 'A harness document must remain within the harness directory.', { doc_id: definition.id });
    add(definition.id, file, definition.requires, required.has(definition.id), false);
  }
  for (const file of new Set(rulePaths.map(rule => canonicalPath(rule)))) {
    const id = `project:${sha256(file)}`;
    if (definitions.has(id)) throw new UnionError('INVALID_MANIFEST', 'A project document id collides with the harness manifest.');
    add(id, file, ['core'], true, true);
  }
  if (documents.length > 256) throw new UnionError('LIMIT_EXCEEDED', 'A context may contain at most 256 documents.');
  return {
    documents,
    revision: sha256(JSON.stringify(documents.map(document => [document.id, document.path, document.sha256, document.requires, document.required]))),
  };
}

export function pageEnd(body: Buffer, start: number, end: number, pageBytes: number): number {
  let next = Math.min(start + pageBytes, end);
  while (next > start && next < end && (body[next] & 0xc0) === 0x80) next--;
  // A single UTF-8 code point may exceed a deliberately tiny test page budget.
  if (next === start && next < end) {
    next++;
    while (next < end && (body[next] & 0xc0) === 0x80) next++;
  }
  return next;
}

export function lineRange(body: Buffer, offset = 1, limit?: number): { start: number; end: number } {
  let start = 0;
  for (let line = 1; line < offset; line++) {
    const newline = body.indexOf(10, start);
    if (newline < 0) return { start: body.length, end: body.length };
    start = newline + 1;
  }
  if (limit === undefined) return { start, end: body.length };
  let end = start;
  for (let line = 0; line < limit && end < body.length; line++) {
    const newline = body.indexOf(10, end);
    end = newline < 0 ? body.length : newline + 1;
  }
  return { start, end };
}
