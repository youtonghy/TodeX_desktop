import { useCallback, useEffect, useMemo, useRef } from 'react';
import { loadJson, loadSecret, removeSecret, saveJson, saveSecret } from '../../lib/storage';
import { ACTIVE_SELECTION_STORAGE_KEY, BACKEND_CONNECTIONS_STORAGE_KEY, backendApi, backendFetch, cancelMessageTask, type ConversationRecord, CONVERSATIONS_STORAGE_KEY, conversationsForWorkspaceSnapshot, createDefaultConversation, createNoneWorkspace, createSessionId, defaultSettings, DEVICE_ORIGIN_STORAGE_KEY, DEVICE_SECRET_STORAGE_KEY, EXPERIMENTAL_FEATURES_STORAGE_KEY, type ExperimentalFeatureSettings, fromPersistedSettings, isNoneWorkspaceId, isPrivateConversation, isV2Conversation, JSON_SAVE_DEBOUNCE_MS, MAX_TIMELINE_ITEMS, MAX_USAGE_RECORDS, MAX_WORKSPACE_TOMBSTONES, MENTION_HISTORY_STORAGE_KEY, normalizeBackendConnectionProfile, normalizeExperimentalFeatures, normalizeProviderModelPreferences, normalizeUsageRecords, type PersistedSettings, profileFromSettings, PROVIDER_MODEL_PREFERENCES_STORAGE_KEY, readBackendError, SETTINGS_STORAGE_KEY, TIMELINE_STORAGE_KEY, type TimelineEntry, toPersistedSettings, USAGE_RECORDS_STORAGE_KEY, withNoneWorkspace, WORKSPACE_SYNC_DEBOUNCE_MS, WORKSPACE_TOMBSTONES_STORAGE_KEY, workspaceForConversation, type WorkspaceMentionHistory, WORKSPACES_STORAGE_KEY, workspaceSyncPayloadEquals } from '../helpers';
import { pruneSentAttachmentRecords, restoreSentAttachmentRecords, type SentAttachmentRecord, storedSentAttachmentRecords } from '../sentAttachments';
import { SENT_ATTACHMENTS_STORAGE_KEY } from '../sessionInternals';
import { persistableConversations, privateConversationIds, withoutPrivateEntries } from '../privateConversations';
import { t } from '../../i18n';
import { LocalAdapterState, normalizeReasoningEffort, normalizeServerUrl, normalizeThreadId, normalizeWorkspacePath, normalizeWorkspaceTombstone, parseWorkspaceSyncDeleted, parseWorkspaceSyncRejected, parseWorkspaceSyncResponse, prepareWorkspaceSyncPayload, remapWorkspaceScopedRecords, WorkspaceRecord, type WorkspaceSyncRejection, type WorkspaceTombstone } from '@todex/protocol/todex';
import { type BackendConnectionProfile, normalizeBackendLabelColor } from '../backendColors';
import { credentialMatchesOrigin } from '@todex/protocol/connectionProbe';
import { platform } from '../../platform';
import { readSequenceOf } from '@todex/protocol/readPositions';
import { dropBackendRecords, ipcDaemonConflicts, isStandbyProfile, moveBackendRecords, ownerBackendId, sshPasswordDonors, strandedProfileHeirs, tagLegacyBackendRecords } from '../backendRouting';
import { isIpcServerUrl } from '@todex/protocol/ipcServerUrl';
import { parseWorkspaceTreeResponse, workspaceTreeEquals } from '@todex/protocol/workspaceTree';
import { applyRemoteWorkspaceTree, getStoredWorkspaceTree, removeWorkspacesFromStoredTree, subscribeWorkspaceTreeChanges } from '../workspaceTreeStore';
import { flagWorkspaceMissing, mergeWorkspaceDirectory } from '../workspaceDirectorySync';
import { configureKanbanRouting, configureKanbanSync, syncKanbanTasksFromBackend } from '../kanbanTasks';
import { copySshPasswords } from '../../lib/sshPasswordStore';
import type { SessionCore } from '../useSessionCore';

export type UseSessionPersistenceDeps = {
  core: SessionCore;
};

