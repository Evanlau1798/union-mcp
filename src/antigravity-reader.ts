import { lstatSync, statSync } from 'node:fs';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as z from 'zod/v4';
import { conversationId, type AntigravityList, type AntigravityRead, type AntigravityRequest, type AntigravityStatus, type AntigravityTool } from './antigravity-contracts.js';
import { historyCreatedAt, historyPublicText, historyTextPage, maxHistoryBlob } from './antigravity-proto.js';
import { UnionError } from './errors.js';
import { absolutePath } from './native.js';

const sources = { app: 'antigravity', ide: 'antigravity-ide', cli: 'antigravity-cli' } as const;
const invalid = () => new UnionError('HISTORY_FORMAT_ERROR', 'Local history identity, path or public format did not pass validation.');
const invalidCursor = () => new UnionError('INVALID_CURSOR', 'The history continuation is invalid or its public message changed; re-read that step.');
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const summarySchema = z.object({
  conversation_id: conversationId, title: z.string().max(500), status: z.string().max(256), step_count: integer,
  last_modified_time: z.string().max(256).nullable(), last_user_input_time: z.string().max(256).nullable(),
  not_fully_idle: integer, killed: integer,
});
const stepSchema = z.object({ idx: integer, step_type: integer, status: integer, metadata_oversized: z.literal(0) });
const stepColumns = "idx,CASE WHEN typeof(step_type)='integer' THEN step_type END AS step_type,CASE WHEN typeof(status)='integer' THEN status END AS status";
const metadataValid = `(typeof(metadata)='blob' AND octet_length(metadata)<=${maxHistoryBlob})`;
const metadataColumns = `CASE WHEN ${metadataValid} THEN metadata END AS metadata,CASE WHEN typeof(metadata)='null' OR ${metadataValid} THEN 0 ELSE 1 END AS metadata_oversized`;
const boundedText = (column: string, bytes: number, nullable = false) =>
  `CASE WHEN typeof(${column})='text' AND octet_length(${column})<=${bytes} THEN instr(${column},char(0))=0 ${nullable ? `WHEN typeof(${column})='null' THEN 1` : ''} ELSE 0 END`;
const validSummary = [
  boundedText('conversation_id', 144), boundedText('title', 65536), boundedText('status', 1024),
  "typeof(step_count)='integer' AND typeof(not_fully_idle)='integer' AND typeof(killed)='integer'",
  boundedText('last_modified_time', 1024, true), boundedText('last_user_input_time', 1024, true),
].join(' AND ');
type Row = Record<string, unknown>;

export class AntigravityReader {
  private readonly cursorKey = randomBytes(32);
  readonly root: string;
  constructor(root = path.join(homedir(), '.gemini')) { this.root = absolutePath(root); }

