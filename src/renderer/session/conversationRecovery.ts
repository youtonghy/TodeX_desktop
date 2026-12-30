import { adoptConversationRuntimeTurn, applyConversationRuntimeEvents, capConversationRuntimeTimeline, createConversationRuntime, hydrateConversationRuntimeEvents, prependConversationRuntimeEvents, type ConversationRuntime, type FollowUpQueueState } from '@todex/protocol/conversationRuntime';
import { t } from '../i18n';
import { MAX_CONVERSATION_TIMELINE_ITEMS } from './helpers';
import { canonicalConversationEventType } from '@todex/protocol/v2';
import { jitteredBackoffMs } from '@todex/protocol/backoff';
import type { ConversationEvent, ConversationReplay } from '@todex/protocol/v2';

type Replay = (conversationId: string, afterSequence: number, limit: number) => Promise<ConversationReplay>;
type ReplayBefore = (conversationId: string, beforeSequence: number, limit: number) => Promise<ConversationReplay>;
/** `recovering` marks a batch that may include history; `live` lists the
 * applied sequences that arrived as realtime frames and are new either way. */
type Update = (state: ConversationRuntime, applied: ConversationEvent[], recovering: boolean, live: ReadonlySet<number>) => void;

/** History pages arrive in bursts; merging their notifications into one
 * update per interval keeps rendering and list ordering stable. */
const NOTIFY_INTERVAL_MS = 60;
/** Events fetched per history window when lazily opening a conversation or
 * paging backwards on scroll. */
const HISTORY_PAGE_LIMIT = 300;
/** Events per fetch-only page while searching for a turn boundary (the
 * backend caps pages at 1000). */
const TURN_BOUNDARY_PAGE_LIMIT = 1000;
/** Events that settle the turn state on their own, without earlier history. */
const TURN_LIFECYCLE_TYPES = new Set(['turn.started', 'turn.completed', 'turn.cancelled', 'turn.interrupted', 'turn.failed']);
const NO_LIVE: ReadonlySet<number> = new Set();
/** Journal events past the cursor beyond which an idle, lazily opened
 * conversation reopens from the journal tail instead of replaying the gap. */
export const REOPEN_GAP_EVENTS = 2000;
/** After a failed gap recovery the next automatic attempt waits 1 s,
 * doubling up to 60 s (jittered); live frames meanwhile only buffer. */
export const GAP_RETRY_BASE_MS = 1000;
export const GAP_RETRY_CAP_MS = 60_000;

const isTurnLifecycle = (event: ConversationEvent) => TURN_LIFECYCLE_TYPES.has(canonicalConversationEventType(event));

/** The newest lifecycle event of an ascending page: its `turn.started` when
 * that turn is still open, `null` when the newest one settled a turn, and
 * `undefined` when the page holds none. */
function newestTurnBoundary(events: readonly ConversationEvent[]): ConversationEvent | null | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (isTurnLifecycle(event)) return canonicalConversationEventType(event) === 'turn.started' ? event : null;
  }
  return undefined;
}

/** Outcome of one earlier-history request. `failed` pages stay unloaded and
 * are only retried on an explicit request; `capped` conversations already
 * hold as many rows as the session keeps, so nothing was fetched. */
/** The runtime is inside a turn or holds state that only the events after
 * its cursor settle (approvals, queued prompts). */
export function isConversationRuntimeBusy(state: ConversationRuntime): boolean {
  return Boolean(state.activeTurnId || state.status === 'running' || state.status === 'waitingPermission'
    || state.pendingPermissions.length || state.queueItems.length);
}

export type EarlierHistoryResult = { hasMore: boolean; failed?: boolean; capped?: boolean };

/** A conversation whose history window is being fetched, or whose last
 * open failed. Known before any runtime state exists. */
export type ConversationOpenStatus = 'opening' | 'failed';
type OpenStatusListener = (conversationId: string, status: ConversationOpenStatus | undefined) => void;

/** Decrypted tails of conversations cached on this device (desktop history
 * cache): ascending, contiguous events ending where the cache stopped. */
export type CachedTailSource = {
  read: (conversationId: string) => Promise<ConversationEvent[] | null>;
  /** The tail disagreed with the journal; it must not be offered again. */
  discard: (conversationId: string) => void;
};

export type ConversationOpenOptions = {
  /** Journal high-water mark from the conversation manifest. */
  highWater: number;
  /** The manifest still reports an active turn: search for its start once
   * the window rendered. */
  turnActive?: boolean;
  /** Events per backward page; defaults to HISTORY_PAGE_LIMIT. */
  pageLimit?: number;
};

/** One projection is shared by REST pages and live frames. A late history
 * response can fill a gap, but can never replace newer applied state. */
