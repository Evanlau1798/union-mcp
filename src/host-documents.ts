import { statSync } from 'node:fs';
import path from 'node:path';
import { browserGuides } from './browser-contracts.js';
import { type DiscoverRequest, type ReadRequest } from './contracts.js';
import { loadDocuments, pageEnd, sha256, type LoadedDocument } from './documents.js';
import { UnionError } from './errors.js';
import { type ContextState, type DocumentState, type FileSnapshot, type HostState } from './host-state.js';
import { canonicalPath, directoryPath, hostEnvironment, projectRulePaths, readUtf8 } from './native.js';
import { resolveSkillReference, scanSkillCatalog } from './skills.js';

type DocumentChanges = { changed: string[]; added: string[] };

export class HostDocuments {
  constructor(private readonly state: HostState) {}

  synchronize(
    context: ContextState,
    operationTarget?: string,
    snapshot?: FileSnapshot,
    extraRequiredDocs: string[] = [],
  ): DocumentChanges {
    let cwd: string;
    try { cwd = directoryPath(context.logicalCwd); }
    catch { throw new UnionError('SCOPE_CHANGED', 'The declared cwd is unavailable; refresh the context scope.'); }
    if (cwd !== context.cwd) {
      throw new UnionError('SCOPE_CHANGED', 'A declared native path now resolves to a different target; refresh the context.');
    }
    const ruleTargets = [...context.ruleTargets];
    for (const target of context.targets) {
      if (target.file) ruleTargets.push(...this.state.fileRuleParents(target.logical, target.canonical, target.logicalParent));
      else {
        let resolved: string;
        try { resolved = canonicalPath(target.logical); }
        catch { throw new UnionError('SCOPE_CHANGED', 'A declared directory target is unavailable; refresh the context scope.'); }
        if (resolved !== target.canonical) throw new UnionError('SCOPE_CHANGED', 'A declared target now resolves to a different scope.');
        ruleTargets.push(target.logical);
      }
    }
    let operationParents: string[] = [];
    if (snapshot) {
      operationParents = this.state.fileRuleParents(snapshot.logicalPath, snapshot.path, snapshot.logicalParent);
    } else if (operationTarget) {
      try {
        const canonical = canonicalPath(operationTarget);
        if (statSync(canonical).isDirectory()) {
          operationParents = [...new Set([operationTarget, canonical])];
        } else {
          operationParents = [...new Set([path.dirname(operationTarget), path.dirname(canonical)])];
        }
      } catch {
        const logicalParent = path.dirname(operationTarget);
        operationParents = [...new Set([logicalParent, directoryPath(logicalParent)])];
      }
    }
    ruleTargets.push(...operationParents);
    const rules = projectRulePaths(context.logicalCwd, [...new Set(ruleTargets)]);
    const loaded = loadDocuments(this.state.harnessDirectory, rules, this.state.maxBytes, Boolean(context.work));
    const extraSet = new Set(extraRequiredDocs);
    const changes: DocumentChanges = { changed: [], added: [] };
    const documents = new Map<string, DocumentState>();

    const allSources: LoadedDocument[] = [...loaded.documents];
    // Revalidate dynamically registered documents (selected skills, skill references, acquired MCP instructions).
    for (const dyn of context.dynamicDocs.values()) {
      let body: Buffer;
      if (dyn.staticBody !== undefined) {
        body = dyn.staticBody;
      } else {
        try {
          body = readUtf8(dyn.path, this.state.maxBytes, dyn.path);
        } catch {
          changes.changed.push(dyn.id);
          continue;
        }
      }
      allSources.push({
        id: dyn.id,
        path: dyn.path,
        requires: dyn.requires,
        body,
        sha256: sha256(body),
        required: dyn.kind === 'skill' || dyn.kind === 'skillref',
        project: false,
      });
    }

    const omitted: string[] = [];
    for (const source of allSources) {
      if (source.id === 'guide:antigravity' && !this.state.antigravity && !source.required) {
        omitted.push(source.id);
        continue;
      }
      const previous = context.documents.get(source.id);
      const unchanged = previous?.sha256 === source.sha256 && previous.path === source.path;
      const document: DocumentState = previous && unchanged
        ? { ...previous, requires: source.requires, required: source.required }
        : { ...source, snapshotId: this.state.id('document'), delivered: 0, complete: false };
      documents.set(source.id, document);
      const tracked = source.required || previous?.required || extraSet.has(source.id);
      if (source.required && !previous?.required) changes.added.push(source.id);
      else if (tracked && (!unchanged || JSON.stringify(previous?.requires) !== JSON.stringify(source.requires))) changes.changed.push(source.id);
    }
    for (const previous of context.documents.values()) {
      const current = documents.get(previous.id);
      if ((previous.required || extraSet.has(previous.id)) && !current) changes.changed.push(previous.id);
      else if (previous.required && !current?.required) changes.changed.push(previous.id);
    }
    const documentBytes = [...documents.values()].reduce((sum, document) => sum + document.body.length, 0);
    if (this.state.retainedBytes(context.id) + documentBytes > this.state.maxBytes) {
      throw new UnionError('LIMIT_EXCEEDED', 'The host snapshot byte limit was reached; close another context or wait for expiry.', { max_bytes: this.state.maxBytes });
    }
    if (operationParents.length && changes.added.some(id => documents.get(id)?.project)) {
      const locations = new Set([...context.ruleTargets, ...operationParents]);
      if (locations.size > 128) throw new UnionError('LIMIT_EXCEEDED', 'The context has too many distinct rule locations.');
      context.ruleTargets = locations;
    }
    context.documents = documents;
    context.manifestRevision = sha256(JSON.stringify([
      loaded.revision, ...omitted,
      [...context.dynamicDocs.keys()].sort().map(id => [id, documents.get(id)?.path ?? null, documents.get(id)?.sha256 ?? null]),
    ]));
    return { ...changes, changed: [...new Set(changes.changed)] };
  }

