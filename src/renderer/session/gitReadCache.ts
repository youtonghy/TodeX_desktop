import type { ConnectionSettings } from '@todex/protocol/todex';
import type {
  GitLogCommit,
  GitPullRequestSnapshot,
  GitStatusSummary,
  GitWorkspaceSnapshot,
} from '../lib/gitWorkspace';

/** Short SWR TTL for lightweight Git status reads across concurrent views. */
export const GIT_STATUS_SWR_TTL_MS = 15_000;
/** Short SWR TTL for the Git overview modal's serial status/log/workspace/PR snapshot. */
export const GIT_OVERVIEW_SWR_TTL_MS = 20_000;

export type CachedGitOverviewSection<T> = { data: T | null; error: string; loading: boolean };
export type CachedGitOverviewCommits = {
  items: GitLogCommit[];
  hasMore: boolean;
  error: string;
  loading: boolean;
  unsupported: boolean;
};

export type CachedGitOverviewEntry = {
  status: CachedGitOverviewSection<GitStatusSummary>;
  workspace: CachedGitOverviewSection<GitWorkspaceSnapshot>;
  pullRequest: CachedGitOverviewSection<GitPullRequestSnapshot>;
  commits: CachedGitOverviewCommits;
  fetchedAt: number;
};

type CachedStatusEntry = {
  data: GitStatusSummary;
  fetchedAt: number;
};

type InFlightStatusEntry = {
  promise: Promise<GitStatusSummary>;
  controller: AbortController;
  subscribers: number;
  invalidated: boolean;
};

type GitSettingsCache = {
  status: Map<string, CachedStatusEntry>;
  statusInFlight: Map<string, InFlightStatusEntry>;
  overview: Map<string, CachedGitOverviewEntry>;
};

const MAX_REPOS_PER_SETTINGS = 32;
// Keyed by the memoized ConnectionSettings object so sibling UI views share
// cached reads while profile switches and isolated test fixtures stay separate.
const cacheBySettings = new WeakMap<ConnectionSettings, GitSettingsCache>();

function cacheFor(settings: ConnectionSettings): GitSettingsCache {
  let cache = cacheBySettings.get(settings);
  if (!cache) {
    cache = { status: new Map(), statusInFlight: new Map(), overview: new Map() };
    cacheBySettings.set(settings, cache);
  }
  return cache;
}

function capMap<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function getCachedGitStatus(
  settings: ConnectionSettings,
  repoPath: string,
  now = Date.now(),
): { data: GitStatusSummary; fresh: boolean; ageMs: number } | null {
  const entry = cacheBySettings.get(settings)?.status.get(repoPath);
  if (!entry) return null;
  const ageMs = Math.max(0, now - entry.fetchedAt);
  return { data: entry.data, fresh: ageMs < GIT_STATUS_SWR_TTL_MS, ageMs };
}

export function setCachedGitStatus(
  settings: ConnectionSettings,
  repoPath: string,
  data: GitStatusSummary,
  now = Date.now(),
): void {
  const cache = cacheFor(settings);
  cache.status.delete(repoPath);
  cache.status.set(repoPath, { data, fetchedAt: now });
  capMap(cache.status, MAX_REPOS_PER_SETTINGS);
}

/**
 * Deduplicates concurrent `readGitStatus` calls for the same `(settings, repoPath)`
 * so sibling mounts (header indicator, details popover, Git modal) share a single
 * backend read slot instead of taking both slots at once.
 */
export function fetchGitStatusDeduped(
  settings: ConnectionSettings,
  repoPath: string,
  reader: (signal: AbortSignal) => Promise<GitStatusSummary>,
  signal?: AbortSignal,
): Promise<GitStatusSummary> {
  if (signal?.aborted) {
    return reader(signal);
  }
  const cache = cacheFor(settings);
  let entry = cache.statusInFlight.get(repoPath);
  if (entry && (entry.invalidated || entry.controller.signal.aborted)) {
    cache.statusInFlight.delete(repoPath);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightStatusEntry = {
      promise: Promise.resolve() as unknown as Promise<GitStatusSummary>,
      controller,
      subscribers: 0,
      invalidated: false,
    };
    created.promise = reader(controller.signal).then((data) => {
      if (!created.invalidated) setCachedGitStatus(settings, repoPath, data);
      return data;
    }).finally(() => {
      if (cache.statusInFlight.get(repoPath) === created) cache.statusInFlight.delete(repoPath);
    });
    entry = created;
    cache.statusInFlight.set(repoPath, created);
  }

  const activeEntry = entry;
  activeEntry.subscribers += 1;
  return new Promise<GitStatusSummary>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const releaseSubscriber = () => {
      activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
      if (activeEntry.subscribers === 0 && !activeEntry.controller.signal.aborted) {
        activeEntry.invalidated = true;
        if (cache.statusInFlight.get(repoPath) === activeEntry) {
          cache.statusInFlight.delete(repoPath);
        }
        activeEntry.controller.abort();
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      releaseSubscriber();
      reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    activeEntry.promise.then(
      (data) => {
        if (settled) return;
        settled = true;
        cleanup();
        activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
        resolve(data);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
        reject(error);
      },
    );
  });
}

export function getCachedGitOverview(
  settings: ConnectionSettings,
  repoPath: string,
  now = Date.now(),
): { entry: CachedGitOverviewEntry; fresh: boolean; ageMs: number } | null {
  const entry = cacheBySettings.get(settings)?.overview.get(repoPath);
  if (!entry) return null;
  const ageMs = Math.max(0, now - entry.fetchedAt);
  return { entry, fresh: ageMs < GIT_OVERVIEW_SWR_TTL_MS, ageMs };
}

export function setCachedGitOverview(
  settings: ConnectionSettings,
  repoPath: string,
  entry: Omit<CachedGitOverviewEntry, 'fetchedAt'>,
  now = Date.now(),
): void {
  const cache = cacheFor(settings);
  cache.overview.delete(repoPath);
  cache.overview.set(repoPath, { ...entry, fetchedAt: now });
  capMap(cache.overview, MAX_REPOS_PER_SETTINGS);
}

/** Clears cached Git status and overview snapshots after a Git write, error,
 * or disconnect so subsequent reads fetch fresh repository state. */
export function invalidateGitReadCache(settings: ConnectionSettings, repoPath?: string): void {
  const cache = cacheBySettings.get(settings);
  if (!cache) return;
  if (!repoPath) {
    cache.status.clear();
    cache.overview.clear();
    for (const entry of cache.statusInFlight.values()) entry.invalidated = true;
    cache.statusInFlight.clear();
    return;
  }
  cache.status.delete(repoPath);
  cache.overview.delete(repoPath);
  const inFlight = cache.statusInFlight.get(repoPath);
  if (inFlight) {
    inFlight.invalidated = true;
    cache.statusInFlight.delete(repoPath);
  }
}
