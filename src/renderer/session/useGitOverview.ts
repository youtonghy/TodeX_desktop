import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionSettings } from '@todex/protocol/todex';
import {
  GitWorkspaceError, readGitLog, readGitPullRequest, readGitStatus, readGitWorkspace,
  type GitLogCommit, type GitPullRequestSnapshot, type GitStatusSummary, type GitWorkspaceSnapshot,
} from '../lib/gitWorkspace';
import { t } from '../i18n';
import {
  fetchGitStatusDeduped,
  getCachedGitOverview,
  getCachedGitStatus,
  invalidateGitReadCache,
  setCachedGitOverview,
} from './gitReadCache';

import { GIT_LOG_FIRST_READ, GIT_LOG_PAGE_SIZE } from './gitLogPaging';

export { GIT_LOG_PAGE_SIZE } from './gitLogPaging';
/**
 * The backend admits two concurrent Git reads and answers 409 once a request
 * has queued for two seconds; scans and PR lookups can hold a slot for longer.
 */
const BUSY_RETRY_DELAYS_MS = [500, 1_500, 3_000];

export type GitOverviewSection<T> = { data: T | null; error: string; loading: boolean };
/** `unsupported`: the backend predates GET /v2/git/log (404), so there is no history to show. */
export type GitOverviewCommits = { items: GitLogCommit[]; hasMore: boolean; error: string; loading: boolean; unsupported: boolean };

const idle = { data: null, error: '', loading: false };
const idleCommits: GitOverviewCommits = { items: [], hasMore: false, error: '', loading: false, unsupported: false };

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function retryWhenBusy<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (cause) {
      const delay = BUSY_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || signal.aborted || !(cause instanceof GitWorkspaceError && cause.status === 409)) throw cause;
      await sleep(delay, signal);
      if (signal.aborted) throw cause;
    }
  }
}

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : t('git.readFailed');
}

/**
 * Read-only data for the Git menu's status tab. Requests run one after another
 * (status, history, branches/worktrees, then the PR, which may wait on GitHub)
 * so opening the menu never takes both backend read slots at once. Short-TTL
 * SWR caching avoids redundant refetches on repeated opens while invalidating
 * immediately on Git write operations.
 */
