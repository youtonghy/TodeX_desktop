import type { ConnectionSettings } from '@todex/protocol/todex';
import { readGitStatus, type GitStatusSummary } from '../lib/gitWorkspace';
import {
  GIT_STATUS_SWR_TTL_MS,
  fetchGitStatusDeduped,
  getCachedGitStatus,
  invalidateGitReadCache,
} from './gitReadCache';
import { useScopedGitPoll } from './useGitPolling';
import { t } from '../i18n';

export function useGitStatus({ settings, workspacePath, scopeKey, enabled, thinking, refreshKey }: {
  settings: ConnectionSettings;
  workspacePath: string;
  scopeKey: string;
  enabled: boolean;
  thinking: boolean;
  refreshKey: boolean;
}) {
  const { current, loading, refresh } = useScopedGitPoll<GitStatusSummary>({
    kind: 'status',
    settings,
    workspacePath,
    scopeKey,
    enabled,
    thinking,
    refreshKey,
    swrTtlMs: GIT_STATUS_SWR_TTL_MS,
    readCached: () => getCachedGitStatus(settings, workspacePath),
    fetchValue: (signal) => fetchGitStatusDeduped(
      settings,
      workspacePath,
      (innerSignal) => readGitStatus(settings, workspacePath, innerSignal),
      signal,
    ),
    invalidateCache: () => invalidateGitReadCache(settings, workspacePath),
    fallbackError: () => t('git.readFailed'),
  });
  return { data: current?.data ?? null, error: current?.error ?? '', loading, refresh };
}