  private documentMetadata(document: DocumentState): Record<string, unknown> {
    return { doc_id: document.id, path: document.path, sha256: document.sha256, revision: document.sha256, bytes: document.body.length, complete: document.complete, requires: document.requires };
  }

  private requirements(context: ContextState, extraDocs: string[] = []): Record<string, unknown>[] {
    const extraSet = new Set(extraDocs);
    return [...context.documents.values()]
      .filter(document => document.required || extraSet.has(document.id))
      .map(document => this.documentMetadata(document));
  }

  private ready(context: ContextState): string[] {
    const baseReady = [...context.documents.values()].filter(document => document.required).every(document => document.complete);
    if (!baseReady) return [];
    const capabilities = ['read.file', 'search', 'write', 'edit'];
    if (context.work) {
      capabilities.push('read_chat', 'work', 'inbox', 'message', 'agent', 'steer', 'codex_start');
      if (context.work.connection !== undefined && !context.work.taskId && !context.work.avatarTaskId &&
        !context.work.receiver?.chat && !context.work.receiver?.task) capabilities.push('schedule');
    }
    if (context.documents.get('guide:native-exec')?.complete) {
      capabilities.push('run', 'job.input');
    }
    if (context.documents.get('guide:skills')?.complete) {
      capabilities.push('skills.read');
    }
    if (this.state.antigravity && context.documents.get('guide:antigravity')?.complete) {
      capabilities.push('antigravity.list', 'antigravity.status', 'antigravity.read');
    }
    if (context.documents.get('guide:mcp')?.complete) {
      capabilities.push('mcp.import', 'mcp.refresh');
      if (context.documents.get('guide:native-exec')?.complete) {
        capabilities.push('mcp.connect', 'mcp.call');
      }
    }
    return capabilities;
  }

  describe(context: ContextState): Record<string, unknown> {
    const ready = this.ready(context);
    return {
      context_id: context.id, task: context.task, cwd: context.cwd, targets: context.targets.map(target => target.canonical),
      state: ready.length ? 'ready' : 'reading', required_documents: this.requirements(context), ready_capabilities: ready,
      manifest: { version: 1, revision: context.manifestRevision, documents: [...context.documents.values()].map(document => this.documentMetadata(document)) },
      host_environment: hostEnvironment(context.cwd), expires_at: context.expiresAt,
      limits: { page_bytes: this.state.pageBytes, document_page_bytes: this.state.documentPageBytes, snapshot_bytes: this.state.maxBytes, contexts: this.state.maxContexts, idle_ttl_ms: this.state.ttlMs },
    };
  }

