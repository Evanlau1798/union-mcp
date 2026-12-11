import { type CodexListRequest, type CodexReadRequest, type CodexSendRequest, type CodexStatusInput, type CodexStatusRequest, type CodexStopRequest, type CodexWatchRequest } from './codex-contracts.js';
import { CodexSnapshots, queryCoverage } from './codex-snapshot.js';
import { type CodexDaemonOptions, type DaemonSession, withCodexDaemon } from './codex-daemon.js';
import { prepareDaemonControl, readDaemonThread as daemonThread } from './codex-daemon-control.js';
import { dispatchCodexDelivery, existingCodexDelivery, type CodexAcknowledgment, type CodexDeliveryTool } from './codex-delivery.js';
import { type CodexDesktopOptions, type DesktopSession, withCodexDesktop } from './codex-desktop.js';
import { withDesktopStop } from './codex-ipc-stop.js';
import { daemonItemPage, daemonList, daemonTurnPage, desktopItemPage, desktopList, publicThread, publicTurn, readSnapshot, turnSummary, visibleRows } from './codex-observation.js';
import { CodexWatchJobs } from './codex-watch.js';
import { UnionError } from './errors.js';
import { type ContextState, type HostState } from './host-state.js';
import { directoryPath } from './native.js';

const guide = ['guide:codex'];
const nativeListCap = 50;
const desktopSnapshotCap = 100;
const liveStates = new Set(['idle', 'active', 'systemError']);
const daemonProtocolError = () => new UnionError('CODEX_DAEMON_PROTOCOL_ERROR', 'The existing Codex daemon returned an invalid page or thread.');
const threadChanged = () => new UnionError('CODEX_THREAD_MISMATCH', 'The target identity changed or does not match the requested thread.');
const ownerConflict = () => new UnionError('CODEX_BACKEND_OWNER_CONFLICT', 'Both existing Codex backends report a live owner for this thread.');
const desktopTarget = (threadId: string) => ({ threadId, hostId: 'local', includeOutputs: false });

async function desktopSnapshot(session: DesktopSession, threadId: string) {
  return readSnapshot(await session.read('read_thread', {
    ...desktopTarget(threadId), turnLimit: 1, itemLimit: 1, maxOutputCharsPerItem: 0,
  }), threadId);
}

type CodexRoute =
  | { backend: 'desktop'; session: DesktopSession; initial: Awaited<ReturnType<typeof desktopSnapshot>>; checkPeer?: () => Promise<void> }
  | { backend: 'daemon'; session: DaemonSession; initial: Awaited<ReturnType<typeof daemonThread>>; checkPeer?: () => Promise<void> };

export class HostCodex {
  readonly watches: CodexWatchJobs;
  private readonly activeWriters = new Set<string>();
  private readonly snapshots: CodexSnapshots;

  constructor(
    private readonly state: HostState,
    private readonly desktop: CodexDesktopOptions | undefined,
    private readonly daemon: CodexDaemonOptions | undefined,
  ) {
    this.watches = new CodexWatchJobs(state);
    this.snapshots = new CodexSnapshots(state, (request, history, recent) => this.observe(request, history, recent));
  }

  private check(context: ContextState, root?: string): void {
    if (root) this.state.checkScope(context, root);
    this.state.docs.assertReady(context, this.state.docs.synchronize(context, root, undefined, guide), guide);
  }

  private async admit(contextId: string): Promise<ContextState> {
    const context = this.state.getContext(contextId);
    this.check(context);
    if (this.state.beforeStart) await this.state.beforeStart();
    return this.recheck(context);
  }

  private recheck(context: ContextState, root?: string): ContextState {
    const current = this.state.getContext(context.id);
    if (current.scopeRevision !== context.scopeRevision) throw new UnionError('SCOPE_CHANGED', 'The context scope changed during the Codex query.');
    this.check(current, root);
    return current;
  }

