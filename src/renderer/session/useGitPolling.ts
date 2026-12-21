import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectionSettings } from '@todex/protocol/todex';
import { gitPollDelayMs } from '../lib/gitWorkspace';

export type GitPollSnapshot<T> = {
  identity: string;
  data: T | null;
  error: string;
};

type PollerSubscriber<T> = {
  thinking: boolean;
  onSnapshot: (snapshot: GitPollSnapshot<T>) => void;
};

type ScopedPoller<T> = {
  key: string;
  identity: string;
  settings: ConnectionSettings;
  workspacePath: string;
  subscribers: Set<PollerSubscriber<T>>;
  pending: boolean;
  failures: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  controller: AbortController | undefined;
  latest: GitPollSnapshot<T> | null;
  poll: (force?: boolean) => Promise<void>;
  destroy: () => void;
};

type PollerRegistry = Map<string, ScopedPoller<unknown>>;
const pollersBySettings = new WeakMap<ConnectionSettings, PollerRegistry>();

function registryFor(settings: ConnectionSettings): PollerRegistry {
  let registry = pollersBySettings.get(settings);
  if (!registry) {
    registry = new Map();
    pollersBySettings.set(settings, registry);
  }
  return registry;
}

export type UseScopedGitPollOptions<T> = {
  kind: string;
  settings: ConnectionSettings;
  workspacePath: string;
  scopeKey: string;
  enabled: boolean;
  thinking: boolean;
  refreshKey: boolean;
  swrTtlMs: number;
  readCached: () => { data: T; fresh: boolean; ageMs: number } | null;
  fetchValue: (signal: AbortSignal) => Promise<T>;
  invalidateCache: () => void;
  fallbackError: () => string;
};

/**
 * Shared polling lifecycle for Git status and repository scans. Sibling views
 * mounted for the same `(kind, settings, workspacePath, scopeKey)` share a
 * single timer, visibility/focus listener, AbortController, and failure
 * backoff loop instead of running independent polls.
 */
export function useScopedGitPoll<T>(options: UseScopedGitPollOptions<T>) {
  const {
    kind,
    settings,
    workspacePath,
    scopeKey,
    enabled,
    thinking,
    refreshKey,
    swrTtlMs,
    readCached,
    fetchValue,
    invalidateCache,
    fallbackError,
  } = options;

  const identity = JSON.stringify([scopeKey, workspacePath, settings.serverUrl, settings.deviceSecret]);
  const pollerKey = `${kind}:${identity}`;
  const [result, setResult] = useState<GitPollSnapshot<T> | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const prevTriggerRef = useRef<{ identity: string; thinking: boolean; refreshKey: boolean; enabled: boolean } | null>(null);
  const callbacksRef = useRef({ readCached, fetchValue, invalidateCache, fallbackError });
  callbacksRef.current = { readCached, fetchValue, invalidateCache, fallbackError };

  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    const previous = prevTriggerRef.current;
    prevTriggerRef.current = { identity, thinking, refreshKey, enabled };

    if (!enabled || !workspacePath) {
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

    const registry = registryFor(settings);
    let poller = registry.get(pollerKey) as ScopedPoller<T> | undefined;
    let created = false;

    if (!poller) {
      created = true;
      let disposed = false;
      const subscribers = new Set<PollerSubscriber<T>>();
      const isThinking = () => {
        for (const sub of subscribers) if (sub.thinking) return true;
        return false;
      };
      const emit = (snapshot: GitPollSnapshot<T>) => {
        createdPoller.latest = snapshot;
        for (const sub of subscribers) sub.onSnapshot(snapshot);
      };

      const poll = async (force = false) => {
        if (disposed || createdPoller.pending) return;
        clearTimeout(createdPoller.timer);
        if (document.visibilityState === 'hidden') return;
        if (force) callbacksRef.current.invalidateCache();
        createdPoller.pending = true;
        const controller = new AbortController();
        createdPoller.controller = controller;
        try {
          const data = await callbacksRef.current.fetchValue(controller.signal);
          createdPoller.failures = 0;
          if (!disposed) emit({ identity, data, error: '' });
        } catch (cause) {
          if (disposed || controller.signal.aborted) return;
          createdPoller.failures += 1;
          callbacksRef.current.invalidateCache();
          emit({ identity, data: null, error: cause instanceof Error ? cause.message : callbacksRef.current.fallbackError() });
        } finally {
          createdPoller.pending = false;
          if (!disposed) {
            createdPoller.timer = setTimeout(
              () => void poll(true),
              gitPollDelayMs(isThinking(), createdPoller.failures),
            );
          }
        }
      };

      const onVisible = () => {
        if (document.visibilityState !== 'hidden') void poll(true);
        else clearTimeout(createdPoller.timer);
      };

      window.addEventListener('focus', onVisible);
      document.addEventListener('visibilitychange', onVisible);

      const createdPoller: ScopedPoller<T> = {
        key: pollerKey,
        identity,
        settings,
        workspacePath,
        subscribers,
        pending: false,
        failures: 0,
        timer: undefined,
        controller: undefined,
        latest: null,
        poll,
        destroy: () => {
          disposed = true;
          createdPoller.controller?.abort();
          clearTimeout(createdPoller.timer);
          window.removeEventListener('focus', onVisible);
          document.removeEventListener('visibilitychange', onVisible);
          if (registry.get(pollerKey) === createdPoller) registry.delete(pollerKey);
          callbacksRef.current.invalidateCache();
        },
      };
      registry.set(pollerKey, createdPoller as ScopedPoller<unknown>);
      poller = createdPoller;
    }

    const activePoller = poller;
    const subscriber: PollerSubscriber<T> = {
      thinking,
      onSnapshot: (snapshot) => setResult(snapshot),
    };
    activePoller.subscribers.add(subscriber);
    refreshRef.current = () => { void activePoller.poll(true); };

    if (activePoller.latest && !explicitTrigger) {
      setResult(activePoller.latest);
    } else if (created) {
      const cached = !explicitTrigger ? callbacksRef.current.readCached() : null;
      if (cached) {
        const snapshot: GitPollSnapshot<T> = { identity, data: cached.data, error: '' };
        activePoller.latest = snapshot;
        setResult(snapshot);
        if (cached.fresh) {
          const remaining = Math.max(0, swrTtlMs - cached.ageMs);
          activePoller.timer = setTimeout(
            () => void activePoller.poll(true),
            Math.min(gitPollDelayMs(thinking, 0), remaining || gitPollDelayMs(thinking, 0)),
          );
        } else {
          void activePoller.poll(true);
        }
      } else {
        void activePoller.poll(explicitTrigger);
      }
    }

    if (explicitTrigger) {
      void activePoller.poll(true);
    }

    return () => {
      activePoller.subscribers.delete(subscriber);
      refreshRef.current = () => {};
      if (activePoller.subscribers.size === 0) {
        activePoller.destroy();
      }
    };
  }, [identity, pollerKey, enabled, workspacePath, settings, thinking, refreshKey, swrTtlMs]);

  const current = enabled && result?.identity === identity ? result : null;
  return { current, loading: enabled && !current, refresh };
}
