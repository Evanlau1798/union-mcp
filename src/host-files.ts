import { statSync } from 'node:fs';
import path from 'node:path';
import { type EditRequest, type ReadRequest, type SearchRequest, type WriteRequest } from './contracts.js';
import { lineRange, pageEnd, sha256 } from './documents.js';
import { UnionError } from './errors.js';
import { type Cursor, type FileSnapshot, type HostState } from './host-state.js';
import { canonicalPath, directoryPath, readUtf8 } from './native.js';
import { atomicWriteUtf8, resolveWriteTarget, searchNativeFiles } from './native-ops.js';

export class HostFiles {
  constructor(private readonly state: HostState) {}

  async read(request: ReadRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    if (request.source.kind === 'document') return this.state.docs.readDocument(context, request);

    if (request.source.kind === 'files') {
      const items = [];
      const paths = request.source.paths;
      let remaining = Math.min(40960, this.state.documentPageBytes);
      for (const [index, path] of paths.entries()) {
        try {
          const page = await this.read({
            context_id: context.id, source: { kind: 'file', path },
            max_bytes: Math.floor(remaining / (paths.length - index)),
          });
          remaining -= Number(page.byte_end);
          items.push(page);
        } catch (error) {
          if (!(error instanceof UnionError)) throw error;
          items.push({ path, error: { code: error.code, message: error.message, details: error.details } });
        }
      }
      return { context_id: context.id, all_succeeded: items.every(item => !('error' in item)), items };
    }

    const input = request.source.path;
    const token = 'cursor' in request ? request.cursor : undefined;
    let cursor: Cursor | undefined, captured: FileSnapshot | undefined;
    if (token) {
      cursor = this.state.cursor(context, token, 'file', this.state.cursors.get(token)?.source ?? '');
      captured = this.state.snapshots.get(cursor.snapshotId);
      if (!captured || captured.contextId !== context.id || captured.owner !== this.state.owner || captured.path !== cursor.source) {
        throw new UnionError('OUTPUT_EXPIRED', 'The original file snapshot is no longer retained.');
      }
      if (![captured.requestedPath, captured.logicalPath, captured.path].includes(path.normalize(input))) {
        throw new UnionError('INVALID_CURSOR', 'Use the original source path or the returned canonical path with this snapshot cursor.');
      }
    }
    const target = captured?.path ?? canonicalPath(input, context.cwd);
    this.state.checkScope(context, target);
    const logicalTarget = captured?.logicalPath ?? path.resolve(context.cwd, input);
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, logicalTarget, captured));
    const prepared = this.state.docs.requiredRevision(context);
    const scopeRevision = context.scopeRevision;
    if (this.state.beforeStart) await this.state.beforeStart();
    const current = this.state.getContext(context.id);
    const startedTarget = captured?.path ?? canonicalPath(input, current.cwd);
    if (current.scopeRevision !== scopeRevision || startedTarget !== target) throw new UnionError('SCOPE_CHANGED', 'The prepared read target or context scope changed before start.');
    this.state.checkScope(current, startedTarget);
    this.state.docs.assertReady(current, this.state.docs.synchronize(current, logicalTarget, captured));
    if (this.state.docs.requiredRevision(current) !== prepared) throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before the file read started.');

    let snapshot: FileSnapshot;
    let start: number;
    if (cursor && captured) {
      if (this.state.now() >= cursor.expiresAt) throw new UnionError('OUTPUT_EXPIRED', 'The file snapshot expired before this read started.');
      const existing = this.state.snapshots.get(cursor.snapshotId);
      if (existing !== captured) throw new UnionError('OUTPUT_EXPIRED', 'The original file snapshot is no longer retained.');
      snapshot = captured;
      start = cursor.position;
    } else {
      if (this.state.snapshots.size >= this.state.maxContexts * 32) throw new UnionError('LIMIT_EXCEEDED', 'The file snapshot count limit was reached.');
      let stat;
      try { stat = statSync(target); }
      catch { throw new UnionError('FILE_READ_ERROR', 'The target changed or became unavailable before its body could be read.'); }
      if (!stat.isFile()) throw new UnionError('UNSUPPORTED_CAPABILITY', 'Only regular UTF-8 files can be read.');
      if (stat.size > this.state.maxBytes) throw new UnionError('FILE_TOO_LARGE', 'The complete file exceeds the host snapshot byte limit.', { max_bytes: this.state.maxBytes });
      const available = this.state.maxBytes - this.state.retainedBytes();
      if (stat.size > available) throw new UnionError('LIMIT_EXCEEDED', 'The host snapshot byte limit was reached.', { max_bytes: this.state.maxBytes });
      const logicalParent = directoryPath(path.dirname(logicalTarget));
      this.state.stats.protectedFileReads++;
      const body = readUtf8(target, available, target);
      const range = lineRange(body, 'offset' in request ? request.offset : undefined, 'limit' in request ? request.limit : undefined);
      snapshot = { id: this.state.id('file'), contextId: current.id, owner: this.state.owner, path: target, requestedPath: path.normalize(input), logicalPath: logicalTarget, logicalParent, body, sha256: sha256(body), start: range.start, end: range.end, expiresAt: this.state.now() + this.state.ttlMs };
      this.state.snapshots.set(snapshot.id, snapshot);
      start = range.start;
    }
    const bytes = 'max_bytes' in request ? request.max_bytes : undefined;
    const end = pageEnd(snapshot.body, start, snapshot.end, Math.min(bytes ?? this.state.pageBytes, this.state.documentPageBytes));
    const eof = end === snapshot.end;
    const next = eof ? null : this.state.nextCursor(current, 'file', snapshot.id, target, end, snapshot.end, snapshot.expiresAt);
    return {
      context_id: current.id, path: snapshot.path, text: snapshot.body.toString('utf8', start, end), sha256: snapshot.sha256,
      byte_start: start, byte_end: end, total_bytes: snapshot.body.length, eof, next_cursor: next, snapshot_id: snapshot.id,
      range_start: snapshot.start, range_end: snapshot.end, file_eof: end === snapshot.body.length,
      range_semantics: 'offset/limit select 1-based lines (offset 0 aliases 1); byte offsets are zero-based half-open; eof ends the selected range; sha256 covers the whole snapshot.',
      expires_at: snapshot.expiresAt, partial_line: !eof && end > start && snapshot.body[end - 1] !== 10,
    };
  }

  async search(request: SearchRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    const rootInput = request.path ?? context.cwd;
    const target = canonicalPath(rootInput, context.cwd);
    this.state.checkScope(context, target);
    const logicalTarget = path.resolve(context.cwd, rootInput);
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, logicalTarget));
    const prepared = this.state.docs.requiredRevision(context);
    const scopeRevision = context.scopeRevision;
    if (this.state.beforeStart) await this.state.beforeStart();
    const current = this.state.getContext(context.id);
    const startedTarget = canonicalPath(rootInput, current.cwd);
    if (current.scopeRevision !== scopeRevision || startedTarget !== target) {
      throw new UnionError('SCOPE_CHANGED', 'The prepared search target or context scope changed before start.');
    }
    this.state.checkScope(current, startedTarget);
    this.state.docs.assertReady(current, this.state.docs.synchronize(current, logicalTarget));
    if (this.state.docs.requiredRevision(current) !== prepared) {
      throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before the search started.');
    }
    this.state.stats.protectedSearches++;
    const result = searchNativeFiles({
      root: startedTarget,
      logicalRoot: logicalTarget,
      mode: request.mode,
      pattern: request.pattern,
      isRegex: request.is_regex,
      maxResults: request.max_results,
      maxFileBytes: Math.min(this.state.maxBytes, 2 * 1024 * 1024),
      isInScope: (candidate) => this.state.isInScope(current, candidate),
      onDirectory: (logicalDir) => {
        this.state.docs.assertReady(current, this.state.docs.synchronize(current, logicalDir));
      },
    });
    return { context_id: current.id, ...result };
  }

  async write(request: WriteRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    const existingOp = this.state.store.getOperation(this.state.owner, request.operation_id);
    if (existingOp) return this.state.formatDuplicateOperation(existingOp);

    const resolved = resolveWriteTarget(request.path, context.cwd, request.mkdir_parents);
    this.state.checkScope(context, resolved.canonical);
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, resolved.logicalExistingAncestor));
    const prepared = this.state.docs.requiredRevision(context);
    const scopeRevision = context.scopeRevision;

    const payloadHash = sha256(JSON.stringify({ path: resolved.canonical, content: request.content }));
    const { existing } = this.state.store.reserveOperation({
      owner: this.state.owner,
      operationId: request.operation_id,
      tool: 'write',
      payloadHash,
      backendInstance: this.state.backendInstance,
    });
    if (existing) return this.state.formatDuplicateOperation(existing);

    try {
      if (this.state.beforeStart) await this.state.beforeStart();
      const current = this.state.getContext(context.id);
      const started = resolveWriteTarget(request.path, current.cwd, request.mkdir_parents);
      if (current.scopeRevision !== scopeRevision || started.canonical !== resolved.canonical) {
        throw new UnionError('SCOPE_CHANGED', 'The prepared write target or context scope changed before start.');
      }
      this.state.checkScope(current, started.canonical);
      this.state.docs.assertReady(current, this.state.docs.synchronize(current, started.logicalExistingAncestor));
      if (this.state.docs.requiredRevision(current) !== prepared) {
        throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before the write started.');
      }
      let previousSha256: string | null = null;
      if (started.exists) {
        if (request.create_only) {
          throw new UnionError('FILE_EXISTS', 'Target file already exists and create_only is true.', { path: started.canonical });
        }
        const existingBody = readUtf8(started.canonical, this.state.maxBytes, started.canonical);
        previousSha256 = sha256(existingBody);
        if (request.expected_sha256 && previousSha256.toLowerCase() !== request.expected_sha256.toLowerCase()) {
          throw new UnionError('FILE_CHANGED', 'Target file SHA-256 does not match expected_sha256.', {
            path: started.canonical,
            actual_sha256: previousSha256,
            expected_sha256: request.expected_sha256,
          });
        }
      } else if (request.expected_sha256) {
        throw new UnionError('FILE_CHANGED', 'Target file does not exist, so expected_sha256 cannot match.', {
          path: started.canonical,
        });
      }
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'dispatched' });
      this.state.stats.protectedWrites++;
      const body = Buffer.from(request.content, 'utf8');
      atomicWriteUtf8(started.canonical, body, request.mkdir_parents);
      const writtenSha = sha256(body);
      const result: Record<string, unknown> = {
        context_id: current.id,
        operation_id: request.operation_id,
        dispatch_state: 'completed',
        path: started.canonical,
        bytes_written: body.length,
        sha256: writtenSha,
        previous_sha256: previousSha256,
        created: !started.exists,
        deduplicated: false,
        payload_compared: false,
      };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'completed', result });
      return result;
    } catch (error) {
      const err = error instanceof UnionError
        ? { code: error.code, message: error.message, details: error.details }
        : { code: 'INTERNAL_ERROR', message: 'Write operation failed.' };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'failed', error: err });
      throw error;
    }
  }

  async edit(request: EditRequest): Promise<Record<string, unknown>> {
    const context = this.state.getContext(request.context_id);
    const existingOp = this.state.store.getOperation(this.state.owner, request.operation_id);
    if (existingOp) return this.state.formatDuplicateOperation(existingOp);

    const target = canonicalPath(request.path, context.cwd);
    this.state.checkScope(context, target);
    const logicalTarget = path.resolve(context.cwd, request.path);
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, logicalTarget));
    const prepared = this.state.docs.requiredRevision(context);
    const scopeRevision = context.scopeRevision;

    const payloadHash = sha256(JSON.stringify({ path: target, old_string: request.old_string, new_string: request.new_string, replace_all: request.replace_all }));
    const { existing } = this.state.store.reserveOperation({
      owner: this.state.owner,
      operationId: request.operation_id,
      tool: 'edit',
      payloadHash,
      backendInstance: this.state.backendInstance,
    });
    if (existing) return this.state.formatDuplicateOperation(existing);

    try {
      if (this.state.beforeStart) await this.state.beforeStart();
      const current = this.state.getContext(context.id);
      const startedTarget = canonicalPath(request.path, current.cwd);
      if (current.scopeRevision !== scopeRevision || startedTarget !== target) {
        throw new UnionError('SCOPE_CHANGED', 'The prepared edit target or context scope changed before start.');
      }
      this.state.checkScope(current, startedTarget);
      this.state.docs.assertReady(current, this.state.docs.synchronize(current, logicalTarget));
      if (this.state.docs.requiredRevision(current) !== prepared) {
        throw new UnionError('DOCUMENT_STALE', 'The prepared document binding changed before the edit started.');
      }
      const originalBody = readUtf8(startedTarget, this.state.maxBytes, startedTarget);
      const previousSha256 = sha256(originalBody);
      if (request.expected_sha256 && previousSha256.toLowerCase() !== request.expected_sha256.toLowerCase()) {
        throw new UnionError('FILE_CHANGED', 'Target file SHA-256 does not match expected_sha256.', {
          path: startedTarget,
          actual_sha256: previousSha256,
          expected_sha256: request.expected_sha256,
        });
      }
      const originalText = originalBody.toString('utf8');
      const parts = originalText.split(request.old_string);
      const occurrences = parts.length - 1;
      if (occurrences === 0) {
        throw new UnionError('EDIT_CONFLICT', 'old_string was not found in the target file.', { path: startedTarget });
      }
      if (!request.replace_all && occurrences > 1) {
        throw new UnionError('EDIT_CONFLICT', 'old_string matched multiple locations; provide more context or set replace_all=true.', {
          path: startedTarget,
          occurrences,
        });
      }
      const updatedText = request.replace_all
        ? parts.join(request.new_string)
        : `${parts[0]}${request.new_string}${parts.slice(1).join(request.old_string)}`;
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'dispatched' });
      this.state.stats.protectedEdits++;
      const updatedBody = Buffer.from(updatedText, 'utf8');
      atomicWriteUtf8(startedTarget, updatedBody, false);
      const writtenSha = sha256(updatedBody);
      const result: Record<string, unknown> = {
        context_id: current.id,
        operation_id: request.operation_id,
        dispatch_state: 'completed',
        path: startedTarget,
        replacements: request.replace_all ? occurrences : 1,
        bytes_written: updatedBody.length,
        sha256: writtenSha,
        previous_sha256: previousSha256,
        deduplicated: false,
        payload_compared: false,
      };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'completed', result });
      return result;
    } catch (error) {
      const err = error instanceof UnionError
        ? { code: error.code, message: error.message, details: error.details }
        : { code: 'INTERNAL_ERROR', message: 'Edit operation failed.' };
      this.state.store.updateOperation(this.state.owner, request.operation_id, { dispatch_state: 'failed', error: err });
      throw error;
    }
  }

}