  async list(request: CodexListRequest): Promise<Record<string, unknown>> {
    const context = await this.admit(request.context_id);
    try { return await this.listPage(request, context); }
    catch (error) {
      if (!(error instanceof UnionError) || !error.code.startsWith('CODEX_')) throw error;
      const current = this.recheck(context), backend = request.execution_backend ?? 'desktop';
      throw new UnionError(error.code, error.message, { ...error.details,
        coverage: queryCoverage(current, backend, [], {}, 'unavailable') });
    }
  }

  private async listPage(request: CodexListRequest, context: ContextState): Promise<Record<string, unknown>> {
    if (request.execution_backend === 'daemon') {
      return withCodexDaemon(this.daemon, async session => {
        this.recheck(context);
        const result = daemonList.safeParse(await session.read('thread/list', {
          limit: request.limit, currentAccountOnly: true, useStateDbOnly: true,
          ...(request.cursor ? { cursor: request.cursor } : {}),
        }));
        if (!result.success || result.data.data.length > request.limit) throw daemonProtocolError();
        const current = this.recheck(context);
        const rows = this.scopedRows(current, result.data.data);
        const next = result.data.nextCursor ?? null;
        return {
          context_id: current.id, source: 'codex-daemon-index', execution_backend: 'daemon', backend_instance_id: session.instanceId,
          observed_at: this.state.now(), threads: rows.map(thread => publicThread(thread, true)),
          pagination: { mode: 'native_cursor', limit: request.limit, returned: rows.length, next_cursor: next, has_more: next !== null },
          coverage: queryCoverage(current, 'daemon', rows, { limit: request.limit, cursor: request.cursor ?? null, native_returned: result.data.data.length }),
        };
      });
    }
    return withCodexDesktop(this.desktop, async session => {
      const offset = request.offset ?? 0;
      const end = offset + request.limit;
      const fetched = nativeListCap;
      const value = desktopList.safeParse(await session.read('list_threads', { limit: fetched }));
      if (!value.success || value.data.threads.length > nativeListCap || value.data.pinnedThreads.length > desktopSnapshotCap) {
        throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop returned an invalid or unbounded thread page.');
      }
      const current = this.recheck(context);
      const candidates = this.scopedRows(current, [...value.data.pinnedThreads, ...value.data.threads]);
      const all = candidates.slice(0, desktopSnapshotCap);
      const rows = all.slice(offset, end).map(thread => publicThread(thread, true));
      const maybeMore = value.data.threads.length >= fetched || candidates.length > desktopSnapshotCap;
      return {
        context_id: current.id, source: 'codex-desktop-live', execution_backend: 'desktop', backend_instance_id: session.instanceId,
        observed_at: this.state.now(), threads: rows,
        coverage: queryCoverage(current, 'desktop', all, { recent_limit: nativeListCap, pinned_limit: desktopSnapshotCap,
          combined_limit: desktopSnapshotCap, offset, limit: request.limit, native_returned: value.data.threads.length + value.data.pinnedThreads.length }, 'queried', rows),
        pagination: {
          mode: 'bounded_snapshot_offset', offset, limit: request.limit, returned: rows.length,
          next_offset: end < all.length ? end : null,
          has_more: all.length > end ? true : maybeMore ? null : false, native_cursor_supported: false,
        },
      };
    });
  }

  private scopedRows(context: ContextState, candidates: unknown[]) {
    return visibleRows(candidates).flatMap(thread => {
      try {
        if(typeof thread.cwd!=='string')return [];
        const cwd=directoryPath(thread.cwd);
        return this.state.isInScope(context,cwd)?[{...thread,cwd}]:[];
      } catch { return []; }
    });
  }

  async status(input: CodexStatusInput): Promise<Record<string, unknown>> {
    if ('targets' in input) {
      const context = await this.admit(input.context_id);
      return this.snapshots.read(input, context, () => this.recheck(context));
    }
    return this.observe(input);
  }

