import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionSettings } from '@todex/protocol/todex';
import { gitPollDelayMs, readGitStatus, type GitStatusSummary } from '../lib/gitWorkspace';
import {
  GIT_STATUS_SWR_TTL_MS,
  fetchGitStatusDeduped,
  getCachedGitStatus,
  invalidateGitReadCache,
} from './gitReadCache';
import { t } from '../i18n';

export function useGitStatus({ settings, workspacePath, scopeKey, enabled, thinking, refreshKey }: {
  settings: ConnectionSettings;
  workspacePath: string;
  scopeKey: string;
  enabled: boolean;
  thinking: boolean;
  refreshKey: boolean;
}) {
  const identity = JSON.stringify([scopeKey, workspacePath, settings.serverUrl, settings.deviceSecret]);
  const [result, setResult] = useState<{ identity: string; data: GitStatusSummary | null; error: string } | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const prevTriggerRef = useRef<{ identity: string; thinking: boolean; refreshKey: boolean; enabled: boolean } | null>(null);
  const refresh = useCallback(() => refreshRef.current(), []);
  useEffect(() => {
    const previous = prevTriggerRef.current;
    prevTriggerRef.current = { identity, thinking, refreshKey, enabled };
    if (!enabled || !workspacePath) {
      if (previous?.enabled && workspacePath) invalidateGitReadCache(settings, workspacePath);
      setResult(null);
      refreshRef.current = () => {};
      return;
    }
    const explicitTrigger = Boolean(
      previous
      && previous.identity === identity
      && previous.enabled
      && (previous.thinking !== thinking || previous.refreshKey !== refreshKey),
    );
    let disposed = false;
    let pending = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const poll = async (force = false) => {
      if (disposed || pending) return;
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      if (force) invalidateGitReadCache(settings, workspacePath);
      pending = true;
      controller = new AbortController();
      try {
        const data = await fetchGitStatusDeduped(
          settings,
          workspacePath,
          (signal) => readGitStatus(settings, workspacePath, signal),
          controller.signal,
        );
        failures = 0;
        if (!disposed) setResult({ identity, data, error: '' });
      } catch (cause) {
        failures += 1;
        invalidateGitReadCache(settings, workspacePath);
        if (!disposed) setResult({ identity, data: null, error: cause instanceof Error ? cause.message : t('git.readFailed') });
      } finally {
        pending = false;
        if (!disposed) timer = setTimeout(() => void poll(true), gitPollDelayMs(thinking, failures));
      }
    };
    const onVisible = () => {
      if (document.visibilityState !== 'hidden') void poll(true);
      else clearTimeout(timer);
    };
    refreshRef.current = () => { void poll(true); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);

    const cached = !explicitTrigger ? getCachedGitStatus(settings, workspacePath) : null;
    if (cached) {
      setResult({ identity, data: cached.data, error: '' });
      if (cached.fresh) {
        const remaining = Math.max(0, GIT_STATUS_SWR_TTL_MS - cached.ageMs);
        timer = setTimeout(() => void poll(true), Math.min(gitPollDelayMs(thinking, 0), remaining || gitPollDelayMs(thinking, 0)));
      } else {
        void poll(true);
      }
    } else {
      void poll(explicitTrigger);
    }
    return () => {
      disposed = true;
      controller?.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      refreshRef.current = () => {};
    };
  }, [identity, enabled, workspacePath, settings, thinking, refreshKey]);
  const current = enabled && result?.identity === identity ? result : null;
  return { data: current?.data ?? null, error: current?.error ?? '', loading: enabled && !current, refresh };
}
