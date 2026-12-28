import { useSyncExternalStore } from 'react';
import { normalizeConversationTree, type ConversationTreeNode } from '@todex/protocol/conversationTree';

const TREE_KEY = 'todex.home.conversationTree.v1';
const COLLAPSED_KEY = 'todex.home.conversationFolderCollapsed.v1';

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function createLocalStore<T>(key: string, parse: (raw: string | null) => T) {
  let current = parse(safeGet(key));
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      current = parse(event.newValue);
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
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Storage may be disabled. */
    }
    listeners.forEach((listener) => listener());
  };

  const get = () => current;
  const use = () => useSyncExternalStore(subscribe, get);
  return { get, set, use };
}

const treeStore = createLocalStore<ConversationTreeNode[]>(TREE_KEY, (raw) => {
  if (!raw) return [];
  try {
    return normalizeConversationTree(JSON.parse(raw));
  } catch {
    return [];
  }
});

const collapsedStore = createLocalStore<string[]>(COLLAPSED_KEY, (raw) => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === 'string'))] : [];
  } catch {
    return [];
  }
});

export function useStoredConversationTree(): ConversationTreeNode[] {
  return treeStore.use();
}

export function setStoredConversationTree(next: ConversationTreeNode[]) {
  treeStore.set(next);
}

export function useCollapsedConversationFolders(): string[] {
  return collapsedStore.use();
}

export function toggleConversationFolderCollapsed(folderId: string) {
  const current = collapsedStore.get();
  collapsedStore.set(
    current.includes(folderId)
      ? current.filter((id) => id !== folderId)
      : [...current, folderId],
  );
}

export function expandConversationFolder(folderId: string) {
  const current = collapsedStore.get();
  if (!current.includes(folderId)) return;
  collapsedStore.set(current.filter((id) => id !== folderId));
}