  async read(input: CodexReadRequest): Promise<Record<string, unknown>> {
    return this.observe(input, input);
  }

  private async observe(request: CodexStatusRequest, history?: CodexReadRequest, recent = false): Promise<Record<string, unknown>> {
    const context = await this.admit(request.context_id);
    return this.withRoute(request, () => this.recheck(context), route => route.backend === 'daemon'
      ? this.observeDaemon(route.session, context, request, history, route.initial, recent)
      : this.observeDesktop(route.session, context, request, history, route.initial, recent), 'read');
  }

  private async withRoute<T>(request: CodexStatusRequest, check: () => void, run: (route: CodexRoute) => Promise<T>, mode: 'read' | 'control' = 'control'): Promise<T> {
    const threadId = request.thread_id;
    const checkInstance = (instance: string) => {
      if (request.backend_instance_id && instance !== request.backend_instance_id) {
        throw new UnionError('CODEX_BACKEND_CHANGED', 'The requested Codex backend instance is no longer current.');
      }
    };
    if (this.desktop && this.daemon && (mode === 'control' || request.execution_backend === undefined)) {
      return withCodexDesktop(this.desktop, desktop => withCodexDaemon(this.daemon, async daemon => {
        check();
        const [desktopView, daemonView] = await Promise.all([
          desktopSnapshot(desktop, threadId), daemonThread(daemon, threadId),
        ]);
        const desktopLive = liveStates.has(desktopView.thread.status.type);
        const daemonLive = liveStates.has(daemonView.status.type);
        if (desktopLive && daemonLive) throw ownerConflict();
        const backend = request.execution_backend ?? (daemonLive ? 'daemon' : 'desktop');
        if (backend === 'daemon') {
          checkInstance(daemon.instanceId);
          return run({ backend, session: daemon, initial: daemonView, checkPeer: async () => {
            const peer = (await desktopSnapshot(desktop, threadId)).thread;
            if (peer.status.type !== 'notLoaded') throw ownerConflict();
          } });
        }
        checkInstance(desktop.instanceId);
        return run({ backend, session: desktop, initial: desktopView, checkPeer: async () => {
          if ((await daemonThread(daemon, threadId)).status.type !== 'notLoaded') throw ownerConflict();
        } });
      }));
    }
    if (request.execution_backend === 'daemon' || (!request.execution_backend && this.daemon)) {
      return withCodexDaemon(this.daemon, async session => {
        checkInstance(session.instanceId);
        check();
        return run({ backend: 'daemon', session, initial: await daemonThread(session, threadId) });
      });
    }
    return withCodexDesktop(this.desktop, async session => {
      checkInstance(session.instanceId);
      check();
      return run({ backend: 'desktop', session, initial: await desktopSnapshot(session, threadId) });
    });
  }