export function useSessionPersistence({ core }: UseSessionPersistenceDeps) {
  const {
    activeBackendConnectionId,
    activeConversationId,
    activeConversationRef,
    activeWorkspaceId,
    activeWorkspaceRef,
    backendConnections,
    backendConnectionsRef,
    backendEndpointsKey,
    closeSocket,
    conversationEventBatcherRef,
    conversationListUpdateTimersRef,
    conversations,
    experimentalFeatures,
    hydrated,
    linkStatusByBackend,
    linksRef,
    mentionHistory,
    noWorkspaceBackendId,
    noWorkspaceBackendIdRef,
    pendingJsonSavesRef,
    pendingServerEventFrameRef,
    pendingServerEventsRef,
    pendingSocketFrameDrainRef,
    pendingSocketFramesRef,
    profileFor,
    providerModelPreferences,
    providerModelPreferencesRef,
    refreshConversationList,
    sentAttachmentRecordsRef,
    setActiveConversationId,
    setActiveWorkspaceId,
    setAutoConnectEnabled,
    setBackendConnections,
    setConversations,
    setExperimentalFeatures,
    setHydrated,
    setLastError,
    setMentionHistory,
    setNoneBackendSelection,
    setPreferences,
    setProviderModelPreferences,
    setSentAttachmentRecords,
    setTimeline,
    setUsageRecords,
    setWorkspaceTombstones,
    setWorkspaces,
    settings,
    stores,
    thinkingConversations,
    thinkingConversationsRef,
    turnIds,
    turnIdsRef,
    usageRecords,
    v2Providers,
    v2ProvidersRef,
    workspaceBackendSkipNextSaveRef,
    workspaceMissingNotifiedRef,
    workspaceTombstones,
    workspaces,
    workspacesEtagRef,
  } = core;

  const flushJsonSave = useCallback((key?: string) => {
    const entries = key
      ? Array.from(pendingJsonSavesRef.current.entries()).filter(([entryKey]) => entryKey === key)
      : Array.from(pendingJsonSavesRef.current.entries());

    for (const [entryKey, pending] of entries) {
      clearTimeout(pending.timeoutId);
      pendingJsonSavesRef.current.delete(entryKey);
      void saveJson(entryKey, pending.value).catch((error: unknown) => {
        console.warn('sessionPersistence: save failed', entryKey, error);
      });
    }
  }, []);
  const scheduleJsonSave = useCallback(<T,>(key: string, value: T, delayMs = JSON_SAVE_DEBOUNCE_MS) => {
    const previous = pendingJsonSavesRef.current.get(key);
    if (previous) {
      clearTimeout(previous.timeoutId);
    }

    const timeoutId = setTimeout(() => {
      const pending = pendingJsonSavesRef.current.get(key);
      if (!pending || pending.timeoutId !== timeoutId) {
        return;
      }
      pendingJsonSavesRef.current.delete(key);
      void saveJson(key, pending.value).catch((error: unknown) => {
        console.warn('sessionPersistence: save failed', key, error);
      });
    }, delayMs);

    pendingJsonSavesRef.current.set(key, { timeoutId, value });
  }, []);
  const updateSentAttachmentRecords = useCallback((next: SentAttachmentRecord[]) => {
    const pruned = pruneSentAttachmentRecords(next);
    sentAttachmentRecordsRef.current = pruned;
    setSentAttachmentRecords(pruned);
    // Only which messages had attachments is stored; their text, names and
    // previews stay in memory and come back from the encrypted history.
    // Private conversations store nothing.
    scheduleJsonSave(SENT_ATTACHMENTS_STORAGE_KEY, storedSentAttachmentRecords(withoutPrivateEntries(pruned, privateConversationIds(stores.conversations.get()))));
  }, [scheduleJsonSave]);
  useEffect(() => {
    return () => {
      flushJsonSave();
      conversationEventBatcherRef.current?.discard();
      pendingServerEventsRef.current = [];
      if (pendingServerEventFrameRef.current !== null) {
        cancelMessageTask(pendingServerEventFrameRef.current);
        pendingServerEventFrameRef.current = null;
      }
      pendingSocketFramesRef.current = [];
      if (pendingSocketFrameDrainRef.current !== null) {
        cancelMessageTask(pendingSocketFrameDrainRef.current);
        pendingSocketFrameDrainRef.current = null;
      }
      for (const timer of conversationListUpdateTimersRef.current.values()) clearTimeout(timer);
      conversationListUpdateTimersRef.current.clear();
    };
  }, [flushJsonSave]);
  useEffect(() => {
    const onHide = () => flushJsonSave();
    window.addEventListener('blur', onHide);
    window.addEventListener('beforeunload', onHide);
    return () => {
      window.removeEventListener('blur', onHide);
      window.removeEventListener('beforeunload', onHide);
    };
  }, [flushJsonSave]);
  /** Device keys live in the platform's secure key store; a failed read or
   * write is shown instead of silently dropping the key. */
  const reportSecretStoreError = useCallback((error: unknown) => {
    console.error('[storage] device key store failed', error);
    setLastError(error instanceof Error ? error.message : t('sess.credentialSaveFailed'));
  }, []);
  useEffect(() => {
    let alive = true;
    let retrying = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;
    const loadSecretOrReport = (key: string) => loadSecret(key).catch((error: unknown) => {
      if (alive) reportSecretStoreError(error);
      return '';
    });
    const hydrate = async () => {
      if (!alive || retrying) return;
      retrying = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      try {
        const [
          storedSettings,
          storedWorkspaces,
          storedConversations,
          storedTimeline,
          storedSentAttachments,
          storedActiveSelection,
          storedMentionHistory,
          storedExperimentalFeatures,
          storedUsageRecords,
          storedBackendConnections,
          storedProviderModelPreferences,
          storedWorkspaceTombstones,
          storedDeviceSecret,
          storedDeviceOrigin,
        ] = await Promise.all([
          loadJson<PersistedSettings | null>(SETTINGS_STORAGE_KEY, null, { strict: true }),
          loadJson<WorkspaceRecord[]>(WORKSPACES_STORAGE_KEY, [], { strict: true }),
          loadJson<ConversationRecord[]>(CONVERSATIONS_STORAGE_KEY, [], { strict: true }),
          loadJson<TimelineEntry[]>(TIMELINE_STORAGE_KEY, [], { strict: true }),
          loadJson<unknown>(SENT_ATTACHMENTS_STORAGE_KEY, [], { strict: true }),
          loadJson<{ workspaceId?: string; conversationId?: string; noneBackendId?: string } | null>(ACTIVE_SELECTION_STORAGE_KEY, null, { strict: true }),
          loadJson<WorkspaceMentionHistory[]>(MENTION_HISTORY_STORAGE_KEY, [], { strict: true }),
          loadJson<Partial<ExperimentalFeatureSettings> | null>(EXPERIMENTAL_FEATURES_STORAGE_KEY, null, { strict: true }),
          loadJson<unknown>(USAGE_RECORDS_STORAGE_KEY, [], { strict: true }),
          loadJson<BackendConnectionProfile[]>(BACKEND_CONNECTIONS_STORAGE_KEY, [], { strict: true }),
          loadJson<unknown>(PROVIDER_MODEL_PREFERENCES_STORAGE_KEY, {}, { strict: true }),
          loadJson<unknown>(WORKSPACE_TOMBSTONES_STORAGE_KEY, [], { strict: true }),
          loadSecretOrReport(DEVICE_SECRET_STORAGE_KEY),
          loadSecretOrReport(DEVICE_ORIGIN_STORAGE_KEY),
        ]);

        if (!alive) {
          return;
        }

      const nextSettings = fromPersistedSettings(
        storedSettings,
        credentialMatchesOrigin(storedDeviceOrigin, storedSettings?.serverUrl || defaultSettings.serverUrl) ? storedDeviceSecret : '',
      );
      nextSettings.serverUrl = normalizeServerUrl(nextSettings.serverUrl);
      const storedProfiles = (storedBackendConnections as unknown[]).map(normalizeBackendConnectionProfile).filter((profile): profile is BackendConnectionProfile => Boolean(profile));
      const hydratedProfiles = storedProfiles.length ? await Promise.all(storedProfiles.map(async (profile) => ({ ...profile, deviceSecret: (await loadSecretOrReport(`${DEVICE_SECRET_STORAGE_KEY}.${profile.id}`)) || (profile.id === 'default-backend' ? nextSettings.deviceSecret : '') }))) : [];
      const unmanagedProfiles = hydratedProfiles.length ? hydratedProfiles : [profileFromSettings(nextSettings)];
      // A self-hosted deployment pins the backend list; keys of the profiles
      // it drops are forgotten.
      const deployment = platform.deployment;
      const profiles = deployment
        ? deployment.profiles(hydratedProfiles, profileFromSettings(nextSettings))
        : unmanagedProfiles;
      if (deployment) {
        const kept = new Set(profiles.map((profile) => profile.id));
        for (const profile of storedProfiles) {
          if (!kept.has(profile.id)) void removeSecret(`${DEVICE_SECRET_STORAGE_KEY}.${profile.id}`).catch(reportSecretStoreError);
        }
        nextSettings.serverUrl = profiles[0].serverUrl;
      }
      const normalizedWorkspaces = withNoneWorkspace(storedWorkspaces, () => createNoneWorkspace(nextSettings)).map((workspace) => ({
        ...workspace,
        reasoningEffort: normalizeReasoningEffort(workspace.reasoningEffort),
        threadId: '',
        localAdapterState: 'idle' as LocalAdapterState,
      }));
      const existingWorkspaceIds = new Set(normalizedWorkspaces.map((workspace) => workspace.id));
      const seenSessionIds = new Set<string>();
      const seenThreadIds = new Set<string>();
      // Conversations of the removed local Codex path with anything to show
      // stay as read-only history; empty drafts get an agent when opened.
      const conversationsWithHistory = new Set(storedTimeline.map((entry) => entry.conversationId).filter(Boolean));
      const normalizedConversations =
        storedConversations.length > 0
          ? storedConversations
              .filter((conversation) => existingWorkspaceIds.has(conversation.workspaceId))
              .map((conversation) => {
                const workspace = normalizedWorkspaces.find((item) => item.id === conversation.workspaceId);
                const sessionSeed = workspace ? `${workspace.name}_${conversation.title}` : conversation.title;
                let sessionId = conversation.sessionId || createSessionId(sessionSeed);
                if (seenSessionIds.has(sessionId)) {
                  sessionId = createSessionId(sessionSeed);
                }
                seenSessionIds.add(sessionId);

                let threadId = normalizeThreadId(conversation.threadId);
                if (threadId && seenThreadIds.has(threadId)) {
                  threadId = '';
                }
                if (threadId) {
                  seenThreadIds.add(threadId);
                }

                const legacyCodex = !isV2Conversation(conversation) && (conversation.legacyCodex === true
                  || Boolean(normalizeThreadId(conversation.threadId)) || Boolean(conversation.preview?.trim())
                  || conversationsWithHistory.has(conversation.id));
                return {
                  ...conversation,
                  ...(legacyCodex ? { legacyCodex: true } : {}),
                  sessionId,
                  threadId,
                  preview: conversation.preview || '',
                  nativeStatus: conversation.nativeStatus || '',
                  archived: conversation.archived === true,
                  localAdapterState: 'idle' as LocalAdapterState,
                  mode: (conversation.mode === 'plan' || conversation.mode === 'smart' ? conversation.mode : 'implement') as ConversationRecord['mode'],
                  smartPhase: (conversation.mode === 'smart' ? (conversation.smartPhase === 'execute' ? 'execute' : 'plan') : undefined) as ConversationRecord['smartPhase'],
                  smartPhaseSequence: conversation.mode === 'smart' && typeof conversation.smartPhaseSequence === 'number'
                    && Number.isFinite(conversation.smartPhaseSequence) ? conversation.smartPhaseSequence : undefined,
                  goalStatus: conversation.goalStatus || '',
                  goalObjective: conversation.goalObjective || '',
                  // Records predating read tracking start out as read so the
                  // upgrade does not light up every stored conversation.
                  lastReadAt: typeof conversation.lastReadAt === 'number' && Number.isFinite(conversation.lastReadAt)
                    ? conversation.lastReadAt
                    : Date.now(),
                  readSequence: readSequenceOf(conversation.readSequence),
                  labelColor: normalizeBackendLabelColor(conversation.labelColor),
                };
              })
          : normalizedWorkspaces.map((workspace) => createDefaultConversation(workspace));
      const storedConversation = normalizedConversations.find((conversation) => conversation.id === storedActiveSelection?.conversationId);
      const storedWorkspace = normalizedWorkspaces.find((workspace) => workspace.id === storedActiveSelection?.workspaceId);
      const firstWorkspaceId = storedConversation?.workspaceId ?? storedWorkspace?.id ?? normalizedWorkspaces[0]?.id ?? '';
      const firstConversationId =
        storedConversation?.id ?? normalizedConversations.find((conversation) => conversation.workspaceId === firstWorkspaceId)?.id ?? '';

      const loadedTombstones = (Array.isArray(storedWorkspaceTombstones) ? storedWorkspaceTombstones : [])
        .map(normalizeWorkspaceTombstone)
        .filter((item): item is WorkspaceTombstone => Boolean(item))
        .slice(0, MAX_WORKSPACE_TOMBSTONES);
      // Untagged records predate parallel connections and belonged to the
      // backend that was active then: the one owning the restored workspace,
      // otherwise the profile the persisted settings point at. Enabled
      // profiles come first: the sidebar lists no disabled one (a group
      // standby, say, which carries no data), so its records would hide.
      const restoredWorkspace = normalizedWorkspaces.find((workspace) => workspace.id === firstWorkspaceId);
      const enabledProfiles = profiles.filter((profile) => !profile.disabled);
      const legacyCandidates = enabledProfiles.length ? enabledProfiles : profiles;
      const legacyProfile = legacyCandidates.find((profile) => profile.id === restoredWorkspace?.backendConnectionId)
        ?? legacyCandidates.find((profile) => profile.serverUrl === nextSettings.serverUrl)
        ?? legacyCandidates[0];
      const tagged = tagLegacyBackendRecords({
        workspaces: normalizedWorkspaces,
        conversations: normalizedConversations,
        tombstones: loadedTombstones,
      }, legacyProfile?.id ?? '');
      // Profiles saved while an IPC profile and a TCP profile of the same
      // daemon were both enabled list its records twice: the IPC profile
      // takes over before the first render (useIpcDaemonConflicts covers
      // later changes, and loopback profiles matched by address).
      let resolvedProfiles = profiles;
      let records: Pick<typeof tagged, 'workspaces' | 'conversations' | 'tombstones'> = tagged;
      let restoredWorkspaceId = firstWorkspaceId;
      let restoredConversationId = firstConversationId;
      let restoredNoneBackendId = typeof storedActiveSelection?.noneBackendId === 'string' ? storedActiveSelection.noneBackendId : '';
      for (const { loserId, winnerId } of ipcDaemonConflicts(profiles, isIpcServerUrl)) {
        const moved = moveBackendRecords(records, loserId, winnerId);
        records = moved;
        restoredConversationId = moved.conversationIds.get(restoredConversationId) ?? restoredConversationId;
        if (restoredNoneBackendId === loserId) restoredNoneBackendId = winnerId;
        resolvedProfiles = resolvedProfiles.map((profile) => (profile.id === loserId ? { ...profile, disabled: true } : profile));
      }
      // Records an earlier build left under a disabled profile of a daemon
      // an enabled profile serves go to that profile: the sidebar lists
      // only enabled profiles, so they were hidden.
      for (const { fromId, toId } of strandedProfileHeirs(resolvedProfiles, isIpcServerUrl)) {
        const moved = moveBackendRecords(records, fromId, toId);
        records = moved;
        restoredConversationId = moved.conversationIds.get(restoredConversationId) ?? restoredConversationId;
        if (restoredNoneBackendId === fromId) restoredNoneBackendId = toId;
      }
      // Records of a removed profile (an earlier build kept them, listed
      // apart in the sidebar) leave this device; the daemon keeps them. Only
      // against a stored list: the fallback profile stands for none.
      const profileIds = new Set(resolvedProfiles.map((profile) => profile.id));
      if (storedProfiles.length || deployment) {
        const dropped = dropBackendRecords(records, (backendId) => !profileIds.has(backendId));
        const listed = (workspaces: readonly { id: string }[]) => workspaces.some((workspace) => workspace.id === restoredWorkspaceId);
        if (listed(records.workspaces) && !listed(dropped.workspaces)) {
          restoredWorkspaceId = dropped.workspaces[0]?.id ?? '';
          restoredConversationId = '';
        }
        records = dropped;
        if (dropped.conversationIds.has(restoredConversationId)) restoredConversationId = '';
      }
      setPreferences(nextSettings);
      setBackendConnections(resolvedProfiles);
      setWorkspaces(records.workspaces);
      setWorkspaceTombstones(records.tombstones);
      setConversations(records.conversations);
      setTimeline(storedTimeline.slice(0, MAX_TIMELINE_ITEMS));
      const { records: attachmentRecords, hadContent } = restoreSentAttachmentRecords(storedSentAttachments);
      sentAttachmentRecordsRef.current = attachmentRecords;
      setSentAttachmentRecords(attachmentRecords);
      // Older builds stored prompt text and previews here: overwrite them.
      if (hadContent) void saveJson(SENT_ATTACHMENTS_STORAGE_KEY, storedSentAttachmentRecords(attachmentRecords)).catch(() => undefined);
      setMentionHistory(storedMentionHistory);
      setExperimentalFeatures(normalizeExperimentalFeatures(storedExperimentalFeatures));
      setUsageRecords(normalizeUsageRecords(storedUsageRecords));
      const normalizedProviderModelPreferences = normalizeProviderModelPreferences(storedProviderModelPreferences);
      providerModelPreferencesRef.current = normalizedProviderModelPreferences;
      setProviderModelPreferences(normalizedProviderModelPreferences);
      setActiveWorkspaceId(restoredWorkspaceId);
      setActiveConversationId(restoredConversationId);
      setNoneBackendSelection(restoredNoneBackendId);
      // Where another program signs for this client, no pairing comes first.
      setAutoConnectEnabled(hydratedProfiles.length > 0 || Boolean(storedSettings?.serverUrl?.trim()) || Boolean(platform.deviceIds));
      window.removeEventListener('focus', onFocusRetry);
      setHydrated(true);
      } catch (error) {
        // Store read failed (e.g. transient disk error): stay unhydrated so
        // auto-save effects never write defaults over the real store file, and
        // retry reading once storage recovers.
        if (!alive) return;
        console.error('[storage] initial settings hydration failed; keeping auto-save paused', error);
        setLastError(error instanceof Error ? error.message : String(error));
        retryAttempt += 1;
        const delayMs = Math.min(10_000, 1_500 * retryAttempt);
        retryTimer = setTimeout(() => { void hydrate(); }, delayMs);
      } finally {
        retrying = false;
      }
    };
    const onFocusRetry = () => { void hydrate(); };
    window.addEventListener('focus', onFocusRetry);
    void hydrate();

    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('focus', onFocusRetry);
      for (const backendId of linksRef.current.keys()) closeSocket(backendId, false);
    };
  }, [closeSocket, reportSecretStoreError]);
  useEffect(() => {
    activeWorkspaceRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);
  useEffect(() => {
    activeConversationRef.current = activeConversationId;
  }, [activeConversationId]);
  useEffect(() => {
    v2ProvidersRef.current = v2Providers;
  }, [v2Providers]);
  useEffect(() => {
    turnIdsRef.current = turnIds;
  }, [turnIds]);
  useEffect(() => {
    thinkingConversationsRef.current = thinkingConversations;
  }, [thinkingConversations]);
  useEffect(() => {
    providerModelPreferencesRef.current = providerModelPreferences;
  }, [providerModelPreferences]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    void saveJson(SETTINGS_STORAGE_KEY, toPersistedSettings(settings)).catch((error: unknown) => {
      console.warn('sessionPersistence: save failed', SETTINGS_STORAGE_KEY, error);
    });
    saveSecret(DEVICE_SECRET_STORAGE_KEY, settings.deviceSecret).catch(reportSecretStoreError);
    saveSecret(DEVICE_ORIGIN_STORAGE_KEY, settings.deviceSecret ? normalizeServerUrl(settings.serverUrl) : '').catch(reportSecretStoreError);
  }, [hydrated, reportSecretStoreError, settings]);
  useEffect(() => {
    if (hydrated) {
      void saveJson(BACKEND_CONNECTIONS_STORAGE_KEY, backendConnections.map(({ deviceSecret: _deviceSecret, ...profile }) => profile)).catch((error: unknown) => {
        console.warn('sessionPersistence: save failed', BACKEND_CONNECTIONS_STORAGE_KEY, error);
      });
      for (const profile of backendConnections) saveSecret(`${DEVICE_SECRET_STORAGE_KEY}.${profile.id}`, profile.deviceSecret).catch(reportSecretStoreError);
    }
  }, [backendConnections, hydrated, reportSecretStoreError]);
  useEffect(() => {
    if (hydrated) {
      void saveJson(PROVIDER_MODEL_PREFERENCES_STORAGE_KEY, providerModelPreferences).catch((error: unknown) => {
        console.warn('sessionPersistence: save failed', PROVIDER_MODEL_PREFERENCES_STORAGE_KEY, error);
      });
    }
  }, [hydrated, providerModelPreferences]);
  useEffect(() => {
    if (hydrated) {
      void saveJson(WORKSPACE_TOMBSTONES_STORAGE_KEY, workspaceTombstones).catch((error: unknown) => {
        console.warn('sessionPersistence: save failed', WORKSPACE_TOMBSTONES_STORAGE_KEY, error);
      });
    }
  }, [hydrated, workspaceTombstones]);
  // Paths already reported missing, per backend.
  const notifyRejectedWorkspaces = useCallback((backendId: string, rejections: WorkspaceSyncRejection[]) => {
    const keys = new Set(rejections.map((item) => `${backendId}\n${normalizeWorkspacePath(item.path)}`));
    const fresh = rejections.filter((item) => !workspaceMissingNotifiedRef.current.has(`${backendId}\n${normalizeWorkspacePath(item.path)}`));
    workspaceMissingNotifiedRef.current = new Set([
      ...[...workspaceMissingNotifiedRef.current].filter((key) => !key.startsWith(`${backendId}\n`)),
      ...keys,
    ]);
    if (fresh.length > 0) {
      setLastError(t('sess.workspacePathMissing', { paths: fresh.map((item) => item.path).join(', ') }));
    }
  }, []);
  const applyWorkspaceSyncRejections = useCallback(
    (backendId: string, rejections: WorkspaceSyncRejection[]) => {
      notifyRejectedWorkspaces(backendId, rejections);
      const missingKeys = new Set(rejections.map((item) => normalizeWorkspacePath(item.path)));
      setWorkspaces((current) => {
        const flagged = current.map((workspace) => flagWorkspaceMissing(workspace, missingKeys, backendId));
        if (flagged.every((workspace, index) => workspace === current[index])) {
          return current;
        }
        workspaceBackendSkipNextSaveRef.current.add(backendId);
        return flagged;
      });
    },
    [notifyRejectedWorkspaces],
  );
  const workspaceTreeSupportRef = useRef(new Map<string, boolean>());
  /** Push the workspaces (and persisted BigWorkspace tree when supported) of one backend to it. */
  const syncWorkspacesToBackend = useCallback(
    async (backendId: string, snapshot: WorkspaceRecord[] = stores.workspaces.get()) => {
      const profile = profileFor(backendId);
      if (!profile) return false;
      workspacesEtagRef.current.delete(backendId);
      try {
        const scoped = snapshot.filter((workspace) =>
          !isNoneWorkspaceId(workspace.id) && workspace.backendConnectionId === backendId);
        const localTree = workspaceTreeSupportRef.current.get(backendId) ? getStoredWorkspaceTree() : null;
        const body = JSON.stringify({
          workspaces: prepareWorkspaceSyncPayload(scoped),
          ...(localTree ? { workspaceTree: localTree } : {}),
        });
        const response = await backendFetch(profile, {
          method: 'PUT',
          path: '/v2/workspaces',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body,
        });
        if (!response.ok) throw await readBackendError(response, t('sess.workspaceSyncFailed'));
        const etag = response.headers.get('etag');
        if (etag) workspacesEtagRef.current.set(backendId, etag);
        const payload = await response.json().catch(() => null);
        applyWorkspaceSyncRejections(backendId, parseWorkspaceSyncRejected(payload));
        const remoteTree = parseWorkspaceTreeResponse(payload);
        if (remoteTree.supported) {
          workspaceTreeSupportRef.current.set(backendId, true);
          if (remoteTree.tree) {
            const currentLocal = getStoredWorkspaceTree();
            if (!currentLocal || remoteTree.tree.updatedAt > currentLocal.updatedAt) {
              applyRemoteWorkspaceTree(remoteTree.tree);
            }
          }
        }
        return true;
      } catch (error) {
        setLastError(error instanceof Error ? error.message : t('sess.workspaceSyncFailed'));
        return false;
      }
    },
    [applyWorkspaceSyncRejections],
  );
  const scheduleWorkspaceBackendSave = useCallback(
    (backendId: string, snapshot: WorkspaceRecord[]) => {
      const link = linksRef.current.get(backendId);
      if (!link) return;
      workspacesEtagRef.current.delete(backendId);
      if (link.workspaceSyncTimer) {
        clearTimeout(link.workspaceSyncTimer);
      }
      const payload = snapshot.filter((workspace) => !isNoneWorkspaceId(workspace.id) && workspace.backendConnectionId === backendId);
      link.workspaceSyncTimer = setTimeout(() => {
        link.workspaceSyncTimer = null;
        void syncWorkspacesToBackend(backendId, payload);
      }, WORKSPACE_SYNC_DEBOUNCE_MS);
    },
    [syncWorkspacesToBackend],
  );
  /** Pull one backend's workspaces into the local list. Its conversation list
   * is fetched too unless `listConversations` is false: the periodic sync
   * leaves it to the manifest refresh, which polls it on its own timer. */
  const syncWorkspacesFromBackend = useCallback(async (backendId: string, { listConversations = true }: { listConversations?: boolean } = {}) => {
    const profile = profileFor(backendId);
    const link = linksRef.current.get(backendId);
    if (!profile || !link) return false;
    link.workspaceReady = false;
    try {
      const conditional = await backendApi(profile).requestConditional<unknown>(
        '/v2/workspaces',
        workspacesEtagRef.current.get(backendId),
      );
      if (conditional.notModified) {
        if (conditional.etag) workspacesEtagRef.current.set(backendId, conditional.etag);
        link.workspaceReady = true;
        if (listConversations && !profile.disabled) {
          try {
            await refreshConversationList(backendId, { throwOnError: true });
          } catch (error) {
            setLastError(error instanceof Error ? error.message : t('sess.conversationDirSyncFailed'));
          }
        }
        return true;
      }
      if (conditional.etag) workspacesEtagRef.current.set(backendId, conditional.etag);
      else workspacesEtagRef.current.delete(backendId);
      const syncBody = conditional.data;
      const remoteWorkspaces = parseWorkspaceSyncResponse(syncBody);
      const remoteRejections = parseWorkspaceSyncRejected(syncBody);
      const backendDeleted = parseWorkspaceSyncDeleted(syncBody) ?? [];
      notifyRejectedWorkspaces(backendId, remoteRejections);
      const merge = mergeWorkspaceDirectory({
        backendId,
        remote: remoteWorkspaces,
        rejections: remoteRejections,
        workspaces: stores.workspaces.get(),
        tombstones: stores.workspaceTombstones.get(),
        // Deleted on another device (TodeX_backend docs/API.md): drop the local copy instead of pushing it back.
        backendDeleted,
      });
      // Deleted here while the backend still lists them: delete them again,
      // in case the first DELETE never reached it.
      if (merge.staleRemoteIds.length) workspacesEtagRef.current.delete(backendId);
      for (const id of merge.staleRemoteIds) {
        void backendFetch(profile, { method: 'DELETE', path: `/v2/workspaces/${encodeURIComponent(id)}` }).catch(() => {});
      }
      if (merge.survivingTombstones) setWorkspaceTombstones(merge.survivingTombstones);
      const { localScoped: localScopedWorkspaces, nextScoped: nextScopedWorkspaces, nextWorkspaces, keptRemote: keptRemoteWorkspaces } = merge;

      if (nextWorkspaces.length > 0) {
        const remappedConversations = remapWorkspaceScopedRecords(
          stores.conversations.get(),
          localScopedWorkspaces,
          nextScopedWorkspaces,
        );
        const remappedActive = remapWorkspaceScopedRecords(
          [{ workspaceId: activeWorkspaceRef.current }],
          localScopedWorkspaces,
          nextScopedWorkspaces,
        )[0]?.workspaceId ?? activeWorkspaceRef.current;
        // Only the workspace left in view gets a draft: drafts elsewhere are
        // dropped as unused right after, so adding them re-rendered every sync.
        const viewedWorkspaceId = nextWorkspaces.some((workspace) => workspace.id === remappedActive) ? remappedActive : nextWorkspaces[0]?.id ?? '';
        const nextConversations = conversationsForWorkspaceSnapshot(nextWorkspaces, remappedConversations, new Set([viewedWorkspaceId]));
        // The records are read and written synchronously (session stores),
        // so nothing landed between the merge and these writes. An unchanged
        // directory keeps the list (and every consumer) as is; a changed one
        // came from the backend, so it is not pushed back.
        if (JSON.stringify(nextWorkspaces) !== JSON.stringify(stores.workspaces.get())) {
          workspaceBackendSkipNextSaveRef.current.add(backendId);
          setWorkspaces(nextWorkspaces);
        }
        setConversations(nextConversations);
        setTimeline((current) => remapWorkspaceScopedRecords(current, localScopedWorkspaces, nextScopedWorkspaces));
        setMentionHistory((current) => remapWorkspaceScopedRecords(current, localScopedWorkspaces, nextScopedWorkspaces));
        if (remappedActive !== activeWorkspaceRef.current) {
          setActiveWorkspaceId(remappedActive);
        }
        if (!nextWorkspaces.some((workspace) => workspace.id === remappedActive)) {
          const nextWorkspaceId = nextWorkspaces[0]?.id ?? '';
          setActiveWorkspaceId(nextWorkspaceId);
          setActiveConversationId(nextConversations.find((conversation) => conversation.workspaceId === nextWorkspaceId)?.id ?? '');
        } else if (!nextConversations.some((conversation) => conversation.id === activeConversationRef.current)) {
          setActiveConversationId(nextConversations.find((conversation) => conversation.workspaceId === remappedActive)?.id ?? '');
        }
      }

      link.workspaceReady = true;
      // Reconcile the persisted BigWorkspace tree before deciding whether to push back.
      const treeResponse = parseWorkspaceTreeResponse(syncBody);
      workspaceTreeSupportRef.current.set(backendId, treeResponse.supported);
      let shouldPushTree = false;
      if (treeResponse.supported) {
        const localTree = getStoredWorkspaceTree();
        if (treeResponse.tree) {
          if (!localTree || treeResponse.tree.updatedAt > localTree.updatedAt) {
            applyRemoteWorkspaceTree(treeResponse.tree);
          } else if (localTree.updatedAt > treeResponse.tree.updatedAt) {
            shouldPushTree = true;
          } else if (!workspaceTreeEquals(localTree.bigWorkspaces, treeResponse.tree.bigWorkspaces)) {
            applyRemoteWorkspaceTree(treeResponse.tree);
          }
        } else if (localTree) {
          shouldPushTree = true;
        }
      }
      if (backendDeleted.length > 0) {
        const survivingIds = new Set(nextWorkspaces.map((workspace) => workspace.id));
        const deletedIds = backendDeleted.map((item) => item.id).filter((id) => !survivingIds.has(id));
        if (deletedIds.length > 0 && removeWorkspacesFromStoredTree(deletedIds, { notifyLocalChange: false })) {
          shouldPushTree = treeResponse.supported;
        }
      }
      // A disabled profile's daemon is listed by its enabled profile.
      if (listConversations && !profile.disabled) {
        try {
          await refreshConversationList(backendId, { throwOnError: true });
        } catch (error) {
          setLastError(error instanceof Error ? error.message : t('sess.conversationDirSyncFailed'));
        }
      }
      if (shouldPushTree || !workspaceSyncPayloadEquals(keptRemoteWorkspaces, nextScopedWorkspaces)) {
        void syncWorkspacesToBackend(backendId, nextScopedWorkspaces);
      }
      return true;
    } catch (error) {
      link.workspaceReady = true;
      setLastError(error instanceof Error ? error.message : t('sess.workspaceSyncFailed'));
      return false;
    }
  }, [notifyRejectedWorkspaces, refreshConversationList, syncWorkspacesToBackend]);
  // Kanban tasks follow their workspace's backend; the focused backend's
  // zone is the one shown.
  useEffect(() => {
    configureKanbanRouting(activeBackendConnectionId, (workspaceId) => {
      const workspace = stores.workspaces.get().find((item) => item.id === workspaceId);
      return workspace ? ownerBackendId(null, workspace, noWorkspaceBackendIdRef.current) || null : null;
    });
  }, [activeBackendConnectionId]);
  // Every open backend syncs its workspaces and kanban tasks periodically
  // (a group node's standby link carries no data).
  const openBackendIdsKey = Object.entries(linkStatusByBackend)
    .filter(([backendId, status]) => status.state === 'open' && !isStandbyProfile(backendConnections.find((profile) => profile.id === backendId)))
    .map(([backendId]) => backendId).sort().join('\n');
  useEffect(() => {
    if (!hydrated) return;
    const openIds = new Set(openBackendIdsKey ? openBackendIdsKey.split('\n') : []);
    for (const profile of backendConnectionsRef.current) {
      configureKanbanSync(profile.id, openIds.has(profile.id) ? profile : null);
    }
    if (!openIds.size) return;
    const timer = setInterval(() => {
      // A hidden window catches up on its next tick after it is shown again.
      if (document.visibilityState === 'hidden') return;
      for (const backendId of openIds) {
        void syncWorkspacesFromBackend(backendId, { listConversations: false });
        void syncKanbanTasksFromBackend(backendId);
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [backendEndpointsKey, hydrated, openBackendIdsKey, syncWorkspacesFromBackend]);
  // A backend that opens takes the saved SSH passwords its daemon's disabled
  // profiles still hold (swaps by older builds, and the startup takeover of
  // a duplicate profile, left them there); once per profile and app start.
  const sshPasswordsAdoptedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!hydrated || !openBackendIdsKey) return;
    for (const backendId of openBackendIdsKey.split('\n')) {
      if (sshPasswordsAdoptedRef.current.has(backendId)) continue;
      const donors = sshPasswordDonors(backendConnectionsRef.current, backendId);
      const target = profileFor(backendId);
      if (!donors.length || !target) continue;
      sshPasswordsAdoptedRef.current.add(backendId);
      void backendApi(target).listSshHosts()
        .then(async ({ hosts }) => {
          const aliases = hosts.map((host) => host.alias);
          for (const donor of donors) await copySshPasswords(donor.id, backendId, aliases);
        })
        .catch((error: unknown) => {
          // Retried the next time this backend opens.
          sshPasswordsAdoptedRef.current.delete(backendId);
          console.warn('saved SSH passwords of this backend\'s other profiles were not copied', error);
        });
    }
  }, [hydrated, openBackendIdsKey]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    scheduleJsonSave(WORKSPACES_STORAGE_KEY, workspaces);
    const skipped = workspaceBackendSkipNextSaveRef.current;
    for (const [backendId, link] of linksRef.current) {
      if (skipped.delete(backendId)) continue;
      if (link.workspaceReady && link.socket && link.verified) scheduleWorkspaceBackendSave(backendId, workspaces);
    }
    skipped.clear();
  }, [hydrated, scheduleJsonSave, scheduleWorkspaceBackendSave, workspaces]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    return subscribeWorkspaceTreeChanges(() => {
      const snapshot = stores.workspaces.get();
      for (const [backendId, link] of linksRef.current) {
        if (!link.workspaceReady || !link.socket || !link.verified) continue;
        if (!workspaceTreeSupportRef.current.get(backendId)) continue;
        if (isStandbyProfile(backendConnectionsRef.current.find((profile) => profile.id === backendId))) continue;
        scheduleWorkspaceBackendSave(backendId, snapshot);
      }
    });
  }, [hydrated, scheduleWorkspaceBackendSave]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    // Private conversations (and their drafts) live in memory only.
    scheduleJsonSave(CONVERSATIONS_STORAGE_KEY, persistableConversations(conversations));
  }, [conversations, hydrated, scheduleJsonSave]);
  // v2 history lives in the backend journal and pages in lazily, so only
  // entries of existing local-only conversations are persisted: a deleted
  // (or private) conversation's rows must never reach disk, even while they
  // linger in memory after the record is gone. Unchanged snapshots skip the
  // write.
  const persistedTimelineRef = useRef<TimelineEntry[]>([]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    let cachedConversations: ConversationRecord[] | null = null;
    let cachedLocalIds = new Set<string>();
    const localConversationIdsFor = () => {
      const current = stores.conversations.get();
      if (current !== cachedConversations) {
        cachedConversations = current;
        cachedLocalIds = new Set();
        for (let i = 0; i < current.length; i++) {
          const item = current[i];
          if (!isV2Conversation(item) && !isPrivateConversation(item)) {
            cachedLocalIds.add(item.id);
          }
        }
      }
      return cachedLocalIds;
    };
    const persist = (meta?: { conversationId?: string }) => {
      const localConversationIds = localConversationIdsFor();
      if (meta?.conversationId && !localConversationIds.has(meta.conversationId)) return;
      const local = stores.timeline.getLocalPersistable(localConversationIds, MAX_TIMELINE_ITEMS);
      const previous = persistedTimelineRef.current;
      if (local.length === previous.length && local.every((entry, index) => entry === previous[index])) return;
      persistedTimelineRef.current = local;
      scheduleJsonSave(TIMELINE_STORAGE_KEY, local);
    };
    persist();
    const unsubscribeTimeline = stores.timeline.subscribeWithMeta(persist);
    const unsubscribeConversations = stores.conversations.subscribe(() => persist());
    return () => {
      unsubscribeTimeline();
      unsubscribeConversations();
    };
  }, [hydrated, scheduleJsonSave, stores]);
  // The usage list is large (hundreds of KB): rewrite it when it or the set
  // of private conversations it must leave out changes, not on every
  // conversation record update.
  const privateConversationKey = useMemo(() => [...privateConversationIds(conversations)].sort().join('\n'), [conversations]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    scheduleJsonSave(USAGE_RECORDS_STORAGE_KEY, withoutPrivateEntries(usageRecords, new Set(privateConversationKey.split('\n').filter(Boolean))).slice(0, MAX_USAGE_RECORDS));
  }, [hydrated, privateConversationKey, scheduleJsonSave, usageRecords]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    void saveJson(MENTION_HISTORY_STORAGE_KEY, mentionHistory).catch((error: unknown) => {
      console.warn('sessionPersistence: save failed', MENTION_HISTORY_STORAGE_KEY, error);
    });
  }, [hydrated, mentionHistory]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    void saveJson(EXPERIMENTAL_FEATURES_STORAGE_KEY, experimentalFeatures).catch((error: unknown) => {
      console.warn('sessionPersistence: save failed', EXPERIMENTAL_FEATURES_STORAGE_KEY, error);
    });
  }, [experimentalFeatures, hydrated]);
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    // A private conversation is never named on disk; its workspace is.
    const active = stores.conversations.get().find((item) => item.id === activeConversationId);
    void saveJson(ACTIVE_SELECTION_STORAGE_KEY, {
      workspaceId: activeWorkspaceId,
      conversationId: isPrivateConversation(active) ? '' : activeConversationId,
      noneBackendId: noWorkspaceBackendId,
    }).catch((error: unknown) => {
      console.warn('sessionPersistence: save failed', ACTIVE_SELECTION_STORAGE_KEY, error);
    });
  }, [activeConversationId, activeWorkspaceId, hydrated, noWorkspaceBackendId, stores]);
  const activeWorkspace = useMemo(() => {
    const workspace = workspaces.find((item) => item.id === activeWorkspaceId) ?? null;
    return workspace && isNoneWorkspaceId(workspace.id)
      ? workspaceForConversation(workspace, conversations.find((item) => item.id === activeConversationId))
      : workspace;
  }, [activeConversationId, activeWorkspaceId, conversations, workspaces]);
  // The None workspace's own path is its backend's scratch root, so model and
  // command discovery work before its first conversation folder exists.
  const scratchWorkspaceRoot = linkStatusByBackend[noWorkspaceBackendId]?.serverVersion?.scratch_workspace_root ?? '';
  useEffect(() => {
    setWorkspaces((current) => {
      const none = current.find((item) => isNoneWorkspaceId(item.id));
      return none && none.path !== scratchWorkspaceRoot
        ? current.map((item) => item === none ? { ...none, path: scratchWorkspaceRoot } : item)
        : current;
    });
  }, [hydrated, scratchWorkspaceRoot]);

  return {
    activeWorkspace,
    syncWorkspacesFromBackend,
    updateSentAttachmentRecords,
  };
}

export type SessionPersistence = ReturnType<typeof useSessionPersistence>;