export class ConversationRecovery {
  private readonly states = new Map<string, ConversationRuntime>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly incomplete = new Set<string>();
  /** Lazy-loading cursor: events at or below the floor stay unfetched. A
   * conversation without an entry was fully replayed. */
  private readonly historyFloors = new Map<string, number>();
  private readonly historyLoading = new Map<string, Promise<EarlierHistoryResult>>();
  private readonly pendingNotify = new Map<string, { applied: ConversationEvent[]; recovering: boolean; live: Set<number> }>();
  /** Realtime frames not projected yet (buffered above a gap); they stay
   * marked live until they apply, even when a history page drains them. */
  private readonly liveSequences = new Map<string, Set<number>>();
  /** Lazily loaded conversations whose turn state is known although history
   * below the floor is unloaded: a lifecycle event projected, or a boundary
   * search settled it. */
  private readonly turnResolved = new Set<string>();
  private readonly turnScans = new Map<string, Promise<void>>();
  private readonly openStatuses = new Map<string, ConversationOpenStatus>();
  /** Target high-water mark recorded from a `hasMore` subscribe ACK (or a
   * concurrent `recover()` call) while an open/recovery was already in flight,
   * so the conversation catches up automatically once the active pass finishes. */
  private readonly pendingCatchUps = new Map<string, { workspaceId: string; sequence: number; forceOnce: boolean }>();
  /** Consecutive failed recoveries per conversation and the timer of the
   * next automatic retry; cleared by the first recovery that succeeds. */
  private readonly gapRetries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;

  constructor(
    private readonly replay: Replay,
    private readonly update: Update,
    private readonly onError: (message: string) => void,
    private readonly replayBefore?: ReplayBefore,
    private readonly onOpenStatus?: OpenStatusListener,
    /** The consumer still owes the conversation work that needs every event
     * after the cursor (a prompt awaiting its turn, queued follow-ups). */
    private readonly hasPendingWork?: (conversationId: string) => boolean,
    private readonly cachedTails?: CachedTailSource,
  ) {}

  get(conversationId: string): ConversationRuntime | undefined { return this.states.get(conversationId); }
  isRecovering(conversationId: string): boolean { return this.recovering.has(conversationId) || this.incomplete.has(conversationId); }
  /** Older journal pages remain unfetched. */
  hasEarlierHistory(conversationId: string): boolean { return (this.historyFloors.get(conversationId) ?? 0) > 0; }
  /** Events at or below this sequence are not loaded (0: none missing). */
  historyFloor(conversationId: string): number { return this.historyFloors.get(conversationId) ?? 0; }
  isLoadingEarlier(conversationId: string): boolean { return this.historyLoading.has(conversationId); }
  openStatus(conversationId: string): ConversationOpenStatus | undefined { return this.openStatuses.get(conversationId); }
  /** Conversations with a projected runtime, including ones only live frames
   * created. */
  loadedConversationIds(): string[] { return [...this.states.keys()]; }

  private setOpenStatus(conversationId: string, status: ConversationOpenStatus | undefined): void {
    if (this.openStatuses.get(conversationId) === status) return;
    if (status) this.openStatuses.set(conversationId, status);
    else this.openStatuses.delete(conversationId);
    this.onOpenStatus?.(conversationId, status);
  }