  private async observeDesktop(
    session: DesktopSession, context: ContextState, request: CodexStatusRequest, history?: CodexReadRequest,
    latest?: Awaited<ReturnType<typeof desktopSnapshot>>,
    recent = false,
  ) {
    const thread = desktopTarget(request.thread_id);
    this.recheck(context);
    latest ??= await desktopSnapshot(session, request.thread_id);
    if (!latest.thread.cwd) throw new UnionError('CODEX_SCOPE_UNCONFIRMED', 'Codex Desktop returned no working directory for the target.');
    const root = directoryPath(latest.thread.cwd);
    this.recheck(context, root);
    const status = {
      context_id: context.id, source: 'codex-desktop-live', observed_at: this.state.now(),
      execution_backend: 'desktop', backend_instance_id: session.instanceId,
      live_status_confirmed: liveStates.has(latest.thread.status.type),
      thread: publicThread({ ...latest.thread, cwd: root }), latest_turn: latest.turns[0] ? turnSummary(latest.turns[0]) : null,
    };
    if (!history) return status;
    // Bound the upstream frame while retaining enough text for credential redaction before clipping.
    const itemLimit = Math.min(history.item_limit, history.message_limit);
    const perItem = Math.min(20000, Math.floor(1024 * 1024 / (itemLimit * (history.item_cursor ? 1 : history.turn_limit))));
    const limits = { itemLimit, maxOutputCharsPerItem: perItem };
    if (history.item_cursor) {
      const page = desktopItemPage.safeParse(await session.read('read_thread', { ...thread, ...limits, itemCursor: history.item_cursor }));
      if (!page.success) throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop returned an invalid item page.');
      if (page.data.threadId !== request.thread_id || page.data.turnId !== history.turn_id) {
        throw new UnionError('CODEX_THREAD_MISMATCH', 'The native item cursor does not belong to the requested thread and turn.');
      }
      if (page.data.items.length > itemLimit) throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop exceeded the requested item limit.');
      this.recheck(context, root);
      const { turnId, items, nextItemCursor } = page.data;
      return { ...status, turns: [publicTurn({ id: turnId, items, nextItemCursor }, history.max_chars, perItem, false, false)] };
    }
    const page = readSnapshot(await session.read('read_thread', {
      ...thread, ...limits, turnLimit: history.turn_limit,
      ...(history.cursor ? { cursor: history.cursor } : {}),
    }), request.thread_id);
    if (!page.thread.cwd || directoryPath(page.thread.cwd) !== root || page.thread.title !== latest.thread.title) {
      throw new UnionError('CODEX_THREAD_MISMATCH', 'The target identity changed during the paged observation.');
    }
    if (page.turns.length > history.turn_limit || page.turns.some(turn => (turn.items?.length ?? 0) > itemLimit)) {
      throw new UnionError('CODEX_PROTOCOL_ERROR', 'Codex Desktop exceeded the requested history page limits.');
    }
    this.recheck(context, root);
    const next = page.page?.nextCursor || null;
    return {
      ...status, thread: publicThread({ ...page.thread, cwd: root }),
      live_status_confirmed: liveStates.has(page.thread.status.type),
      turns: page.turns.map(turn => publicTurn(turn, history.max_chars, perItem, recent)),
      pagination: { next_cursor: next, has_more: page.page?.hasMore ?? (next ? true : null) },
    };
  }

  private async observeDaemon(
    session: DaemonSession, context: ContextState, request: CodexStatusRequest, history?: CodexReadRequest,
    initial?: Awaited<ReturnType<typeof daemonThread>>,
    recent = false,
  ) {
    const threadId = request.thread_id;
    this.recheck(context);
    initial ??= await daemonThread(session, threadId);
    const limit = history && !history.item_cursor ? history.turn_limit : 1;
    this.recheck(context, initial.cwd);
    const page = daemonTurnPage.safeParse(await session.read('thread/turns/list', {
      threadId, limit, itemsView: 'notLoaded', sortDirection: 'desc',
      ...(history?.cursor ? { cursor: history.cursor } : {}),
    }));
    if (!page.success || page.data.data.length > limit) throw daemonProtocolError();
    const turns = [];
    if (history) {
      const itemLimit = Math.min(history.item_limit, history.message_limit);
      const requested = history.item_cursor ? [{ id: history.turn_id! }] : page.data.data;
      for (const turn of requested) {
        this.recheck(context, initial.cwd);
        const items = daemonItemPage.safeParse(await session.read('thread/items/list', {
          threadId, turnId: turn.id, limit: itemLimit, sortDirection: recent || history.item_order === 'desc' ? 'desc' : 'asc',
          deferOutput: { commandExecution: true, mcpToolCall: true },
          ...(history.item_cursor ? { cursor: history.item_cursor } : {}),
        }));
        if (!items.success || items.data.data.length > itemLimit) throw daemonProtocolError();
        if (items.data.data.some(entry => entry.turnId !== turn.id)) throw threadChanged();
        const publicItems = items.data.data.map(entry => entry.item);
        turns.push(publicTurn({ ...turn, items: recent || history.item_order === 'desc' ? publicItems.reverse() : publicItems,
          nextItemCursor: items.data.nextCursor }, history.max_chars, Infinity, recent, !history.item_cursor));
      }
    }
    this.recheck(context, initial.cwd);
    const thread = await daemonThread(session, threadId);
    if (initial.cwd !== thread.cwd || initial.title !== thread.title) throw threadChanged();
    this.recheck(context, thread.cwd);
    const live = liveStates.has(thread.status.type);
    const next = page.data.nextCursor ?? null;
    return {
      context_id: context.id, source: live ? 'codex-daemon-live' : 'codex-daemon-history', observed_at: this.state.now(),
      execution_backend: 'daemon', backend_instance_id: session.instanceId, live_status_confirmed: live,
      thread: publicThread(thread), latest_turn: !history?.cursor && page.data.data[0] ? turnSummary(page.data.data[0]) : null,
      ...(history ? { turns, ...(!history.item_cursor ? { pagination: { next_cursor: next, has_more: next !== null } } : {}) } : {}),
    };
  }