  assertReady(context: ContextState, changes: DocumentChanges, extraDocs: string[] = []): void {
    if (changes.changed.length) {
      throw new UnionError('DOCUMENT_STALE', 'Applicable documents changed; read the current versions before starting.', {
        required_documents: this.requirements(context, extraDocs),
        changed_documents: changes.changed,
      });
    }
    const baseReady = [...context.documents.values()].filter(document => document.required).every(document => document.complete);
    const extrasReady = extraDocs.every(docId => context.documents.get(docId)?.complete === true);
    if (!baseReady || !extrasReady) {
      throw new UnionError('READ_REQUIRED', 'Read every required document completely before starting this operation.', {
        required_documents: this.requirements(context, extraDocs),
      });
    }
  }

  private ensureSkillDocRegistered(context: ContextState, docId: string): void {
    if (context.dynamicDocs.has(docId)) return;
    if (!docId.startsWith('skill:') && !docId.startsWith('skillref:')) return;
    // Reading skill bodies requires guide:skills to be read completely first.
    const changes = this.synchronize(context, undefined, undefined, ['guide:skills']);
    this.assertReady(context, changes, ['guide:skills']);

    const catalog = context.skillCatalog ?? scanSkillCatalog(this.state.skillSources, context.cwd);
    context.skillCatalog = catalog;

    if (docId.startsWith('skill:')) {
      const skill = catalog.skills.find(s => s.id === docId);
      if (!skill) throw new UnionError('INVALID_ARGUMENT', `Skill '${docId}' was not found in the current skill catalog.`);
      context.dynamicDocs.set(docId, {
        id: docId,
        path: skill.locator,
        requires: ['core', 'guide:skills'],
        kind: 'skill',
        skillScope: skill.scope,
      });
      return;
    }

    // Format: skillref:<skill_id_without_prefix>::<relative_ref>
    const sep = docId.indexOf('::');
    if (sep <= 'skillref:'.length) {
      throw new UnionError('INVALID_ARGUMENT', 'Invalid skill reference document id format.');
    }
    const skillId = `skill:${docId.slice('skillref:'.length, sep)}`;
    const relRef = docId.slice(sep + 2);
    const skill = catalog.skills.find(s => s.id === skillId);
    if (!skill) throw new UnionError('INVALID_ARGUMENT', `Parent skill '${skillId}' was not found in the current skill catalog.`);
    this.assertReady(context, changes, ['guide:skills', skillId]);
    const resolvedRef = resolveSkillReference(skill, relRef);
    context.dynamicDocs.set(docId, {
      id: docId,
      path: resolvedRef,
      requires: ['core', 'guide:skills', skillId],
      kind: 'skillref',
      skillScope: skill.scope,
    });
  }

  requiredRevision(context: ContextState, extraDocs: string[] = []): string {
    const extraSet = new Set(extraDocs);
    return sha256(JSON.stringify(
      [...context.documents.values()]
        .filter(document => document.required || extraSet.has(document.id))
        .map(document => [document.id, document.path, document.sha256, document.requires]),
    ));
  }

  startupDocuments(context: ContextState, requested: string[]) {
    // Only the freshly loaded manifest and applicable rules may enter this path.
    const order = new Set<string>();
    const add = (id: string) => {
      if (order.has(id)) return;
      const document = context.documents.get(id);
      if (!document || context.dynamicDocs.has(id)) throw new UnionError('INVALID_ARGUMENT', 'Unknown startup guide.', { doc_id: id });
      document.requires.forEach(add);
      order.add(id);
    };
    for (const doc of context.documents.values()) if (doc.required) add(doc.id);
    for (const id of requested) {
      if (!id.startsWith('guide:')) throw new UnionError('INVALID_ARGUMENT', 'Expected a manifest guide ID.');
      if (id === 'guide:browser') browserGuides.forEach(add);
      else add(id);
    }
    return this.inlineDocuments(context, [...order]);
  }

  inlineDocuments(context: ContextState, ids: string[]) {
    const inline_documents = [];
    let remaining = this.state.documentPageBytes;
    for (const id of ids) {
      const doc = context.documents.get(id);
      if (!doc || doc.body.length > remaining || doc.requires.some(dep => !context.documents.get(dep)?.complete)) break;
      inline_documents.push(this.deliver(context, doc, 0, doc.body.length));
      remaining -= doc.body.length;
    }
    return { inline_documents, pending_document_ids: ids.slice(inline_documents.length) };
  }