  reset(): void {
    this.epoch++;
    this.states.clear();
    this.incomplete.clear();
    this.recovering.clear();
    this.historyFloors.clear();
    this.historyLoading.clear();
    this.pendingNotify.clear();
    this.liveSequences.clear();
    this.turnResolved.clear();
    this.turnScans.clear();
    this.openStatuses.clear();
    this.pendingCatchUps.clear();
    for (const conversationId of [...this.gapRetries.keys()]) this.clearGapRetry(conversationId);
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  /** Drop a loaded conversation so its next open pages in lazily from the
   * journal tail again. Refused while a replay or history page is in flight. */
  release(conversationId: string): boolean {
    if (this.recovering.has(conversationId) || this.historyLoading.has(conversationId) || this.turnScans.has(conversationId)) return false;
    this.states.delete(conversationId);
    this.historyFloors.delete(conversationId);
    this.incomplete.delete(conversationId);
    this.pendingNotify.delete(conversationId);
    this.liveSequences.delete(conversationId);
    this.turnResolved.delete(conversationId);
    this.openStatuses.delete(conversationId);
    this.pendingCatchUps.delete(conversationId);
    this.clearGapRetry(conversationId);
    return true;
  }

  /** Shrink a loaded runtime to its newest `rows` timeline rows; the rest
   * becomes unloaded history below a raised floor that pages back in on
   * scroll. Refused (false) while a replay or history page is in flight, or
   * without reverse paging, since nothing could page the rows back. */
  trim(conversationId: string, rows: number): boolean {
    if (!this.replayBefore || this.recovering.has(conversationId) || this.historyLoading.has(conversationId) || this.turnScans.has(conversationId)) return false;
    const state = this.states.get(conversationId);
    if (!state) return false;
    const floor = this.historyFloors.get(conversationId) ?? 0;
    const capped = capConversationRuntimeTimeline(state, rows, floor);
    if (capped.state === state) return true;
    this.states.set(conversationId, capped.state);
    if (capped.floor > floor) this.historyFloors.set(conversationId, capped.floor);
    this.update(capped.state, [], false, NO_LIVE);
    return true;
  }

  private clearGapRetry(conversationId: string): void {
    const retry = this.gapRetries.get(conversationId);
    if (retry?.timer) clearTimeout(retry.timer);
    this.gapRetries.delete(conversationId);
  }

  /** Back off before the next automatic recovery of a conversation whose
   * replay failed, instead of refetching on every live frame. */
  private scheduleGapRetry(conversationId: string, workspaceId: string): void {
    const retry = this.gapRetries.get(conversationId) ?? { attempt: 0, timer: null };
    if (retry.timer) clearTimeout(retry.timer);
    const epoch = this.epoch;
    const delay = jitteredBackoffMs(retry.attempt, { baseMs: GAP_RETRY_BASE_MS, capMs: GAP_RETRY_CAP_MS });
    retry.attempt += 1;
    retry.timer = setTimeout(() => {
      retry.timer = null;
      if (epoch !== this.epoch || this.gapRetries.get(conversationId) !== retry) return;
      const state = this.states.get(conversationId);
      if (!state || (state.appliedSequence >= state.highWaterSequence && !this.incomplete.has(conversationId))) {
        this.gapRetries.delete(conversationId);
        return;
      }
      void this.recover(conversationId, workspaceId);
    }, delay);
    this.gapRetries.set(conversationId, retry);
  }

  /** Release an idle, lazily opened runtime whose cursor lags the journal by
   * more than REOPEN_GAP_EVENTS, so it reopens from the tail instead of
   * replaying the whole gap. Returns the high-water mark to reopen from, or 0
   * when the runtime stays and catches up forward. */
  private releaseLaggingRuntime(conversationId: string, highWater: number): number {
    const state = this.states.get(conversationId);
    if (!state || !this.replayBefore || !this.historyFloors.has(conversationId)) return 0;
    const tail = Math.max(highWater, state.highWaterSequence);
    if (tail - state.appliedSequence <= REOPEN_GAP_EVENTS) return 0;
    if (isConversationRuntimeBusy(state) || this.hasPendingWork?.(conversationId)) return 0;
    return this.release(conversationId) ? tail : 0;
  }

  private queueUpdate(conversationId: string, applied: ConversationEvent[], recovering: boolean, live: ReadonlySet<number>): void {
    const pending = this.pendingNotify.get(conversationId);
    if (pending) {
      pending.applied.push(...applied);
      pending.recovering ||= recovering;
      for (const sequence of live) pending.live.add(sequence);
    } else {
      this.pendingNotify.set(conversationId, { applied: [...applied], recovering, live: new Set(live) });
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flushUpdates(), NOTIFY_INTERVAL_MS);
    }
  }

  /** Delivered updates during recovery are isolated: a consumer failure is
   * reported through onError instead of aborting the replay loop. */
  private deliver(conversationId: string, applied: ConversationEvent[], recovering: boolean, live: ReadonlySet<number> = NO_LIVE): void {
    const state = this.states.get(conversationId);
    if (!state) return;
    try {
      this.update(state, applied, this.isRecovering(conversationId) || recovering, live);
    } catch (error) {
      this.onError(error instanceof Error ? error.message : t('rec.submitFailed'));
    }
  }

  private flushConversation(conversationId: string): void {
    const pending = this.pendingNotify.get(conversationId);
    if (!pending) return;
    this.pendingNotify.delete(conversationId);
    this.deliver(conversationId, pending.applied, pending.recovering, pending.live);
  }

