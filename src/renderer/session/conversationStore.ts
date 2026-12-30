// The session's high-frequency state outside React: the partitioned timeline
// every conversation projects into, the conversation runtimes and the sent
// attachment receipts the timeline shows. A streamed delta writes here
// without re-rendering the app; components subscribe to the slice they
// render (`useConversationTimeline`, `useConversationRuntime`,
// `useConversationSummariesSelector`, …) and re-render only when it changes.
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { ConversationRuntime } from '@todex/protocol/conversationRuntime';
import { createStore, useStoreSelector, type Store } from './store/createStore';
import {
  createTimelineStore,
  type ConversationTimelineSummary,
  type TimelineStore,
} from './timelineStore';
import type { ComposerSelection, ConversationRecord, TimelineEntry } from './helpers';
import type { WorkspaceRecord, WorkspaceTombstone } from '@todex/protocol/todex';
import { projectSentAttachments, type SentAttachmentRecord } from './sentAttachments';

export type { ConversationTimelineSummary, TimelineStore } from './timelineStore';

export type ConversationStores = {
  /** Partitioned timeline rows per conversation (newest first) plus unscoped rows. */
  timeline: TimelineStore;
  /** Runtime per local conversation id. */
  runtime: Store<Record<string, ConversationRuntime>>;
  sentAttachments: Store<SentAttachmentRecord[]>;
  /** The conversation, workspace and deleted-workspace records: the hook
   * re-renders on every change of these, but code reads and writes them
   * synchronously here instead of through refs that mirror React state. */
  conversations: Store<ConversationRecord[]>;
  workspaces: Store<WorkspaceRecord[]>;
  workspaceTombstones: Store<WorkspaceTombstone[]>;
  /** Composer text and caret per conversation: they change on every
   * keystroke, so only the composer subscribes to them. */
  chatDrafts: Store<Record<string, string>>;
  composerSelections: Store<Record<string, ComposerSelection>>;
};

type Projection = { records: SentAttachmentRecord[]; projected: TimelineEntry };

const EMPTY_ATTACHMENTS: SentAttachmentRecord[] = [];
const EMPTY_TIMELINE: TimelineEntry[] = [];

/** One set per session hook instance. */
export function createConversationStores(): ConversationStores {
  return {
    timeline: createTimelineStore(),
    runtime: createStore<Record<string, ConversationRuntime>>({}),
    sentAttachments: createStore<SentAttachmentRecord[]>([]),
    conversations: createStore<ConversationRecord[]>([]),
    workspaces: createStore<WorkspaceRecord[]>([]),
    workspaceTombstones: createStore<WorkspaceTombstone[]>([]),
    chatDrafts: createStore<Record<string, string>>({}),
    composerSelections: createStore<Record<string, ComposerSelection>>({}),
  };
}

const projections = new WeakMap<TimelineEntry, Projection>();
const visibleCache = new WeakMap<ConversationStores, { timeline: TimelineEntry[]; records: SentAttachmentRecord[]; visible: TimelineEntry[] }>();
const attachmentsByConvCache = new WeakMap<SentAttachmentRecord[], Map<string, SentAttachmentRecord[]>>();
// Keyed by the immutable raw partition array so evicted conversations release
// their projected timelines automatically when the partition is dropped.
const convVisibleCache = new WeakMap<TimelineEntry[], { records: SentAttachmentRecord[]; visible: TimelineEntry[] }>();

function attachmentsForConversation(records: SentAttachmentRecord[], conversationId: string): SentAttachmentRecord[] {
  if (!conversationId || records.length === 0) return EMPTY_ATTACHMENTS;
  let index = attachmentsByConvCache.get(records);
  if (!index) {
    index = new Map();
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      let list = index.get(record.conversationId);
      if (!list) {
        list = [];
        index.set(record.conversationId, list);
      }
      list.push(record);
    }
    attachmentsByConvCache.set(records, index);
  }
  return index.get(conversationId) ?? EMPTY_ATTACHMENTS;
}

/** An outgoing row with the attachments sent with it; each row is projected
 * once per conversation-records version and keeps its identity otherwise. */
function projectRow(entry: TimelineEntry, records: SentAttachmentRecord[]): TimelineEntry {
  if (entry.kind !== 'outgoing' || records.length === 0) return entry;
  const hit = projections.get(entry);
  if (hit?.records === records) return hit.projected;
  const projected = projectSentAttachments([entry], records, entry.conversationId ?? '')[0];
  projections.set(entry, { records, projected });
  return projected;
}