  private targetRoot(route: CodexRoute, request: CodexStopRequest): string {
    const thread = route.backend === 'desktop' ? route.initial.thread : route.initial;
    if (request.expected_title !== thread.title) throw new UnionError('CODEX_TITLE_MISMATCH', 'The exact title no longer matches the requested thread.');
    if (!thread.cwd) throw new UnionError('CODEX_SCOPE_UNCONFIRMED', 'The existing backend did not provide the target directory.');
    return directoryPath(thread.cwd);
  }

  async control(tool: CodexDeliveryTool, request: CodexSendRequest | CodexStopRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const context = await this.admit(request.context_id);
    const check = (cwd?: string) => {
      if (signal?.aborted) throw new UnionError('CODEX_NOT_SENT', 'The request was cancelled before Codex dispatch.');
      this.recheck(context, cwd);
    };
    const existing = existingCodexDelivery(this.state, context, tool, request);
    if (existing) return existing;
    const dispatch = async (cwd: string, send: () => Promise<CodexAcknowledgment>) => {
      check(cwd);
      const duplicate = existingCodexDelivery(this.state, context, tool, request);
      if (duplicate) return duplicate;
      if (this.activeWriters.has(request.thread_id)) {
        throw new UnionError('CODEX_CONTROL_BUSY', 'A different control request is already pending for this thread.');
      }
      this.activeWriters.add(request.thread_id);
      try { return await dispatchCodexDelivery(this.state, context, tool, request, cwd, send); }
      finally { this.activeWriters.delete(request.thread_id); }
    };
    return this.withRoute(request, check, async route => {
      const cwd = this.targetRoot(route, request);
      check(cwd);
      if (route.backend === 'daemon') {
        if (!route.checkPeer) throw new UnionError('CODEX_BACKEND_OWNER_UNCONFIRMED', 'Daemon control requires a verified Desktop owner check.');
        const act = await prepareDaemonControl(route.session, route.initial, request, route.checkPeer, () => check(cwd));
        return dispatch(cwd, act);
      }
      const session = route.session;
      const validate = (view: typeof route.initial) => {
        if (this.targetRoot({ ...route, initial: view }, request) !== cwd) throw threadChanged();
        if ((view.turns[0]?.id ?? null) !== request.expected_baseline_turn_id) {
          throw new UnionError('CODEX_BASELINE_CHANGED', 'The last native turn changed; verify the target again.');
        }
        if (!['active', 'idle'].includes(view.thread.status.type)) {
          throw new UnionError('CODEX_BACKEND_OWNER_UNCONFIRMED', 'Codex Desktop does not hold a controllable thread.');
        }
      };
      validate(route.initial);
      if ('message' in request) {
        if (!session.canSend) throw new UnionError('CODEX_CAPABILITY_UNAVAILABLE', 'The running Desktop does not advertise native delivery.');
        if (route.checkPeer) {
          await route.checkPeer();
          validate(await desktopSnapshot(session, request.thread_id));
        }
        return dispatch(cwd, async () => {
          await session.send(request.thread_id, request.message);
          return { delivery_state: 'accepted', native_turn_id: null };
        });
      }
      return withDesktopStop(this.desktop!, request.thread_id, async stop => {
        await route.checkPeer?.();
        const before = await desktopSnapshot(session, request.thread_id);
        validate(before);
        return dispatch(cwd, async () => {
          const result = await stop();
          const native_turn_id = result.interruptedTurnId ?? null;
          const partial = Boolean(result.goalPauseError) || (native_turn_id !== null && native_turn_id !== request.expected_baseline_turn_id);
          let stop_confirmed = false;
          if (!partial) {
            const after = await desktopSnapshot(session, request.thread_id).catch(() => null);
            stop_confirmed = after?.thread.status.type === 'idle' &&
              (before.thread.status.type === 'idle' || (after.turns[0]?.id === native_turn_id && after.turns[0]?.status === 'interrupted'));
          }
          return { delivery_state: partial ? 'partial' : 'accepted', native_turn_id, stop_confirmed };
        });
      });
    });
  }

