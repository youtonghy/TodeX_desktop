import type { ConnectionSettings } from '@todex/protocol/todex';
import type {
  GitLogCommit,
  GitPullRequestSnapshot,
  GitScanResult,
  GitStatusSummary,
  GitWorkspaceSnapshot,
} from '../lib/gitWorkspace';

/** Short SWR TTL for lightweight Git status reads across concurrent views. */
export const GIT_STATUS_SWR_TTL_MS = 15_000;
/** Short SWR TTL for workspace Git repository scans across concurrent views. */
export const GIT_SCAN_SWR_TTL_MS = 15_000;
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

type CachedValue<T> = {
  data: T;
  fetchedAt: number;
};

type InFlightEntry<T> = {
  promise: Promise<T>;
  controller: AbortController;
  subscribers: number;
  invalidated: boolean;
};

type GitSettingsCache = {
  status: Map<string, CachedValue<GitStatusSummary>>;
  statusInFlight: Map<string, InFlightEntry<GitStatusSummary>>;
  scan: Map<string, CachedValue<GitScanResult>>;
  scanInFlight: Map<string, InFlightEntry<GitScanResult>>;
  overview: Map<string, CachedGitOverviewEntry>;
};

const MAX_REPOS_PER_SETTINGS = 32;
// Keyed by the memoized ConnectionSettings object so sibling UI views share
// cached reads while profile switches and isolated test fixtures stay separate.
const cacheBySettings = new WeakMap<ConnectionSettings, GitSettingsCache>();

function cacheFor(settings: ConnectionSettings): GitSettingsCache {
  let cache = cacheBySettings.get(settings);
  if (!cache) {
    cache = {
      status: new Map(),
      statusInFlight: new Map(),
      scan: new Map(),
      scanInFlight: new Map(),
      overview: new Map(),
    };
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

function fetchDeduped<T>(
  inFlightMap: Map<string, InFlightEntry<T>>,
  key: string,
  reader: (signal: AbortSignal) => Promise<T>,
  onCached: (data: T) => void,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return reader(signal);
  }
  let entry = inFlightMap.get(key);
  if (entry && (entry.invalidated || entry.controller.signal.aborted)) {
    inFlightMap.delete(key);
    entry = undefined;
  }
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightEntry<T> = {
      promise: Promise.resolve() as unknown as Promise<T>,
      controller,
      subscribers: 0,
      invalidated: false,
    };
    created.promise = reader(controller.signal).then((data) => {
      if (!created.invalidated) onCached(data);
      return data;
    }).finally(() => {
      if (inFlightMap.get(key) === created) inFlightMap.delete(key);
    });
    entry = created;
    inFlightMap.set(key, created);
  }

  const activeEntry = entry;
  activeEntry.subscribers += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const releaseSubscriber = () => {
      activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
      if (activeEntry.subscribers === 0 && !activeEntry.controller.signal.aborted) {
        activeEntry.invalidated = true;
        if (inFlightMap.get(key) === activeEntry) {
          inFlightMap.delete(key);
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
  const cache = cacheFor(settings);
  return fetchDeduped(
    cache.statusInFlight,
    repoPath,
    reader,
    (data) => setCachedGitStatus(settings, repoPath, data),
    signal,
  );
}

export function getCachedGitScan(
  settings: ConnectionSettings,
  workspacePath: string,
  now = Date.now(),
): { data: GitScanResult; fresh: boolean; ageMs: number } | null {
  const entry = cacheBySettings.get(settings)?.scan.get(workspacePath);
  if (!entry) return null;
  const ageMs = Math.max(0, now - entry.fetchedAt);
  return { data: entry.data, fresh: ageMs < GIT_SCAN_SWR_TTL_MS, ageMs };
}

export function setCachedGitScan(
  settings: ConnectionSettings,
  workspacePath: string,
  data: GitScanResult,
  now = Date.now(),
): void {
  const cache = cacheFor(settings);
  cache.scan.delete(workspacePath);
  cache.scan.set(workspacePath, { data, fetchedAt: now });
  capMap(cache.scan, MAX_REPOS_PER_SETTINGS);
}

/** Deduplicates concurrent `readGitScan` calls for the same `(settings, workspacePath)`. */
export function fetchGitScanDeduped(
  settings: ConnectionSettings,
  workspacePath: string,
  reader: (signal: AbortSignal) => Promise<GitScanResult>,
  signal?: AbortSignal,
): Promise<GitScanResult> {
  const cache = cacheFor(settings);
  return fetchDeduped(
    cache.scanInFlight,
    workspacePath,
    reader,
    (data) => setCachedGitScan(settings, workspacePath, data),
    signal,
  );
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

/** Clears cached Git status, scan, and overview snapshots after a Git write,
 * error, or disconnect so subsequent reads fetch fresh repository state. */
export function invalidateGitReadCache(settings: ConnectionSettings, repoPath?: string): void {
  const cache = cacheBySettings.get(settings);
  if (!cache) return;
  if (!repoPath) {
    cache.status.clear();
    cache.scan.clear();
    cache.overview.clear();
    for (const entry of cache.statusInFlight.values()) entry.invalidated = true;
    cache.statusInFlight.clear();
    for (const entry of cache.scanInFlight.values()) entry.invalidated = true;
    cache.scanInFlight.clear();
    return;
  }
  cache.status.delete(repoPath);
  cache.scan.delete(repoPath);
  cache.overview.delete(repoPath);
  const statusInFlight = cache.statusInFlight.get(repoPath);
  if (statusInFlight) {
    statusInFlight.invalidated = true;
    cache.statusInFlight.delete(repoPath);
  }
  const scanInFlight = cache.scanInFlight.get(repoPath);
  if (scanInFlight) {
    scanInFlight.invalidated = true;
    cache.scanInFlight.delete(repoPath);
  }
}