/** Visible rows for a single conversation (attachments bound per conversation). */
export function visibleConversationTimeline(stores: ConversationStores, conversationId: string): TimelineEntry[] {
  if (!conversationId) return EMPTY_TIMELINE;
  const raw = stores.timeline.forConversation(conversationId);
  if (raw.length === 0) return EMPTY_TIMELINE;
  const convRecords = attachmentsForConversation(stores.sentAttachments.get(), conversationId);
  if (convRecords.length === 0) return raw;
  const cached = convVisibleCache.get(raw);
  if (cached && cached.records === convRecords) return cached.visible;
  const visible = raw.map((entry) => projectRow(entry, convRecords));
  convVisibleCache.set(raw, { records: convRecords, visible });
  return visible;
}

/** The full timeline as shown (attachments bound to their rows). Lazily materialized. */
export function visibleTimeline(stores: ConversationStores): TimelineEntry[] {
  const timeline = stores.timeline.get();
  const records = stores.sentAttachments.get();
  const cached = visibleCache.get(stores);
  if (cached && cached.timeline === timeline && cached.records === records) return cached.visible;
  const visible = records.length === 0
    ? timeline
    : timeline.map((entry) => projectRow(entry, attachmentsForConversation(records, entry.conversationId ?? '')));
  visibleCache.set(stores, { timeline, records, visible });
  return visible;
}

/** Same keys and, per key, equal values (identity unless `equal` is given). */
export function sameRecordValues<Value>(left: Record<string, Value>, right: Record<string, Value>, equal: (a: Value, b: Value) => boolean = Object.is): boolean {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => key in right && equal(left[key], right[key]));
}

