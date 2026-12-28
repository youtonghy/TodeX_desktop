import { useCallback, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'todex.sidebar.groupCollapsed.v1';

function readCollapsed(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))] : [];
  } catch {
    return [];
  }
}

let collapsed = readCollapsed();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    collapsed = readCollapsed();
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function writeCollapsed(next: string[]) {
  collapsed = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(collapsed)); } catch { /* Storage may be disabled. */ }
  listeners.forEach((listener) => listener());
}

export function setGroupCollapsed(groupId: string, fold: boolean) {
  const has = collapsed.includes(groupId);
  if (fold === has) return;
  writeCollapsed(fold ? [...collapsed, groupId] : collapsed.filter((id) => id !== groupId));
}

/** Folded workspace groups / folders; a per-device preference shared between Sidebar and Home. */
export function useSidebarGroupCollapse() {
  const collapsedGroups = useSyncExternalStore(subscribe, () => collapsed);
  const toggleGroupCollapsed = useCallback((groupId: string) => {
    setGroupCollapsed(groupId, !collapsed.includes(groupId));
  }, []);
  const expandGroup = useCallback((groupId: string) => {
    setGroupCollapsed(groupId, false);
  }, []);
  return { collapsedGroups, toggleGroupCollapsed, expandGroup };
}
