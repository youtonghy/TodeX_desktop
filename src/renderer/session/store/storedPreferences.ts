import { useSyncExternalStore } from 'react';

export type StoredPreferencesConfig<T extends Record<string, unknown>> = {
  storageKey: string;
  defaults: T;
  parse: (record: Record<string, unknown>, defaults: T) => T;
};

export type StoredPreferences<T extends Record<string, unknown>> = {
  get: () => T;
  set: (patch: Partial<T>) => void;
  use: () => T;
};

/**
 * Per-device preferences backed by `localStorage` with a single module
 * snapshot and cross-tab `storage` synchronization.
 */
export function createStoredPreferences<T extends Record<string, unknown>>(
  config: StoredPreferencesConfig<T>,
): StoredPreferences<T> {
  const { storageKey, defaults, parse } = config;

  const read = (): T => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || '{}');
      const record = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
      return parse(record, defaults);
    } catch {
      return defaults;
    }
  };

  let snapshot = read();
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      snapshot = read();
      listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  const get = (): T => snapshot;

  const set = (patch: Partial<T>): void => {
    snapshot = { ...snapshot, ...patch };
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshot));
    } catch {
      /* Storage may be disabled. */
    }
    snapshot = read();
    listeners.forEach((listener) => listener());
  };

  const use = (): T => useSyncExternalStore(subscribe, get);

  return { get, set, use };
}