  private checked(file: string): string {
    let current = file;
    for (;;) {
      try { if (lstatSync(current).isSymbolicLink()) throw invalid(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const parent = path.dirname(current);
      if (parent === current) return file;
      current = parent;
    }
  }

  private isFile(file: string): boolean {
    this.checked(file);
    try { return statSync(file).isFile(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }

  private database<T>(file: string, read: (db: DatabaseSync) => T): T {
    for (const candidate of [file, file + '-wal', file + '-shm', file + '-journal']) this.checked(candidate);
    const db = new DatabaseSync(file, { readOnly: true, enableForeignKeyConstraints: false });
    try { db.exec('PRAGMA query_only=ON; BEGIN'); return read(db); }
    finally { db.close(); }
  }

  call(tool: AntigravityTool, request: AntigravityRequest): Record<string, unknown> {
    try {
      const folder = this.checked(path.join(this.root, sources[request.source]));
      const receipt = {
        context_id: request.context_id, source: 'antigravity-local-files', data_source: request.source,
        is_live: false, observed_at: new Date().toISOString(),
        notice: 'Persisted local snapshot only; it does not establish live execution, foreground selection or termination.',
      };
      if (tool === 'antigravity_list') return { ...receipt, ...this.list(folder, request as AntigravityList) };
      const input = request as AntigravityStatus | AntigravityRead;
      const id = input.conversation_id.toLowerCase();
      const status = this.status(folder, id);
      if (tool === 'antigravity_status') return { ...receipt, ...status };
      return { ...receipt, ...this.read(folder, id, input as AntigravityRead), conversation: status.conversation };
    } catch (error) {
      if (error instanceof UnionError) throw error;
      if (error instanceof z.ZodError || error instanceof RangeError || error instanceof TypeError) throw invalid();
      throw new UnionError('HISTORY_UNAVAILABLE', 'Local history could not be opened read-only; no app, session or model was contacted.');
    }
  }

  private summaries(folder: string, conversation?: string, query = '', offset = 0, limit = 20) {
    const file = path.join(folder, 'conversation_summaries.db');
    if (!this.isFile(file)) return { rows: [], total: 0 };
    return this.database(file, db => {
      // octet_length reads column-size metadata, including TEXT after NUL, before lower/sort/projection.
      if (db.prepare(`SELECT 1 FROM conversation_summaries WHERE NOT (${validSummary}) LIMIT 1`).get()) throw invalid();
      const where = conversation ? ' WHERE conversation_id=?' : ' WHERE instr(lower(title),lower(?))>0';
      const value = conversation ?? query;
      const total = integer.parse(db.prepare('SELECT count(*) AS count FROM conversation_summaries' + where).get(value)?.count);
      const rows = db.prepare('SELECT conversation_id,substr(title,1,500) AS title,status,step_count,last_modified_time,last_user_input_time,not_fully_idle,killed FROM conversation_summaries' + where + ' ORDER BY last_modified_time DESC,conversation_id LIMIT ? OFFSET ?').all(value, limit, offset);
      return { rows, total };
    });
  }

  private summary(row: Row) {
    const { status, ...rest } = summarySchema.parse(row);
    return { ...rest, persisted_run_status: status, state: 'unknown' };
  }

  private list(folder: string, request: AntigravityList) {
    if (!this.isFile(path.join(folder, 'conversation_summaries.db'))) {
      throw new UnionError('HISTORY_INDEX_UNAVAILABLE', 'This source has no supported local index; use a known exact conversation_id for status/read.');
    }
    const { rows, total } = this.summaries(folder, undefined, request.query, request.offset, request.limit);
    return { success: true, conversations: rows.map(row => this.summary(row)), total,
      next_offset: request.offset + rows.length < total ? request.offset + rows.length : null,
      coverage: 'Local summary index only; missing entries and cloud history are not included.' };
  }

  private identity(db: DatabaseSync, id: string): void {
    const rows = db.prepare(`SELECT CASE WHEN ${boundedText('trajectory_id', 144)} THEN trajectory_id=? ELSE 0 END AS trajectory_matches,CASE WHEN ${boundedText('cascade_id', 144)} THEN cascade_id=? ELSE 0 END AS cascade_matches FROM trajectory_meta LIMIT 2`).all(id, id);
    if (rows.length !== 1 || (rows[0].trajectory_matches !== 1 && rows[0].cascade_matches !== 1)) throw invalid();
  }

  private status(folder: string, id: string) {
    const { rows } = this.summaries(folder, id, '', 0, 1);
    const file = path.join(folder, 'conversations', id + '.db');
    const exists = this.isFile(file), legacy = this.isFile(path.join(folder, 'conversations', id + '.pb'));
    if (!rows.length && !exists && !legacy) throw new UnionError('CONVERSATION_NOT_FOUND', 'The exact conversation is absent from this source.');
    const conversation: Record<string, unknown> = rows.length ? this.summary(rows[0]) : { conversation_id: id, state: 'unknown' };
    conversation.history_format = exists ? 'sqlite' : legacy ? 'legacy_pb' : 'missing';
    if (exists) conversation.latest_step = this.database(file, db => {
      this.identity(db, id);
      const row = db.prepare(`SELECT ${stepColumns},${metadataColumns} FROM steps ORDER BY idx DESC LIMIT 1`).get();
      if (!row) return null;
      const step = stepSchema.parse(row);
      return { index: step.idx, type: step.step_type, persisted_status: step.status, created_at: historyCreatedAt(row.metadata) };
    });
    return { success: true, state: 'unknown', conversation };
  }

  private textCursor(request: AntigravityRead, id: string, step: number, kind: number, digest: string, offset: number, position: number): string {
    const bound = [request.context_id, request.source, id, step, kind, digest, offset, position];
    return position.toString(36) + '.' + createHmac('sha256', this.cursorKey).update(JSON.stringify(bound)).digest('hex');
  }

  private read(folder: string, id: string, request: AntigravityRead) {
    const file = path.join(folder, 'conversations', id + '.db');
    if (!this.isFile(file)) throw new UnionError('UNSUPPORTED_HISTORY_FORMAT', 'No supported SQLite history is available; legacy/encrypted .pb data is not decrypted or loaded through an app.');
    return this.database(file, db => {
      this.identity(db, id);
      const before = request.before_step ?? 9223372036854775807n;
      const rows = db.prepare(`SELECT ${stepColumns},${metadataColumns},CASE WHEN typeof(step_format)='integer' THEN step_format END AS step_format,CASE WHEN typeof(step_type)='integer' THEN CASE WHEN step_type IN (14,15,82) AND typeof(step_payload)='blob' AND octet_length(step_payload)<=? THEN step_payload END END AS payload,CASE WHEN typeof(step_payload)='blob' THEN octet_length(step_payload) END AS payload_size FROM steps WHERE idx<? ORDER BY idx DESC LIMIT ?`).iterate(maxHistoryBlob, before, request.limit);
      let budget = request.max_chars;
      const steps: Record<string, unknown>[] = [];
      for (const row of rows) {
        const step = stepSchema.parse(row);
        if (!steps.length && request.text_cursor !== undefined
          && (step.idx !== request.before_step! - 1 || ![14, 15, 82].includes(step.step_type))) throw invalidCursor();
        const item: Record<string, unknown> = { index: step.idx, type: step.step_type, persisted_status: step.status, created_at: historyCreatedAt(row.metadata) };
        if ([14, 15, 82].includes(step.step_type)) {
          if (row.step_format !== 0 || typeof row.payload_size !== 'number' || row.payload_size > maxHistoryBlob) throw invalid();
          const value = historyPublicText(row.payload, step.step_type);
          const offset = !steps.length ? request.text_offset ?? 0 : 0;
          let digest: string | undefined;
          const checksum = () => digest ??= createHash('sha256').update(value).digest('hex');
          let position: number | undefined;
          if (!steps.length && request.text_cursor !== undefined) {
            position = parseInt(request.text_cursor.split('.')[0], 36);
            const expected = this.textCursor(request, id, step.idx, step.step_type, checksum(), offset, position);
            if (expected.length !== request.text_cursor.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(request.text_cursor))) {
              throw invalidCursor();
            }
          }
          const page = historyTextPage(value, offset, budget, position);
          if (page.truncated && !Number.isSafeInteger(step.idx + 1)) throw invalid();
          Object.assign(item, { role: step.step_type === 14 ? 'user' : 'assistant', text: page.text, text_offset: offset, text_truncated: page.truncated });
          budget -= page.count;
          if (page.truncated) item.next_action = { tool: 'antigravity_read', arguments: {
            context_id: request.context_id, source: request.source, conversation_id: id,
            before_step: step.idx + 1, limit: 1, max_chars: request.max_chars, text_offset: offset + page.count,
            text_cursor: this.textCursor(request, id, step.idx, step.step_type, checksum(), offset + page.count, page.utf16_end),
          } };
        }
        steps.push(item);
        if (budget <= 0 || item.text_truncated) break;
      }
      if (request.text_cursor !== undefined && !steps.length) throw invalidCursor();
      const last = steps.at(-1)?.index;
      const more = typeof last === 'number' && db.prepare('SELECT 1 FROM steps WHERE idx<? LIMIT 1').get(last);
      return { success: true, steps, next_before_step: more ? last : null, order: 'newest_first',
        coverage: 'Public user/assistant text only; tool steps contain metadata only. Each call reads a fresh committed snapshot.' };
    });
  }
}
