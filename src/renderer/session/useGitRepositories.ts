import type { ConnectionSettings } from '@todex/protocol/todex';
import { readGitScan, type GitScanResult } from '../lib/gitWorkspace';
import {
  GIT_SCAN_SWR_TTL_MS,
  fetchGitScanDeduped,
  getCachedGitScan,
  invalidateGitReadCache,
} from './gitReadCache';
import { useScopedGitPoll } from './useGitPolling';
import { t } from '../i18n';

export function useGitRepositories({ settings, workspacePath, scopeKey, enabled, thinking, refreshKey }: {
  settings: ConnectionSettings;
  workspacePath: string;
  scopeKey: string;
  enabled: boolean;
  thinking: boolean;
  refreshKey: boolean;
}) {
  const { current, loading, refresh } = useScopedGitPoll<GitScanResult>({
    kind: 'scan',
    settings,
    workspacePath,
    scopeKey,
    enabled,
    thinking,
    refreshKey,
    swrTtlMs: GIT_SCAN_SWR_TTL_MS,
    readCached: () => getCachedGitScan(settings, workspacePath),
    fetchValue: (signal) => fetchGitScanDeduped(
      settings,
      workspacePath,
      (innerSignal) => readGitScan(settings, workspacePath, innerSignal),
      signal,
    ),
    invalidateCache: () => invalidateGitReadCache(settings, workspacePath),
    fallbackError: () => t('git.readFailed'),
  });
  return {
    repositories: current ? (current.data?.repositories ?? []) : null,
    error: current?.error ?? '',
    loading,
    refresh,
  };
}
