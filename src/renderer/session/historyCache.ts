import {
  isHistoryEncryptedPayload,
  type HistoryWireEvent,
  type HistoryWrapsBatchFetcher,
  type HistoryWrapsFetcher,
} from '@todex/protocol/historyEncryption';
import type { HistoryWrappedKeyJson } from '@todex/protocol/historyCrypto';
import { platform } from '../platform';

// Desktop history cache: the newest events of recently opened conversations,
// kept on this device exactly as the backend sent them — end-to-end
// ciphertext — plus the wrapped DEKs addressed to this device. Reading it
// needs the device's history seed from the OS keychain, so it protects no
// less than the backend's own data directory. A conversation opens from it
// at once and then catches up from the journal; see docs/conversation-runtime.md.
// Platforms without `platform.historyCache` (web) keep no cache.

/** Events kept per conversation: one lazy history window. */
export const HISTORY_CACHE_TAIL_EVENTS = 300;
export const HISTORY_CACHE_MAX_CONVERSATIONS = 100;
export const HISTORY_CACHE_MAX_BYTES = 200 * 1024 * 1024;
/** A changed tail is written once it has been quiet this long. */
export const HISTORY_CACHE_FLUSH_DELAY_MS = 5_000;
/** Conversations whose capture buffer stays in memory. */
const MAX_BUFFERS = HISTORY_CACHE_MAX_CONVERSATIONS;
/** Maximum evicted dirty buffers flushing concurrently; additional evicted
 * dirty buffers wait in `evictionQueue` so none are silently dropped. */
const MAX_CONCURRENT_EVICTION_FLUSHES = 4;
/** Stop auto-rescheduling a buffer after this many consecutive write failures
 * until a new mutation arrives or an explicit `flushAll()` runs. */
const MAX_AUTO_FLUSH_RETRIES = 3;

export type StoredHistoryTail = {
  key: string;
  events: HistoryWireEvent[];
  frames: Record<string, unknown>;
  /** The conversation's turn outline as the backend sent it (every prompt
   * sequence, plus the prompt events read so far as ciphertext); stored
   * with the tail so it shares its lifetime and quota. */
  outline?: StoredTurnOutline;
};
export type StoredTurnOutline = {
  sequences: number[];
  events: HistoryWireEvent[];
  frames: Record<string, unknown>;
};
export type HistoryTailMeta = {
  key: string;
  backendId: string;
  rid: string;
  conversationId: string;
  firstSequence: number;
  lastSequence: number;
  savedAt: number;
  usedAt: number;
  bytes: number;
};
export type StoredHistoryWrap = { key: string; wrap: HistoryWrappedKeyJson };

/** Persistence behind the cache (IndexedDB on desktop, lib/historyCacheIdb.ts).
 * Every key starts with `${backendId}\0`. */
export type HistoryCacheStore = {
  getTail: (key: string) => Promise<StoredHistoryTail | undefined>;
  putTail: (tail: StoredHistoryTail, meta: HistoryTailMeta) => Promise<void>;
  putTailMeta: (meta: HistoryTailMeta) => Promise<void>;
  /** Lightweight `usedAt` touch preserving original `savedAt` and `bytes`. */
  touchTailMeta?: (key: string, usedAt: number) => Promise<void>;
  listTailMeta: () => Promise<HistoryTailMeta[]>;
  deleteTails: (keys: string[]) => Promise<void>;
  getWraps: (keys: string[]) => Promise<Record<string, HistoryWrappedKeyJson>>;
  putWraps: (entries: StoredHistoryWrap[]) => Promise<void>;
  deleteWraps: (keys: string[]) => Promise<void>;
  listWrapKeys: (backendId: string) => Promise<string[]>;
  /** Optional wrap count and logical byte estimate across all stored wraps. */
  wrapUsage?: () => Promise<{ count: number; bytes: number }>;
  deleteBackend: (backendId: string) => Promise<void>;
  clear: () => Promise<void>;
};

export type HistoryCacheUsage = {
  conversations: number;
  bytes: number;
  tailBytes: number;
  wrapBytes: number;
  wraps: number;
};

/** A cached tail ready to decrypt: ascending, contiguous sequences. */
export type CachedHistoryTail = { events: HistoryWireEvent[]; frames: Record<string, unknown> };

type Buffer = {
  backendId: string;
  conversationId: string;
  rid?: string;
  events: Map<number, HistoryWireEvent>;
  frames: Record<string, unknown>;
  outline?: OutlineBuffer;
  dirty: boolean;
  mutationVersion: number;
  flushingVersion: number;
  persistedVersion: number;
  touchedAt: number;
  savedAt?: number;
  bytes?: number;
  consecutiveFailures: number;
  timer: ReturnType<typeof setTimeout> | null;
  discarded?: boolean;
};

type OutlineBuffer = { sequences: number[]; events: Map<number, HistoryWireEvent>; frames: Record<string, unknown> };

type SettingsStore = { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<void> };

const tailKey = (backendId: string, rid: string, conversationId: string) => `${backendId}\u0000${rid}\u0000${conversationId}`;
const wrapKey = (backendId: string, rid: string, conversationId: string, kid: string) => `${tailKey(backendId, rid, conversationId)}\u0000${kid}`;
const bufferKey = (backendId: string, conversationId: string) => `${backendId}\u0000${conversationId}`;

const sequenceOf = (event: HistoryWireEvent) => (typeof event.sequence === 'number' && Number.isInteger(event.sequence) && event.sequence > 0 ? event.sequence : 0);

/** The cached copy of a wire event: the full-detail ciphertext is dropped
 * when a summary one exists, since cached history opens at summary detail
 * like any lazily loaded window (rows hydrate in full on expand). */
