import { useCallback, useEffect, useRef } from 'react';
import { desktopAlert } from '../../lib/desktopAlert';
import { t } from '../../i18n';
import { createRequestId, displayNameFromPath, nextWorkspaceSortOrder, normalizeWorkspacePath, WorkspaceRecord, type WorkspaceTombstone } from '@todex/protocol/todex';
import { backendApi, backendFetch, buildConversationCancelMessage, canSwitchConversationAgent, conversationFromManifest, conversationPermissionCapabilities, type ConversationRecord, createDefaultConversation, createSessionId, forkConversationRecord, type GitDiffState, isNoneWorkspaceId, isPrivateConversation, isStaleCancelResult, isV2Conversation, MAX_WORKSPACE_TOMBSTONES, permissionPresetForProfile, providerModelPreferenceKey, readBackendError, rememberedRunModes, resolveCreateConversationAgent, type SelectedSkillAttachment, terminalIdForConversation, type TerminalTarget, type TimelineEntry } from '../helpers';
import { ownerBackendId, workspaceRemovalScope } from '../backendRouting';
import { addNotification } from '../notificationFeed';
import { completionNotificationBody, postCompletionNotification, requestNotificationBody, requestNotificationKind, requestNotificationTitle, shouldNotifyCompletion } from '../completionNotifications';
import type { CheckpointPreview, PermissionMode, ProviderKind, RollbackMode, RollbackResult } from '@todex/protocol/v2';
import { isSmartWorkModeProvider, smartPromptPhase, smartStages, smartWorkModeAvailable } from '../smartWorkMode';
import { gitDiffUnsupported, readGitWorkingTreeDiff } from '../../lib/gitWorkspace';
import { detachKanbanConversation } from '../kanbanTasks';
import { removeWorkspacesFromStoredTree } from '../workspaceTreeStore';
import { toast } from '../../components/ui/toast-store';
import { conversationRollbackFrame } from '@todex/protocol/conversationCommands';
import { ProtocolCommandError } from '../protocolCommands';
import type { SessionCore } from '../useSessionCore';
import type { ConversationRecoveryCoordinator } from '../conversation/useConversationRecoveryCoordinator';
import type { BackendTransport } from '../connection/useBackendTransport';

export type UseConversationActionsDeps = {
  core: SessionCore;
  recovery: ConversationRecoveryCoordinator;
  transport: BackendTransport;
};

