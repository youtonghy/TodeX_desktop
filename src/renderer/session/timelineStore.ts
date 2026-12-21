import {
  MAX_CONVERSATION_TIMELINE_ITEMS,
  MAX_TIMELINE_ITEMS_LIVE,
  type TimelineEntry,
} from './helpers';
import type { Store } from './store/createStore';

export type ConversationTimelineSummary = {
  latestAt: number;
  latestEntry?: TimelineEntry;
  latestIncomingAt: number;
  firstPrompt: string;
  firstPromptAt: number;
};

const EMPTY_ROWS: TimelineEntry[] = [];

export function computeConversationSummary(entries: readonly TimelineEntry[]): ConversationTimelineSummary | undefined {
  let latestAt = 0;
  let latestEntry: TimelineEntry | undefined;
  let latestIncomingAt = 0;
  let firstPrompt = '';
  let firstPromptAt = Infinity;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry?.at) continue;
    if (entry.at > latestAt) {
      latestAt = entry.at;
      latestEntry = entry;
    }
    if (entry.kind === 'incoming' && entry.at > latestIncomingAt) {
      latestIncomingAt = entry.at;
    }
    if (entry.kind === 'outgoing' && entry.at < firstPromptAt && entry.subtitle.trim()) {
      firstPrompt = entry.subtitle;
      firstPromptAt = entry.at;
    }
  }
  if (!latestEntry && latestIncomingAt === 0 && !firstPrompt) return undefined;
  return { latestAt, latestEntry, latestIncomingAt, firstPrompt, firstPromptAt };
}

function sameSummary(
  left: ConversationTimelineSummary | undefined,
  right: ConversationTimelineSummary | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.latestAt === right.latestAt
    && left.latestIncomingAt === right.latestIncomingAt
    && left.firstPrompt === right.firstPrompt
    && left.firstPromptAt === right.firstPromptAt
    && left.latestEntry === right.latestEntry;
}

export type TimelineChangeMeta = {
  /** Set when only a single conversation partition changed; undefined on bulk/unscoped changes. */
  conversationId?: string;
};

/**
 * Partitioned timeline store: each conversation owns an isolated bucket so
 * streaming updates in one conversation do not copy, filter, or re-cap rows
 * belonging to other conversations. Summary metadata (`latestEntry`,
 * `latestIncomingAt`, `firstPrompt`) is maintained incrementally per partition.
 */
export type TimelineStore = Store<TimelineEntry[]> & {
  /** Rows for a single conversation (O(1) lookup). */
  forConversation: (conversationId: string) => TimelineEntry[];
  /** Rows without a conversationId. */
  getUnscoped: () => TimelineEntry[];
  /** Incremental summary for a single conversation (O(1) lookup). */
  getSummary: (conversationId: string) => ConversationTimelineSummary | undefined;
  /** Snapshot record of all non-empty conversation summaries. */
  getSummaries: () => Record<string, ConversationTimelineSummary>;
  /** Replaces one conversation's bucket in O(N_single). */
  replaceConversation: (conversationId: string, entries: TimelineEntry[]) => void;
  /** Prepends one entry to its conversation bucket (or unscoped bucket). */
  prependEntry: (entry: TimelineEntry) => void;
  /** Removes entire conversation buckets in O(|ids|). */
  removeConversations: (ids: ReadonlySet<string>) => void;
  /** Removes entries matching `predicate` across affected buckets. */
  removeWhere: (predicate: (entry: TimelineEntry) => boolean) => void;
  /** Extracts local-only + unscoped rows for disk persistence without scanning v2 conversations. */
  getLocalPersistable: (localConversationIds: ReadonlySet<string>, limit: number) => TimelineEntry[];
  /** Subscribes to changes affecting a single conversation's bucket. */
  subscribeConversation: (conversationId: string, listener: () => void) => () => void;
  /** Subscribes to changes in the incremental summaries map. */
  subscribeSummaries: (listener: () => void) => () => void;
  /** Subscribes to any timeline change with optional single-conversation metadata. */
  subscribeWithMeta: (listener: (meta: TimelineChangeMeta) => void) => () => void;
};

