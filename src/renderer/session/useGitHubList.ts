import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionSettings } from '@todex/protocol/todex';
import {
  GitWorkspaceError, readGitHubList,
  type GitHubListItem, type GitHubListKind, type GitHubListState,
} from '../lib/gitWorkspace';
import { t } from '../i18n';
import { retryWhenBusy } from './useGitOverview';

export type GitHubListFilterInput = { state?: GitHubListState; branch?: string; headSha?: string };

type Loaded<K extends GitHubListKind> = {
  identity: string;
  items: GitHubListItem<K>[];
  repository: string;
  branch: string;
  /** `null` until the first page answered. */
  initialized: boolean | null;
  cursor: string | undefined;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  /** The backend predates the list endpoints (404). */
  unsupported: boolean;
};

const empty = { items: [], repository: '', branch: '', initialized: null, cursor: undefined,
  loading: false, loadingMore: false, error: '', unsupported: false };

function itemKey(item: GitHubListItem<GitHubListKind>): number {
  return 'id' in item ? item.id : item.number;
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : t('git.readFailed');
}

/**
 * One GitHub list (PRs, issues or Actions runs) for the Git menu's tabs. The
 * first page loads the first time the tab is shown and stays until the
 * repository, the filter or a refresh asks for another; nothing polls.
 */
export function useGitHubList<K extends GitHubListKind>({ settings, repoPath, kind, enabled, filter, reloadKey = 0 }: {
  settings: ConnectionSettings;
  /** Changing it drops the loaded pages (the dialog bumps it on every open). */
  reloadKey?: number;
  repoPath: string;
  kind: K;
  enabled: boolean;
  filter: GitHubListFilterInput;
}) {
  const { state: listState, branch: listBranch, headSha } = filter;
  const identity = JSON.stringify([settings.serverUrl, settings.deviceSecret, repoPath, kind, listState, listBranch, headSha, reloadKey]);
  const [data, setData] = useState<Loaded<K>>({ identity, ...empty });
  const [nonce, setNonce] = useState(0);
  const loaded = useRef('');
  const controllerRef = useRef<AbortController | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    if (!enabled || !repoPath) return;
    const token = `${identity}#${nonce}`;
    if (loaded.current === token) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    setData(current => current.identity === identity
      ? { ...current, loading: true, error: '' }
      : { identity, ...empty, loading: true });
    void (async () => {
      try {
        const page = await retryWhenBusy(() => readGitHubList(settings, repoPath, kind,
          { state: listState, branch: listBranch, headSha }, signal), signal);
        if (signal.aborted) return;
        loaded.current = token;
        setData({ identity, items: page.items, repository: page.repository, branch: page.branch, initialized: page.initialized,
          cursor: page.nextCursor, loading: false, loadingMore: false, error: '', unsupported: false });
      } catch (cause) {
        if (signal.aborted) return;
        loaded.current = token;
        const unsupported = cause instanceof GitWorkspaceError && cause.status === 404;
        setData(current => ({ ...(current.identity === identity ? current : { identity, ...empty }),
          loading: false, error: unsupported ? '' : message(cause), unsupported }));
      }
    })();
    return () => {
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
    // `settings`, the filter parts and `reloadKey` are all folded into `identity`.
  }, [identity, enabled, nonce]);

  const loadMore = useCallback(async () => {
    const controller = controllerRef.current;
    const current = dataRef.current;
    if (!controller || current.identity !== identity || current.loading || current.loadingMore || !current.cursor) return;
    const { signal } = controller;
    setData({ ...current, loadingMore: true, error: '' });
    try {
      const page = await retryWhenBusy(() => readGitHubList(settings, repoPath, kind,
        { state: listState, branch: listBranch, headSha, cursor: current.cursor }, signal), signal);
      if (signal.aborted) return;
      setData(latest => {
        if (latest.identity !== identity) return latest;
        const seen = new Set(latest.items.map(itemKey));
        return { ...latest, items: [...latest.items, ...page.items.filter(item => !seen.has(itemKey(item)))],
          cursor: page.nextCursor, loadingMore: false };
      });
    } catch (cause) {
      if (!signal.aborted) setData(latest => latest.identity === identity ? { ...latest, loadingMore: false, error: message(cause) } : latest);
    }
  }, [identity, settings, repoPath, kind, listState, listBranch, headSha]);

  const refresh = useCallback(() => setNonce(value => value + 1), []);
  // Before this identity's first answer arrives, show nothing of the previous one.
  const view = data.identity === identity ? data : { identity, ...empty, loading: enabled && Boolean(repoPath) };
  return { ...view, hasMore: Boolean(view.cursor), loadMore, refresh };
}

export type GitHubList<K extends GitHubListKind> = ReturnType<typeof useGitHubList<K>>;
