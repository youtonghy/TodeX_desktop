import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ICON_STYLES, type IconStyle } from '@/components/foundations/icons/icon-style';

/** `split`: separate workspace and conversation sections. `unified`: one
 * workspace tree, each workspace unfolding into its own conversations. */
export type SidebarLayout = 'split' | 'unified';

/** App-wide icon style: `remix` is the original Remix set, `stroke`, `solid`
 * and `bulk` are HugeIcons' rounded styles. Sidebar glyphs are always tinted. */
export type { IconStyle };

/** `animated` plays each agent mark's motion while it works; `static` keeps
 * them still. */
export type SidebarIconMotion = 'animated' | 'static';

/** How long lists page: `pages` shows one page of rows at a time with
 * BoardUI's pagination; `more` keeps adding rows with "Show more". */
export type SidebarPaging = 'pages' | 'more';

const LAYOUT_KEY = 'todex.sidebar.layout.v1';
// Replaces 'todex.sidebar.iconStyle.v1' (mono | color), which is no longer
// read: the default, remix, is the look the former colored sidebar had.
const ICON_STYLE_KEY = 'todex.iconStyle.v1';
const ICON_MOTION_KEY = 'todex.sidebar.iconMotion.v1';
const PAGING_KEY = 'todex.sidebar.paging.v1';
const COLLAPSED_WORKSPACE_KEY = 'todex.sidebar.workspaceCollapsed.v1';

/** A per-device choice kept in localStorage. One shared snapshot, so the
 * settings page and the sidebar never disagree; other windows (or tabs, on
 * the web) pick up changes through the storage event. */
function localChoice<T extends string>(key: string, fallback: T, values: readonly T[]) {
  const read = (): T => {
    try {
      const stored = localStorage.getItem(key);
      return values.find((value) => value === stored) ?? fallback;
    } catch {
      return fallback;
    }
  };
  let current = read();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      current = read();
      listener();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };
  const set = (next: T) => {
    if (current === next) return;
    current = next;
    try { localStorage.setItem(key, next); } catch { /* Storage may be disabled. */ }
    listeners.forEach((listener) => listener());
  };
  const use = () => useSyncExternalStore(subscribe, () => current);
  return { set, use };
}

const layoutChoice = localChoice<SidebarLayout>(LAYOUT_KEY, 'split', ['split', 'unified']);
const iconStyleChoice = localChoice<IconStyle>(ICON_STYLE_KEY, 'remix', ICON_STYLES);
const iconMotionChoice = localChoice<SidebarIconMotion>(ICON_MOTION_KEY, 'animated', ['animated', 'static']);
const pagingChoice = localChoice<SidebarPaging>(PAGING_KEY, 'pages', ['pages', 'more']);

export const setSidebarLayout = layoutChoice.set;

/** Per-device sidebar layout; never synced to the backend. */
export function useSidebarLayout(): SidebarLayout {
  return layoutChoice.use();
}

export const setAppIconStyle = iconStyleChoice.set;

/** Per-device app icon style; never synced to the backend. */
export function useAppIconStyle(): IconStyle {
  return iconStyleChoice.use();
}

export const setSidebarIconMotion = iconMotionChoice.set;

/** Per-device motion for the sidebar's agent marks; never synced. */
export function useSidebarIconMotion(): SidebarIconMotion {
  return iconMotionChoice.use();
}

export const setSidebarPaging = pagingChoice.set;

/** Per-device paging of the sidebar lists; never synced. */
export function useSidebarPaging(): SidebarPaging {
  return pagingChoice.use();
}

/** Manually collapsed workspace rows (unified layout); workspaces default to
 * expanded. Per-device preference, never synced. */
export function useSidebarWorkspaceExpansion() {
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_WORKSPACE_KEY) || '[]');
      return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))] : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_WORKSPACE_KEY, JSON.stringify(collapsedWorkspaces)); } catch { /* Storage may be disabled. */ }
  }, [collapsedWorkspaces]);
  const toggleWorkspaceExpanded = useCallback((rowId: string) => {
    setCollapsedWorkspaces((current) => (current.includes(rowId) ? current.filter((id) => id !== rowId) : [...current, rowId]));
  }, []);
  const expandWorkspace = useCallback((rowId: string) => {
    setCollapsedWorkspaces((current) => (current.includes(rowId) ? current.filter((id) => id !== rowId) : current));
  }, []);
  return { collapsedWorkspaces, toggleWorkspaceExpanded, expandWorkspace };
}
