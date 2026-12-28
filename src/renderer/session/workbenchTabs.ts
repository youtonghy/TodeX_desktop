import { useSyncExternalStore } from 'react';
import type { WorkbenchItem, WorkbenchTab } from '../lib/panels';
import { platform } from '../platform';
import { SETTINGS_STORAGE_KEY } from './helpers';

const RESTORABLE_WORKBENCH_TYPES = new Set<WorkbenchTab>(['terminal', 'browser', 'files', 'git-diff', 'chat']);

export const workbenchTabsStorageKey = (scopeKey: string) => `${SETTINGS_STORAGE_KEY}.workbenchTabs.v1:${scopeKey}`;

let itemsByScope: Record<string, readonly WorkbenchItem[]> = {};
const listeners = new Set<() => void>();
const pendingHydrations = new Map<string, Promise<readonly WorkbenchItem[]>>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function emit() {
  listeners.forEach((listener) => listener());
}

function sameTabSnapshot(left: readonly WorkbenchItem[] | undefined, right: readonly WorkbenchItem[]): boolean {
  if (!left || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a.id !== b.id || a.type !== b.type || a.title !== b.title || a.ssh?.host !== b.ssh?.host) return false;
  }
  return true;
}

function parsePersistedWorkbenchItems(value: unknown): WorkbenchItem[] {
  if (!value || typeof value !== 'object') return [];
  const candidate = value as { items?: unknown };
  if (!Array.isArray(candidate.items)) return [];
  const seen = new Set<string>();
  const items: WorkbenchItem[] = [];
  for (const raw of candidate.items) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Partial<WorkbenchItem>;
    if (typeof entry.id !== 'string' || seen.has(entry.id)) continue;
    if (typeof entry.title !== 'string' || !RESTORABLE_WORKBENCH_TYPES.has(entry.type as WorkbenchTab)) continue;
    seen.add(entry.id);
    const host = entry.type === 'terminal' && typeof entry.ssh?.host === 'string' ? entry.ssh.host.trim() : '';
    items.push({
      id: entry.id,
      type: entry.type as WorkbenchTab,
      title: entry.title,
      ...(host ? { ssh: { host } } : {}),
    });
  }
  return items;
}

/** Last known Workbench tabs for `scopeKey`, or undefined before that scope
 * has loaded or mounted in this session. */
export function workbenchItemsForScope(scopeKey: string): readonly WorkbenchItem[] | undefined {
  return scopeKey ? itemsByScope[scopeKey] : undefined;
}

/** Records the live tab list a mounted WorkbenchPanel holds for `scopeKey`. */
export function setWorkbenchItemsForScope(scopeKey: string, items: readonly WorkbenchItem[]): void {
  if (!scopeKey) return;
  if (sameTabSnapshot(itemsByScope[scopeKey], items)) return;
  itemsByScope = { ...itemsByScope, [scopeKey]: [...items] };
  emit();
}

/** Loads persisted Workbench tabs for a scope whose WorkbenchPanel has not
 * mounted yet (for example, on compact layouts while the right sheet is closed). */
export function hydrateWorkbenchItemsForScope(scopeKey: string): Promise<readonly WorkbenchItem[]> {
  if (!scopeKey) return Promise.resolve([]);
  const cached = itemsByScope[scopeKey];
  if (cached !== undefined) return Promise.resolve(cached);
  const inflight = pendingHydrations.get(scopeKey);
  if (inflight) return inflight;
  const promise = platform.store.get(workbenchTabsStorageKey(scopeKey))
    .then((value) => {
      const latest = itemsByScope[scopeKey];
      if (latest !== undefined) return latest;
      const items = parsePersistedWorkbenchItems(value);
      itemsByScope = { ...itemsByScope, [scopeKey]: items };
      emit();
      return items;
    })
    .catch(() => {
      const latest = itemsByScope[scopeKey];
      if (latest !== undefined) return latest;
      itemsByScope = { ...itemsByScope, [scopeKey]: [] };
      emit();
      return [];
    })
    .finally(() => {
      pendingHydrations.delete(scopeKey);
    });
  pendingHydrations.set(scopeKey, promise);
  return promise;
}

export function useWorkbenchItemsForScope(scopeKey: string): readonly WorkbenchItem[] | undefined {
  return useSyncExternalStore(subscribe, () => workbenchItemsForScope(scopeKey));
}