function cachedEvent(event: HistoryWireEvent): HistoryWireEvent {
  const payload = event.payload as Record<string, unknown>;
  const enc = payload.$enc as Record<string, unknown>;
  if (typeof enc.s !== 'string' || enc.f === undefined) return event;
  const { f: _full, ...summaryOnly } = enc;
  return { ...event, payload: { ...payload, $enc: summaryOnly } };
}

function frameIdsOf(event: HistoryWireEvent): string[] {
  const ref = ((event.payload as Record<string, unknown> | undefined)?.$enc as Record<string, unknown> | undefined)?.fr;
  if (!ref || typeof ref !== 'object') return [];
  return Object.values(ref as Record<string, unknown>).filter((value): value is string => typeof value === 'string');
}

const warn = (action: string, error: unknown) => console.warn(`[history-cache] ${action} failed`, error);

export class HistoryTailCache {
  private readonly buffers = new Map<string, Buffer>();
  /** Buffers evicted from the active LRU map while queued or flushing. */
  private readonly evicting = new Set<Buffer>();
  /** FIFO queue of evicted dirty buffers waiting for a flush slot. */
  private readonly evictionQueue: Buffer[] = [];
  private activeEvictionFlushes = 0;
  /** In-flight wrap fetches per backend -> conversationId -> refcount so
   * `retainConversations` can invalidate first-time wrap fetches for removed
   * conversations even before any local tail or wrap exists. */
  private readonly inflightWrapConvs = new Map<string, Map<string, number>>();
  /** In-flight cold tail/outline reads per backend -> conversationId -> refcount
   * so `retainConversations` invalidates cold reads that race with its async
   * metadata/wrap scan before they can populate an active buffer. */
  private readonly inflightReadConvs = new Map<string, Map<string, number>>();
  /** Deduplicates concurrent flushes of the same buffer instance. */
  private readonly inflightFlushes = new Map<Buffer, Promise<void>>();
  /** Serializes writes per `(backendId, conversationId)` so a re-opened buffer
   * can never be overwritten by an older evicted buffer's slow `putTail`. */
  private readonly keyFlushTail = new Map<string, Promise<void>>();
  /** Deduplicates concurrent IDB tail reads (e.g. `read()` + `readOutline()`). */
  private readonly inflightReads = new Map<string, Promise<StoredHistoryTail | undefined>>();
  /** Monotonic invalidation epochs so in-flight reads and wrap writes never
   * resurrect cleared, disabled, or forgotten data. */
  private globalEpoch = 0;
  private readonly backendEpochs = new Map<string, number>();
  private readonly convEpochs = new Map<string, number>();
  /** Cached wrap usage estimate (invalidated on any wrap write/delete). */
  private cachedWrapStats: { count: number; bytes: number } | null = null;
  /** Coalesced notification timer for background wrap writes. */
  private wrapChangedTimer: ReturnType<typeof setTimeout> | null = null;
  /** Conversations that delivered plaintext (legacy history) or are
   * private (RAM-only): never cached. */
  private readonly plaintext = new Set<string>();
  /** Outlines captured before their conversation's tail buffer exists. */
  private readonly pendingOutlines = new Map<string, OutlineBuffer>();
  private enabled = true;
  private loading: Promise<void> | null = null;
  private recipientFor: (backendId: string) => Promise<string | undefined> = async () => undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: HistoryCacheStore,
    private readonly settings: SettingsStore,
    private readonly settingsKey: string,
    private readonly now: () => number = Date.now,
  ) {}

  private snapshotEpoch(backendId: string, conversationId?: string) {
    return {
      global: this.globalEpoch,
      backend: this.backendEpochs.get(backendId) ?? 0,
      conv: conversationId ? (this.convEpochs.get(bufferKey(backendId, conversationId)) ?? 0) : 0,
    };
  }

  private isEpochCurrent(
    backendId: string,
    conversationId: string | undefined,
    snap: { global: number; backend: number; conv: number },
  ): boolean {
    if (this.globalEpoch !== snap.global) return false;
    if ((this.backendEpochs.get(backendId) ?? 0) !== snap.backend) return false;
    if (conversationId && (this.convEpochs.get(bufferKey(backendId, conversationId)) ?? 0) !== snap.conv) return false;
    return true;
  }

  private bumpConvEpoch(backendId: string, conversationId: string): void {
    const key = bufferKey(backendId, conversationId);
    this.convEpochs.set(key, (this.convEpochs.get(key) ?? 0) + 1);
    for (const readKey of [...this.inflightReads.keys()]) {
      if (readKey.startsWith(`${backendId}\u0000`) && readKey.endsWith(`\u0000${conversationId}`)) {
        this.inflightReads.delete(readKey);
      }
    }
  }

  private bumpBackendEpoch(backendId: string): void {
    this.backendEpochs.set(backendId, (this.backendEpochs.get(backendId) ?? 0) + 1);
    for (const readKey of [...this.inflightReads.keys()]) {
      if (readKey.startsWith(`${backendId}\u0000`)) this.inflightReads.delete(readKey);
    }
  }

  private scheduleWrapChanged(): void {
    if (this.wrapChangedTimer) return;
    this.wrapChangedTimer = setTimeout(() => {
      this.wrapChangedTimer = null;
      this.changed();
    }, 100);
  }

  /** Shared in-flight lookup so cold `read()` and `readOutline()` issue one IDB read. */
  private readTailRecord(storeKey: string): Promise<StoredHistoryTail | undefined> {
    const running = this.inflightReads.get(storeKey);
    if (running) return running;
    const promise = this.store.getTail(storeKey).finally(() => {
      if (this.inflightReads.get(storeKey) === promise) this.inflightReads.delete(storeKey);
    });
    this.inflightReads.set(storeKey, promise);
    return promise;
  }

  private snapshotOutline(outline: OutlineBuffer): StoredTurnOutline {
    const outlineEvents = [...outline.events.entries()].sort((a, b) => a[0] - b[0]).map(([, event]) => event);
    const outlineFrames: Record<string, unknown> = {};
    for (const id of new Set(outlineEvents.flatMap(frameIdsOf))) {
      if (id in outline.frames) outlineFrames[id] = outline.frames[id];
    }
    outline.frames = outlineFrames;
    return { sequences: [...outline.sequences], events: outlineEvents, frames: outlineFrames };
  }

  /** The switch loads on first use: the desktop store is not reachable yet
   * while modules load (the demo installs its bridge afterwards). */
  private get loaded(): Promise<void> {
    this.loading ??= this.settings.get(this.settingsKey).then((value) => {
      const stored = value as { enabled?: unknown } | null | undefined;
      if (stored && stored.enabled === false) this.enabled = false;
      this.changed();
    }, (error: unknown) => warn('load settings', error));
    return this.loading;
  }

  /** The device's history recipient id per backend; tails are keyed by it,
   * so a re-keyed device never reads entries it cannot decrypt. */
  setRecipientResolver(resolve: (backendId: string) => Promise<string | undefined>): void { this.recipientFor = resolve; }

  isEnabled(): boolean {
    void this.loaded;
    return this.enabled;
  }

  /** Settings UI: notified when the switch or the stored data change. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.loaded;
    this.enabled = enabled;
    await this.settings.set(this.settingsKey, { enabled });
    if (!enabled) await this.clearAll();
    this.changed();
  }

  /** Records wire events of a conversation. Without `start`, only a
   * conversation already being captured (opened, or read from the cache) is
   * extended, so a tail always begins with a full history window, unless the
   * events start the journal (a conversation created here). */
  capture(backendId: string, conversationId: string, events: readonly HistoryWireEvent[], frames: unknown, options: { start?: boolean } = {}): void {
    if (!this.enabled || !backendId || !conversationId || !events.length) return;
    const key = bufferKey(backendId, conversationId);
    if (this.plaintext.has(key)) return;
    if (events.some((event) => !isHistoryEncryptedPayload(event.payload))) {
      // Plaintext never reaches the disk.
      this.plaintext.add(key);
      this.dropBuffer(key);
      void this.forgetConversation(backendId, conversationId);
      return;
    }
    let buffer = this.buffers.get(key);
    if (!buffer) {
      if (!options.start && !events.some((event) => sequenceOf(event) === 1)) return;
      buffer = this.createBuffer(key, backendId, conversationId);
    }
    for (const event of events) {
      const sequence = sequenceOf(event);
      if (sequence) buffer.events.set(sequence, cachedEvent(event));
    }
    if (frames && typeof frames === 'object') Object.assign(buffer.frames, frames);
    this.keepContiguousTail(buffer);
    buffer.dirty = true;
    buffer.mutationVersion += 1;
    buffer.consecutiveFailures = 0;
    buffer.touchedAt = this.now();
    this.schedule(key, buffer);
  }

  /** Records a turns page (still ciphertext): its sequence list replaces
   * the stored one and its prompt events add up. It is written with the
   * conversation's tail; until a tail is captured it waits in memory. */
  captureOutline(backendId: string, conversationId: string, page: { sequences: readonly number[]; events: readonly HistoryWireEvent[]; frames?: unknown }): void {
    if (!this.enabled || !backendId || !conversationId) return;
    const key = bufferKey(backendId, conversationId);
    if (this.plaintext.has(key)) return;
    if (page.events.some((event) => !isHistoryEncryptedPayload(event.payload))) {
      this.pendingOutlines.delete(key);
      const buffer = this.buffers.get(key);
      if (buffer) delete buffer.outline;
      return;
    }
    const buffer = this.buffers.get(key);
    const outline = buffer?.outline ?? this.pendingOutlines.get(key) ?? { sequences: [], events: new Map(), frames: {} };
    outline.sequences = page.sequences.filter((sequence) => Number.isInteger(sequence) && sequence > 0);
    const listed = new Set(outline.sequences);
    for (const sequence of [...outline.events.keys()]) if (!listed.has(sequence)) outline.events.delete(sequence);
    for (const event of page.events) {
      const sequence = sequenceOf(event);
      if (listed.has(sequence)) outline.events.set(sequence, cachedEvent(event));
    }
    if (page.frames && typeof page.frames === 'object') Object.assign(outline.frames, page.frames);
    if (!buffer) {
      if (this.pendingOutlines.size >= MAX_BUFFERS) this.pendingOutlines.delete(this.pendingOutlines.keys().next().value!);
      this.pendingOutlines.set(key, outline);
      return;
    }
    buffer.outline = outline;
    buffer.dirty = true;
    buffer.mutationVersion += 1;
    buffer.consecutiveFailures = 0;
    buffer.touchedAt = this.now();
    this.schedule(key, buffer);
  }

  /** The stored turn outline of a conversation (ciphertext), or `null`. */
  async readOutline(backendId: string, conversationId: string): Promise<StoredTurnOutline | null> {
    const epoch = this.snapshotEpoch(backendId, conversationId);
    const untrack = this.trackInflightMap(this.inflightReadConvs, backendId, [conversationId]);
    try {
      await this.loaded;
      const rid = await this.recipientFor(backendId).catch(() => undefined);
      const bKey = bufferKey(backendId, conversationId);
      if (!this.enabled || !rid || this.plaintext.has(bKey) || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      const active = this.buffers.get(bKey);
      if (active?.outline?.sequences.length && (!active.rid || active.rid === rid)) {
        return this.snapshotOutline(active.outline);
      }
      const outline = (await this.readTailRecord(tailKey(backendId, rid, conversationId)))?.outline;
      if (!this.enabled || this.plaintext.has(bKey) || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      const currentRid = await this.recipientFor(backendId).catch(() => undefined);
      if (currentRid !== rid || !this.enabled || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      return outline?.sequences.length ? outline : null;
    } catch (error) {
      warn('read outline', error);
      return null;
    } finally {
      untrack();
    }
  }

  private discardEvictedBuffer(buffer: Buffer): void {
    buffer.discarded = true;
    if (buffer.timer) {
      clearTimeout(buffer.timer);
      buffer.timer = null;
    }
    this.evicting.delete(buffer);
    const queueIndex = this.evictionQueue.indexOf(buffer);
    if (queueIndex !== -1) this.evictionQueue.splice(queueIndex, 1);
  }

  private pumpEvictionQueue(): void {
    while (this.activeEvictionFlushes < MAX_CONCURRENT_EVICTION_FLUSHES && this.evictionQueue.length > 0) {
      const next = this.evictionQueue.shift()!;
      if (next.discarded || next.mutationVersion <= next.persistedVersion) {
        this.evicting.delete(next);
        continue;
      }
      this.activeEvictionFlushes += 1;
      void this.flushBuffer(next).finally(() => {
        this.activeEvictionFlushes = Math.max(0, this.activeEvictionFlushes - 1);
        const needsRetry = !next.discarded
          && next.dirty
          && next.mutationVersion > next.persistedVersion
          && next.consecutiveFailures > 0
          && next.consecutiveFailures <= MAX_AUTO_FLUSH_RETRIES;
        if (needsRetry) {
          // Keep the failed evicted buffer tracked for fast reopen / flushAll
          // and schedule a bounded exponential-backoff retry.
          if (next.timer) clearTimeout(next.timer);
          next.timer = setTimeout(() => {
            next.timer = null;
            if (next.discarded || !this.evicting.has(next)) return;
            if (!this.evictionQueue.includes(next)) this.evictionQueue.push(next);
            this.pumpEvictionQueue();
          }, HISTORY_CACHE_FLUSH_DELAY_MS * (2 ** (next.consecutiveFailures - 1)));
        } else {
          if (next.timer) {
            clearTimeout(next.timer);
            next.timer = null;
          }
          this.evicting.delete(next);
        }
        this.pumpEvictionQueue();
      });
    }
  }

  private createBuffer(key: string, backendId: string, conversationId: string): Buffer {
    while (this.buffers.size >= MAX_BUFFERS) {
      const oldest = [...this.buffers.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt)[0];
      if (!oldest) break;
      const [oldestKey, oldestBuffer] = oldest;
      // Immediately detach from the active map so concurrent opens evict the
      // next-oldest entry rather than repeatedly picking the same key, and
      // enqueue dirty evicted buffers without silently dropping past the concurrency cap.
      if (oldestBuffer.timer) {
        clearTimeout(oldestBuffer.timer);
        oldestBuffer.timer = null;
      }
      this.buffers.delete(oldestKey);
      if ((oldestBuffer.dirty || oldestBuffer.mutationVersion > oldestBuffer.persistedVersion) && !oldestBuffer.discarded) {
        this.evicting.add(oldestBuffer);
        this.evictionQueue.push(oldestBuffer);
        this.pumpEvictionQueue();
      }
    }
    const buffer: Buffer = {
      backendId,
      conversationId,
      events: new Map(),
      frames: {},
      dirty: false,
      mutationVersion: 0,
      flushingVersion: 0,
      persistedVersion: 0,
      consecutiveFailures: 0,
      touchedAt: this.now(),
      timer: null,
    };
    for (const evicted of [...this.evicting]) {
      if (bufferKey(evicted.backendId, evicted.conversationId) === key) {
        // Adopt unsaved mutations from a recently evicted buffer of the same
        // conversation before marking the evicted copy discarded. Check
        // `mutationVersion > persistedVersion` rather than `evicted.dirty`
        // because `flushBuffer` clears `dirty` before `putTail()` finishes.
        if (!evicted.discarded && evicted.mutationVersion > evicted.persistedVersion && evicted.events.size > 0) {
          for (const [seq, ev] of evicted.events) {
            if (!buffer.events.has(seq)) buffer.events.set(seq, ev);
          }
          buffer.frames = { ...evicted.frames, ...buffer.frames };
          if (evicted.outline && !buffer.outline) buffer.outline = evicted.outline;
          if (evicted.rid && !buffer.rid) buffer.rid = evicted.rid;
          buffer.dirty = true;
          buffer.mutationVersion += 1;
        }
        this.discardEvictedBuffer(evicted);
      }
    }
    const outline = this.pendingOutlines.get(key);
    if (outline) {
      buffer.outline = outline;
      this.pendingOutlines.delete(key);
    }
    this.buffers.set(key, buffer);
    if (buffer.dirty) this.schedule(key, buffer);
    return buffer;
  }

  /** Keeps the newest run of consecutive sequences, at most one window. */
  private keepContiguousTail(buffer: Buffer): void {
    const newest = Math.max(...buffer.events.keys());
    let oldest = newest;
    while (newest - oldest + 1 < HISTORY_CACHE_TAIL_EVENTS && buffer.events.has(oldest - 1)) oldest -= 1;
    for (const sequence of buffer.events.keys()) if (sequence < oldest) buffer.events.delete(sequence);
  }

  private schedule(key: string, buffer: Buffer, delayMs = HISTORY_CACHE_FLUSH_DELAY_MS): void {
    if (buffer.timer) clearTimeout(buffer.timer);
    buffer.timer = setTimeout(() => {
      buffer.timer = null;
      if (this.buffers.get(key) === buffer) void this.flushBuffer(buffer);
    }, delayMs);
  }

  private dropBuffer(key: string): void {
    const buffer = this.buffers.get(key);
    if (buffer) {
      buffer.discarded = true;
      if (buffer.timer) clearTimeout(buffer.timer);
      buffer.timer = null;
      this.buffers.delete(key);
    }
    for (const evicted of [...this.evicting]) {
      if (bufferKey(evicted.backendId, evicted.conversationId) === key) this.discardEvictedBuffer(evicted);
    }
    this.pendingOutlines.delete(key);
  }

  /** Writes every changed tail now (conversation switch, window hidden),
   * guaranteeing all mutations present at call time — including queued or
   * retrying evicted dirty buffers — are flushed once. */
  async flushAll(): Promise<void> {
    const active = [...this.buffers.values()].map((buffer) => this.flushBuffer(buffer, buffer.mutationVersion, { resetBackoff: true }));
    await Promise.all(active);
    const attemptedEvictions = new Set<Buffer>();
    while (this.evictionQueue.length > 0 || this.evicting.size > 0) {
      // Promote any evicted buffer currently waiting on a backoff timer.
      for (const evicted of this.evicting) {
        if (attemptedEvictions.has(evicted) || evicted.discarded) continue;
        if (evicted.timer) {
          clearTimeout(evicted.timer);
          evicted.timer = null;
          evicted.consecutiveFailures = 0;
          if (!this.evictionQueue.includes(evicted)) this.evictionQueue.push(evicted);
        }
      }
      this.pumpEvictionQueue();
      const running: Promise<void>[] = [];
      for (const buffer of this.evicting) {
        const inflight = this.inflightFlushes.get(buffer);
        if (inflight) {
          attemptedEvictions.add(buffer);
          running.push(inflight);
        }
      }
      if (running.length) {
        await Promise.all(running);
        continue;
      }
      const queued = this.evictionQueue
        .splice(0, MAX_CONCURRENT_EVICTION_FLUSHES)
        .filter((buffer) => !attemptedEvictions.has(buffer) && !buffer.discarded);
      if (!queued.length) break;
      for (const buffer of queued) attemptedEvictions.add(buffer);
      await Promise.all(queued.map((buffer) => this.flushBuffer(buffer, buffer.mutationVersion, { resetBackoff: true }).finally(() => {
        if (buffer.discarded || buffer.persistedVersion >= buffer.mutationVersion) {
          this.evicting.delete(buffer);
        }
      })));
    }
  }

  private flushBuffer(
    buffer: Buffer,
    requiredVersion = buffer.mutationVersion,
    options?: { resetBackoff?: boolean },
  ): Promise<void> {
    if (options?.resetBackoff) buffer.consecutiveFailures = 0;
    const existing = this.inflightFlushes.get(buffer);
    if (existing) {
      if (requiredVersion <= buffer.flushingVersion || buffer.discarded) return existing;
      // A newer mutation arrived while an earlier flush was in flight: wait
      // for the active flush, then persist the newer version once (without
      // spinning on persistent disk errors).
      return existing.then(() => {
        if (buffer.discarded || buffer.persistedVersion >= requiredVersion || !buffer.dirty) return;
        if (!options?.resetBackoff && buffer.consecutiveFailures > MAX_AUTO_FLUSH_RETRIES) return;
        return this.flushBuffer(buffer, Math.max(requiredVersion, buffer.mutationVersion), options);
      });
    }
    if ((!buffer.dirty && buffer.persistedVersion >= requiredVersion) || buffer.discarded) return Promise.resolve();
    if (buffer.timer) {
      clearTimeout(buffer.timer);
      buffer.timer = null;
    }
    const bKey = bufferKey(buffer.backendId, buffer.conversationId);
    const epoch = this.snapshotEpoch(buffer.backendId, buffer.conversationId);
    const targetVersion = buffer.mutationVersion;
    buffer.flushingVersion = targetVersion;
    const prior = this.keyFlushTail.get(bKey) ?? Promise.resolve();
    const run = prior.catch(() => undefined).then(async () => {
      await this.loaded;
      if (!this.enabled || !buffer.events.size || buffer.discarded || !this.isEpochCurrent(buffer.backendId, buffer.conversationId, epoch)) return;
      const rid = await this.recipientFor(buffer.backendId).catch(() => undefined);
      if (!this.enabled || !buffer.events.size || buffer.discarded || !this.isEpochCurrent(buffer.backendId, buffer.conversationId, epoch)) return;
      if (!rid) {
        // Recipient id is not available yet: apply the same bounded backoff
        // instead of spinning every 5s indefinitely.
        buffer.consecutiveFailures += 1;
        return;
      }
      // Refuse to write if this buffer was already bound to a different recipient id,
      // and stop auto-retrying this stale recipient buffer.
      if (buffer.rid && buffer.rid !== rid) {
        buffer.dirty = false;
        return;
      }
      const writeVersion = buffer.mutationVersion;
      buffer.flushingVersion = writeVersion;
      buffer.dirty = false;
      buffer.rid = rid;
      const events = [...buffer.events.entries()].sort((a, b) => a[0] - b[0]).map(([, event]) => event);
      const referenced = new Set(events.flatMap(frameIdsOf));
      const frames: Record<string, unknown> = {};
      for (const id of referenced) if (id in buffer.frames) frames[id] = buffer.frames[id];
      buffer.frames = frames;
      const storeKey = tailKey(buffer.backendId, rid, buffer.conversationId);
      const tail: StoredHistoryTail = { key: storeKey, events, frames };
      if (buffer.outline?.sequences.length) {
        tail.outline = this.snapshotOutline(buffer.outline);
      }
      const at = this.now();
      const bytes = JSON.stringify(tail).length;
      buffer.savedAt = at;
      buffer.bytes = bytes;
      const meta: HistoryTailMeta = {
        key: storeKey, backendId: buffer.backendId, rid, conversationId: buffer.conversationId,
        firstSequence: sequenceOf(events[0]), lastSequence: sequenceOf(events[events.length - 1]),
        savedAt: at, usedAt: buffer.touchedAt, bytes,
      };
      try {
        if (buffer.discarded || !this.isEpochCurrent(buffer.backendId, buffer.conversationId, epoch)) return;
        await this.store.putTail(tail, meta);
        buffer.consecutiveFailures = 0;
        buffer.persistedVersion = Math.max(buffer.persistedVersion, writeVersion);
        if (buffer.mutationVersion > writeVersion) buffer.dirty = true;
        await this.enforceQuota();
        this.changed();
      } catch (error) {
        buffer.consecutiveFailures += 1;
        if (!buffer.discarded) buffer.dirty = true;
        warn('write', error);
      }
    }).finally(() => {
      if (this.inflightFlushes.get(buffer) === run) this.inflightFlushes.delete(buffer);
      if (this.keyFlushTail.get(bKey) === run) this.keyFlushTail.delete(bKey);
      // Schedule follow-up flush with bounded exponential backoff on persistent failures.
      if (
        this.enabled
        && !buffer.discarded
        && buffer.dirty
        && buffer.mutationVersion > buffer.persistedVersion
        && this.buffers.get(bKey) === buffer
        && !buffer.timer
      ) {
        if (buffer.consecutiveFailures === 0) {
          this.schedule(bKey, buffer, HISTORY_CACHE_FLUSH_DELAY_MS);
        } else if (buffer.consecutiveFailures <= MAX_AUTO_FLUSH_RETRIES) {
          this.schedule(bKey, buffer, HISTORY_CACHE_FLUSH_DELAY_MS * (2 ** (buffer.consecutiveFailures - 1)));
        }
      }
    });
    this.inflightFlushes.set(buffer, run);
    this.keyFlushTail.set(bKey, run);
    return run;
  }

  /** Enforces the tail quota (`HISTORY_CACHE_MAX_CONVERSATIONS` /
   * `HISTORY_CACHE_MAX_BYTES`); wraps are pruned when conversations disappear
   * or backends/cache are cleared so offline/title decryption stays intact. */
  private async enforceQuota(): Promise<void> {
    const metas = (await this.store.listTailMeta()).sort((a, b) => b.usedAt - a.usedAt);
    const evicted: string[] = [];
    let bytes = 0;
    metas.forEach((meta, index) => {
      bytes += meta.bytes;
      if (index >= HISTORY_CACHE_MAX_CONVERSATIONS || bytes > HISTORY_CACHE_MAX_BYTES) evicted.push(meta.key);
    });
    await this.store.deleteTails(evicted);
  }

  /** The cached tail of a conversation, which also becomes its capture
   * buffer so later events extend it. `null` when nothing usable is stored
   * or the cache cannot be read. */
  async read(backendId: string, conversationId: string): Promise<CachedHistoryTail | null> {
    const epoch = this.snapshotEpoch(backendId, conversationId);
    const untrack = this.trackInflightMap(this.inflightReadConvs, backendId, [conversationId]);
    try {
      await this.loaded;
      const rid = await this.recipientFor(backendId).catch(() => undefined);
      const bKey = bufferKey(backendId, conversationId);
      if (!this.enabled || !rid || this.plaintext.has(bKey) || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      const key = tailKey(backendId, rid, conversationId);
      const tail = await this.readTailRecord(key);
      if (!tail?.events.length) return null;
      if (!this.enabled || this.plaintext.has(bKey) || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      const currentRid = await this.recipientFor(backendId).catch(() => undefined);
      if (currentRid !== rid || !this.enabled || !this.isEpochCurrent(backendId, conversationId, epoch)) return null;
      const first = sequenceOf(tail.events[0]);
      const last = sequenceOf(tail.events[tail.events.length - 1]);
      if (!first || last - first + 1 !== tail.events.length) return null;
      const buffer = this.buffers.get(bKey)
        ?? this.createBuffer(bKey, backendId, conversationId);
      buffer.rid = rid;
      buffer.touchedAt = this.now();
      for (const event of tail.events) {
        const sequence = sequenceOf(event);
        if (sequence && !buffer.events.has(sequence)) buffer.events.set(sequence, event);
      }
      buffer.frames = { ...tail.frames, ...buffer.frames };
      if (tail.outline?.sequences.length && !buffer.outline) {
        buffer.outline = {
          sequences: [...tail.outline.sequences],
          events: new Map(tail.outline.events.map((event) => [sequenceOf(event), event])),
          frames: { ...tail.outline.frames },
        };
      }
      this.keepContiguousTail(buffer);
      const usedAt = this.now();
      if (this.store.touchTailMeta) {
        void this.store.touchTailMeta(key, usedAt).catch((error: unknown) => warn('touch', error));
      } else {
        const bytes = buffer.bytes ?? JSON.stringify(tail).length;
        buffer.bytes = bytes;
        const savedAt = buffer.savedAt ?? usedAt;
        void this.store.putTailMeta({
          key, backendId, rid, conversationId, firstSequence: first, lastSequence: last,
          savedAt, usedAt, bytes,
        }).catch((error: unknown) => warn('touch', error));
      }
      return { events: tail.events, frames: tail.frames };
    } catch (error) {
      warn('read', error);
      return null;
    } finally {
      untrack();
    }
  }

  /** A private conversation: nothing of it is ever stored, and anything
   * captured before it was known to be private goes. */
  exclude(backendId: string, conversationId: string): void {
    if (!backendId || !conversationId) return;
    const key = bufferKey(backendId, conversationId);
    if (this.plaintext.has(key)) return;
    this.plaintext.add(key);
    this.dropBuffer(key);
    void this.forgetConversation(backendId, conversationId);
  }

  /** Drops a conversation's tail after it disagreed with the journal. */
  async discard(backendId: string, conversationId: string): Promise<void> {
    this.dropBuffer(bufferKey(backendId, conversationId));
    await this.forgetConversation(backendId, conversationId);
  }

  /** A deleted conversation: its tail and wraps go. */
  async forgetConversation(backendId: string, conversationId: string): Promise<void> {
    this.bumpConvEpoch(backendId, conversationId);
    this.dropBuffer(bufferKey(backendId, conversationId));
    try {
      const metas = await this.store.listTailMeta();
      await this.store.deleteTails(metas.filter((meta) => meta.backendId === backendId && meta.conversationId === conversationId).map((meta) => meta.key));
      const wraps = await this.store.listWrapKeys(backendId);
      const goneWraps = wraps.filter((key) => key.split('\u0000')[2] === conversationId);
      if (goneWraps.length) {
        await this.store.deleteWraps(goneWraps);
        this.cachedWrapStats = null;
      }
      this.changed();
    } catch (error) {
      warn('forget conversation', error);
    }
  }

  private pruneInMemoryForRetention(backendId: string, conversationIds: ReadonlySet<string>): void {
    for (const [key, buffer] of [...this.buffers]) {
      if (buffer.backendId === backendId && !conversationIds.has(buffer.conversationId)) {
        this.bumpConvEpoch(backendId, buffer.conversationId);
        this.dropBuffer(key);
      }
    }
    for (const evicted of [...this.evicting]) {
      if (evicted.backendId === backendId && !conversationIds.has(evicted.conversationId)) {
        this.bumpConvEpoch(backendId, evicted.conversationId);
        this.discardEvictedBuffer(evicted);
      }
    }
    for (const key of [...this.pendingOutlines.keys()]) {
      if (key.startsWith(`${backendId}\u0000`)) {
        const conversationId = key.slice(backendId.length + 1);
        if (!conversationIds.has(conversationId)) {
          this.bumpConvEpoch(backendId, conversationId);
          this.pendingOutlines.delete(key);
        }
      }
    }
    for (const tracked of [this.inflightWrapConvs, this.inflightReadConvs]) {
      const inflight = tracked.get(backendId);
      if (!inflight) continue;
      for (const conversationId of inflight.keys()) {
        if (!conversationIds.has(conversationId)) {
          this.bumpConvEpoch(backendId, conversationId);
        }
      }
    }
  }

  /** Keeps only conversations the backend still lists (batched: one metadata
   * scan and one wrap-key scan per backend, also pruning orphaned wraps whose
   * tails were evicted earlier). Caller MUST pass the complete conversation
   * set including child conversations. */
  async retainConversations(backendId: string, conversationIds: ReadonlySet<string>): Promise<void> {
    this.pruneInMemoryForRetention(backendId, conversationIds);
    try {
      const [metas, wrapKeys] = await Promise.all([
        this.store.listTailMeta(),
        this.store.listWrapKeys(backendId),
      ]);
      // Re-prune in-memory buffers/outlines/reads that may have materialized
      // while the async metadata/wrap scan was in flight.
      this.pruneInMemoryForRetention(backendId, conversationIds);
      const staleTailKeys: string[] = [];
      for (let i = 0; i < metas.length; i++) {
        const meta = metas[i];
        if (meta.backendId === backendId && !conversationIds.has(meta.conversationId)) {
          this.bumpConvEpoch(backendId, meta.conversationId);
          staleTailKeys.push(meta.key);
        }
      }
      const staleWrapKeys: string[] = [];
      for (let i = 0; i < wrapKeys.length; i++) {
        const key = wrapKeys[i];
        const conversationId = key.split('\u0000')[2];
        if (conversationId && !conversationIds.has(conversationId)) {
          this.bumpConvEpoch(backendId, conversationId);
          staleWrapKeys.push(key);
        }
      }
      if (!staleTailKeys.length && !staleWrapKeys.length) return;
      await Promise.all([
        staleTailKeys.length ? this.store.deleteTails(staleTailKeys) : Promise.resolve(),
        staleWrapKeys.length ? this.store.deleteWraps(staleWrapKeys) : Promise.resolve(),
      ]);
      this.pruneInMemoryForRetention(backendId, conversationIds);
      if (staleWrapKeys.length) this.cachedWrapStats = null;
      this.changed();
    } catch (error) {
      warn('prune', error);
    }
  }

  /** This device was revoked on the backend, re-keyed, or the backend was
   * removed: everything cached for it goes. */
  async forgetBackend(backendId: string): Promise<void> {
    this.bumpBackendEpoch(backendId);
    for (const [key, buffer] of [...this.buffers]) if (buffer.backendId === backendId) this.dropBuffer(key);
    for (const evicted of [...this.evicting]) if (evicted.backendId === backendId) this.discardEvictedBuffer(evicted);
    for (const key of [...this.pendingOutlines.keys()]) {
      if (key.startsWith(`${backendId}\u0000`)) this.pendingOutlines.delete(key);
    }
    try {
      await this.store.deleteBackend(backendId);
      this.cachedWrapStats = null;
      this.changed();
    } catch (error) {
      warn('forget backend', error);
    }
  }

  async clearAll(): Promise<void> {
    this.globalEpoch += 1;
    this.inflightReads.clear();
    for (const key of [...this.buffers.keys()]) this.dropBuffer(key);
    for (const evicted of [...this.evicting]) this.discardEvictedBuffer(evicted);
    this.pendingOutlines.clear();
    if (this.wrapChangedTimer) {
      clearTimeout(this.wrapChangedTimer);
      this.wrapChangedTimer = null;
    }
    try {
      await this.store.clear();
      this.cachedWrapStats = { count: 0, bytes: 0 };
    } finally {
      this.changed();
    }
  }

  async usage(): Promise<HistoryCacheUsage> {
    const [metas, wrapStats] = await Promise.all([
      this.store.listTailMeta(),
      this.cachedWrapStats
        ? Promise.resolve(this.cachedWrapStats)
        : (this.store.wrapUsage
            ? this.store.wrapUsage().then((stats) => {
                this.cachedWrapStats = stats;
                return stats;
              }, () => ({ count: 0, bytes: 0 }))
            : Promise.resolve({ count: 0, bytes: 0 })),
    ]);
    const tailBytes = metas.reduce((sum, meta) => sum + meta.bytes, 0);
    return {
      conversations: metas.length,
      bytes: tailBytes + wrapStats.bytes,
      tailBytes,
      wrapBytes: wrapStats.bytes,
      wraps: wrapStats.count,
    };
  }

  private trackInflightMap(
    store: Map<string, Map<string, number>>,
    backendId: string,
    conversationIds: readonly string[],
  ): () => void {
    let map = store.get(backendId);
    if (!map) {
      map = new Map();
      store.set(backendId, map);
    }
    for (const id of conversationIds) {
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return () => {
      const current = store.get(backendId);
      if (!current) return;
      for (const id of conversationIds) {
        const count = (current.get(id) ?? 0) - 1;
        if (count <= 0) current.delete(id);
        else current.set(id, count);
      }
      if (current.size === 0) store.delete(backendId);
    };
  }

  private trackInflightWraps(backendId: string, conversationIds: readonly string[]): () => void {
    return this.trackInflightMap(this.inflightWrapConvs, backendId, conversationIds);
  }

  /** Wraps the device's wrap fetcher: wraps already stored answer without a
   * round trip (and offline); fetched ones are stored for the next time. */
  wrapsFetcher(backendId: string, fetch: HistoryWrapsFetcher): HistoryWrapsFetcher {
    return async (request) => {
      if (!this.enabled) return fetch(request);
      const epoch = this.snapshotEpoch(backendId, request.conversationId);
      const untrack = this.trackInflightWraps(backendId, [request.conversationId]);
      try {
        const keyOf = (kid: string) => wrapKey(backendId, request.rid, request.conversationId, kid);
        let stored: Record<string, HistoryWrappedKeyJson> = {};
        try {
          stored = await this.store.getWraps(request.kids.map(keyOf));
        } catch (error) {
          warn('read wraps', error);
        }
        const result: Record<string, HistoryWrappedKeyJson> = {};
        const missing: string[] = [];
        for (const kid of request.kids) {
          const wrap = stored[keyOf(kid)];
          if (wrap) result[kid] = wrap;
          else missing.push(kid);
        }
        if (!missing.length) return result;
        const fetched = await fetch({ ...request, kids: missing });
        Object.assign(result, fetched);
        const entries = Object.entries(fetched).map(([kid, wrap]) => ({ key: keyOf(kid), wrap }));
        if (this.enabled && entries.length && this.isEpochCurrent(backendId, request.conversationId, epoch)) {
          void this.store.putWraps(entries).then(() => {
            this.cachedWrapStats = null;
            this.scheduleWrapChanged();
          }, (error: unknown) => warn('write wraps', error));
        }
        return result;
      } finally {
        untrack();
      }
    };
  }

  /** Wraps the device's batch wrap fetcher (`history.keys.wrapsBatch`):
   * cached wraps answer locally, only missing conversations/kids hit the
   * backend, and newly fetched wraps are persisted for later opens. */
  wrapsBatchFetcher(backendId: string, fetch: HistoryWrapsBatchFetcher): HistoryWrapsBatchFetcher {
    return async (request) => {
      if (!this.enabled) return fetch(request);
      const baseEpoch = this.snapshotEpoch(backendId);
      const convEpochById = new Map<string, number>();
      const convIds: string[] = [];
      for (const item of request.items) {
        convIds.push(item.conversationId);
        convEpochById.set(item.conversationId, this.convEpochs.get(bufferKey(backendId, item.conversationId)) ?? 0);
      }
      const untrack = this.trackInflightWraps(backendId, convIds);
      try {
        const keyOf = (conversationId: string, kid: string) => wrapKey(backendId, request.rid, conversationId, kid);
        const allKeys: string[] = [];
        for (const item of request.items) {
          for (const kid of item.kids) allKeys.push(keyOf(item.conversationId, kid));
        }
        let stored: Record<string, HistoryWrappedKeyJson> = {};
        if (allKeys.length) {
          try {
            stored = await this.store.getWraps(allKeys);
          } catch (error) {
            warn('read wraps batch', error);
          }
        }
        const result: Record<string, Record<string, HistoryWrappedKeyJson>> = {};
        const missingItems: { conversationId: string; kids: string[] }[] = [];
        for (const item of request.items) {
          const found: Record<string, HistoryWrappedKeyJson> = {};
          const missingKids: string[] = [];
          for (const kid of item.kids) {
            const wrap = stored[keyOf(item.conversationId, kid)];
            if (wrap) found[kid] = wrap;
            else missingKids.push(kid);
          }
          if (Object.keys(found).length) result[item.conversationId] = found;
          if (missingKids.length) missingItems.push({ conversationId: item.conversationId, kids: missingKids });
        }
        if (!missingItems.length) return result;
        const fetched = await fetch({ items: missingItems, rid: request.rid });
        const entries: StoredHistoryWrap[] = [];
        const stillValidBase = this.enabled && this.isEpochCurrent(backendId, undefined, baseEpoch);
        for (const [conversationId, wraps] of Object.entries(fetched)) {
          const target = result[conversationId] ?? (result[conversationId] = {});
          const convValid = stillValidBase
            && (this.convEpochs.get(bufferKey(backendId, conversationId)) ?? 0) === (convEpochById.get(conversationId) ?? 0);
          for (const [kid, wrap] of Object.entries(wraps)) {
            target[kid] = wrap;
            if (convValid) entries.push({ key: keyOf(conversationId, kid), wrap });
          }
        }
        if (stillValidBase && entries.length) {
          void this.store.putWraps(entries).then(() => {
            this.cachedWrapStats = null;
            this.scheduleWrapChanged();
          }, (error: unknown) => warn('write wraps batch', error));
        }
        return result;
      } finally {
        untrack();
      }
    };
  }
}

/** The client's cache, or `null` where the platform keeps none (web). */
export const historyTailCache: HistoryTailCache | null = platform.historyCache
  ? new HistoryTailCache(platform.historyCache, platform.store, `${platform.storagePrefix}.historyCache.v1`)
  : null;
