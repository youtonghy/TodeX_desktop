import { useSyncExternalStore } from 'react';
import { platform } from '../platform';
import { SETTINGS_STORAGE_KEY } from './helpers';

/** Where the workbench keeps its tabs: `vertical` is a strip down its side,
 * `horizontal` a bar across its top. */
export type WorkbenchTabAxis = 'vertical' | 'horizontal';

const STORAGE_KEY = `${SETTINGS_STORAGE_KEY}.workbenchTabAxis.v1`;

// One shared snapshot, so a change in Settings reaches an open workbench.
let current: WorkbenchTabAxis = 'vertical';
let restoreStarted = false;
let chosen = false;
const listeners = new Set<() => void>();

function publish(next: WorkbenchTabAxis) {
  if (current === next) return;
  current = next;
  listeners.forEach((listener) => listener());
}

function restore() {
  if (restoreStarted) return;
  restoreStarted = true;
  void platform.store.get(STORAGE_KEY)
    .then((value) => {
      // A choice made while the stored one was loading wins.
      if (!chosen && (value === 'horizontal' || value === 'vertical')) publish(value);
    })
    .catch((reason) => {
      console.error('Failed to restore workbench tab axis', reason);
    });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  restore();
  return () => { listeners.delete(listener); };
}

export function setWorkbenchTabAxis(next: WorkbenchTabAxis) {
  chosen = true;
  publish(next);
  void platform.store.set(STORAGE_KEY, next)
    .catch((reason) => {
      console.error('Failed to persist workbench tab axis', reason);
    });
}

/** Per-device direction of the workbench tabs; never synced to the backend. */
export function useWorkbenchTabAxis(): WorkbenchTabAxis {
  return useSyncExternalStore(subscribe, () => current);
}