function sameRows(left: readonly TimelineEntry[], right: readonly TimelineEntry[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function sameAttachmentList(left: readonly SentAttachmentRecord[], right: readonly SentAttachmentRecord[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Re-renders when the selected slice of the visible timeline changes; a
 * receipts change re-renders too, and the slice is then taken again. When
 * `enabled` is false, neither store is subscribed nor materialized. */
function useVisibleSource<Slice>(
  stores: ConversationStores,
  select: (visible: TimelineEntry[]) => Slice,
  isEqual?: (left: Slice, right: Slice) => boolean,
  enabled = true,
): Slice {
  const selectRef = useRef(select);
  selectRef.current = select;
  const cacheRef = useRef<{
    enabled: boolean;
    timeline: TimelineEntry[] | null;
    records: SentAttachmentRecord[] | null;
    select: ((visible: TimelineEntry[]) => Slice) | null;
    slice: Slice;
    initialized: boolean;
  }>({
    enabled: false,
    timeline: null,
    records: null,
    select: null,
    slice: undefined as unknown as Slice,
    initialized: false,
  });

  const subscribe = useCallback((listener: () => void) => {
    if (!enabled) return () => {};
    const unsubTimeline = stores.timeline.subscribe(listener);
    const unsubAttachments = stores.sentAttachments.subscribe(listener);
    return () => {
      unsubTimeline();
      unsubAttachments();
    };
  }, [enabled, stores.sentAttachments, stores.timeline]);

  const getSnapshot = useCallback(() => {
    const prev = cacheRef.current;
    const sel = selectRef.current;
    if (!enabled) {
      // Release any prior session-wide projected timeline snapshot when
      // search/global viewing transitions to disabled.
      if (prev.enabled) visibleCache.delete(stores);
      if (prev.initialized && !prev.enabled && prev.select === sel) return prev.slice;
      const next = sel(EMPTY_TIMELINE);
      const slice = prev.initialized && isEqual && isEqual(prev.slice, next) ? prev.slice : next;
      cacheRef.current = { enabled: false, timeline: null, records: null, select: sel, slice, initialized: true };
      return slice;
    }
    const visible = visibleTimeline(stores);
    const records = stores.sentAttachments.get();
    if (prev.initialized && prev.enabled && prev.timeline === visible && prev.records === records && prev.select === sel) {
      return prev.slice;
    }
    const next = sel(visible);
    const slice = prev.initialized && isEqual && isEqual(prev.slice, next) ? prev.slice : next;
    cacheRef.current = { enabled: true, timeline: visible, records, select: sel, slice, initialized: true };
    return slice;
  }, [enabled, isEqual, stores]);

  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Every visible row; re-renders on any timeline change. */
export function useVisibleTimeline(stores: ConversationStores, enabled = true): TimelineEntry[] {
  return useVisibleSource(stores, (visible) => visible, undefined, enabled);
}

/** A derived value of the visible timeline that re-renders only when
 * `isEqual` says it changed. Pass `enabled = false` to skip subscribing to
 * and materializing the full timeline when inactive (e.g. empty search). */
export function useTimelineSelector<Slice>(
  stores: ConversationStores,
  select: (visible: TimelineEntry[]) => Slice,
  isEqual: (left: Slice, right: Slice) => boolean,
  enabled = true,
): Slice {
  return useVisibleSource(stores, select, isEqual, enabled);
}

/** One conversation's rows; subscribes ONLY to that conversation's partition
 * and its own sent-attachment receipts, so other conversations' events never
 * even invoke this selector. */
export function useConversationTimeline(stores: ConversationStores, conversationId: string | undefined): TimelineEntry[] {
  // Re-render only when this conversation's attachment receipts actually change.
  useStoreSelector(
    stores.sentAttachments,
    (records) => (conversationId ? attachmentsForConversation(records, conversationId) : EMPTY_ATTACHMENTS),
    sameAttachmentList,
  );
  const cacheRef = useRef<{ conversationId: string | undefined; rows: TimelineEntry[] }>({
    conversationId,
    rows: EMPTY_TIMELINE,
  });
  const subscribe = useCallback((listener: () => void) => (
    conversationId ? stores.timeline.subscribeConversation(conversationId, listener) : () => {}
  ), [stores.timeline, conversationId]);
  const getSnapshot = useCallback(() => {
    const next = conversationId ? visibleConversationTimeline(stores, conversationId) : EMPTY_TIMELINE;
    const prev = cacheRef.current;
    if (prev.conversationId === conversationId && sameRows(prev.rows, next)) return prev.rows;
    cacheRef.current = { conversationId, rows: next };
    return next;
  }, [stores, conversationId]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Incremental summary for one conversation (O(1) read, subscribes only to that conversation). */
export function useConversationSummary(
  stores: ConversationStores,
  conversationId: string | undefined,
): ConversationTimelineSummary | undefined {
  const subscribe = useCallback((listener: () => void) => (
    conversationId ? stores.timeline.subscribeConversation(conversationId, listener) : () => {}
  ), [stores.timeline, conversationId]);
  const getSnapshot = useCallback(
    () => (conversationId ? stores.timeline.getSummary(conversationId) : undefined),
    [stores.timeline, conversationId],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Derived slice over incremental per-conversation summaries (never scans timeline rows). */
export function useConversationSummariesSelector<Slice>(
  stores: ConversationStores,
  select: (summaries: Record<string, ConversationTimelineSummary>) => Slice,
  isEqual: (left: Slice, right: Slice) => boolean = Object.is,
): Slice {
  const selectRef = useRef(select);
  selectRef.current = select;
  const cache = useRef<{ summaries: Record<string, ConversationTimelineSummary>; select: (summaries: Record<string, ConversationTimelineSummary>) => Slice; slice: Slice } | null>(null);
  const getSnapshot = useCallback(() => {
    const current = stores.timeline.getSummaries();
    const sel = selectRef.current;
    const prev = cache.current;
    if (prev && prev.summaries === current && prev.select === sel) return prev.slice;
    const next = sel(current);
    const slice = prev && isEqual(prev.slice, next) ? prev.slice : next;
    cache.current = { summaries: current, select: sel, slice };
    return slice;
  }, [stores.timeline, isEqual]);
  return useSyncExternalStore(stores.timeline.subscribeSummaries, getSnapshot);
}

/** One conversation's composer text; typing elsewhere does not re-render it. */
export function useConversationDraft(stores: ConversationStores, conversationId: string | undefined): string {
  return useStoreSelector(stores.chatDrafts, (drafts) => (conversationId ? drafts[conversationId] ?? '' : ''));
}

/** One conversation's composer caret, or undefined before the composer reported one. */
export function useComposerSelection(stores: ConversationStores, conversationId: string | undefined): ComposerSelection | undefined {
  return useStoreSelector(stores.composerSelections, (selections) => (conversationId ? selections[conversationId] : undefined));
}

export function useConversationRuntime(stores: ConversationStores, conversationId: string | undefined): ConversationRuntime | undefined {
  return useStoreSelector(stores.runtime, (runtimes) => (conversationId ? runtimes[conversationId] : undefined));
}

/** A derived value of every runtime that re-renders only when `isEqual`
 * says it changed (identity by default). */
export function useRuntimeSelector<Slice>(stores: ConversationStores, select: (runtimes: Record<string, ConversationRuntime>) => Slice, isEqual?: (left: Slice, right: Slice) => boolean): Slice {
  return useStoreSelector(stores.runtime, select, isEqual);
}