  private flushUpdates(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.pendingNotify.size) return;
    const pending = [...this.pendingNotify.keys()];
    for (const conversationId of pending) {
      this.flushConversation(conversationId);
    }
  }

  /** Insert a runtime whose cursor starts at `floor`: events at or below it
   * are treated as intentionally unloaded history. A state a racing live
   * frame already created keeps its buffered events so nothing is lost. */
  private seed(conversationId: string, workspaceId: string, floor: number): void {
    const floorSequence = Math.max(0, floor);
    const existing = this.states.get(conversationId);
    if (existing && existing.appliedSequence > 0) {
      this.historyFloors.set(conversationId, Math.min(floorSequence, this.historyFloors.get(conversationId) ?? floorSequence));
      return;
    }
    const seeded = createConversationRuntime(conversationId, workspaceId, floorSequence);
    if (existing) {
      for (const event of Object.values(existing.pendingEvents)) {
        if (event.sequence > floorSequence) seeded.pendingEvents[event.sequence] = event;
      }
      seeded.highWaterSequence = existing.highWaterSequence;
    }
    this.states.set(conversationId, seeded);
    this.historyFloors.set(conversationId, floorSequence);
    this.turnResolved.delete(conversationId);
  }

  /** Merge full events fetched on demand into a summary-replayed runtime.
   * Only folded step entries merge back; hydration never rewinds cursors. */
  hydrate(conversationId: string, _workspaceId: string, events: readonly ConversationEvent[]): boolean {
    // Hydration merges into the committed runtime only; fabricating one from a
    // partial range would replace the rendered timeline with group contents.
    const state = this.states.get(conversationId);
    if (!state) return false;
    const next = hydrateConversationRuntimeEvents(state, events);
    if (next === state) return false;
    this.states.set(conversationId, next);
    this.deliver(conversationId, [], this.isRecovering(conversationId));
    return true;
  }

  /** Apply realtime frames from the socket. */
  receive(conversationId: string, workspaceId: string, events: readonly ConversationEvent[]): void {
    if (!this.states.has(conversationId) && !this.recovering.has(conversationId)) {
      // A live event for a conversation that was never opened: everything
      // below it is unloaded history, not a gap. Seeding a lazy floor keeps
      // background activity from replaying the whole journal; the history
      // pages in when the conversation is actually opened and scrolled.
      const first = Math.min(...events.map((event) => event.sequence).filter((sequence) => Number.isFinite(sequence) && sequence > 0));
      if (Number.isFinite(first) && first > 1) {
        // A mid-turn frame (e.g. a delta after a reconnect) says nothing about
        // whether its turn is still running: that lives in the turn.started
        // below the floor. Page back to it so the runtime projects the running
        // turn instead of an idle one with no stop control. The frames buffer
        // above the gap until the window lands.
        if (this.replayBefore && !events.some(isTurnLifecycle)) {
          void this.open(conversationId, workspaceId, { highWater: first - 1, turnActive: true });
        } else {
          this.seed(conversationId, workspaceId, first - 1);
        }
      }
    }
    this.ingest(conversationId, workspaceId, events, true);
  }

  /** Project events into the committed runtime; `live` marks realtime frames
   * as opposed to history pages. */
  private ingest(conversationId: string, workspaceId: string, events: readonly ConversationEvent[], live: boolean): void {
    const committed = this.states.get(conversationId);
    const previous = committed ?? createConversationRuntime(conversationId, workspaceId);
    if (live) {
      const marks = this.liveSequences.get(conversationId) ?? new Set<number>();
      for (const event of events) if (event.sequence > previous.appliedSequence) marks.add(event.sequence);
      if (marks.size) this.liveSequences.set(conversationId, marks);
    }
    const result = applyConversationRuntimeEvents(previous, events);
    if (result.state === previous && committed) return;
    const floorBefore = this.historyFloors.get(conversationId);
    const state = this.capTimeline(conversationId, result.state);
    const liveApplied = this.takeLive(conversationId, result.appliedEvents, state.appliedSequence);
    const recovering = this.isRecovering(conversationId) || result.missingSequences.length > 0;
    // The state commits before the consumer runs so callbacks observing
    // get() see the latest projection.
    this.states.set(conversationId, state);
    if (result.appliedEvents.some(isTurnLifecycle)) this.turnResolved.add(conversationId);
    if (this.recovering.has(conversationId)) {
      // Inside a recovery pass the consumer is only notified once per
      // interval (and once at the end).
      this.queueUpdate(conversationId, result.appliedEvents, recovering, liveApplied);
    } else {
      // Live frames keep the synchronous contract: a throwing consumer
      // rolls the commit back.
      try {
        this.update(state, result.appliedEvents, recovering, liveApplied);
      } catch (error) {
        if (this.states.get(conversationId) === state) {
          if (committed) this.states.set(conversationId, committed);
          else this.states.delete(conversationId);
          if (floorBefore === undefined) this.historyFloors.delete(conversationId);
          else this.historyFloors.set(conversationId, floorBefore);
        }
        throw error;
      }
    }
    // After a failed recovery the scheduled retry owns the gap.
    if (result.missingSequences.length && !this.recovering.has(conversationId) && !this.gapRetries.get(conversationId)?.timer) {
      void this.recover(conversationId, workspaceId);
    }
  }

  /** Keep a runtime at MAX_CONVERSATION_TIMELINE_ITEMS rows, the newest —
   * as many as the chat renders — so a long-running conversation stops
   * growing (and copying) its timeline. With reverse paging the dropped rows
   * become unloaded history below a raised floor; `loadEarlier` reports the
   * conversation as capped while it is full and pages them back in once
   * there is room. */
  private capTimeline(conversationId: string, state: ConversationRuntime): ConversationRuntime {
    const floor = this.historyFloors.get(conversationId) ?? 0;
    const capped = capConversationRuntimeTimeline(state, MAX_CONVERSATION_TIMELINE_ITEMS, floor);
    // Without reverse paging nothing could page the rows back in; a floor
    // would only advertise history that `loadEarlier` cannot fetch.
    if (this.replayBefore && capped.floor > floor) this.historyFloors.set(conversationId, capped.floor);
    return capped.state;
  }

  /** Split the applied realtime frames off the live marks; marks at or below
   * the cursor that never applied (duplicates, skipped floors) are dropped. */
  private takeLive(conversationId: string, applied: readonly ConversationEvent[], appliedSequence: number): ReadonlySet<number> {
    const marks = this.liveSequences.get(conversationId);
    if (!marks) return NO_LIVE;
    const live = new Set<number>();
    for (const event of applied) if (marks.delete(event.sequence)) live.add(event.sequence);
    for (const sequence of marks) if (sequence <= appliedSequence) marks.delete(sequence);
    if (!marks.size) this.liveSequences.delete(conversationId);
    return live;
  }

  /** Lazy history open: seeds a floor near the journal tail so only the
   * newest window projects, then applies it through the normal receive path.
   * One page renders first; an active turn whose start lies below it is
   * searched for by `resolveTurn` afterwards. Falls back to the full forward
   * replay when the backend lacks reverse paging or the runtime is already
   * initialized, unless that runtime is idle and lags the journal by more
   * than REOPEN_GAP_EVENTS: it is released and reopens here. The open status is `opening` until the window landed and
   * `failed` when it could not be fetched. */
  open(conversationId: string, workspaceId: string, options: ConversationOpenOptions): Promise<void> {
    const existing = this.recovering.get(conversationId);
    if (existing) return existing;
    // A turn may have started inside the skipped gap: search for its start
    // unless the new window settles it.
    if (this.releaseLaggingRuntime(conversationId, options.highWater)) options = { ...options, turnActive: true };
    const epoch = this.epoch;
    let bufferedFramesSeeded = false;
    let failed = false;
    const work = Promise.resolve().then(async () => {
      const committed = this.states.get(conversationId);
      const initialized = this.historyFloors.has(conversationId) || Boolean(committed && committed.appliedSequence > 0);
      if (initialized || !this.replayBefore || options.highWater <= 0) {
        await this.replayForward(conversationId, workspaceId, epoch);
        return;
      }
      if (await this.openFromCachedTail(conversationId, workspaceId, options.highWater, epoch) || epoch !== this.epoch) return;
      const page = await this.replayBefore(conversationId, options.highWater, options.pageLimit ?? HISTORY_PAGE_LIMIT);
      if (epoch !== this.epoch) return;
      const last = page.events[page.events.length - 1];
      if (last && last.sequence !== options.highWater) {
        // A backend without reverse paging answers a forward page instead;
        // abort the lazy path and replay the whole journal.
        await this.replayForward(conversationId, workspaceId, epoch);
        return;
      }
      const first = page.events[0]?.sequence ?? 1;
      this.seed(conversationId, workspaceId, page.hasMore ? first - 1 : 0);
      this.ingest(conversationId, workspaceId, page.events, false);
      // Live events that landed while the window was fetched leave a gap
      // above the window; close it with the forward cursor.
      const state = this.states.get(conversationId);
      if (state && state.appliedSequence < state.highWaterSequence) {
        await this.replayForward(conversationId, workspaceId, epoch);
      }
      this.incomplete.delete(conversationId);
    }).catch((error: unknown) => {
      if (epoch !== this.epoch) return;
      failed = true;
      // Realtime frames buffered for a window that never landed still project
      // from their own floor; replaying the whole journal to place them would
      // cost far more than the history this open was meant to skip.
      bufferedFramesSeeded = this.seedBufferedFrames(conversationId, workspaceId);
      if (!bufferedFramesSeeded) this.incomplete.add(conversationId);
      this.onError(error instanceof Error ? error.message : t('rec.recoveryFailed'));
    }).finally(() => {
      if (epoch !== this.epoch) return;
      this.recovering.delete(conversationId);
      this.setOpenStatus(conversationId, failed ? 'failed' : undefined);
      this.flushConversation(conversationId);
      const state = this.states.get(conversationId);
      if (state) this.update(state, [], this.isRecovering(conversationId), NO_LIVE);
      if (!state) return;
      if (bufferedFramesSeeded) {
        // The frames project from their own floor but may still sit above a
        // gap between them; close it forward from there.
        if (state.appliedSequence < state.highWaterSequence) void this.recover(conversationId, workspaceId);
      } else if (!failed && this.triggerPendingCatchUp(conversationId, state)) {
        // A `hasMore` subscribe ACK or higher watermark arrived while open() was in flight.
      } else if (options.turnActive) {
        // Past the projected window the running turn's start is searched for
        // without holding the conversation in recovery.
        void this.resolveTurn(conversationId);
      }
    });
    this.recovering.set(conversationId, work);
    this.setOpenStatus(conversationId, 'opening');
    const state = this.states.get(conversationId);
    if (state) this.update(state, [], true, NO_LIVE);
    return work;
  }

  /** Lazy open from the device's cached tail: the tail renders before any
   * request, then one forward page from its last event checks it against the
   * journal and catches up. A tail whose last event the journal no longer
   * holds (a truncated tail, a rewritten sequence) is dropped and the open
   * falls back to the journal tail. False when no usable tail exists. A
   * failed catch-up (offline) throws with the tail still shown. */
  private async openFromCachedTail(conversationId: string, workspaceId: string, highWater: number, epoch: number): Promise<boolean> {
    if (!this.cachedTails) return false;
    let tail: ConversationEvent[] | null;
    try {
      tail = await this.cachedTails.read(conversationId);
    } catch {
      tail = null;
    }
    const newest = tail?.[tail.length - 1];
    if (epoch !== this.epoch || !tail?.length || !newest || highWater - newest.sequence > REOPEN_GAP_EVENTS) return false;
    if ((this.states.get(conversationId)?.appliedSequence ?? 0) > 0) return false;
    this.seed(conversationId, workspaceId, tail[0].sequence <= 1 ? 0 : tail[0].sequence - 1);
    this.ingest(conversationId, workspaceId, tail, false);
    this.setOpenStatus(conversationId, undefined);
    this.flushConversation(conversationId);
    const shown = this.states.get(conversationId);
    if (shown) this.update(shown, [], true, NO_LIVE);
    const page = await this.replay(conversationId, newest.sequence - 1, 500);
    if (epoch !== this.epoch) return true;
    const check = page.events[0];
    if (check?.sequence !== newest.sequence || check.eventId !== newest.eventId) {
      this.cachedTails.discard(conversationId);
      this.states.delete(conversationId);
      this.historyFloors.delete(conversationId);
      this.turnResolved.delete(conversationId);
      this.liveSequences.delete(conversationId);
      return false;
    }
    this.ingest(conversationId, workspaceId, page.events, false);
    const state = this.states.get(conversationId);
    if (page.hasMore || (state && state.appliedSequence < state.highWaterSequence)) await this.replayForward(conversationId, workspaceId, epoch);
    this.incomplete.delete(conversationId);
    return true;
  }

  /** A lazy open that failed before seeding leaves its realtime frames
   * buffered above sequence 0. Seed the floor right below the oldest so they
   * project; the turn state stays unresolved for `resolveTurn` to retry. */
  private seedBufferedFrames(conversationId: string, workspaceId: string): boolean {
    const state = this.states.get(conversationId);
    if (!state || state.appliedSequence > 0 || this.historyFloors.has(conversationId)) return false;
    const buffered = Object.values(state.pendingEvents);
    if (!buffered.length) return false;
    const first = Math.min(...buffered.map((event) => event.sequence));
    this.states.delete(conversationId);
    this.seed(conversationId, workspaceId, first - 1);
    this.ingest(conversationId, workspaceId, buffered, false);
    return true;
  }

  /** Page back from `cursor` without projecting until the newest turn
   * lifecycle event. Returns the still-open turn's `turn.started`, `null`
   * when no turn is running (or the backend cannot page backwards), and
   * `undefined` when a backend switch made the answer stale. Unbounded on
   * purpose: it only reads, and stops at the current turn's boundary. */
  private async findTurnBoundary(conversationId: string, cursor: number, epoch: number): Promise<ConversationEvent | null | undefined> {
    const replayBefore = this.replayBefore;
    if (!replayBefore) return null;
    for (let next = cursor; next > 0;) {
      const page = await replayBefore(conversationId, next, TURN_BOUNDARY_PAGE_LIMIT);
      if (epoch !== this.epoch) return undefined;
      const oldest = page.events[0]?.sequence ?? 0;
      const newest = page.events[page.events.length - 1]?.sequence ?? 0;
      if (newest > next) return null;
      const boundary = newestTurnBoundary(page.events);
      if (boundary !== undefined) return boundary;
      if (!page.hasMore || oldest <= 1) return null;
      next = oldest - 1;
    }
    return null;
  }

  /** Adopt the running turn of a lazy window that never projected a lifecycle
   * event, searching below its floor. */
  private async resolveTurnBoundary(conversationId: string, epoch: number): Promise<void> {
    const floor = this.historyFloors.get(conversationId) ?? 0;
    const state = this.states.get(conversationId);
    if (!state || floor <= 0 || state.activeTurnId || this.turnResolved.has(conversationId)) return;
    const started = await this.findTurnBoundary(conversationId, floor, epoch);
    // A lifecycle frame that projected meanwhile is newer than anything below
    // the floor and already settled the turn.
    if (started === undefined || this.turnResolved.has(conversationId)) return;
    const current = this.states.get(conversationId);
    if (!current) return;
    this.turnResolved.add(conversationId);
    if (!started) return;
    const next = adoptConversationRuntimeTurn(current, started);
    if (next === current) return;
    this.states.set(conversationId, next);
    this.deliver(conversationId, [], false);
  }

  /** The backend reports a running turn: make sure a lazily loaded projection
   * that never saw the turn start (it lies below the loaded window, or an
   * earlier search failed) adopts it. Single-flight; a no-op once the turn
   * state is known or while a replay owns the conversation. */
  resolveTurn(conversationId: string): Promise<void> {
    const existing = this.turnScans.get(conversationId);
    if (existing) return existing;
    if (this.recovering.has(conversationId) || this.turnResolved.has(conversationId)) return Promise.resolve();
    const epoch = this.epoch;
    const work: Promise<void> = this.resolveTurnBoundary(conversationId, epoch).catch((error: unknown) => {
      if (epoch === this.epoch) this.onError(error instanceof Error ? error.message : t('rec.recoveryFailed'));
    }).finally(() => {
      if (this.turnScans.get(conversationId) === work) this.turnScans.delete(conversationId);
    });
    this.turnScans.set(conversationId, work);
    return work;
  }

  /** Adopt the daemon's follow-up queue as read by `conversation.queue.list`
   * (or returned by a queue edit). A lazily loaded window may not hold the
   * latest `followups.updated`; later events still replace this snapshot.
   * No-op before the conversation's runtime exists. */
  adoptFollowUpQueue(conversationId: string, followUps: FollowUpQueueState): void {
    const current = this.states.get(conversationId);
    if (!current || current.followUps === followUps) return;
    this.states.set(conversationId, { ...current, followUps });
    this.deliver(conversationId, [], false);
  }

  /** Prepend the next older history page into the projected timeline.
   * Resolves whether even earlier events remain and whether this page
   * failed; a failure is also reported through onError. Single-flight per
   * conversation; resolves no more history until `open` seeded a floor
   * above zero. */
  loadEarlier(conversationId: string, _workspaceId: string, limit = HISTORY_PAGE_LIMIT): Promise<EarlierHistoryResult> {
    const inflight = this.historyLoading.get(conversationId);
    if (inflight) return inflight;
    const replayBefore = this.replayBefore;
    const floor = this.historyFloors.get(conversationId) ?? 0;
    const current = this.states.get(conversationId);
    if (!replayBefore || floor <= 0 || !current) {
      return Promise.resolve({ hasMore: false });
    }
    // Rows past the per-conversation cap would be dropped as soon as they
    // render, so paging stops here instead of fetching them.
    if (current.timeline.length >= MAX_CONVERSATION_TIMELINE_ITEMS) return Promise.resolve({ hasMore: true, capped: true });
    const epoch = this.epoch;
    const work = (async (): Promise<EarlierHistoryResult> => {
      const page = await replayBefore(conversationId, floor, limit);
      if (epoch !== this.epoch) return { hasMore: this.hasEarlierHistory(conversationId) };
      // Only events below the floor are history; the window above it is
      // already projected and would otherwise merge twice.
      const events = page.events.filter((event) => event.sequence <= floor);
      if (!events.length) {
        this.historyFloors.set(conversationId, 0);
        return { hasMore: false };
      }
      const state = this.states.get(conversationId);
      if (state) {
        let next = prependConversationRuntimeEvents(state, events);
        // Prepended rows never project turn state, so an unresolved window
        // takes it from the page's newest lifecycle event here; a later
        // boundary search then starts below this page.
        const boundary = this.turnResolved.has(conversationId) ? undefined : newestTurnBoundary(events);
        if (boundary !== undefined) {
          this.turnResolved.add(conversationId);
          if (boundary) next = adoptConversationRuntimeTurn(next, boundary);
        }
        if (next !== state) {
          this.states.set(conversationId, next);
          this.deliver(conversationId, [], this.isRecovering(conversationId));
        }
      }
      const first = events[0].sequence;
      this.historyFloors.set(conversationId, first - 1);
      return { hasMore: page.hasMore && first > 1 };
    })().catch((error: unknown): EarlierHistoryResult => {
      if (epoch !== this.epoch) return { hasMore: this.hasEarlierHistory(conversationId) };
      this.onError(error instanceof Error ? error.message : t('rec.loadEarlierFailed'));
      return { hasMore: this.hasEarlierHistory(conversationId), failed: true };
    }).finally(() => {
      if (epoch === this.epoch) this.historyLoading.delete(conversationId);
    });
    this.historyLoading.set(conversationId, work);
    return work;
  }

  /** Records a capped WS subscribe backfill (`hasMore: true`) for a
   * conversation that is already open or currently opening/recovering, without
   * forcing unopened background conversations to replay. */
  noteHasMore(conversationId: string, workspaceId: string, highWater = 0): void {
    const isLoaded = this.states.has(conversationId);
    const isOpeningOrRecovering = this.recovering.has(conversationId) || this.openStatuses.get(conversationId) === 'opening';
    if (!isLoaded && !isOpeningOrRecovering) return;
    const prev = this.pendingCatchUps.get(conversationId);
    const sequence = Math.max(prev?.sequence ?? 0, highWater);
    const forceOnce = (prev?.forceOnce ?? false) || sequence <= 0;
    if (this.recovering.has(conversationId)) {
      this.pendingCatchUps.set(conversationId, { workspaceId, sequence, forceOnce });
      return;
    }
    const state = this.states.get(conversationId);
    if (state && (forceOnce || state.appliedSequence < sequence)) {
      this.pendingCatchUps.delete(conversationId);
      void this.recover(conversationId, workspaceId, sequence);
    }
  }

  private triggerPendingCatchUp(conversationId: string, state: ConversationRuntime): boolean {
    const pending = this.pendingCatchUps.get(conversationId);
    if (!pending) return false;
    this.pendingCatchUps.delete(conversationId);
    if (pending.forceOnce || state.appliedSequence < pending.sequence) {
      void this.recover(conversationId, pending.workspaceId, pending.sequence);
      return true;
    }
    return false;
  }

  /** Catch a runtime up with the journal. `highWater` is the journal's
   * newest sequence when known (e.g. from the manifest). */
  recover(conversationId: string, workspaceId: string, highWater = 0): Promise<void> {
    const existing = this.recovering.get(conversationId);
    if (existing) {
      if (highWater > 0) {
        const prev = this.pendingCatchUps.get(conversationId);
        if (!prev || highWater > prev.sequence) {
          this.pendingCatchUps.set(conversationId, {
            workspaceId,
            sequence: Math.max(prev?.sequence ?? 0, highWater),
            forceOnce: prev?.forceOnce ?? false,
          });
        }
      }
      return existing;
    }
    const tail = this.releaseLaggingRuntime(conversationId, highWater);
    if (tail) return this.open(conversationId, workspaceId, { highWater: tail, turnActive: true });
    const epoch = this.epoch;
    let failed = false;
    // Defer work until the single-flight entry exists, including synchronous
    // replay mocks. This also suppresses stale approval prompts during replay.
    const work = Promise.resolve().then(() => this.replayForward(conversationId, workspaceId, epoch)).catch((error: unknown) => {
      if (epoch === this.epoch) {
        failed = true;
        this.incomplete.add(conversationId);
        this.onError(error instanceof Error ? error.message : t('rec.recoveryFailed'));
      }
    }).finally(() => {
      if (epoch !== this.epoch) return;
      this.recovering.delete(conversationId);
      if (failed) this.scheduleGapRetry(conversationId, workspaceId);
      else this.clearGapRetry(conversationId);
      this.flushConversation(conversationId);
      const state = this.states.get(conversationId);
      if (state) {
        this.update(state, [], this.isRecovering(conversationId), NO_LIVE);
        if (!failed) this.triggerPendingCatchUp(conversationId, state);
      }
    });
    this.recovering.set(conversationId, work);
    const state = this.states.get(conversationId);
    if (state) this.update(state, [], true, NO_LIVE);
    return work;
  }

  private async replayForward(conversationId: string, workspaceId: string, epoch: number): Promise<void> {
    let cursor = this.states.get(conversationId)?.appliedSequence ?? 0;
    let pages = 0;
    for (;;) {
      const page = await this.replay(conversationId, cursor, 500);
      if (epoch !== this.epoch) return;
      this.ingest(conversationId, workspaceId, page.events, false);
      const state = this.states.get(conversationId)!;
      const next = state.appliedSequence;
      const missing = next < state.highWaterSequence;
      if (!page.hasMore && !missing) {
        this.incomplete.delete(conversationId);
        return;
      }
      if (next <= cursor || ++pages >= 10_000) {
        throw new Error(t('rec.gapError'));
      }
      cursor = next;
    }
  }
}
