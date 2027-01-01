import { useSyncExternalStore } from 'react';
import {
  normalizeBigWorkspaces,
  normalizeWorkspaceTreeSnapshot,
  removeWorkspaceIdsFromBigWorkspaces,
  workspaceTreeEquals,
  type BigWorkspace,
  type WorkspaceTreeSnapshot,
} from '@todex/protocol/workspaceTree';

const TREE_KEY = 'todex.sidebar.workspaceTree.v1';
const TREE_META_KEY = 'todex.sidebar.workspaceTree.meta.v1';
const COLLAPSED_BIG_KEY = 'todex.sidebar.bigWorkspaceCollapsed.v1';

type WorkspaceTreeState = {
  bigWorkspaces: BigWorkspace[] | null;
  updatedAt: number;
};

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

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Storage may be disabled. */
  }
}

function readTreeUpdatedAt(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return 0;
    const value = (parsed as Record<string, unknown>).updatedAt;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  } catch {
    return 0;
  }
}

function readTreeState(rawTree: string | null = safeGet(TREE_KEY), rawMeta: string | null = safeGet(TREE_META_KEY)): WorkspaceTreeState {
  if (!rawTree) return { bigWorkspaces: null, updatedAt: 0 };
  try {
    const bigWorkspaces = normalizeBigWorkspaces(JSON.parse(rawTree));
    if (!bigWorkspaces) return { bigWorkspaces: null, updatedAt: 0 };
    return { bigWorkspaces, updatedAt: readTreeUpdatedAt(rawMeta) };
  } catch {
    return { bigWorkspaces: null, updatedAt: 0 };
  }
}

let treeState: WorkspaceTreeState = readTreeState();
const treeListeners = new Set<() => void>();
const localTreeChangeListeners = new Set<() => void>();

function notifyTreeListeners(): void {
  treeListeners.forEach((listener) => listener());
}

function writeTreeState(next: WorkspaceTreeState, options: { notifyLocalChange: boolean }): void {
  treeState = next;
  if (next.bigWorkspaces) {
    // Keep the bare array under TREE_KEY so rolling back to an older client
    // preserves the user's BigWorkspace layout without loss.
    safeSet(TREE_KEY, JSON.stringify(next.bigWorkspaces));
    safeSet(TREE_META_KEY, JSON.stringify({ updatedAt: next.updatedAt }));
  }
  notifyTreeListeners();
  if (options.notifyLocalChange) {
    localTreeChangeListeners.forEach((listener) => listener());
  }
}

function subscribeTree(listener: () => void): () => void {
  treeListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== TREE_KEY && event.key !== TREE_META_KEY) return;
    treeState = readTreeState();
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    treeListeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function getTreeBigWorkspaces(): BigWorkspace[] | null {
  return treeState.bigWorkspaces;
}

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

/** Persisted multi-BigWorkspace tree (shared between Sidebar and Home, synced via `/v2/workspaces`). */
export function useStoredBigWorkspaces(): BigWorkspace[] | null {
  return useSyncExternalStore(subscribeTree, getTreeBigWorkspaces);
}

/** Returns the persisted tree snapshot with its sync timestamp, or null before any edit/sync. */
export function getStoredWorkspaceTree(): WorkspaceTreeSnapshot | null {
  if (!treeState.bigWorkspaces) return null;
  return { bigWorkspaces: treeState.bigWorkspaces, updatedAt: treeState.updatedAt };
}

/** Records a local user edit to the BigWorkspace tree and notifies backend sync. */
export function setStoredBigWorkspaces(next: BigWorkspace[]) {
  const normalized = normalizeBigWorkspaces(next);
  if (!normalized) return;
  const updatedAt = Math.max(Date.now(), treeState.updatedAt + 1);
  writeTreeState({ bigWorkspaces: normalized, updatedAt }, { notifyLocalChange: true });
}

/** Applies a remote tree snapshot from `/v2/workspaces` without pushing it back. */
export function applyRemoteWorkspaceTree(remote: WorkspaceTreeSnapshot): boolean {
  const normalized = normalizeWorkspaceTreeSnapshot(remote);
  if (!normalized) return false;
  const hasLocal = Boolean(treeState.bigWorkspaces);
  if (hasLocal && normalized.updatedAt < treeState.updatedAt) return false;
  if (
    hasLocal
    && normalized.updatedAt === treeState.updatedAt
    && workspaceTreeEquals(treeState.bigWorkspaces, normalized.bigWorkspaces)
  ) {
    return false;
  }
  writeTreeState(
    { bigWorkspaces: normalized.bigWorkspaces, updatedAt: normalized.updatedAt },
    { notifyLocalChange: false },
  );
  return true;
}

/** Removes explicitly deleted workspace ids from the stored tree and schedules a sync push. */
export function removeWorkspacesFromStoredTree(
  workspaceIds: Iterable<string>,
  options?: { notifyLocalChange?: boolean },
): boolean {
  if (!treeState.bigWorkspaces) return false;
  const { next, changed } = removeWorkspaceIdsFromBigWorkspaces(treeState.bigWorkspaces, workspaceIds);
  if (!changed) return false;
  const updatedAt = Math.max(Date.now(), treeState.updatedAt + 1);
  writeTreeState(
    { bigWorkspaces: next, updatedAt },
    { notifyLocalChange: options?.notifyLocalChange ?? true },
  );
  return true;
}

/** Subscribes to local BigWorkspace tree mutations (remote sync writes are excluded). */
export function subscribeWorkspaceTreeChanges(listener: () => void): () => void {
  localTreeChangeListeners.add(listener);
  return () => {
    localTreeChangeListeners.delete(listener);
  };
}

/** Test helper to reload the store from current `localStorage`. */
export function reloadWorkspaceTreeStoreForTests(): void {
  treeState = readTreeState();
  notifyTreeListeners();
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

export function setBigWorkspaceCollapsed(bigWorkspaceId: string, collapsed: boolean) {
  const current = collapsedBigStore.get();
  const has = current.includes(bigWorkspaceId);
  if (collapsed === has) return;
  collapsedBigStore.set(
    collapsed ? [...current, bigWorkspaceId] : current.filter((id) => id !== bigWorkspaceId),
  );
}

export function expandBigWorkspace(bigWorkspaceId: string) {
  setBigWorkspaceCollapsed(bigWorkspaceId, false);
}
