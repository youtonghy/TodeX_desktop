import { useSyncExternalStore } from 'react';
import { loadJson, saveJson } from '../lib/storage';
import { platform } from '../platform';

/**
 * The first-run tour's state. Whether it has been seen is kept per device in
 * the app store (it survives a restart, never syncs to a backend); whether it
 * is running, or asked for from Settings, lives only in memory.
 */

export const TOUR_STORAGE_KEY = `${platform.storagePrefix}.tour.v1`;

export type TourRecord = {
  /** When the tour was finished or skipped (or found unneeded). */
  completedAt?: number;
  /** Show it on the next launch even to a returning user (the demo's `?tour=1`). */
  pending?: boolean;
};

export type TourState = {
  /** The stored record has been read. */
  loaded: boolean;
  record: TourRecord;
  running: boolean;
  /** Asked for from Settings; starts once the home page is clear. */
  requested: boolean;
  /** Bumped on every start so the tour opens at its first step. */
  runId: number;
};

let state: TourState = { loaded: false, record: {}, running: false, requested: false, runId: 0 };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<TourState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function load() {
  loading ??= loadJson<TourRecord | null>(TOUR_STORAGE_KEY, null).then((saved) => {
    const record = saved && typeof saved === 'object' ? saved : {};
    update({
      loaded: true,
      record: {
        completedAt: typeof record.completedAt === 'number' ? record.completedAt : undefined,
        pending: record.pending === true || undefined,
      },
    });
  });
  return loading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void load();
  return () => { listeners.delete(listener); };
}

function persist(record: TourRecord) {
  update({ record });
  saveJson(TOUR_STORAGE_KEY, record).catch((error: unknown) => {
    // Unsaved, the tour just shows again on the next launch.
    console.warn('could not save that the tour was seen', error);
  });
}

export function useTour(): TourState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Opens the tour at its first step. */
export function startTour() {
  update({ running: true, requested: false, runId: state.runId + 1 });
}

/** Asks for the tour from elsewhere (Settings); the host starts it when it can. */
export function requestTour() {
  if (!state.running) update({ requested: true });
}

/** Closes the tour, finished or skipped, and remembers it was seen. */
export function finishTour() {
  update({ running: false, requested: false });
  persist({ completedAt: Date.now() });
}

/** Remembers the tour as seen without showing it (a returning user). */
export function markTourSeen() {
  if (state.record.completedAt !== undefined) return;
  persist({ completedAt: Date.now() });
}