export function useGitOverview({ settings, repoPath, enabled }: {
  settings: ConnectionSettings;
  repoPath: string;
  enabled: boolean;
}) {
  const identity = JSON.stringify([settings.serverUrl, settings.deviceSecret, repoPath]);
  const [status, setStatus] = useState<GitOverviewSection<GitStatusSummary>>(idle);
  const [workspace, setWorkspace] = useState<GitOverviewSection<GitWorkspaceSnapshot>>(idle);
  const [pullRequest, setPullRequest] = useState<GitOverviewSection<GitPullRequestSnapshot>>(idle);
  const [commits, setCommits] = useState<GitOverviewCommits>(idleCommits);
  const [reloadNonce, setReloadNonce] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const commitsRef = useRef(commits);
  commitsRef.current = commits;
  const loadedIdentity = useRef('');

  const invalidate = useCallback((path = repoPath) => {
    invalidateGitReadCache(settings, path || undefined);
    setReloadNonce((value) => value + 1);
  }, [repoPath, settings]);

  useEffect(() => {
    if (!enabled || !repoPath) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    const cached = getCachedGitOverview(settings, repoPath);
    if (cached) {
      loadedIdentity.current = identity;
      setStatus({ ...cached.entry.status, loading: false });
      setCommits({ ...cached.entry.commits, loading: false });
      setWorkspace({ ...cached.entry.workspace, loading: false });
      setPullRequest({ ...cached.entry.pullRequest, loading: false });
      if (cached.fresh) {
        return () => {
          controller.abort();
          if (controllerRef.current === controller) controllerRef.current = null;
        };
      }
    } else if (loadedIdentity.current !== identity) {
      // A different repository or backend: never show the previous one's data.
      loadedIdentity.current = identity;
      setStatus(idle); setWorkspace(idle); setPullRequest(idle); setCommits(idleCommits);
    }

    const step = async <T>(read: () => Promise<T>, apply: (result: { data: T } | { error: string; status?: number }) => void) => {
      if (signal.aborted) return null;
      try {
        const data = await retryWhenBusy(read, signal);
        if (!signal.aborted) apply({ data });
        return data;
      } catch (cause) {
        if (!signal.aborted) apply({ error: message(cause), status: cause instanceof GitWorkspaceError ? cause.status : undefined });
        return null;
      }
    };
    void (async () => {
      let nextStatus: GitOverviewSection<GitStatusSummary> = idle;
      let nextCommits: GitOverviewCommits = idleCommits;
      let nextWorkspace: GitOverviewSection<GitWorkspaceSnapshot> = idle;
      let nextPullRequest: GitOverviewSection<GitPullRequestSnapshot> = idle;

      const freshStatus = !cached ? getCachedGitStatus(settings, repoPath) : null;
      let summary: GitStatusSummary | null;
      if (freshStatus?.fresh) {
        summary = freshStatus.data;
        nextStatus = { data: summary, error: '', loading: false };
        if (!signal.aborted) setStatus(nextStatus);
      } else {
        setStatus(current => ({ ...current, loading: true }));
        summary = await step(
          () => fetchGitStatusDeduped(settings, repoPath, (stepSignal) => readGitStatus(settings, repoPath, stepSignal), signal),
          (result) => {
            nextStatus = 'data' in result ? { data: result.data, error: '', loading: false } : { data: null, error: result.error, loading: false };
            setStatus(nextStatus);
          },
        );
      }
      if (signal.aborted) return;
      if (!summary?.initialized) {
        setWorkspace(idle); setPullRequest(idle); setCommits(idleCommits);
        if (summary) {
          setCachedGitOverview(settings, repoPath, {
            status: nextStatus, workspace: idle, pullRequest: idle, commits: idleCommits,
          });
        }
        return;
      }
      setCommits(current => ({ ...current, loading: true }));
      await step(() => readGitLog(settings, repoPath, 0, GIT_LOG_FIRST_READ, signal),
        result => {
          nextCommits = 'data' in result
            ? { items: result.data.commits, hasMore: result.data.hasMore, error: '', loading: false, unsupported: false }
            : result.status === 404
              ? { ...idleCommits, unsupported: true }
              : { items: [], hasMore: false, error: result.error, loading: false, unsupported: false };
          setCommits(nextCommits);
        });
      setWorkspace(current => ({ ...current, loading: true }));
      await step(() => readGitWorkspace(settings, repoPath, signal),
        result => {
          nextWorkspace = 'data' in result ? { data: result.data, error: '', loading: false } : { data: null, error: result.error, loading: false };
          setWorkspace(nextWorkspace);
        });
      setPullRequest(current => ({ ...current, loading: true }));
      await step(() => readGitPullRequest(settings, repoPath, signal),
        result => {
          nextPullRequest = 'data' in result ? { data: result.data, error: '', loading: false } : { data: null, error: result.error, loading: false };
          setPullRequest(nextPullRequest);
        });
      if (!signal.aborted && !nextStatus.error && !nextWorkspace.error && !nextPullRequest.error && !nextCommits.error) {
        setCachedGitOverview(settings, repoPath, {
          status: nextStatus,
          commits: nextCommits,
          workspace: nextWorkspace,
          pullRequest: nextPullRequest,
        });
      }
    })();
    return () => {
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [identity, enabled, repoPath, settings, reloadNonce]);

  /** Loads the next page of older commits; resolves once it has been applied. */
  const loadMoreCommits = useCallback(async () => {
    const controller = controllerRef.current;
    const current = commitsRef.current;
    if (!controller || current.loading || !current.hasMore) return;
    const { signal } = controller;
    setCommits({ ...current, loading: true, error: '' });
    try {
      const page = await retryWhenBusy(() => readGitLog(settings, repoPath, current.items.length, GIT_LOG_PAGE_SIZE, signal), signal);
      if (signal.aborted) return;
      setCommits(latest => {
        const nextCommits = { ...latest, items: [...latest.items, ...page.commits], hasMore: page.hasMore, error: '', loading: false };
        const cached = getCachedGitOverview(settings, repoPath);
        if (cached) setCachedGitOverview(settings, repoPath, { ...cached.entry, commits: nextCommits });
        return nextCommits;
      });
    } catch (cause) {
      if (!signal.aborted) setCommits(latest => ({ ...latest, loading: false, error: message(cause) }));
    }
  }, [settings, repoPath]);

  return { status, workspace, pullRequest, commits, loadMoreCommits, invalidate };
}

export type GitOverview = ReturnType<typeof useGitOverview>;
