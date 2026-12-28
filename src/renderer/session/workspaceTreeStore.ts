import { useSyncExternalStore } from 'react';
import { normalizeBigWorkspaces, type BigWorkspace } from '@todex/protocol/workspaceTree';

const TREE_KEY = 'todex.sidebar.workspaceTree.v1';
const COLLAPSED_BIG_KEY = 'todex.sidebar.bigWorkspaceCollapsed.v1';

function createLocalStore<T>(key: string, readValue: (raw: string | null) => T, serialize: (value: T) => string) {
  let current = readValue(safeGet(key));
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      current = readValue(event.newValue);
      listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  const set = (next: T) => {
    current = next;
    try {
      window.localStorage.setItem(key, serialize(next));
    } catch {
      /* Storage may be disabled. */
    }
    listeners.forEach((listener) => listener());
  };

  const get = () => current;
  const use = () => useSyncExternalStore(subscribe, get);
  return { get, set, use };
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

const treeStore = createLocalStore<BigWorkspace[] | null>(
  TREE_KEY,
  (raw) => {
    if (!raw) return null;
    try {
      return normalizeBigWorkspaces(JSON.parse(raw));
    } catch {
      return null;
    }
  },
  (value) => JSON.stringify(value),
);

const collapsedBigStore = createLocalStore<string[]>(
  COLLAPSED_BIG_KEY,
  (raw) => {
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === 'string'))] : [];
    } catch {
      return [];
    }
  },
  (value) => JSON.stringify(value),
);

/** Persisted multi-BigWorkspace tree (per-device, shared between Sidebar and Home). */
export function useStoredBigWorkspaces(): BigWorkspace[] | null {
  return treeStore.use();
}

export function setStoredBigWorkspaces(next: BigWorkspace[]) {
  treeStore.set(next);
}

/** Collapsed top-level BigWorkspace ids (per-device). */
export function useCollapsedBigWorkspaces(): string[] {
  return collapsedBigStore.use();
}

export function toggleBigWorkspaceCollapsed(bigWorkspaceId: string) {
  const current = collapsedBigStore.get();
  collapsedBigStore.set(
    current.includes(bigWorkspaceId)
      ? current.filter((id) => id !== bigWorkspaceId)
      : [...current, bigWorkspaceId],
  );
}

export function expandBigWorkspace(bigWorkspaceId: string) {
  const current = collapsedBigStore.get();
  if (!current.includes(bigWorkspaceId)) return;
  collapsedBigStore.set(current.filter((id) => id !== bigWorkspaceId));
}