export function createTimelineStore(initial: TimelineEntry[] = []): TimelineStore {
  const partitions = new Map<string, TimelineEntry[]>();
  let unscoped: TimelineEntry[] = [];
  let summaries: Record<string, ConversationTimelineSummary> = {};
  let flatCache: TimelineEntry[] | null = null;
  let version = 0;

  const globalListeners = new Set<(meta: TimelineChangeMeta) => void>();
  const summaryListeners = new Set<() => void>();
  const conversationListeners = new Map<string, Set<() => void>>();

  const notifyGlobal = (meta: TimelineChangeMeta) => {
    globalListeners.forEach((listener) => listener(meta));
  };

  const notifySummaries = () => {
    summaryListeners.forEach((listener) => listener());
  };

  const notifyConversation = (conversationId: string) => {
    conversationListeners.get(conversationId)?.forEach((listener) => listener());
  };

  const updateSummaryFor = (conversationId: string, entries: TimelineEntry[] | undefined): boolean => {
    const prev = summaries[conversationId];
    const next = entries && entries.length > 0 ? computeConversationSummary(entries) : undefined;
    if (sameSummary(prev, next)) return false;
    if (next) {
      summaries = { ...summaries, [conversationId]: next };
    } else if (conversationId in summaries) {
      const copy = { ...summaries };
      delete copy[conversationId];
      summaries = copy;
    }
    return true;
  };

  const capBucket = (entries: TimelineEntry[], limit: number): TimelineEntry[] =>
    entries.length > limit ? entries.slice(0, limit) : entries;

  const materializeAll = (): TimelineEntry[] => {
    if (flatCache !== null) return flatCache;
    if (partitions.size === 0 && unscoped.length === 0) {
      flatCache = EMPTY_ROWS;
      return flatCache;
    }
    const merged: TimelineEntry[] = [];
    for (const rows of partitions.values()) {
      for (let i = 0; i < rows.length; i++) merged.push(rows[i]);
    }
    for (let i = 0; i < unscoped.length; i++) merged.push(unscoped[i]);
    flatCache = merged;
    return flatCache;
  };

  const replaceAll = (entries: TimelineEntry[]) => {
    const prevKeys = new Set(partitions.keys());
    const nextPartitions = new Map<string, TimelineEntry[]>();
    const nextUnscoped: TimelineEntry[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const cid = entry.conversationId || '';
      if (!cid) {
        if (nextUnscoped.length < MAX_TIMELINE_ITEMS_LIVE) nextUnscoped.push(entry);
      } else {
        let bucket = nextPartitions.get(cid);
        if (!bucket) {
          bucket = [];
          nextPartitions.set(cid, bucket);
        }
        if (bucket.length < MAX_CONVERSATION_TIMELINE_ITEMS) bucket.push(entry);
      }
    }

    const changedConvs = new Set<string>();
    for (const cid of prevKeys) {
      if (!nextPartitions.has(cid)) changedConvs.add(cid);
    }
    for (const [cid, nextRows] of nextPartitions) {
      const prevRows = partitions.get(cid);
      if (!prevRows || prevRows.length !== nextRows.length || !prevRows.every((row, index) => row === nextRows[index])) {
        changedConvs.add(cid);
      }
    }
    const unscopedChanged = unscoped.length !== nextUnscoped.length
      || !unscoped.every((row, index) => row === nextUnscoped[index]);

    if (changedConvs.size === 0 && !unscopedChanged) return;

    partitions.clear();
    for (const [cid, rows] of nextPartitions) partitions.set(cid, rows);
    unscoped = nextUnscoped;
    flatCache = null;
    version += 1;

    let summariesChanged = false;
    for (const cid of changedConvs) {
      if (updateSummaryFor(cid, partitions.get(cid))) summariesChanged = true;
    }

    for (const cid of changedConvs) notifyConversation(cid);
    if (summariesChanged) notifySummaries();
    notifyGlobal({});
  };

  if (initial.length > 0) {
    replaceAll(initial);
  }

  const replaceConversation = (conversationId: string, entries: TimelineEntry[]) => {
    const capped = capBucket(entries, MAX_CONVERSATION_TIMELINE_ITEMS);
    const prev = partitions.get(conversationId);
    if (capped.length === 0) {
      if (!prev) return;
      partitions.delete(conversationId);
    } else {
      if (prev && prev.length === capped.length && prev.every((row, index) => row === capped[index])) return;
      partitions.set(conversationId, capped);
    }
    flatCache = null;
    version += 1;
    const summaryChanged = updateSummaryFor(conversationId, partitions.get(conversationId));
    notifyConversation(conversationId);
    if (summaryChanged) notifySummaries();
    notifyGlobal({ conversationId });
  };

  const prependEntry = (entry: TimelineEntry) => {
    const cid = entry.conversationId || '';
    if (!cid) {
      unscoped = capBucket([entry, ...unscoped], MAX_TIMELINE_ITEMS_LIVE);
      flatCache = null;
      version += 1;
      notifyGlobal({});
      return;
    }
    const prev = partitions.get(cid) ?? EMPTY_ROWS;
    const next = capBucket([entry, ...prev], MAX_CONVERSATION_TIMELINE_ITEMS);
    partitions.set(cid, next);
    flatCache = null;
    version += 1;
    const summaryChanged = updateSummaryFor(cid, next);
    notifyConversation(cid);
    if (summaryChanged) notifySummaries();
    notifyGlobal({ conversationId: cid });
  };

  const removeConversations = (ids: ReadonlySet<string>) => {
    if (ids.size === 0) return;
    const removed: string[] = [];
    for (const id of ids) {
      if (partitions.delete(id)) removed.push(id);
    }
    if (removed.length === 0) return;
    flatCache = null;
    version += 1;
    let summaryChanged = false;
    for (const id of removed) {
      if (updateSummaryFor(id, undefined)) summaryChanged = true;
    }
    for (const id of removed) notifyConversation(id);
    if (summaryChanged) notifySummaries();
    notifyGlobal(removed.length === 1 ? { conversationId: removed[0] } : {});
  };

  const removeWhere = (predicate: (entry: TimelineEntry) => boolean) => {
    const changedConvs: string[] = [];
    for (const [cid, rows] of partitions) {
      if (!rows.some(predicate)) continue;
      const kept = rows.filter((entry) => !predicate(entry));
      if (kept.length === 0) partitions.delete(cid);
      else partitions.set(cid, kept);
      changedConvs.push(cid);
    }
    let unscopedChanged = false;
    if (unscoped.some(predicate)) {
      unscoped = unscoped.filter((entry) => !predicate(entry));
      unscopedChanged = true;
    }
    if (changedConvs.length === 0 && !unscopedChanged) return;
    flatCache = null;
    version += 1;
    let summaryChanged = false;
    for (const cid of changedConvs) {
      if (updateSummaryFor(cid, partitions.get(cid))) summaryChanged = true;
    }
    for (const cid of changedConvs) notifyConversation(cid);
    if (summaryChanged) notifySummaries();
    notifyGlobal({});
  };

  const getLocalPersistable = (localConversationIds: ReadonlySet<string>, limit: number): TimelineEntry[] => {
    const collected: TimelineEntry[] = [];
    for (const cid of localConversationIds) {
      const rows = partitions.get(cid);
      if (!rows) continue;
      for (let i = 0; i < rows.length && collected.length < limit; i++) {
        collected.push(rows[i]);
      }
      if (collected.length >= limit) break;
    }
    for (let i = 0; i < unscoped.length && collected.length < limit; i++) {
      collected.push(unscoped[i]);
    }
    return collected;
  };

  return {
    get: materializeAll,
    set: (next) => {
      const current = materializeAll();
      const resolved = typeof next === 'function' ? next(current) : next;
      if (Object.is(resolved, current)) return;
      replaceAll(resolved);
    },
    subscribe: (listener) => {
      const wrapped = () => listener();
      globalListeners.add(wrapped);
      return () => { globalListeners.delete(wrapped); };
    },
    subscribeWithMeta: (listener) => {
      globalListeners.add(listener);
      return () => { globalListeners.delete(listener); };
    },
    forConversation: (conversationId) => (conversationId ? (partitions.get(conversationId) ?? EMPTY_ROWS) : EMPTY_ROWS),
    getUnscoped: () => unscoped,
    getSummary: (conversationId) => (conversationId ? summaries[conversationId] : undefined),
    getSummaries: () => summaries,
    replaceConversation,
    prependEntry,
    removeConversations,
    removeWhere,
    getLocalPersistable,
    subscribeConversation: (conversationId, listener) => {
      let set = conversationListeners.get(conversationId);
      if (!set) {
        set = new Set();
        conversationListeners.set(conversationId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set?.size === 0) conversationListeners.delete(conversationId);
      };
    },
    subscribeSummaries: (listener) => {
      summaryListeners.add(listener);
      return () => { summaryListeners.delete(listener); };
    },
    get _version() { return version; },
  } as TimelineStore;
}