  readDocument(context: ContextState, request: ReadRequest): Record<string, unknown> {
    if (request.source.kind !== 'document') throw new UnionError('INVALID_ARGUMENT', 'Expected a document source.');
    this.ensureSkillDocRegistered(context, request.source.doc_id);
    this.synchronize(context);
    const document = context.documents.get(request.source.doc_id);
    const token = 'cursor' in request ? request.cursor : undefined;
    const cursor = token ? this.state.cursor(context, token, 'document', request.source.doc_id) : undefined;
    if (cursor && cursor.snapshotId !== document?.snapshotId) throw new UnionError('DOCUMENT_STALE', 'The document cursor refers to an older body; read the current document from its first page.');
    if (!document) throw new UnionError('INVALID_ARGUMENT', 'The document id is not registered in this context manifest.');
    if (context.dynamicDocs.has(document.id) && document.requires.some(id => !context.documents.get(id)?.complete)) {
      throw new UnionError('READ_REQUIRED', 'Read this document’s prerequisites first.', {
        required_documents: this.requirements(context, document.requires),
      });
    }
    const start = cursor?.position ?? 0;
    if (start > document.delivered) throw new UnionError('INVALID_CURSOR', 'Document delivery must cover the body continuously.');
    const limit = this.state.documentPageBytes;
    const bytes = 'max_bytes' in request && request.max_bytes ? Math.min(request.max_bytes, limit) : limit;
    return {
      ...this.deliver(context, document, start, bytes),
      required_documents: this.requirements(context), ready_capabilities: this.ready(context),
    };
  }

  private deliver(context: ContextState, document: DocumentState, start: number, bytes: number) {
    const end = pageEnd(document.body, start, document.body.length, bytes);
    const eof = end === document.body.length;
    const next = eof ? null : this.state.nextCursor(context, 'document', document.snapshotId, document.id, end, document.body.length, this.state.now() + this.state.ttlMs);
    document.delivered = Math.max(document.delivered, end);
    document.complete = document.delivered === document.body.length;
    return {
      context_id: context.id, doc_id: document.id, text: document.body.toString('utf8', start, end), sha256: document.sha256,
      revision: document.sha256, byte_start: start, byte_end: end, total_bytes: document.body.length,
      eof, next_cursor: next, snapshot_id: document.snapshotId, document_complete: document.complete,
    };
  }

  discoverSkills(context: ContextState, request: DiscoverRequest, query: string): Record<string, unknown> {
    const catalog = (!request.refresh && context.skillCatalog)
      ? context.skillCatalog
      : scanSkillCatalog(this.state.skillSources, context.cwd);
    context.skillCatalog = catalog;
    if (request.refresh) {
      const discovered = new Map(catalog.skills.map(skill => [skill.id, skill]));
      for (const [id, entry] of context.dynamicDocs) {
        if (entry.kind !== 'skill' && entry.kind !== 'skillref') continue;
        const skill = discovered.get(entry.kind === 'skill' ? id : entry.requires.at(-1)!);
        if (skill) {
          try {
            const current = entry.kind === 'skill' ? skill.locator : resolveSkillReference(skill, id.slice(id.indexOf('::') + 2));
            context.dynamicDocs.set(id, { ...entry, path: current });
            continue;
          } catch { /* A removed reference no longer belongs to the selected documents. */ }
        }
        context.dynamicDocs.delete(id);
        context.documents.delete(id);
      }
      this.synchronize(context);
    }
    const hasAnyAvailableSource = catalog.sources.some(s => s.available);
    if (!hasAnyAvailableSource) {
      return {
        kind: 'skills',
        status: 'catalog_unavailable',
        items: [],
        reason: 'No available skill source in this channel and working directory. Check the project skill directory or configure UNION_MCP_SKILL_SOURCES in this channel launcher.',
      };
    }
    const filtered = catalog.skills.filter(s =>
      (!request.id || s.id === request.id || s.name === request.id)
      && `${s.id} ${s.name} ${s.description}`.toLocaleLowerCase().includes(query),
    ).map(s => ({
      ...s,
      doc_id: s.id,
      reference_doc_ids: s.references.map(r => `skillref:${s.id.slice('skill:'.length)}::${r}`),
    }));
    return {
      kind: 'skills',
      status: 'ok',
      catalog_revision: catalog.revision,
      sources: catalog.sources,
      collisions: catalog.collisions,
      skills: filtered,
    };
  }
}
