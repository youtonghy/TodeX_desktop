import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ProviderKind } from '@todex/protocol/v2';
import { backendApi } from '../helpers';
import { discoveryLimit, emptyDiscoveryProgress, MODEL_DISCOVERY_RETRY_DELAYS_MS } from '../sessionInternals';
import { t } from '../../i18n';
import { commandCatalogCacheKey, modelCatalogCacheKey } from '../companionCatalogCache';
import { retryWithDelays } from '@todex/protocol/retry';
import { useStoreSelector } from '../store/createStore';
import type { ConversationRuntime } from '@todex/protocol/conversationRuntime';
import { sameRecordValues } from '../conversationStore';
import { commandContextKey, parseCommandContextKey } from '../providerCommands';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';

export type UseProviderCatalogDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
};

export function useProviderCatalog({ core, persistence }: UseProviderCatalogDeps) {
  const {
    activeBackendConnectionId,
    activeConversationId,
    activeConversationRef,
    capabilityCatalogs,
    capabilityRetryEpochRef,
    capabilityWorkspaceRef,
    commandCatalogCacheRef,
    commandCatalogRevision,
    commandDiscoveryRef,
    commandEpochs,
    connectionEpoch,
    conversations,
    hydrated,
    modelCatalogCacheRef,
    modelDiscoveryNonce,
    modelDiscoveryRef,
    pinnedConversations,
    providerCommandCatalogs,
    providerModelsByBackendRef,
    rememberProviderModelSelection,
    resolveRememberedProviderSelection,
    setCapabilityCatalogs,
    setConversations,
    setProviderCommandCatalogs,
    setProviderCommandsByBackend,
    setProviderModelsByBackend,
    setProviderModelsMetaByBackend,
    settings,
    settingsForBackend,
    stores,
    v2Providers,
    workspaces,
  } = core;
  const {
    activeWorkspace,
  } = persistence;

  const refreshCapabilityCatalog = useCallback(async (provider: ProviderKind) => {
    const workspacePath = activeWorkspace?.path || settings.defaultWorkspacePath;
    if (!workspacePath) return;
    // Catalogs are keyed by provider only: a reply for the workspace (or
    // backend) left meanwhile must not land in the new one as `ready`.
    const scope = capabilityWorkspaceRef.current;
    setCapabilityCatalogs((current) => ({ ...current, [provider]: { ...(current[provider] ?? {}), status: 'loading', error: undefined } }));
    const api = backendApi(settings);
    try {
      const [skills, mcp] = await Promise.all([
        discoveryLimit(() => api.listSkillCatalog(provider, workspacePath)),
        discoveryLimit(() => api.listMcpCatalog(provider, workspacePath)),
      ]);
      if (capabilityWorkspaceRef.current !== scope) return;
      setCapabilityCatalogs((current) => ({ ...current, [provider]: { status: 'ready', skills, mcp } }));
    } catch (error) {
      if (capabilityWorkspaceRef.current !== scope) return;
      setCapabilityCatalogs((current) => ({
        ...current,
        [provider]: { ...(current[provider] ?? {}), status: 'error', error: error instanceof Error ? error.message : t('sess.catalogReadFailed') },
      }));
    }
  }, [activeWorkspace?.path, settings.deviceSecret, settings.defaultWorkspacePath, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl]);
  useEffect(() => {
    if (!hydrated || !activeWorkspace?.path || v2Providers.length === 0) return;
    // The same path on two backends is two different workspaces.
    const capabilityScope = `${activeBackendConnectionId}\n${activeWorkspace.path}`;
    if (capabilityWorkspaceRef.current !== capabilityScope) {
      capabilityWorkspaceRef.current = capabilityScope;
      setCapabilityCatalogs({});
      return;
    }
    // Failed catalogs are retried once per reconnect, not on every render.
    const retryFailed = capabilityRetryEpochRef.current !== connectionEpoch;
    capabilityRetryEpochRef.current = connectionEpoch;
    for (const provider of v2Providers) {
      const entry = capabilityCatalogs[provider.id];
      if (!entry || (retryFailed && entry.status === 'error')) void refreshCapabilityCatalog(provider.id);
    }
  }, [activeBackendConnectionId, activeWorkspace?.path, capabilityCatalogs, connectionEpoch, hydrated, refreshCapabilityCatalog, v2Providers]);
  const loadingMoreRef = useRef(new Map<string, Promise<void>>());
  const applyCatalogSelection = useCallback((
    backendId: string,
    provider: ProviderKind,
    models: Parameters<typeof resolveRememberedProviderSelection>[4],
    hasMore: boolean,
    onNeedMore: () => void,
  ) => {
    const conversation = stores.conversations.get().find((item) => item.id === activeConversationRef.current);
    if (conversation?.provider !== provider) return;
    const convBackendId = conversation.backendConnectionId ?? backendId;
    if (convBackendId !== backendId) return;
    // Keep a conversation's saved non-pinned model intact when the initial
    // response deferred extra gateway models; load the rest to resolve it.
    if (hasMore && conversation.model && models && !models.some((item) => item.id === conversation.model)) {
      onNeedMore();
      return;
    }
    const selection = resolveRememberedProviderSelection(
      convBackendId,
      provider,
      conversation.model,
      conversation.reasoningEffort,
      models,
    );
    if (selection.model && (selection.model !== conversation.model || selection.reasoningEffort !== conversation.reasoningEffort)) {
      setConversations((current) => current.map((item) => item.id === conversation.id ? {
        ...item,
        model: selection.model,
        reasoningEffort: selection.reasoningEffort,
      } : item));
    }
    if (selection.model) {
      rememberProviderModelSelection(
        convBackendId,
        provider,
        selection.model,
        selection.reasoningEffort,
      );
    }
  }, [activeConversationRef, rememberProviderModelSelection, resolveRememberedProviderSelection, setConversations, stores]);

  const loadMoreProviderModels = useCallback((provider: ProviderKind, targetBackendId?: string | null): Promise<void> => {
    const backendId = targetBackendId || activeBackendConnectionId;
    const workspacePath = activeWorkspace?.path || settings.defaultWorkspacePath;
    if (!workspacePath) return Promise.resolve();
    const backendSettings = settingsForBackend(backendId);
    const cacheKey = modelCatalogCacheKey(
      backendId,
      provider,
      workspacePath,
      backendSettings.serverUrl,
      backendSettings.deviceSecret,
    );
    const existing = loadingMoreRef.current.get(cacheKey);
    if (existing) return existing;
    setProviderModelsMetaByBackend((current) => ({
      ...current,
      [backendId]: {
        ...current[backendId],
        [provider]: { hasMore: current[backendId]?.[provider]?.hasMore ?? true, loadingMore: true },
      },
    }));
    const api = backendApi(backendSettings);
    const task = (async () => {
      try {
        const fetched = await api.listProviderModels(provider, workspacePath, { includeMore: true });
        if (!fetched) return;
        modelCatalogCacheRef.current.set(cacheKey, fetched);
        setProviderModelsByBackend((current) => {
          const next = { ...current, [backendId]: { ...current[backendId], [provider]: fetched.models } };
          providerModelsByBackendRef.current = next;
          return next;
        });
        setProviderModelsMetaByBackend((current) => ({
          ...current,
          [backendId]: {
            ...current[backendId],
            [provider]: { hasMore: Boolean(fetched.hasMoreModels), loadingMore: false },
          },
        }));
        applyCatalogSelection(backendId, provider, fetched.models, Boolean(fetched.hasMoreModels), () => {});
      } catch (error) {
        console.warn(`${provider} load more models failed`, error);
        setProviderModelsMetaByBackend((current) => ({
          ...current,
          [backendId]: {
            ...current[backendId],
            [provider]: { hasMore: current[backendId]?.[provider]?.hasMore ?? true, loadingMore: false },
          },
        }));
      } finally {
        loadingMoreRef.current.delete(cacheKey);
      }
    })();
    loadingMoreRef.current.set(cacheKey, task);
    return task;
  }, [activeBackendConnectionId, activeWorkspace?.path, applyCatalogSelection, modelCatalogCacheRef, providerModelsByBackendRef, setProviderModelsByBackend, setProviderModelsMetaByBackend, settings.defaultWorkspacePath, settingsForBackend]);

  useEffect(() => {
    if (!hydrated || !activeWorkspace?.path || v2Providers.length === 0) return;
    const backendId = activeBackendConnectionId;
    const api = backendApi(settings);
    const scope = JSON.stringify([backendId, activeWorkspace.path, settings.serverUrl, settings.deviceSecret]);
    if (modelDiscoveryRef.current.scope !== scope) modelDiscoveryRef.current = emptyDiscoveryProgress(scope);
    const progress = modelDiscoveryRef.current;
    const stale = () => modelDiscoveryRef.current !== progress;
    void Promise.all(v2Providers.filter((item) => (
      item.available && !progress.loaded.has(item.id) && !progress.pending.has(item.id)
    )).map(async (provider) => {
      progress.pending.add(provider.id);
      const cacheKey = modelCatalogCacheKey(backendId, provider.id, activeWorkspace.path, settings.serverUrl, settings.deviceSecret);
      const result = await modelCatalogCacheRef.current.getOrFetch(cacheKey, async () => {
        const fetched = await retryWithDelays(() => discoveryLimit(() => (
          stale() ? Promise.reject(new Error('model discovery scope changed')) : api.listProviderModels(provider.id, activeWorkspace.path)
        )), {
          delaysMs: MODEL_DISCOVERY_RETRY_DELAYS_MS,
          isCancelled: stale,
          onGiveUp: (error) => console.warn(`${provider.id} model discovery failed`, error),
        });
        if (!fetched) throw new Error('model discovery unavailable');
        return fetched;
      }).catch(() => null).finally(() => progress.pending.delete(provider.id));
      // Keep the descriptor models while live discovery is unavailable.
      if (!result || stale()) return;
      progress.loaded.add(provider.id);
      setProviderModelsByBackend((current) => {
        const next = { ...current, [backendId]: { ...current[backendId], [provider.id]: result.models } };
        providerModelsByBackendRef.current = next;
        return next;
      });
      const hasMore = Boolean(result.hasMoreModels);
      setProviderModelsMetaByBackend((current) => ({
        ...current,
        [backendId]: {
          ...current[backendId],
          [provider.id]: { hasMore, loadingMore: false },
        },
      }));
      applyCatalogSelection(backendId, provider.id, result.models, hasMore, () => {
        void loadMoreProviderModels(provider.id, backendId);
      });
    }));
  }, [activeBackendConnectionId, activeWorkspace?.path, applyCatalogSelection, connectionEpoch, hydrated, loadMoreProviderModels, modelDiscoveryNonce, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl, v2Providers]);
  useEffect(() => {
    if (!hydrated || !activeWorkspace?.path || v2Providers.length === 0) return;
    const backendId = activeBackendConnectionId;
    const api = backendApi(settings);
    const scope = JSON.stringify([backendId, activeWorkspace.path, settings.serverUrl, settings.deviceSecret]);
    if (commandDiscoveryRef.current.scope !== scope) commandDiscoveryRef.current = emptyDiscoveryProgress(scope);
    const progress = commandDiscoveryRef.current;
    const stale = () => commandDiscoveryRef.current !== progress;
    void Promise.all(v2Providers.filter((item) => (
      item.available && !progress.loaded.has(item.id) && !progress.pending.has(item.id)
    )).map(async (provider) => {
      progress.pending.add(provider.id);
      try {
        const cacheKey = commandCatalogCacheKey(backendId, provider.id, activeWorkspace.path, '', '', undefined, settings.serverUrl, settings.deviceSecret);
        const result = await commandCatalogCacheRef.current.getOrFetch(cacheKey, async () => {
          const fetched = await discoveryLimit(async () => (stale() ? null : api.listProviderCommands(provider.id, activeWorkspace.path)));
          if (!fetched) throw new Error('command discovery scope changed');
          return fetched;
        });
        if (result && !stale()) {
          progress.loaded.add(provider.id);
          setProviderCommandsByBackend((current) => ({
            ...current,
            [backendId]: { ...current[backendId], [provider.id]: result.commands },
          }));
        }
      } catch {
        // Keep the last successful command catalog while the backend recovers.
      } finally {
        progress.pending.delete(provider.id);
      }
    }));
  }, [activeBackendConnectionId, activeWorkspace?.path, connectionEpoch, hydrated, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl, v2Providers]);
  const activeConversation = useMemo(
    () => conversations.find((item) => item.id === activeConversationId) ?? null,
    [activeConversationId, conversations],
  );
  // A conversation's command catalog depends on its backend, workspace,
  // provider, native session and runtime (Pi extensions add commands).
  const providerRuntimes = useStoreSelector(stores.runtime, (runtimes) => {
    const next: Record<string, ConversationRuntime['providerRuntime']> = {};
    for (const [localId, state] of Object.entries(runtimes)) if (state.providerRuntime) next[localId] = state.providerRuntime;
    return next;
  }, sameRecordValues);
  const providerCommandContext = useCallback((conversationId: string) => {
    const conversation = conversations.find(item => item.id === conversationId);
    if (!conversation?.provider) return;
    const workspace = workspaces.find(item => item.id === conversation.workspaceId);
    if (!workspace) return;
    const runtime = providerRuntimes[conversationId];
    return { backend: `${activeBackendConnectionId}:${settings.serverUrl}`, workspace: workspace.path,
      provider: conversation.provider, conversationId: conversation.v2ConversationId,
      runtimeId: runtime?.runtimeId, runtimeStatus: runtime?.status, commandEpoch: commandEpochs[conversationId] };
  }, [conversations, workspaces, providerRuntimes, activeBackendConnectionId, settings.serverUrl, commandEpochs]);
  const getProviderCommandCatalog = useCallback((conversationId: string) => {
    const context = providerCommandContext(conversationId);
    const catalog = context && providerCommandCatalogs[commandContextKey(context)];
    return catalog || undefined;
  }, [providerCommandContext, providerCommandCatalogs]);
  const activeCommandContext = activeConversation && providerCommandContext(activeConversation.id);
  const activeCommandKey = activeCommandContext ? commandContextKey(activeCommandContext) : '';
  useEffect(() => {
    if (!hydrated || !activeCommandKey) return;
    const context = parseCommandContextKey(activeCommandKey);
    if (!context) return;
    const cacheKey = commandCatalogCacheKey(
      activeBackendConnectionId,
      context.provider,
      context.workspace,
      context.conversationId || '',
      context.runtimeId || '',
      context.commandEpoch,
      settings.serverUrl,
      settings.deviceSecret,
    );
    const cached = commandCatalogCacheRef.current.get(cacheKey);
    if (cached) {
      setProviderCommandCatalogs(current => {
        const existing = current[activeCommandKey];
        if (existing?.status === 'ready' && existing.commands === cached.commands && existing.source === cached.catalogSource) return current;
        return {
          ...current,
          [activeCommandKey]: { contextKey: activeCommandKey, status: 'ready', commands: cached.commands, source: cached.catalogSource },
        };
      });
      return;
    }
    let cancelled = false;
    setProviderCommandCatalogs(current => ({ ...current,
      [activeCommandKey]: { contextKey: activeCommandKey, status: 'loading', commands: [] } }));
    const api = backendApi(settings);
    void commandCatalogCacheRef.current
      .getOrFetch(cacheKey, () => api.listProviderCommands(context.provider as ProviderKind, context.workspace, context.conversationId || undefined))
      .then(result => {
        if (!cancelled) setProviderCommandCatalogs(current => ({ ...current,
          [activeCommandKey]: { contextKey: activeCommandKey, status: 'ready', commands: result.commands, source: result.catalogSource } }));
      }).catch((error: unknown) => {
        if (!cancelled) setProviderCommandCatalogs(current => ({ ...current,
          [activeCommandKey]: { contextKey: activeCommandKey, status: 'error', commands: [],
            error: error instanceof Error ? error.message : t('sess.commandCatalogFailed') } }));
      });
    return () => { cancelled = true; };
  }, [activeBackendConnectionId, hydrated, activeCommandKey, commandCatalogRevision, settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Side chats load the catalog of their context once (and reload on explicit refresh);
  // the active one above refreshes on every switch (backed by the 60 s TTL + dedupe cache).
  const providerCommandCatalogsRef = useRef(providerCommandCatalogs);
  providerCommandCatalogsRef.current = providerCommandCatalogs;
  const pinnedCommandRevisionRef = useRef(commandCatalogRevision);
  const pinnedCommandKeys = [...new Set(pinnedConversations.ids.flatMap((id) => {
    const context = providerCommandContext(id);
    return context ? [commandContextKey(context)] : [];
  }))].filter((key) => key !== activeCommandKey).sort().join('\n');
  useEffect(() => {
    const forcedRefresh = pinnedCommandRevisionRef.current !== commandCatalogRevision;
    pinnedCommandRevisionRef.current = commandCatalogRevision;
    if (!hydrated || !pinnedCommandKeys) return;
    let cancelled = false;
    const api = backendApi(settings);
    for (const key of pinnedCommandKeys.split('\n')) {
      if (!forcedRefresh && providerCommandCatalogsRef.current[key]) continue;
      const context = parseCommandContextKey(key);
      if (!context) continue;
      const cacheKey = commandCatalogCacheKey(
        activeBackendConnectionId,
        context.provider,
        context.workspace,
        context.conversationId || '',
        context.runtimeId || '',
        context.commandEpoch,
        settings.serverUrl,
        settings.deviceSecret,
      );
      const cached = commandCatalogCacheRef.current.get(cacheKey);
      if (cached) {
        setProviderCommandCatalogs(current => {
          const existing = current[key];
          if (existing?.status === 'ready' && existing.commands === cached.commands && existing.source === cached.catalogSource) return current;
          return {
            ...current,
            [key]: { contextKey: key, status: 'ready', commands: cached.commands, source: cached.catalogSource },
          };
        });
        continue;
      }
      setProviderCommandCatalogs(current => ({ ...current, [key]: { contextKey: key, status: 'loading', commands: [] } }));
      void commandCatalogCacheRef.current
        .getOrFetch(cacheKey, () => api.listProviderCommands(context.provider as ProviderKind, context.workspace, context.conversationId || undefined))
        .then(result => {
          if (!cancelled) setProviderCommandCatalogs(current => ({ ...current,
            [key]: { contextKey: key, status: 'ready', commands: result.commands, source: result.catalogSource } }));
        }).catch((error: unknown) => {
          if (!cancelled) setProviderCommandCatalogs(current => ({ ...current,
            [key]: { contextKey: key, status: 'error', commands: [],
              error: error instanceof Error ? error.message : t('sess.commandCatalogFailed') } }));
        });
    }
    return () => { cancelled = true; };
  }, [activeBackendConnectionId, hydrated, pinnedCommandKeys, commandCatalogRevision, settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);

  return {
    activeConversation,
    getProviderCommandCatalog,
    loadMoreProviderModels,
    refreshCapabilityCatalog,
  };
}

export type ProviderCatalog = ReturnType<typeof useProviderCatalog>;