export function useConversationActions({ core, recovery, transport }: UseConversationActionsDeps) {
  const {
    activeBackendConnectionId,
    activeBackendConnectionIdRef,
    activeConversationId,
    activeConversationRef,
    activeWorkspaceId,
    activeWorkspaceRef,
    backendConnections,
    backendIdForConversation,
    bumpManifestEpoch,
    checkpointBackends,
    checkpointBackendsRef,
    completionNotificationsState,
    composerAttachments,
    conversationListEtagRef,
    conversationRecoveryRef,
    conversations,
    gitDiffByConversationRef,
    heldFollowUpsRef,
    historyEncryptionRef,
    hydrated,
    installableProvidersByBackendRef,
    isConversationPinned,
    isViewingConversation,
    loadCheckpointsRef,
    manifestRunModes,
    noWorkspaceBackendIdRef,
    notifyTurnCompletedRef,
    openPanel,
    pendingV2ConversationCreatesRef,
    pendingV2FirstPromptsRef,
    pendingV2SubmissionsRef,
    pinnedConversations,
    profileFor,
    providerModelPreferencesRef,
    providersForConversation,
    refuseReadOnlyWrite,
    rememberProviderRunModes,
    requestTerminalStatus,
    resolveRememberedProviderSelection,
    seedTerminalState,
    selectedGitRepoByWorkspace,
    selectedSkills,
    setActiveConversationId,
    setActiveWorkspaceId,
    setChatDrafts,
    setCheckpointTurns,
    setComposerAttachments,
    setComposerSelections,
    setConversationSelectedSkills,
    setConversations,
    setGitDiffByConversation,
    setLastError,
    setNoneBackendSelection,
    setSelectedGitRepoByWorkspace,
    setSelectedSkills,
    setTerminalById,
    setThinkingConversations,
    setTurnIds,
    setV2ConversationsByBackend,
    setWorkspaceTombstones,
    setWorkspaces,
    settings,
    settingsForBackend,
    smartWorkModeRef,
    stopTerminalsWhere,
    stores,
    thinkingConversationsRef,
    turnIdsRef,
    v2ApiForConversation,
    v2Providers,
    v2ProvidersByBackend,
    v2ProvidersByBackendRef,
    v2ProvidersRef,
    withDecryptedManifest,
    workspaces,
    workspacesEtagRef,
  } = core;
  const {
    clearWorkspaceTombstone,
    getConversationContext,
    pendingRequests,
    permissionRuntimes,
    pinnedV2Key,
    recoverConversation,
    updateConversation,
    updateWorkspace,
  } = recovery;
  const {
    linkStatusRef,
    pushSystem,
    sendProtocolCommand,
    subscribeV2Conversation,
    unsubscribeV2Conversation,
  } = transport;

  const createWorkspace = useCallback(
    (nameDraft: string, pathDraft: string, backendConnectionId = activeBackendConnectionIdRef.current) => {
      const path = pathDraft.trim();
      if (!path) {
        desktopAlert(t('alert.missingDirectory'), t('alert.missingDirectoryBody'));
        return null;
      }

      const name = nameDraft.trim() || displayNameFromPath(path);
      const id = createRequestId('workspace');
      const sessionId = createSessionId(name);
      const threadId = '';
      const nextWorkspace: WorkspaceRecord = {
        id,
        name,
        path,
        backendConnectionId,
        sessionId,
        tenantId: settings.tenantId,
        threadId,
        model: settings.defaultModel,
        reasoningEffort: null,
        approvalPolicy: settings.approvalPolicy,
        approvalsReviewer: null,
        sandboxMode: settings.sandboxMode,
        serviceTier: null,
        permissionProfile: null,
        personality: null,
        localAdapterState: 'idle',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        sortOrder: nextWorkspaceSortOrder(stores.workspaces.get()),
      };
      const nextConversation = createDefaultConversation(nextWorkspace);

      clearWorkspaceTombstone(nextWorkspace.path, nextWorkspace.backendConnectionId ?? null);
      setWorkspaces((current) => [nextWorkspace, ...current]);
      setConversations((current) => [nextConversation, ...current]);
      setActiveWorkspaceId(id);
      setActiveConversationId(nextConversation.id);
      pushSystem(t('sess.addedDirectoryTitle'), nextWorkspace.path);
      return { workspace: nextWorkspace, conversation: nextConversation };
    },
    [
      clearWorkspaceTombstone,
      pushSystem,
      settings.approvalPolicy,
      settings.defaultModel,
      settings.defaultReasoningEffort,
      settings.sandboxMode,
      settings.tenantId,
    ],
  );
  /** Opens a workspace. None is listed once per backend: `noneBackendId`
   * picks which backend's None conversations it shows and starts. */
  const selectWorkspace = useCallback((workspaceId: string, noneBackendId?: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace || workspace.pathMissing) {
      return;
    }
    const noneBackend = isNoneWorkspaceId(workspaceId) ? noneBackendId || noWorkspaceBackendIdRef.current : '';
    if (noneBackend) setNoneBackendSelection(noneBackend);
    setActiveWorkspaceId(workspaceId);
    const conversation = conversations.find((item) => item.workspaceId === workspaceId
      && (!noneBackend || ownerBackendId(item, workspace, noneBackend) === noneBackend));
    if (conversation) {
      setActiveConversationId(conversation.id);
    } else {
      const nextConversation = noneBackend
        ? { ...createDefaultConversation(workspace), backendConnectionId: noneBackend }
        : createDefaultConversation(workspace);
      setConversations((current) => current.some((item) => item.id === nextConversation.id) ? current : [nextConversation, ...current]);
      setActiveConversationId(nextConversation.id);
    }
    setLastError('');
  }, [conversations, workspaces]);
  const selectConversation = useCallback((workspaceId: string, conversationId: string) => {
    setActiveWorkspaceId(workspaceId);
    setActiveConversationId(conversationId);
    setLastError('');
  }, []);
  /** Shows a child conversation (Agent Calling) in the main chat. Children
   * are left out of the conversation list, so one opened for the first time
   * is fetched by id from its parent's backend and kept as a hidden record
   * in the parent's workspace. `select: false` only records it — a side chat
   * shows it — and leaves the main view where it is. Returns its local id. */
  const openAgentCallConversation = useCallback(async (parentConversationId: string, childConversationId: string, fallbackTitle?: string, options?: { select?: boolean }) => {
    const select = options?.select ?? true;
    const existing = stores.conversations.get().find((item) => item.v2ConversationId === childConversationId || item.id === childConversationId);
    if (existing) {
      if (select) selectConversation(existing.workspaceId, existing.id);
      return existing.id;
    }
    const parent = stores.conversations.get().find((item) => item.id === parentConversationId || item.v2ConversationId === parentConversationId);
    if (!parent) throw new Error(t('agentCalls.parentMissing'));
    const backendId = backendIdForConversation(parent.id);
    const profile = profileFor(backendId);
    if (!profile) throw new Error(t('sidebar.backendRemoved'));
    // Children are not listed, so their sealed title is decrypted here; the
    // call's own title stands in when it cannot be read.
    const manifest = await withDecryptedManifest(backendId, await backendApi(profile).getConversation(childConversationId));
    const workspace = stores.workspaces.get().find((item) => item.id === parent.workspaceId);
    const base = conversationFromManifest(
      !manifest.title && fallbackTitle?.trim() ? { ...manifest, title: fallbackTitle.trim() } : manifest,
      parent.workspaceId,
    );
    const record: ConversationRecord = {
      ...base,
      ...(workspace ? manifestRunModes(backendId)(base, workspace) : {}),
      ...(parent.backendConnectionId ? { backendConnectionId: parent.backendConnectionId } : {}),
      parentConversationId: manifest.parentConversationId || parent.v2ConversationId || parent.id,
    };
    setConversations((current) => current.some((item) => item.v2ConversationId === manifest.id) ? current : [record, ...current]);
    const localId = stores.conversations.get().find((item) => item.v2ConversationId === manifest.id)?.id ?? record.id;
    if (select) selectConversation(parent.workspaceId, localId);
    return localId;
  }, [selectConversation]);
  /** Stops one agent call of `parentConversationId` (a local id): cancels
   * that child turn on the parent's backend without opening the child's
   * chat. The parent agent learns from its call result that the user stopped
   * it. Resolves `false` when the turn had already ended. */
  const stopAgentCall = useCallback(async (parentConversationId: string, childConversationId: string, childTurnId?: string) => {
    const result = await sendProtocolCommand(
      buildConversationCancelMessage(childConversationId, childTurnId || undefined),
      undefined,
      backendIdForConversation(parentConversationId),
    );
    return !isStaleCancelResult(result);
  }, [sendProtocolCommand]);
  /** A turn that finished out of sight goes to the notification history. */
  const recordCompletion = (localId: string, state: { timeline: TimelineEntry[] }) => {
    const conversation = stores.conversations.get().find((item) => item.id === localId);
    const workspace = stores.workspaces.get().find((item) => item.id === conversation?.workspaceId);
    // A private conversation is announced without its title or reply, and
    // the entry is never stored.
    const hidden = isPrivateConversation(conversation);
    addNotification({
      kind: 'conversation',
      status: 'success',
      title: hidden ? t('private.notifyReply') : conversation?.title?.trim() || workspace?.name?.trim() || 'TodeX',
      description: hidden ? '' : completionNotificationBody(state.timeline),
      workspaceId: conversation?.workspaceId,
      conversationId: localId,
      ...(hidden ? { ephemeral: true } : {}),
    });
  };
  notifyTurnCompletedRef.current = (localId, state, turnId) => {
    const viewingConversation = isViewingConversation(localId);
    if (!shouldNotifyCompletion({
      enabled: completionNotificationsState.completionNotifications,
      supported: completionNotificationsState.completionNotificationsSupported,
      viewingConversation,
    })) {
      if (!viewingConversation) recordCompletion(localId, state);
      return;
    }
    const conversation = stores.conversations.get().find((item) => item.id === localId);
    const workspace = stores.workspaces.get().find((item) => item.id === conversation?.workspaceId);
    recordCompletion(localId, state);
    const hidden = isPrivateConversation(conversation);
    postCompletionNotification({
      title: hidden ? t('private.notifyReply') : conversation?.title?.trim() || workspace?.name?.trim() || 'TodeX',
      body: hidden ? '' : completionNotificationBody(state.timeline),
      tag: `turn-completed-${state.conversationId}-${turnId}`,
      onActivate: () => { if (conversation) selectConversation(conversation.workspaceId, localId); },
    });
  };
  /** Each approval or question request alerts once, like a finished turn:
   * to the notification history when out of sight, and as a system
   * notification when alerts are on. The system notification stays until
   * the user acts and is withdrawn once the request is answered. */
  const notifiedPermissionIdsRef = useRef(new Set<string>());
  const requestSystemNotificationsRef = useRef(new Map<string, Notification>());
  useEffect(() => {
    const ownerById = new Map<string, string>();
    for (const [localId, state] of Object.entries(permissionRuntimes)) {
      for (const permission of state.pendingPermissions) ownerById.set(permission.id, localId);
    }
    // A request that left every runtime was answered (here or elsewhere).
    for (const [requestId, notification] of requestSystemNotificationsRef.current) {
      if (ownerById.has(requestId)) continue;
      notification.close();
      requestSystemNotificationsRef.current.delete(requestId);
    }
    for (const request of pendingRequests) {
      const localId = ownerById.get(request.requestId);
      if (!localId || notifiedPermissionIdsRef.current.has(request.requestId)) continue;
      notifiedPermissionIdsRef.current.add(request.requestId);
      if (isViewingConversation(localId)) continue;
      const conversation = stores.conversations.get().find((item) => item.id === localId);
      const workspace = stores.workspaces.get().find((item) => item.id === conversation?.workspaceId);
      // A private conversation's request is announced without what it asks.
      const hidden = isPrivateConversation(conversation);
      const name = conversation?.title?.trim() || workspace?.name?.trim() || 'TodeX';
      const question = requestNotificationKind(request) === 'question';
      const title = hidden
        ? t(question ? 'private.notifyQuestion' : 'private.notifyPermission')
        : requestNotificationTitle(request, name);
      const body = hidden ? '' : requestNotificationBody(request);
      addNotification({
        kind: 'conversation',
        status: 'information',
        title,
        description: body,
        workspaceId: conversation?.workspaceId,
        conversationId: localId,
        ...(hidden ? { ephemeral: true } : {}),
      });
      if (!shouldNotifyCompletion({
        enabled: completionNotificationsState.completionNotifications,
        supported: completionNotificationsState.completionNotificationsSupported,
        // Requests in view were skipped above.
        viewingConversation: false,
      })) continue;
      const notification = postCompletionNotification({
        title,
        body,
        tag: `permission-request-${request.requestId}`,
        requireInteraction: true,
        onActivate: () => { if (conversation) selectConversation(conversation.workspaceId, localId); },
      });
      if (notification) {
        requestSystemNotificationsRef.current.set(request.requestId, notification);
        notification.addEventListener('close', () => {
          if (requestSystemNotificationsRef.current.get(request.requestId) === notification) {
            requestSystemNotificationsRef.current.delete(request.requestId);
          }
        });
      }
    }
  }, [
    pendingRequests,
    permissionRuntimes,
    completionNotificationsState.completionNotifications,
    completionNotificationsState.completionNotificationsSupported,
    isViewingConversation,
    selectConversation,
  ]);
  useEffect(() => () => {
    for (const notification of requestSystemNotificationsRef.current.values()) notification.close();
    requestSystemNotificationsRef.current.clear();
  }, []);
  /** Deletes workspace `workspaceId` of backend `backendConnectionId` (by
   * default the first record with that id, the one the sidebar lists).
   * Backends name workspaces after their path, so another backend may hold a
   * workspace with the same id: its record, conversations, drafts and
   * terminals stay. */
  const removeWorkspace = useCallback(
    (workspaceId: string, backendConnectionId?: string) => {
      if (isNoneWorkspaceId(workspaceId)) {
        return;
      }
      const backendOf = (record: { backendConnectionId?: string | null } | undefined) => record?.backendConnectionId || activeBackendConnectionId;
      const backendId = backendConnectionId || backendOf(workspaces.find((workspace) => workspace.id === workspaceId));
      const scope = workspaceRemovalScope(workspaces, conversations, workspaceId, backendId, activeBackendConnectionId);
      const removedWorkspace = workspaces.find(scope.workspace);
      if (removedWorkspace) {
        // A tombstone keeps the merge-based sync from resurrecting the
        // workspace while the backend record is still around or unreachable.
        const tombstone: WorkspaceTombstone = {
          id: removedWorkspace.id,
          path: removedWorkspace.path,
          backendConnectionId: backendId,
          deletedAt: Date.now(),
        };
        // Another backend's tombstone for the same path stays.
        const nextTombstones = [
          tombstone,
          ...stores.workspaceTombstones.get().filter((item) =>
            (item.backendConnectionId || activeBackendConnectionId) !== backendId
            || (item.id !== tombstone.id && normalizeWorkspacePath(item.path) !== normalizeWorkspacePath(tombstone.path))),
        ].slice(0, MAX_WORKSPACE_TOMBSTONES);
        setWorkspaceTombstones(nextTombstones);
      }
      const ownerProfile = profileFor(backendId);
      if (removedWorkspace && ownerProfile && linkStatusRef.current[ownerProfile.id]?.state === 'open') {
        workspacesEtagRef.current.delete(backendId);
        void backendFetch(ownerProfile, {
          method: 'DELETE',
          path: `/v2/workspaces/${encodeURIComponent(workspaceId)}`,
        }).then(async (response) => {
          // 404 means the backend holds no matching record — the desired state.
          if (!response.ok && response.status !== 404) throw await readBackendError(response, t('sess.workspaceDeleteSyncFailed'));
        }).catch((error) => setLastError(error instanceof Error ? error.message : t('sess.workspaceDeleteSyncFailed')));
      }
      const removedConversationIds = scope.conversationIds;
      const removed = new Set(removedConversationIds);
      // Release the websocket subscription slots held by this workspace's
      // conversations; they no longer exist locally.
      for (const conversation of conversations) {
        if (removed.has(conversation.id) && conversation.v2ConversationId) {
          unsubscribeV2Conversation(conversation.v2ConversationId);
        }
      }
      setWorkspaces((current) => current.filter((workspace) => !scope.workspace(workspace)));
      const sameIdElsewhere = workspaces.some((workspace) => workspace.id === workspaceId && !scope.workspace(workspace));
      if (!sameIdElsewhere) removeWorkspacesFromStoredTree([workspaceId]);
      setConversations((current) => current.filter((conversation) => !removed.has(conversation.id)));
      // Entries of a kept conversation (another backend's) stay.
      stores.timeline.removeWhere((entry) => removed.has(entry.conversationId ?? '')
        || (entry.workspaceId === workspaceId && !entry.conversationId));
      const pruneConversationState = <T,>(current: Record<string, T>) => {
        const next = { ...current };
        removedConversationIds.forEach((id) => {
          delete next[id];
        });
        return next;
      };
      setChatDrafts(pruneConversationState);
      removedConversationIds.forEach((id) => heldFollowUpsRef.current.delete(id));
      setComposerSelections(pruneConversationState);
      setComposerAttachments(pruneConversationState);
      setSelectedSkills(pruneConversationState);
      setTurnIds(pruneConversationState);
      setThinkingConversations(pruneConversationState);
      stopTerminalsWhere(scope.terminal);
      setTerminalById((current) => {
        const next = { ...current };
        Object.entries(next).forEach(([terminalId, terminal]) => {
          if (scope.terminal(terminal)) {
            delete next[terminalId];
          }
        });
        return next;
      });
      if (activeWorkspaceId === workspaceId) {
        // The other backend's workspace with this id, if any, takes its row.
        const next = workspaces.find((workspace) => workspace.id === workspaceId && !scope.workspace(workspace))
          ?? workspaces.find((workspace) => workspace.id !== workspaceId);
        setActiveWorkspaceId(next?.id ?? '');
        setActiveConversationId(conversations.find((conversation) => conversation.workspaceId === next?.id && !removed.has(conversation.id))?.id ?? '');
      }
    },
    [activeBackendConnectionId, activeWorkspaceId, conversations, unsubscribeV2Conversation, workspaces],
  );
  const renameWorkspace = useCallback((workspaceId: string, name: string) => {
    if (isNoneWorkspaceId(workspaceId)) {
      return;
    }
    const nextName = name.trim();
    if (!nextName) {
      desktopAlert(t('alert.nameRequired'), t('alert.workspaceNameBody'));
      return;
    }
    updateWorkspace(workspaceId, { name: nextName });
  }, [updateWorkspace]);
  const forkWorkspace = useCallback((workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace || isNoneWorkspaceId(workspace.id)) {
      desktopAlert(t('alert.workspaceNotFound'), t('alert.workspaceNotFoundBody'));
      return null;
    }

    const now = Date.now();
    const nextWorkspace: WorkspaceRecord = {
      ...workspace,
      id: createRequestId('workspace'),
      name: `${workspace.name} fork`,
      sessionId: createSessionId(`${workspace.name}_fork`),
      threadId: '',
      localAdapterState: 'idle',
      createdAt: now,
      updatedAt: now,
      sortOrder: nextWorkspaceSortOrder(workspaces),
    };
    const sourceConversations = conversations.filter((conversation) => conversation.workspaceId === workspaceId);
    const nextConversations = sourceConversations.length > 0
      ? sourceConversations.map((conversation) => ({
          ...forkConversationRecord(conversation),
          workspaceId: nextWorkspace.id,
        }))
      : [createDefaultConversation(nextWorkspace)];

    clearWorkspaceTombstone(nextWorkspace.path, nextWorkspace.backendConnectionId ?? null);
    setWorkspaces((current) => [nextWorkspace, ...current]);
    setConversations((current) => [...nextConversations, ...current]);
    setActiveWorkspaceId(nextWorkspace.id);
    setActiveConversationId(nextConversations[0]?.id ?? '');
    return { workspace: nextWorkspace, conversation: nextConversations[0] ?? null };
  }, [clearWorkspaceTombstone, conversations, workspaces]);
  const applyConversationPermissionMode = useCallback(async (
    conversationId: string,
    mode: PermissionMode,
  ): Promise<boolean> => {
    const context = getConversationContext(conversationId);
    if (!context) return false;
    const config = conversationPermissionCapabilities(context.conversation, providersForConversation(context.conversation));
    if (!config?.modes?.includes(mode)) {
      setLastError(t('sess.permissionModeUnsupported'));
      return false;
    }
    if (pendingV2SubmissionsRef.current.has(conversationId) || thinkingConversationsRef.current[conversationId] === true) {
      setLastError(t('sess.permissionWait'));
      return false;
    }
    updateConversation(conversationId, { permissionMode: mode });
    rememberProviderRunModes(
      context.conversation.backendConnectionId ?? context.workspace.backendConnectionId ?? activeBackendConnectionId,
      context.conversation.provider,
      { permissionMode: mode },
    );
    return true;
  }, [activeBackendConnectionId, getConversationContext, rememberProviderRunModes, updateConversation]);
  /** A smart conversation starting over with a plan. The phase is stamped
   * with the newest applied sequence, so a replayed older plan handoff
   * cannot move it on. */
  const smartPlanRestart = useCallback((conversation: ConversationRecord): Pick<ConversationRecord, 'smartPhase' | 'smartPhaseSequence'> => {
    const v2Id = conversation.v2ConversationId;
    const latest = Math.max(
      (v2Id ? conversationRecoveryRef.current?.get(v2Id)?.appliedSequence : undefined) ?? 0,
      conversation.lastSequence ?? 0,
    );
    return { smartPhase: 'plan', smartPhaseSequence: latest };
  }, []);
  /** A message attaching the configured plan skill during execution starts
   * a new plan (see `smartPromptPhase`); called once that message is sent. */
  const restartSmartPlanForSkills = useCallback((conversationId: string, skills: SelectedSkillAttachment[]) => {
    const record = stores.conversations.get().find((item) => item.id === conversationId);
    if (record?.mode !== 'smart' || !isSmartWorkModeProvider(record.provider)) return;
    const phase = record.smartPhase ?? 'plan';
    if (phase === 'plan' || smartPromptPhase(smartStages(smartWorkModeRef.current, record.provider), phase, skills) !== 'plan') return;
    updateConversation(conversationId, smartPlanRestart(record));
  }, [smartPlanRestart, updateConversation]);
  const applyConversationWorkMode = useCallback(async (
    conversationId: string,
    mode: 'plan' | 'implement' | 'smart',
  ): Promise<boolean> => {
    const context = getConversationContext(conversationId);
    if (!context) return false;
    const config = conversationPermissionCapabilities(context.conversation, providersForConversation(context.conversation));
    if ((mode === 'plan' && !config?.supportsPlan) || (mode === 'smart' && !smartWorkModeAvailable(context.conversation.provider, config))) {
      setLastError(t('sess.workModeUnsupported'));
      return false;
    }
    if (pendingV2SubmissionsRef.current.has(conversationId) || thinkingConversationsRef.current[conversationId] === true) {
      setLastError(t('sess.workModeWait'));
      return false;
    }
    if (mode === 'smart') {
      // Choosing Smart (again) starts over with a plan. Smart is never
      // remembered as the agent's mode.
      updateConversation(conversationId, { mode, ...smartPlanRestart(context.conversation) });
      return true;
    }
    updateConversation(conversationId, { mode });
    rememberProviderRunModes(
      context.conversation.backendConnectionId ?? context.workspace.backendConnectionId ?? activeBackendConnectionId,
      context.conversation.provider,
      { workMode: mode },
    );
    return true;
  }, [activeBackendConnectionId, getConversationContext, rememberProviderRunModes, smartPlanRestart, updateConversation]);
  const applyPermissionProfile = useCallback(async (
    conversationId: string,
    profileId: string,
    _description = '',
    approvalsReviewer?: string | null,
  ) => {
    const preset = permissionPresetForProfile(profileId, approvalsReviewer);
    if (!preset) { setLastError(t('sess.permissionPresetRequired')); return false; }
    return applyConversationPermissionMode(conversationId,
      preset.id === 'full-access' ? 'full-access' : preset.id === 'auto-review' ? 'auto' : 'ask');
  }, [applyConversationPermissionMode]);
  // The latest diff request per conversation; older answers are dropped.
  const gitDiffRequestRef = useRef(new Map<string, number>());
  const requestGitDiff = useCallback(async (conversationId = activeConversationRef.current, cwd = '') => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickCodexConversation'));
      return false;
    }
    const { workspace, conversation } = context;
    const empty: GitDiffState = { status: 'idle', diff: '', sha: '', error: '', updatedAt: 0 };
    setGitDiffByConversation((current) => ({
      ...current,
      [conversation.id]: { ...(current[conversation.id] ?? empty), status: 'loading', error: '' },
    }));
    const requestNumber = (gitDiffRequestRef.current.get(conversation.id) ?? 0) + 1;
    gitDiffRequestRef.current.set(conversation.id, requestNumber);
    const current = () => gitDiffRequestRef.current.get(conversation.id) === requestNumber;
    // The backend's whole-repo diff (GET /v2/git/diff without `path`); no
    // local Codex adapter is started for it.
    const repoPath = cwd.trim() || workspace.path;
    try {
      const result = await readGitWorkingTreeDiff(settingsForBackend(backendIdForConversation(conversation.id)), repoPath);
      if (!current()) return false;
      setGitDiffByConversation((latest) => ({
        ...latest,
        [conversation.id]: {
          status: 'ready',
          diff: result.diff,
          sha: result.base ?? '',
          error: '',
          updatedAt: Date.now(),
          baseRef: result.baseRef,
          truncated: result.truncated,
        },
      }));
      return true;
    } catch (error) {
      if (!current()) return false;
      const message = gitDiffUnsupported(error)
        ? t('sess.gitDiffBackendTooOld')
        : error instanceof Error ? error.message : t('sess.gitDiffFailed');
      setGitDiffByConversation((latest) => ({
        ...latest,
        [conversation.id]: { ...(latest[conversation.id] ?? empty), status: 'error', error: message, updatedAt: Date.now() },
      }));
      return false;
    }
  }, [getConversationContext, settingsForBackend]);
  const selectGitRepo = useCallback((workspaceId: string, path: string) => {
    setSelectedGitRepoByWorkspace((current) => (current[workspaceId] === path
      ? current
      : { ...current, [workspaceId]: path }));
  }, []);
  const openGitDiff = useCallback((conversationId = activeConversationRef.current) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickCodexConversation'));
      return;
    }
    openPanel('GitDiff', {
      workspaceId: context.workspace.id,
      conversationId: context.conversation.id,
    });
    void requestGitDiff(context.conversation.id, selectedGitRepoByWorkspace[context.workspace.id] || '');
  }, [getConversationContext, requestGitDiff, selectedGitRepoByWorkspace]);
  const openTerminal = useCallback((conversationId = activeConversationRef.current) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickCodexConversation'));
      return;
    }
    const target: TerminalTarget = { kind: 'workspace', workspace: context.workspace, conversation: context.conversation };
    seedTerminalState(target);
    openPanel('Terminal', {
      workspaceId: context.workspace.id,
      conversationId: context.conversation.id,
    });
    if (linkStatusRef.current[backendIdForConversation(context.conversation.id)]?.state === 'open') {
      requestTerminalStatus(target);
    }
  }, [getConversationContext, requestTerminalStatus, seedTerminalState]);
  const openExperimentalFeatures = useCallback((conversationId = activeConversationRef.current) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickCodexConversation'));
      return;
    }
    openPanel('Experimental', {
      workspaceId: context.workspace.id,
      conversationId: context.conversation.id,
    });
  }, [getConversationContext]);
  const composerAttachmentsRef = useRef(composerAttachments);
  composerAttachmentsRef.current = composerAttachments;
  const selectedSkillsRef = useRef(selectedSkills);
  selectedSkillsRef.current = selectedSkills;
  /** The composer holds something unsent: text, attachments or skills. */
  const hasComposerContent = useCallback((conversationId: string) => (
    Boolean(stores.chatDrafts.get()[conversationId]?.trim())
    || Boolean(composerAttachmentsRef.current[conversationId]?.length)
    || Boolean(selectedSkillsRef.current[conversationId]?.length)
  ), [stores]);
  // Only local, never-started placeholders with an empty composer are
  // disposable. A remote ID may represent history that has not been loaded yet.
  const isUnusedConversation = useCallback((conversation: ConversationRecord) => (
    !conversation.archived
    && !hasComposerContent(conversation.id)
    && !isPrivateConversation(conversation)
    && !conversation.v2ConversationId
    && !conversation.preview?.trim()
    && !turnIdsRef.current[conversation.id]
    && !pendingV2ConversationCreatesRef.current.has(conversation.id)
    && !pendingV2FirstPromptsRef.current.has(conversation.id)
    && canSwitchConversationAgent(conversation, {
      timeline: stores.timeline.forConversation(conversation.id),
      thinking: thinkingConversationsRef.current[conversation.id] === true,
    })
  ), [hasComposerContent, stores]);
  useEffect(() => {
    if (!hydrated || !conversations.some((item) => item.id === activeConversationId && item.workspaceId === activeWorkspaceId)) return;
    // A side chat's empty draft stays while its tab shows it.
    const unusedIds = new Set(conversations
      // (the pin ref, not the state: a tab pins in the commit that adds it).
      .filter((item) => item.id !== activeConversationId && !isConversationPinned(item.id) && isUnusedConversation(item))
      .map((item) => item.id));
    if (unusedIds.size === 0) return;
    for (const id of unusedIds) detachKanbanConversation(id);
    setConversations((current) => current.filter((item) => !unusedIds.has(item.id)));
    const withoutUnused = <T,>(current: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(current).filter(([id]) => !unusedIds.has(id)));
    setChatDrafts(withoutUnused);
    setComposerSelections(withoutUnused);
    setComposerAttachments(withoutUnused);
    setSelectedSkills(withoutUnused);
  }, [activeConversationId, activeWorkspaceId, conversations, hydrated, isConversationPinned, isUnusedConversation, pinnedConversations.ids, composerAttachments, selectedSkills]);
  const createConversation = useCallback((
    workspaceId: string,
    // `fresh` never recycles an unused draft: a kanban task owns each
    // conversation it starts, so two starts must not share one. `ephemeral`
    // marks the placeholder of a private conversation (always fresh, never
    // persisted, never reused by a normal "new conversation"). `select:
    // false` leaves the main view where it is (a side chat opening beside it).
    options?: { provider?: ProviderKind; providerProfile?: string; title?: string; backendConnectionId?: string; fresh?: boolean; ephemeral?: boolean; select?: boolean },
  ) => {
    const workspace = stores.workspaces.get().find((item) => item.id === workspaceId);
    if (!workspace) {
      desktopAlert(t('alert.workspaceNotFound'), t('alert.workspaceNotFoundBody'));
      return null;
    }
    const backendProfile = backendConnections.find((item) => item.id === options?.backendConnectionId) ?? backendConnections.find((item) => item.id === workspace.backendConnectionId);
    // None spans every backend: its new conversations start on the backend
    // chosen for it in Settings.
    const backendConnectionId = backendProfile?.id
      ?? workspace.backendConnectionId
      ?? (isNoneWorkspaceId(workspace.id) ? noWorkspaceBackendIdRef.current || null : null);
    // The agents the conversation's own backend offers.
    const providers = (backendConnectionId ? v2ProvidersByBackendRef.current[backendConnectionId] : undefined) ?? v2ProvidersRef.current;
    const agent = resolveCreateConversationAgent({
      requestedProvider: options?.provider,
      requestedProfile: options?.providerProfile,
      providers,
      conversations: stores.conversations.get(),
      activeConversationId: activeConversationRef.current,
      workspaceId: workspace.id,
    });
    if (!agent) {
      desktopAlert(
        options?.provider ? t('alert.agentUnavailable') : t('alert.noAgent'),
        options?.provider ? t('alert.agentUnavailableBody') : t('alert.noAgentHint'),
      );
      return null;
    }

    const rememberedSelection = resolveRememberedProviderSelection(backendConnectionId, agent.provider);
    const runModes = rememberedRunModes(
      providerModelPreferencesRef.current[providerModelPreferenceKey(backendConnectionId, agent.provider)],
      providers.find((item) => item.id === agent.provider)?.capabilities.permissionConfig,
    );
    const existing = options?.fresh || options?.ephemeral ? undefined : stores.conversations.get().find((item) =>
      item.workspaceId === workspaceId
      && item.backendConnectionId === backendConnectionId
      && !isConversationPinned(item.id)
      && isUnusedConversation(item));
    if (existing && existing.provider && !options?.provider && !options?.title) {
      const record = { ...existing, permissionMode: runModes.permissionMode, mode: runModes.mode };
      if (record.permissionMode !== existing.permissionMode || record.mode !== existing.mode) {
        setConversations((current) => current.map((item) => item.id === record.id ? record : item));
      }
      if (options?.select !== false) {
        setActiveWorkspaceId(workspace.id);
        setActiveConversationId(record.id);
      }
      return record;
    }
    const now = Date.now();
    const placeholder = {
      ...(existing ?? createDefaultConversation(workspace)),
      title: options?.title?.trim() || t('chat.newConversation'),
      provider: agent.provider,
      providerProfile: agent.providerProfile,
      permissionMode: runModes.permissionMode,
      mode: runModes.mode,
      backendConnectionId,
      model: rememberedSelection.model || undefined,
      reasoningEffort: rememberedSelection.reasoningEffort,
      ...(options?.ephemeral ? { ephemeral: true } : {}),
      createdAt: now,
      updatedAt: now,
    };
    setConversations((current) => [placeholder, ...current.filter((item) => item.id !== placeholder.id)]);
    if (options?.select !== false) {
      setActiveWorkspaceId(workspace.id);
      setActiveConversationId(placeholder.id);
    }
    return placeholder;
  }, [backendConnections, isConversationPinned, isUnusedConversation, resolveRememberedProviderSelection]);
  /** Gives a draft without an agent the one a new conversation there would
   * start with (its backend's agents, remembered model and run modes), in
   * place, so typed text and attachments stay. Every conversation runs
   * through an agent; the old local Codex path is gone. Resolves the record
   * to send with, or null (with an alert unless `quiet`) when no agent is
   * available or the record is retired local Codex history. */
  const ensureConversationAgent = useCallback((conversationId: string, { quiet = false }: { quiet?: boolean } = {}): ConversationRecord | null => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    if (!conversation) return null;
    if (isV2Conversation(conversation)) return conversation;
    if (conversation.legacyCodex) {
      if (!quiet) setLastError(t('sess.legacyCodexReadOnly'));
      return null;
    }
    const workspace = stores.workspaces.get().find((item) => item.id === conversation.workspaceId);
    const backendConnectionId = conversation.backendConnectionId
      ?? workspace?.backendConnectionId
      ?? (isNoneWorkspaceId(conversation.workspaceId) ? noWorkspaceBackendIdRef.current || null : null);
    const providers = (backendConnectionId ? v2ProvidersByBackendRef.current[backendConnectionId] : undefined) ?? v2ProvidersRef.current;
    const agent = resolveCreateConversationAgent({
      providers,
      conversations: stores.conversations.get(),
      activeConversationId: activeConversationRef.current,
      workspaceId: conversation.workspaceId,
    });
    if (!agent) {
      if (!quiet) desktopAlert(t('alert.noAgent'), t('alert.noAgentHint'));
      return null;
    }
    const rememberedSelection = resolveRememberedProviderSelection(backendConnectionId, agent.provider);
    const runModes = rememberedRunModes(
      providerModelPreferencesRef.current[providerModelPreferenceKey(backendConnectionId, agent.provider)],
      providers.find((item) => item.id === agent.provider)?.capabilities.permissionConfig,
    );
    const record: ConversationRecord = {
      ...conversation,
      provider: agent.provider,
      providerProfile: agent.providerProfile,
      permissionMode: runModes.permissionMode,
      mode: runModes.mode,
      backendConnectionId,
      model: rememberedSelection.model || undefined,
      reasoningEffort: rememberedSelection.reasoningEffort,
    };
    setConversations((current) => current.map((item) => (item.id === conversationId ? record : item)));
    return record;
  }, [resolveRememberedProviderSelection]);
  // The draft in view gets its agent as soon as its backend lists one, so
  // the composer shows that agent's models, permissions and commands.
  useEffect(() => {
    const conversation = conversations.find((item) => item.id === activeConversationId);
    if (!conversation || isV2Conversation(conversation) || conversation.legacyCodex) return;
    ensureConversationAgent(conversation.id, { quiet: true });
  }, [activeConversationId, conversations, ensureConversationAgent, v2Providers, v2ProvidersByBackend]);
  /** Open a backend-validated worktree as a separate workspace/conversation. */
  const openGitWorktree = useCallback((path: string, sourceConversationId: string): {
    workspace: WorkspaceRecord; conversation: ConversationRecord;
  } | null => {
    const source = stores.conversations.get().find(item => item.id === sourceConversationId);
    const sourceWorkspace = source && stores.workspaces.get().find(item => item.id === source.workspaceId);
    const targetPath = path.trim();
    if (!source || !sourceWorkspace || !targetPath || targetPath.includes('\0')
      || !(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(targetPath))) {
      setLastError(t('sess.worktreeInvalid'));
      return null;
    }
    const backendId = source.backendConnectionId ?? sourceWorkspace.backendConnectionId
      ?? activeBackendConnectionIdRef.current;
    if (backendId !== activeBackendConnectionIdRef.current
      || (source.backendConnectionId && sourceWorkspace.backendConnectionId
        && source.backendConnectionId !== sourceWorkspace.backendConnectionId)) {
      setLastError(t('sess.worktreeBackendSwitched'));
      return null;
    }
    const pathKey = (value: string) => value.replace(/[\\/]+$/, '') || '/';
    let workspace = stores.workspaces.get().find(item =>
      (item.backendConnectionId ?? activeBackendConnectionIdRef.current) === backendId
      && pathKey(item.path) === pathKey(targetPath));
    let conversation = workspace && stores.conversations.get().find(item =>
      item.workspaceId === workspace!.id
      && (item.backendConnectionId ?? workspace!.backendConnectionId ?? backendId) === backendId);
    if (!workspace) {
      // createWorkspace owns the normal defaults and sidebar selection. Publish
      // its records to refs immediately so a second click cannot create duplicates.
      const created = createWorkspace(displayNameFromPath(targetPath), targetPath, backendId);
      if (!created) return null;
      workspace = { ...created.workspace, backendConnectionId: backendId,
        model: sourceWorkspace.model, reasoningEffort: sourceWorkspace.reasoningEffort,
        approvalPolicy: sourceWorkspace.approvalPolicy, approvalsReviewer: sourceWorkspace.approvalsReviewer,
        sandboxMode: sourceWorkspace.sandboxMode, permissionProfile: sourceWorkspace.permissionProfile,
        serviceTier: sourceWorkspace.serviceTier, personality: sourceWorkspace.personality };
      const record = workspace;
      setWorkspaces(current => [record, ...current.filter(item => item.id !== record.id)]);
      conversation = created.conversation;
    }
    if (!conversation || !stores.conversations.get().some(item => item.id === conversation!.id)) {
      conversation = { ...(conversation ?? createDefaultConversation(workspace)),
        backendConnectionId: backendId, provider: source.provider, providerProfile: source.providerProfile,
        model: source.model, reasoningEffort: source.reasoningEffort, mode: source.mode,
        ...(source.mode === 'smart' ? { smartPhase: 'plan' as const, smartPhaseSequence: 0 } : {}),
        permissionMode: source.permissionMode };
      const record = conversation;
      setConversations(current => [record, ...current.filter(item => item.id !== record.id)]);
    }
    // Use current refs so rapid clicks reuse the same records. The backend
    // remains the source backend; the source native thread is never moved.
    activeWorkspaceRef.current = workspace.id;
    activeConversationRef.current = conversation.id;
    setActiveWorkspaceId(workspace.id);
    setActiveConversationId(conversation.id);
    setLastError('');
    return { workspace, conversation };
  }, [createWorkspace]);
  const switchConversationAgent = useCallback((conversationId: string, provider: ProviderKind) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickWorkspaceAndConversation'));
      return;
    }
    const { workspace, conversation } = context;
    if (conversation.provider === provider) {
      return;
    }
    if (
      pendingV2ConversationCreatesRef.current.has(conversation.id)
      || pendingV2FirstPromptsRef.current.has(conversation.id)
    ) {
      desktopAlert(t('alert.creatingConversation'), t('alert.creatingConversationBody'));
      return;
    }
    if (!canSwitchConversationAgent(conversation, {
      timeline: stores.timeline.forConversation(conversation.id),
      thinking: thinkingConversationsRef.current[conversation.id] === true,
    })) {
      desktopAlert(t('alert.cannotSwitchAgent'), t('alert.cannotSwitchAgentBody'));
      return;
    }
    const backendConnectionId = conversation.backendConnectionId ?? workspace.backendConnectionId ?? null;
    const descriptor = v2Providers.find((item) => item.id === provider);
    // A container installs a missing agent on the conversation's first send.
    const installable = (installableProvidersByBackendRef.current[backendIdForConversation(conversation.id)] ?? []).includes(provider);
    if (!descriptor || (!descriptor.available && !installable)) {
      desktopAlert(t('alert.agentUnavailable'), descriptor?.unavailableReason || t('alert.agentUnavailableBody'));
      return;
    }
    const rememberedSelection = resolveRememberedProviderSelection(backendConnectionId, provider);
    const runModes = rememberedRunModes(
      providerModelPreferencesRef.current[providerModelPreferenceKey(backendConnectionId, provider)],
      descriptor.capabilities.permissionConfig,
    );
    const updatedAt = Date.now();
    const patch: Partial<ConversationRecord> = {
      provider,
      providerProfile: descriptor.profiles[0],
      permissionMode: runModes.permissionMode,
      mode: runModes.mode,
      backendConnectionId,
      model: rememberedSelection.model || undefined,
      reasoningEffort: rememberedSelection.reasoningEffort,
      v2ConversationId: undefined,
      threadId: '',
      nativeStatus: '',
      localAdapterState: 'idle',
      updatedAt,
    };
    setConversations((current) => current.map((item) => (
      item.id === conversation.id ? { ...item, ...patch } : item
    )));
    setConversationSelectedSkills(conversation.id, []);
  }, [getConversationContext, resolveRememberedProviderSelection, setConversationSelectedSkills, v2Providers]);
  const renameConversation = useCallback((conversationId: string, title: string) => {
    const nextTitle = title.trim();
    if (!nextTitle) {
      desktopAlert(t('alert.nameRequired'), t('alert.conversationTitleBody'));
      return;
    }
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickThread'));
      return;
    }
    if (refuseReadOnlyWrite(context.conversation)) return;
    const { conversation } = context;
    const previousTitle = conversation.title;
    updateConversation(conversationId, { title: nextTitle });
    const v2ConversationId = conversation.v2ConversationId;
    if (isV2Conversation(conversation) && v2ConversationId) {
      // The backend seals the title into `titleEnc`; the local title stays
      // until the sealed one is readable, so it neither flashes back to the
      // provider name nor reverts on the next list poll.
      const backendId = backendIdForConversation(conversationId);
      conversationListEtagRef.current.delete(backendId);
      void (async () => {
        try {
          const manifest = await v2ApiForConversation(conversationId).updateConversation(v2ConversationId, { title: nextTitle });
          historyEncryptionRef.current?.rememberTitle(backendId, manifest, nextTitle);
          setV2ConversationsByBackend((current) => {
            const manifests = current[backendId];
            if (!manifests) return current;
            return { ...current, [backendId]: manifests.map((item) => (item.id === manifest.id ? manifest : item)) };
          });
          // A list poll that landed mid-request may have restored the old title.
          updateConversation(conversationId, { title: manifest.title || nextTitle });
        } catch (error) {
          updateConversation(conversationId, { title: previousTitle });
          toast.danger(t('sess.renameFailed'), { description: error instanceof Error ? error.message : undefined });
        }
      })();
    }
    // A draft without an agent only has its local title.
  }, [getConversationContext, updateConversation, v2ApiForConversation]);
  /** Lists and opens `forkId`, a fork of `conversation` the backend just
   * made, with the source's settings. */
  const adoptForkedConversation = useCallback(async (
    conversation: ConversationRecord,
    workspace: { id: string },
    forkId: string,
    forkTitle = t('sess.forkTitle', { title: conversation.title || t('sess.conversation') }),
  ) => {
    // The fork lives on the source conversation's backend; its sealed
    // title is decrypted, else the title this device asked for stays.
    const backendId = backendIdForConversation(conversation.id);
    bumpManifestEpoch(backendId);
    const fetched = await withDecryptedManifest(backendId, await v2ApiForConversation(conversation.id).getConversation(forkId));
    if (!fetched.title) historyEncryptionRef.current?.rememberTitle(backendId, fetched, forkTitle);
    const created = fetched.title ? fetched : { ...fetched, title: forkTitle };
    const record = { ...conversationFromManifest(created, workspace.id), backendConnectionId: conversation.backendConnectionId,
      model: conversation.model, reasoningEffort: conversation.reasoningEffort,
      permissionMode: conversation.permissionMode, mode: conversation.mode,
      // A smart fork plans again; the copied history (up to the fork's
      // last sequence) holds handoffs that must not move it on.
      ...(conversation.mode === 'smart' ? { smartPhase: 'plan' as const, smartPhaseSequence: created.lastSequence ?? 0 } : {}) };
    setConversations((current) => [record, ...current.filter((item) => item.id !== record.id)]);
    setActiveWorkspaceId(workspace.id);
    setActiveConversationId(record.id);
    await recoverConversation(record.id);
    subscribeV2Conversation(created.id, {
      afterSequence: conversationRecoveryRef.current?.get(created.id)?.appliedSequence ?? 0,
      limit: 500,
    });
  }, [recoverConversation, subscribeV2Conversation, v2ApiForConversation]);
  /** Forks the conversation; with `throughTurnId`, only its history through
   * that finished turn (the provider's `forkAt`). */
  const forkConversation = useCallback((conversationId: string, throughTurnId?: string) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickThread'));
      return null;
    }
    const { workspace, conversation } = context;
    if (refuseReadOnlyWrite(conversation)) return null;
    // The backend refuses to fork private conversations.
    if (isPrivateConversation(conversation)) {
      setLastError(t('private.forkRefused'));
      return null;
    }
    if (conversation.v2ConversationId) {
      const provider = providersForConversation(conversation).find((item) => item.id === conversation.provider);
      if (!provider?.capabilities.controlActions?.includes('fork')) {
        setLastError(t('sess.forkUnsupported'));
        return null;
      }
      if (thinkingConversationsRef.current[conversation.id]) {
        setLastError(t('sess.forkBusy'));
        return null;
      }
      void (async () => {
        try {
          const forkTitle = t('sess.forkTitle', { title: conversation.title || t('sess.conversation') });
          const result = await sendProtocolCommand({ id: createRequestId('fork'), type: 'conversation.fork', payload: {
            conversationId: conversation.v2ConversationId, title: forkTitle, ...(throughTurnId ? { throughTurnId } : {}),
          } }, 45_000);
          if (typeof result.conversationId !== 'string') throw new Error(t('sess.forkNoId'));
          await adoptForkedConversation(conversation, workspace, result.conversationId, forkTitle);
        } catch (error) { setLastError(error instanceof Error ? error.message : t('sess.forkFailed')); }
      })();
      return null;
    }
    // Only an agent conversation the backend holds can be forked.
    setLastError(t('sess.forkUnsupported'));
    return null;
  }, [adoptForkedConversation, getConversationContext, sendProtocolCommand, settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  /** Loads which turns of `conversationId` can be rolled back to. */
  const loadCheckpoints = useCallback((conversationId: string) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    if (!conversation?.v2ConversationId || isPrivateConversation(conversation)) return;
    if (!checkpointBackendsRef.current[backendIdForConversation(conversationId)]) return;
    void v2ApiForConversation(conversationId).conversationCheckpoints(conversation.v2ConversationId)
      .then((listed) => {
        const turns = listed.flatMap((checkpoint) => (checkpoint.kind === 'turn' && checkpoint.turnId ? [checkpoint.turnId] : []));
        setCheckpointTurns((current) => {
          const previous = current[conversationId];
          return previous && previous.length === turns.length && previous.every((id, index) => id === turns[index])
            ? current : { ...current, [conversationId]: turns };
        });
      })
      // The rollback action stays as it was; the next event retries.
      .catch((error) => console.warn('checkpoint list failed', error instanceof Error ? error.message : error));
  }, [stores, v2ApiForConversation]);
  loadCheckpointsRef.current = loadCheckpoints;
  useEffect(() => {
    if (activeConversationId) loadCheckpoints(activeConversationId);
  }, [activeConversationId, checkpointBackends, loadCheckpoints]);
  useEffect(() => {
    for (const id of pinnedV2Key ? pinnedV2Key.split('\n') : []) loadCheckpoints(id);
  }, [checkpointBackends, loadCheckpoints, pinnedV2Key]);
  /** What rolling `conversationId` back to `checkpointId` would change now. */
  const previewCheckpoint = useCallback(async (conversationId: string, checkpointId: string): Promise<CheckpointPreview> => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    if (!conversation?.v2ConversationId) throw new Error(t('sess.forkUnsupported'));
    return v2ApiForConversation(conversationId).checkpointPreview(conversation.v2ConversationId, checkpointId);
  }, [stores, v2ApiForConversation]);
  /** Rolls the workspace files back to a checkpoint (`conversation.rollback`);
   * `fork` continues in a fork through the checkpoint's turn. Resolves with
   * the backend's result, or null after reporting why it did not happen.
   * Never resent: a lost answer is reported as unknown. */
  const rollbackConversation = useCallback(async (
    conversationId: string,
    checkpointId: string,
    mode: RollbackMode,
    options: { undo?: boolean } = {},
  ): Promise<RollbackResult | null> => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickThread'));
      return null;
    }
    const { workspace, conversation } = context;
    if (refuseReadOnlyWrite(conversation) || !conversation.v2ConversationId || isPrivateConversation(conversation)) return null;
    if (thinkingConversationsRef.current[conversation.id]) {
      setLastError(t('chat.rollbackBlockedRunning'));
      return null;
    }
    const backendId = backendIdForConversation(conversation.id);
    let result: RollbackResult;
    try {
      result = await sendProtocolCommand({ id: createRequestId('rollback'), ...conversationRollbackFrame(conversation.v2ConversationId, checkpointId, mode) }, 120_000, backendId) as unknown as RollbackResult;
    } catch (error) {
      if (error instanceof ProtocolCommandError && error.state === 'unknown') setLastError(t('chat.rollbackUnknown'));
      else toast.danger(t('chat.rollbackFailed'), { description: error instanceof Error ? error.message : undefined, conversationId: conversation.id });
      return null;
    }
    if (gitDiffByConversationRef.current[conversation.id]) void requestGitDiff(conversation.id);
    if (options.undo) {
      toast.info(t('chat.rollbackUndone', { count: result.changedFiles }), { conversationId: conversation.id });
    } else {
      toast.success(t('chat.rollbackDone', { count: result.changedFiles }), {
        conversationId: conversation.id,
        timeout: 10_000,
        actionProps: {
          children: t('chat.rollbackUndo'),
          onPress: () => void rollbackConversationRef.current(conversation.id, result.undoCheckpointId, 'filesOnly', { undo: true }),
        },
      });
    }
    if (result.forkedFrom && typeof result.conversationId === 'string') {
      try {
        await adoptForkedConversation(conversation, workspace, result.conversationId);
      } catch (error) {
        setLastError(error instanceof Error ? error.message : t('sess.forkFailed'));
      }
    } else {
      loadCheckpoints(conversation.id);
    }
    return result;
  }, [getConversationContext, loadCheckpoints, requestGitDiff, sendProtocolCommand, v2ApiForConversation]);
  const rollbackConversationRef = useRef(rollbackConversation);
  rollbackConversationRef.current = rollbackConversation;
  const removeConversation = useCallback((conversationId: string) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      return;
    }
    const { workspace, conversation } = context;
    const nextActive = stores.conversations.get().find(
      (item) => item.workspaceId === workspace.id && item.id !== conversationId && item.archived !== true,
    );
    updateConversation(conversationId, { archived: true, nativeStatus: 'archived' });
    setChatDrafts((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    setComposerSelections((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    setComposerAttachments((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    setSelectedSkills((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    setTurnIds((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    setThinkingConversations((current) => {
      const { [conversationId]: _removed, ...rest } = current;
      return rest;
    });
    stopTerminalsWhere((terminal) => terminal.conversationId === conversationId);
    setTerminalById((current) => {
      const next = { ...current };
      for (const [terminalId, terminal] of Object.entries(current)) {
        if (terminal.conversationId === conversationId || terminalId === terminalIdForConversation(conversationId)) delete next[terminalId];
      }
      return next;
    });
    if (activeConversationRef.current === conversationId) {
      setActiveConversationId(nextActive?.id ?? '');
    }
    if (conversation.v2ConversationId) {
      unsubscribeV2Conversation(conversation.v2ConversationId);
    }
  }, [getConversationContext, unsubscribeV2Conversation, updateConversation]);

  return {
    applyConversationPermissionMode,
    applyConversationWorkMode,
    applyPermissionProfile,
    composerAttachmentsRef,
    createConversation,
    createWorkspace,
    ensureConversationAgent,
    forkConversation,
    forkWorkspace,
    openAgentCallConversation,
    openExperimentalFeatures,
    openGitDiff,
    openGitWorktree,
    openTerminal,
    previewCheckpoint,
    removeConversation,
    removeWorkspace,
    renameConversation,
    renameWorkspace,
    requestGitDiff,
    restartSmartPlanForSkills,
    rollbackConversation,
    selectConversation,
    selectGitRepo,
    selectWorkspace,
    selectedSkillsRef,
    stopAgentCall,
    switchConversationAgent,
  };
}

export type ConversationActions = ReturnType<typeof useConversationActions>;