  async watch(request: CodexWatchRequest): Promise<Record<string, unknown>> {
    const context = await this.admit(request.context_id);
    return this.withRoute(request, () => this.recheck(context), async route => {
      const cwd = this.targetRoot(route, request);
      this.recheck(context, cwd);
      const observed = await this.findTurn(route, request);
      this.recheck(context, cwd);
      if (!observed || !['inProgress', 'completed', 'interrupted', 'failed'].includes(observed)) {
        throw new UnionError('CODEX_TURN_UNCONFIRMED', 'The exact native turn is outside the verified observation window.');
      }
      const verify = (current: CodexRoute) => {
        if (this.targetRoot(current, request) !== cwd) throw threadChanged();
        return this.findTurn(current, request);
      };
      const inspect = route.backend === 'daemon'
        ? async () => {
          const initial = await daemonThread(route.session, request.thread_id);
          if (this.desktop && liveStates.has(initial.status.type)) {
            await withCodexDesktop(this.desktop, async session => {
              if (liveStates.has((await desktopSnapshot(session, request.thread_id)).thread.status.type)) throw ownerConflict();
            });
          }
          return verify({ ...route, initial });
        }
        : () => this.withRoute(request, () => {}, verify);
      const watch = await this.watches.start(context, request, cwd, observed, inspect);
      if (route.backend === 'daemon' && !watch.deduplicated && typeof watch.job_id === 'string') {
        const finished = this.watches.settled(watch.job_id);
        if (finished) route.session.holdUntil(finished);
      }
      return watch;
    });
  }

  private async findTurn(route: CodexRoute, request: CodexWatchRequest): Promise<string | null> {
    let cursor: string | undefined;
    for (let i = 0; i < 3; i++) {
      const page = route.backend === 'desktop'
        ? readSnapshot(await route.session.read('read_thread', {
          ...desktopTarget(request.thread_id), turnLimit: 10, itemLimit: 1, maxOutputCharsPerItem: 0, ...(cursor ? { cursor } : {}),
        }), request.thread_id)
        : daemonTurnPage.parse(await route.session.read('thread/turns/list', {
          threadId: request.thread_id, limit: 10, itemsView: 'notLoaded', ...(cursor ? { cursor } : {}),
        }));
      const turns = 'turns' in page ? page.turns : page.data;
      if (turns.length > 10) throw new UnionError('CODEX_PROTOCOL_ERROR', 'The native backend exceeded the observation page limit.');
      const found = turns.find(turn => turn.id === request.native_turn_id);
      if (found) return found.status ?? null;
      cursor = ('turns' in page ? page.page?.nextCursor : page.nextCursor) || undefined;
      if (!cursor) break;
    }
    return null;
  }
}
