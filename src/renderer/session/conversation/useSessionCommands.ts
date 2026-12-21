import { useCallback, useEffect, useMemo, useRef } from 'react';
import { t } from '../../i18n';
import { createRequestId, eventPayloadData, normalizeReasoningEffort, PendingRequest, permissionDecision, PermissionOption, WorkspaceRecord } from '@todex/protocol/todex';
import type { ConversationEvent, PermissionMode, ProviderKind, SkillCatalogDescriptor } from '@todex/protocol/v2';
import { desktopAlert } from '../../lib/desktopAlert';
import { attachmentSummary, backendApi, buildConversationCancelMessage, canonicalSlashCommand, conversationPermissionCapabilities, type ConversationRecord, createDefaultConversation, DEFAULT_COMPOSER_SELECTION, expandTextCapsules, isPrivateConversation, isStaleCancelResult, isV2Conversation, isVersionMismatch, liveComposerAttachments, makeSystemEntry, mergeSequenceRanges, parseMentionReferences, PERMISSION_PRESETS, providerHasBackendQueue, type SelectedSkillAttachment, selectedSkillSummary, summarizeMentionReferences } from '../helpers';
import { historyTailCache } from '../historyCache';
import { forgetConversationNotifications } from '../notificationFeed';
import { privateConversationIds, vanishedPrivateConversations, withoutPrivateEntries } from '../privateConversations';
import { toast } from '../../components/ui/toast-store';
import type { ScheduleWorkMode } from '../scheduleConfig';
import { attachKanbanTask, replaceKanbanTaskConversationById } from '../kanbanTasks';
import { parseFollowUpQueue, parseTakenFollowUp, type TakenFollowUp } from '@todex/protocol/conversationRuntime';
import { followUpQueueFrame } from '@todex/protocol/conversationCommands';
import { claudeRegionError } from '../claudeRegion';
import type { CapabilityManager } from '../../screens/CapabilitiesPanel';
import { conversationTranscriptMarkdown, fetchConversationTranscriptTail, transcriptEntries } from '@todex/protocol/conversationExport';
import { linkOrUploadPromptFile, type LocalPromptFile, uploadPromptFile } from '../promptUploads';
import { isConversationRuntimeBusy } from '../conversationRecovery';
import { loadJson, saveJson } from '../../lib/storage';
import { LIVE_TRANSCRIPTS_STORAGE_KEY } from '../sessionInternals';
import { isLocalBackendUrl } from '@todex/protocol/mobileParity';
import { platform } from '../../platform';
import { findPromptCommand, routePiSlashCommand } from '../providerCommands';
import { historyRetryPrompt, historyRetryRequest, historyRetrySequence } from '@todex/protocol/historyEncryption';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';
import type { ProviderCatalog } from '../provider/useProviderCatalog';
import type { ConversationRecoveryCoordinator } from '../conversation/useConversationRecoveryCoordinator';
import type { BackendTransport } from '../connection/useBackendTransport';
import type { ConversationActions } from '../conversation/useConversationActions';
import type { PromptSubmission } from '../composer/usePromptSubmission';
import type { SchedulingAndQueue } from '../scheduling/useSchedulingAndQueue';

export type UseSessionCommandsDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
  catalog: ProviderCatalog;
  recovery: ConversationRecoveryCoordinator;
  transport: BackendTransport;
  conversationActions: ConversationActions;
  submission: PromptSubmission;
  scheduling: SchedulingAndQueue;
};

export function useSessionCommands({ core, persistence, catalog, recovery, transport, conversationActions, submission, scheduling }: UseSessionCommandsDeps) {
  const {
    activeBackendConnectionId,
    activeBackendConnectionIdRef,
    activeConversationId,
    activeConversationRef,
    activeWorkspaceId,
    backendIdForConversation,
    backendWakeGateRef,
    bumpManifestEpoch,
    capabilityCatalogs,
    composerAttachments,
    conversationEventBatcherRef,
    conversationHasPendingWork,
    conversationListEtagRef,
    conversationRecoveryRef,
    conversations,
    decryptedHistoryReplay,
    forgetVanishedPrivateRef,
    historyEncryptionRef,
    hydrated,
    isConversationPinned,
    liveTranscripts,
    openPanel,
    pendingV2SubmissionsRef,
    profileFor,
    projectedRuntimeListsRef,
    providerCommands,
    providersForConversation,
    pruneConversationState,
    refreshProviderCommands,
    refuseClaudeOperation,
    refuseReadOnlyWrite,
    rememberProviderModelSelection,
    resolvePermissionMode,
    resolveRememberedProviderSelection,
    selectedSkills,
    sentAttachmentRecordsRef,
    serverVersion,
    setActiveConversationId,
    setActiveWorkspaceId,
    setConversationAttachments,
    setConversationChatDraft,
    setConversationComposerSelection,
    setConversationRuntimeById,
    setConversationSelectedSkills,
    setConversations,
    setEarlierHistory,
    setLastError,
    setOpenStatusByConversation,
    setRecoveringConversations,
    setThinkingConversations,
    setTurnIds,
    setUsageRecords,
    settings,
    settingsForBackend,
    stores,
    thinkingConversations,
    thinkingConversationsRef,
    v2ApiForConversation,
    v2ProvidersRef,
    withDecryptedTitles,
    workspaces,
  } = core;
  const {
    activeWorkspace,
    updateSentAttachmentRecords,
  } = persistence;
  const {
    getProviderCommandCatalog,
    refreshCapabilityCatalog,
  } = catalog;
  const {
    appendTimeline,
    getConversationContext,
    pendingRequests,
    recentConversationIdsRef,
    recoverConversation,
    rememberMentionReferences,
    updateConversation,
  } = recovery;
  const {
    controlConversation,
    linkStatusRef,
    sendProtocolCommand,
    sendRawProtocolFrame,
    unsubscribeV2Conversation,
  } = transport;
  const {
    applyConversationPermissionMode,
    applyConversationWorkMode,
    applyPermissionProfile,
    createConversation,
    ensureConversationAgent,
    forkConversation,
    openExperimentalFeatures,
    openGitDiff,
    previewCheckpoint,
    removeConversation,
    renameConversation,
    rollbackConversation,
  } = conversationActions;
  const {
    sendV2Prompt,
    v2PromptFields,
  } = submission;
  const {
    editFollowUpQueue,
    hasConversationHistory,
    queueWhileBusy,
    refreshFollowUpQueue,
    scheduleChat,
    scheduleConversation,
  } = scheduling;

  // Action menus send a separate message without replacing the composer's draft.
  const sendAgentMessage = useCallback(async (text: string, conversationId: string): Promise<'sent' | 'queued' | false> => {
    const context = getConversationContext(conversationId);
    if (!context || !text.trim()) return false;
    const pending = pendingV2SubmissionsRef.current.get(conversationId);
    if (pending?.phase === 'unknown') {
      setLastError(t('sess.checkSendState'));
      return false;
    }
    if (thinkingConversationsRef.current[conversationId] || pending) {
      return await queueWhileBusy(conversationId, { id: createRequestId('queued'), text, attachments: [], skills: [] })
        ? 'queued' : false;
    }
    if (!ensureConversationAgent(conversationId)) return false;
    return await sendV2Prompt(text, conversationId) ? 'sent' : false;
  }, [ensureConversationAgent, getConversationContext, queueWhileBusy, sendV2Prompt]);
  const toggleCatalogSkill = useCallback((conversationId: string, skill: SkillCatalogDescriptor, provider: ProviderKind) => {
    if (!skill.valid) {
      desktopAlert(t('alert.skillInvalid'), skill.error || t('alert.skillInvalidBody'));
      return;
    }
    const nextSkill: SelectedSkillAttachment = {
      name: skill.name,
      path: skill.source,
      displayName: skill.name,
      resourceId: skill.resourceId,
      provider,
    };
    setConversationSelectedSkills(conversationId, (current) => {
      const exists = current.some((item) => item.resourceId === skill.resourceId || (item.name === skill.name && item.path === skill.source));
      if (exists) {
        return current.filter((item) => item.resourceId !== skill.resourceId && (item.name !== skill.name || item.path !== skill.source));
      }
      return [...current, nextSkill];
    });
  }, [setConversationSelectedSkills]);
  const previewSkillResource = useCallback(async (provider: ProviderKind, resourceId: string) => {
    const workspacePath = activeWorkspace?.path || settings.defaultWorkspacePath;
    if (!workspacePath) {
      throw new Error(t('sess.pickWorkspaceFirst'));
    }
    const api = backendApi(settings);
    const result = await api.getSkillResource(provider, workspacePath, resourceId);
    return result.content;
  }, [activeWorkspace?.path, settings.deviceSecret, settings.defaultWorkspacePath, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl]);
  const getMcpServerConfig = useCallback(async (provider: ProviderKind, resourceId: string) => {
    const workspacePath = activeWorkspace?.path || settings.defaultWorkspacePath;
    if (!workspacePath) {
      throw new Error(t('sess.pickWorkspaceFirst'));
    }
    return backendApi(settings).getMcpServerConfig(provider, workspacePath, resourceId);
  }, [activeWorkspace?.path, settings.deviceSecret, settings.defaultWorkspacePath, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl]);
  // Shared skill folders and files such as `.mcp.json` are read by several
  // providers, so a write reloads every catalog already on screen.
  const mutateCapabilityCatalog = useCallback(async <T,>(
    provider: ProviderKind,
    write: (api: ReturnType<typeof backendApi>, workspacePath: string) => Promise<T>,
  ): Promise<T> => {
    const workspacePath = activeWorkspace?.path || settings.defaultWorkspacePath;
    if (!workspacePath) {
      throw new Error(t('sess.pickWorkspaceFirst'));
    }
    const result = await write(backendApi(settings), workspacePath);
    const loaded = (Object.keys(capabilityCatalogs) as ProviderKind[]).filter((kind) => capabilityCatalogs[kind]);
    await Promise.all([...new Set([provider, ...loaded])].map((kind) => refreshCapabilityCatalog(kind)));
    return result;
  }, [activeWorkspace?.path, capabilityCatalogs, refreshCapabilityCatalog, settings.deviceSecret, settings.defaultWorkspacePath, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl]);
  /** Per-conversation disk usage on the active backend, titles decrypted. */
  /** History storage of a backend (the focused one by default). */
  const getHistoryStorage = useCallback(async (backendId = activeBackendConnectionIdRef.current) => {
    const response = await backendApi(settingsForBackend(backendId)).getHistoryStorage();
    return { ...response, conversations: withDecryptedTitles(backendId, response.conversations) as typeof response.conversations };
  }, [settingsForBackend]);
  /** Drops local records of conversations a backend (the focused one by
   * default) already deleted. */
  const forgetDeletedConversations = useCallback((v2ConversationIds: string[], backendId = activeBackendConnectionIdRef.current) => {
    const deleted = new Set(v2ConversationIds);
    if (deleted.size === 0) return;
    for (const id of deleted) {
      unsubscribeV2Conversation(id);
      void historyTailCache?.forgetConversation(backendId, id);
    }
    const removed = stores.conversations.get().filter((item) => (
      item.v2ConversationId && deleted.has(item.v2ConversationId) && backendIdForConversation(item.id) === backendId
    ));
    const removedIds = new Set(removed.map((item) => item.id));
    if (removedIds.has(activeConversationRef.current)) {
      const active = removed.find((item) => item.id === activeConversationRef.current);
      const nextActive = stores.conversations.get().find(
        (item) => item.workspaceId === active?.workspaceId && !removedIds.has(item.id) && item.archived !== true,
      );
      setActiveConversationId(nextActive?.id ?? '');
    }
    setConversations((current) => current.filter((item) => !removedIds.has(item.id)));
    pruneConversationState([...removedIds], { drafts: true });
    forgetConversationNotifications(removedIds);
    if (sentAttachmentRecordsRef.current.some((record) => removedIds.has(record.conversationId))) {
      updateSentAttachmentRecords(sentAttachmentRecordsRef.current.filter((record) => !removedIds.has(record.conversationId)));
    }
  }, [pruneConversationState, unsubscribeV2Conversation, updateSentAttachmentRecords]);
  // A private conversation its backend no longer lists died with a daemon
  // restart: everything this client held of it goes (record, subscription,
  // runtime, receipts, usage, notifications), and the user is told once.
  forgetVanishedPrivateRef.current = (backendId, manifests) => {
    const gone = vanishedPrivateConversations(stores.conversations.get(), manifests, stores.workspaces.get(), backendId)
      .filter((item) => backendIdForConversation(item.id) === backendId);
    if (!gone.length) return;
    const ids = privateConversationIds(gone);
    const localIds = gone.map((item) => item.id);
    conversationEventBatcherRef.current?.flush();
    for (const item of gone) conversationRecoveryRef.current?.release(item.v2ConversationId!);
    forgetDeletedConversations(gone.map((item) => item.v2ConversationId!), backendId);
    const without = <T,>(current: Record<string, T>) => {
      if (!localIds.some((id) => id in current)) return current;
      const next = { ...current };
      for (const id of localIds) delete next[id];
      return next;
    };
    for (const id of localIds) projectedRuntimeListsRef.current.delete(id);
    setConversationRuntimeById(without);
    setRecoveringConversations(without);
    setOpenStatusByConversation(without);
    setEarlierHistory(without);
    setTurnIds(without);
    setThinkingConversations(without);
    stores.timeline.removeConversations(ids);
    updateSentAttachmentRecords(withoutPrivateEntries(sentAttachmentRecordsRef.current, ids));
    setUsageRecords((current) => withoutPrivateEntries(current, ids));
    recentConversationIdsRef.current = recentConversationIdsRef.current.filter((id) => !ids.has(id));
    forgetConversationNotifications(ids);
    toast.info(t('private.cleared'));
  };
  /** Deletes backend conversations for good (unlike removeConversation,
   * which archives) and drops their local records right away. */
  const purgeConversations = useCallback(async (v2ConversationIds: string[], backendId = activeBackendConnectionIdRef.current) => {
    conversationListEtagRef.current.delete(backendId);
    const result = await backendApi(settingsForBackend(backendId)).cleanupConversations(v2ConversationIds);
    forgetDeletedConversations(result.deleted, backendId);
    return result;
  }, [forgetDeletedConversations, settingsForBackend]);
  /** The sidebar's "delete": a backend conversation is deleted for good with
   * its Agent Calling children; retired local Codex history (only on this
   * device) is deleted here; a draft not created yet is archived. Resolves
   * a skip (e.g. `CONFLICT` while it runs) instead of throwing for it. */
  const deleteConversation = useCallback(async (conversationId: string): Promise<
    { status: 'deleted' | 'archived' } | { status: 'skipped'; code: string; message: string }
  > => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2ConversationId = conversation?.v2ConversationId;
    if (conversation?.legacyCodex) {
      removeConversation(conversationId);
      setConversations((current) => current.filter((item) => item.id !== conversationId));
      stores.timeline.removeConversations(new Set([conversationId]));
      pruneConversationState([conversationId], { drafts: true });
      return { status: 'deleted' };
    }
    if (!conversation || !isV2Conversation(conversation) || !v2ConversationId) {
      removeConversation(conversationId);
      return { status: 'archived' };
    }
    const backendId = backendIdForConversation(conversationId);
    const result = await purgeConversations([v2ConversationId], backendId);
    bumpManifestEpoch(backendId);
    const skip = result.skipped.find((item) => item.conversationId === v2ConversationId) ?? result.skipped[0];
    if (!result.deleted.includes(v2ConversationId)) {
      return { status: 'skipped', code: skip?.code ?? '', message: skip?.message ?? '' };
    }
    const children = stores.conversations.get()
      .filter((item) => item.parentConversationId === v2ConversationId && item.v2ConversationId)
      .map((item) => item.v2ConversationId as string);
    forgetDeletedConversations(children, backendId);
    return { status: 'deleted' };
  }, [forgetDeletedConversations, purgeConversations, removeConversation]);
  /** Updates a scheduled conversation's agent/model/mode settings, schedule
   * time, and head prompt. Switching agents is allowed when the conversation
   * has no real turn history yet: a replacement scheduled conversation is
   * created and verified before deleting the old one. */
  const updateScheduledConversation = useCallback(async (
    conversationId: string,
    update: {
      provider: ProviderKind;
      providerProfile?: string;
      model?: string;
      reasoningEffort?: string | null;
      permissionMode?: PermissionMode;
      mode: ScheduleWorkMode;
      prompt: string;
      at?: string;
      taskId?: string;
    },
  ): Promise<{ ok: boolean; conversationId?: string }> => {
    const context = getConversationContext(conversationId);
    const conversation = context?.conversation;
    const workspace = context?.workspace;
    const v2Id = conversation?.v2ConversationId;
    if (!context || !conversation || !workspace || !v2Id) return { ok: false };
    if (isPrivateConversation(conversation)) {
      setLastError(t('private.scheduleRefused'));
      return { ok: false };
    }
    if (refuseReadOnlyWrite(conversation)) return { ok: false };
    const nextPrompt = update.prompt.trim();
    if (!nextPrompt) return { ok: false };
    const backendId = backendIdForConversation(conversationId);
    const providers = providersForConversation(conversation);
    const targetProvider = providers.find((item) => item.id === update.provider && item.available);
    if (!targetProvider || targetProvider.capabilities.scheduledConversations !== true) {
      setLastError(t('sess.scheduleNeedsUpgrade'));
      return { ok: false };
    }
    const targetAt = update.at ?? conversation.schedule?.at;
    if (!targetAt || !(Date.parse(targetAt) > Date.now())) {
      setLastError(t('kanban.schedulePast'));
      return { ok: false };
    }

    if (update.provider !== conversation.provider) {
      if (hasConversationHistory(conversationId)) {
        setLastError(t('alert.cannotSwitchAgentBody'));
        return { ok: false };
      }
      const created = createConversation(conversation.workspaceId, {
        title: conversation.title,
        provider: update.provider,
        providerProfile: update.providerProfile && targetProvider.profiles.includes(update.providerProfile)
          ? update.providerProfile
          : targetProvider.profiles[0],
        fresh: true,
        select: false,
      });
      if (!created) return { ok: false };
      const patch: Partial<ConversationRecord> = {
        model: update.model || undefined,
        reasoningEffort: update.reasoningEffort ?? null,
        permissionMode: update.permissionMode,
        mode: update.mode,
      };
      setConversations((current) => current.map((item) => item.id === created.id ? { ...item, ...patch } : item));
      setConversationChatDraft(created.id, nextPrompt);
      const scheduled = await scheduleChat(created.id, targetAt);
      const newRecord = stores.conversations.get().find((item) => item.id === created.id);
      if (!scheduled || !newRecord?.v2ConversationId) {
        setConversationChatDraft(created.id, '');
        setConversations((current) => current.filter((item) => item.id !== created.id));
        return { ok: false };
      }
      replaceKanbanTaskConversationById(conversation.id, newRecord.v2ConversationId);
      replaceKanbanTaskConversationById(v2Id, newRecord.v2ConversationId);
      if (update.taskId) attachKanbanTask(update.taskId, newRecord.v2ConversationId);
      await deleteConversation(conversationId).catch(() => undefined);
      return { ok: true, conversationId: newRecord.id };
    }

    if (refuseClaudeOperation(conversation)) return { ok: false };
    if (update.at && (update.at !== conversation.schedule?.at || conversation.schedule?.interrupted)) {
      if (!await scheduleConversation(conversationId, update.at)) return { ok: false };
    }
    const permMode = update.permissionMode ?? resolvePermissionMode(conversation, workspace);
    if (!permMode) {
      setLastError(t('sess.permissionSelectRequired'));
      return { ok: false };
    }
    const updatedRecord: ConversationRecord = {
      ...conversation,
      providerProfile: update.providerProfile ?? conversation.providerProfile,
      model: update.model || undefined,
      reasoningEffort: update.reasoningEffort ?? null,
      permissionMode: permMode,
      mode: update.mode,
      updatedAt: Date.now(),
    };
    setConversations((current) => current.map((item) => item.id === conversationId ? { ...item, ...updatedRecord, schedule: item.schedule } : item));

    const queue = await refreshFollowUpQueue(conversationId);
    const first = queue?.items[0];
    const hadMore = (queue?.items.length ?? 0) > 1;
    let taken: TakenFollowUp | undefined;
    if (first) {
      try {
        const takeRes = await sendProtocolCommand(
          { id: createRequestId('queue-take'), ...followUpQueueFrame('take', v2Id, { itemId: first.id }) },
          undefined,
          backendId,
        );
        taken = parseTakenFollowUp(takeRes.item);
        if (takeRes.queue !== undefined) conversationRecoveryRef.current?.adoptFollowUpQueue(v2Id, parseFollowUpQueue(takeRes.queue));
      } catch {
        const removed = await editFollowUpQueue(conversationId, 'remove', first.id);
        if (!removed) return { ok: false };
      }
    }

    try {
      const baseFields = v2PromptFields(updatedRecord, workspace, permMode, nextPrompt, [], []);
      const addPayload: Record<string, unknown> = {
        ...baseFields,
        itemId: createRequestId('queued'),
        ...(taken?.content.length ? { content: taken.content } : {}),
        ...(taken?.skills.length ? { skills: taken.skills } : {}),
        ...(hadMore ? { front: true } : {}),
      };
      const frame = followUpQueueFrame('add', v2Id, addPayload);
      await sendProtocolCommand({ id: createRequestId('queue-add'), ...frame }, undefined, backendId);
      await refreshFollowUpQueue(conversationId);
      return { ok: true, conversationId };
    } catch (error) {
      if (taken) {
        try {
          const oldPerm = resolvePermissionMode(conversation, workspace) ?? permMode;
          const rollbackFields = v2PromptFields(conversation, workspace, oldPerm, taken.text, [], []);
          const rollbackFrame = followUpQueueFrame('add', v2Id, {
            ...rollbackFields,
            itemId: taken.id,
            ...(taken.content.length ? { content: taken.content } : {}),
            ...(taken.skills.length ? { skills: taken.skills } : {}),
            front: true,
          });
          await sendProtocolCommand({ id: createRequestId('queue-add'), ...rollbackFrame }, undefined, backendId);
          await refreshFollowUpQueue(conversationId);
        } catch { /* ignore rollback error */ }
      }
      if (!claudeRegionError(error)) {
        setLastError(error instanceof Error ? error.message : t('sess.requestFailed', { method: 'conversation.queue.add' }));
      }
      return { ok: false };
    }
  }, [
    createConversation,
    deleteConversation,
    editFollowUpQueue,
    getConversationContext,
    hasConversationHistory,
    refreshFollowUpQueue,
    scheduleChat,
    scheduleConversation,
    sendProtocolCommand,
    setConversationChatDraft,
    setLastError,
    stores,
    v2PromptFields,
  ]);
  const capabilityManager = useMemo<CapabilityManager>(() => ({
    createSkill: (provider, input) => mutateCapabilityCatalog(provider, (api, workspace) => api.createSkill(provider, workspace, input)),
    updateSkill: (provider, resourceId, content) => mutateCapabilityCatalog(provider, (api, workspace) => api.updateSkill(provider, workspace, resourceId, content)),
    deleteSkill: (provider, resourceId) => mutateCapabilityCatalog(provider, (api, workspace) => api.deleteSkill(provider, workspace, resourceId)).then(() => undefined),
    createMcpServer: (provider, input) => mutateCapabilityCatalog(provider, (api, workspace) => api.createMcpServer(provider, workspace, input)),
    updateMcpServer: (provider, resourceId, input) => mutateCapabilityCatalog(provider, (api, workspace) => api.updateMcpServer(provider, workspace, resourceId, input)),
    deleteMcpServer: (provider, resourceId) => mutateCapabilityCatalog(provider, (api, workspace) => api.deleteMcpServer(provider, workspace, resourceId)).then(() => undefined),
  }), [mutateCapabilityCatalog]);
  const refreshMcpServer = useCallback((conversationId: string, resourceId: string) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId) ?? null;
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !isV2Conversation(conversation) || !v2Id) {
      desktopAlert(t('alert.needCreatedConversation'), t('alert.needMessageRefreshMcp'));
      return false;
    }
    return Boolean(sendRawProtocolFrame({
      id: createRequestId('mcp'),
      type: 'mcp.refresh',
      payload: { conversationId: v2Id, resourceId },
    }));
  }, [sendRawProtocolFrame]);
  const callMcpTool = useCallback((conversationId: string, resourceId: string, toolName: string, args: Record<string, unknown> = {}) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId) ?? null;
    const workspace = conversation
      ? stores.workspaces.get().find((item) => item.id === conversation.workspaceId) ?? null
      : null;
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !workspace || !isV2Conversation(conversation) || !v2Id) {
      desktopAlert(t('alert.needCreatedConversation'), t('alert.needMessageCallMcp'));
      return false;
    }
    appendTimeline(makeSystemEntry(t('sess.mcpCalling'), `${toolName}`, workspace.id, conversation.id));
    return Boolean(sendRawProtocolFrame({
      id: createRequestId('mcp'),
      type: 'mcp.call',
      payload: {
        conversationId: v2Id,
        resourceId,
        toolName,
        arguments: args,
      },
    }));
  }, [appendTimeline, sendRawProtocolFrame]);
  const sendApprovalResponse = useCallback(
    (selection: boolean | PermissionOption, request: PendingRequest, answerData?: Record<string, unknown>) => {
      const data = eventPayloadData(request.event);
      if (request.requestType === 'conversation.permission.request') {
        const conversationId = typeof data.conversationId === 'string' ? data.conversationId : '';
        const conversation = stores.conversations.get().find((item) => item.id === conversationId || item.v2ConversationId === conversationId) ?? null;
        if (refuseReadOnlyWrite(conversation)) return false;
        const v2Id = conversation?.v2ConversationId || conversation?.id || conversationId;
        const permissionId = typeof data.permissionId === 'string' ? data.permissionId : request.requestId;
        if (!v2Id || !permissionId) {
          desktopAlert(t('alert.invalidPermissionRequest'), t('alert.invalidPermissionRequestBody'));
          return false;
        }
        void sendProtocolCommand({
          id: createRequestId('perm'),
          type: 'conversation.permission.respond',
          payload: {
            conversationId: v2Id,
            permissionId,
            decision: permissionDecision(selection, answerData),
          },
        }).then(() => recoverConversation(conversation?.id || conversationId)).catch((error: unknown) => {
          setLastError(error instanceof Error ? error.message : t('sess.approvalUnconfirmed'));
          void recoverConversation(conversation?.id || conversationId);
        });
        return true;
      }
      // Only agent conversations ask for permission now.
      desktopAlert(t('alert.invalidPermissionRequest'), t('alert.invalidPermissionRequestBody'));
      return false;
    },
    [recoverConversation, sendProtocolCommand],
  );
  const openPermissionsMenu = useCallback((conversationId = activeConversationRef.current) => {
    const context = getConversationContext(conversationId);
    if (!context) return;
    const config = conversationPermissionCapabilities(context.conversation, providersForConversation(context.conversation));
    const selected = resolvePermissionMode(context.conversation, context.workspace);
    const labels: Record<PermissionMode, string> = {
      ask: t('chat.permissionAsk'),
      'accept-edits': t('chat.permissionAcceptEdits'),
      auto: t('chat.permissionAuto'),
      'full-access': t('chat.permissionFullAccess'),
    };
    desktopAlert(
      t('sess.permissionSettings'),
      config?.modes?.length ? t('sess.permissionApplyNext') : t('sess.permissionNotProvided'),
      (config?.modes ?? []).map((mode) => ({
        text: `${selected === mode ? '✓ ' : ''}${labels[mode] ?? mode}`,
        onPress: () => { void applyConversationPermissionMode(conversationId, mode); },
      })),
    );
  }, [applyConversationPermissionMode, getConversationContext]);
  const applyConversationModelSelection = useCallback(
    (conversationId: string, model: string, reasoningEffort: string | null) => {
      const context = getConversationContext(conversationId);
      if (!context || !model.trim()) return;
      const provider = context.conversation.provider as ProviderKind | undefined;
      if (provider && v2ProvidersRef.current.some((item) => item.id === provider)) {
        const backendConnectionId = context.conversation.backendConnectionId
          ?? context.workspace.backendConnectionId
          ?? activeBackendConnectionId;
        const selection = resolveRememberedProviderSelection(
          backendConnectionId,
          provider,
          model,
          reasoningEffort,
        );
        if (!selection.model) return;
        updateConversation(conversationId, {
          model: selection.model,
          reasoningEffort: selection.reasoningEffort,
        });
        rememberProviderModelSelection(
          backendConnectionId,
          provider,
          selection.model,
          selection.reasoningEffort,
        );
        return;
      }
      updateConversation(conversationId, {
        model: model.trim(),
        reasoningEffort: normalizeReasoningEffort(reasoningEffort) ?? reasoningEffort,
      });
    },
    [activeBackendConnectionId, getConversationContext, rememberProviderModelSelection, resolveRememberedProviderSelection, updateConversation],
  );
  const openSlashCommandActionPage = useCallback((workspace: WorkspaceRecord, conversation: ConversationRecord, command: string) => {
    openPanel('SlashCommandAction', {
      workspaceId: workspace.id,
      conversationId: conversation.id,
      command: canonicalSlashCommand(command),
    });
  }, []);
  const copyLastAgentMessage = useCallback(async (conversationId: string) => {
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noConversation'), t('alert.pickCodexConversation'));
      return false;
    }
    const lastMessage = stores.timeline.forConversation(conversationId).find(
      (entry) => entry.kind === 'incoming' && entry.subtitle.trim(),
    );
    if (!lastMessage) {
      desktopAlert('Copy', t('alert.noCodexReply'));
      return false;
    }
    await navigator.clipboard.writeText(lastMessage.subtitle);
    appendTimeline(makeSystemEntry('Copied last response', t('sess.copiedLastResponse'), context.workspace.id, context.conversation.id));
    return true;
  }, [appendTimeline, getConversationContext]);
  /** Export a conversation's messages and work steps (tool calls, reasoning)
   * as Markdown, for referencing it from another conversation (`@chat:`).
   * Reads the journal from its tail — the conversation may never have been
   * opened here — in full detail, since summary pages leave the steps empty,
   * and stops once the newest entries fill `maxBytes`. */
  const exportConversationMarkdown = useCallback(async (conversationId: string, maxBytes?: number) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    if (!conversation) throw new Error(t('alert.noConversation'));
    // A private conversation's content never leaves it.
    if (isPrivateConversation(conversation)) throw new Error(t('private.exportRefused'));
    const v2Id = conversation.v2ConversationId;
    const transcript = v2Id
      ? await fetchConversationTranscriptTail((id, before, limit) => decryptedHistoryReplay(id, v2ApiForConversation(id).replayEventsBefore(id, before, limit, 'full'), 'full'),
        v2Id, conversation.workspaceId, { title: conversation.title, maxBytes })
      : { entries: transcriptEntries(stores.timeline.forConversation(conversationId)), olderUnread: false };
    return conversationTranscriptMarkdown(transcript.entries, { title: conversation.title, maxBytes, olderUnread: transcript.olderUnread });
  }, [decryptedHistoryReplay, v2ApiForConversation]);
  liveTranscripts.setDeps({
    conversation: (id) => stores.conversations.get().find((item) => item.id === id),
    backendId: backendIdForConversation,
    isPrivate: isPrivateConversation,
    exportMarkdown: exportConversationMarkdown,
    upload: (id, name, blob) => uploadPromptFile(v2ApiForConversation(id), name, blob),
    replace: (id, upload, bytes) => v2ApiForConversation(id).replacePromptUpload(upload.uploadId, upload.name, bytes),
    refreshable: (id) => {
      if (isConversationPinned(id) || conversationHasPendingWork(id)) return true;
      const v2Id = stores.conversations.get().find((item) => item.id === id)?.v2ConversationId;
      const runtime = v2Id ? conversationRecoveryRef.current?.get(v2Id) : undefined;
      return Boolean(runtime && isConversationRuntimeBusy(runtime));
    },
    save: (links) => { void saveJson(LIVE_TRANSCRIPTS_STORAGE_KEY, links).catch(() => undefined); },
  });
  useEffect(() => {
    let cancelled = false;
    void loadJson<unknown>(LIVE_TRANSCRIPTS_STORAGE_KEY, null).then((value) => {
      if (!cancelled) liveTranscripts.hydrate(value);
    });
    // A source moving on (its record's lastSequence) refreshes the files
    // that follow it.
    const unsubscribe = stores.conversations.subscribe(() => liveTranscripts.scheduleRefresh());
    return () => {
      cancelled = true;
      unsubscribe();
      liveTranscripts.dispose();
    };
  }, [liveTranscripts, stores]);
  useEffect(() => {
    if (hydrated) liveTranscripts.prune(new Set(conversations.map((item) => item.id)));
  }, [conversations, hydrated, liveTranscripts]);
  /** Uploads a composer attachment to the backend that owns the conversation;
   * the prompt then names the returned path on that backend's machine.
   * `hostPath`, the file's path on this machine's disk, lets a backend on
   * this machine read the file in place instead (`linked`). */
  const uploadComposerFile = useCallback(async (conversationId: string, name: string, blob: Blob, hostPath?: string) => {
    const backendId = backendIdForConversation(conversationId);
    const profile = profileFor(backendId);
    if (!profile) throw new Error(t('sidebar.backendRemoved'));
    const serverVersion = linkStatusRef.current[backendId]?.serverVersion;
    const local: LocalPromptFile | undefined = hostPath ? {
      hostPath,
      context: {
        // The backend also recognizes this machine behind its LAN address.
        loopback: isLocalBackendUrl(profile.serverUrl) || serverVersion?.uploadLink === 1,
        deployment: serverVersion?.deployment ?? 'host',
        pathMappings: serverVersion?.pathMappings ?? [],
        windows: platform.os === 'win32',
      },
    } : undefined;
    // A private conversation's files go to its private folder, deleted with
    // it; it was created on the backend when it was opened.
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    // Gone already: it may have been private, and without its id the file
    // would land in the shared upload folder instead of being dropped.
    if (!conversation) throw new Error(t('private.uploadConversationGone'));
    if (!isPrivateConversation(conversation)) return linkOrUploadPromptFile(backendApi(profile), name, blob, local);
    const privateId = conversation.v2ConversationId;
    if (!privateId) throw new Error(t('private.notReady'));
    // Deleted mid-upload: the remaining chunks are not sent.
    const stillWanted = () => stores.conversations.get().some((item) => item.id === conversationId && item.v2ConversationId === privateId);
    return linkOrUploadPromptFile(backendApi(profile), name, blob, local, privateId, stillWanted);
  }, []);
  /** Sets, pauses, resumes or clears the goal an agent pursues on its own
   * (`conversation.goal`); resolves to whether the backend accepted it. */
  const sendConversationGoal = useCallback(async (conversationId: string, action: 'set' | 'pause' | 'resume' | 'clear', objective?: string) => {
    const conversation = getConversationContext(conversationId)?.conversation;
    if (!conversation?.v2ConversationId || refuseReadOnlyWrite(conversation)) return false;
    const provider = providersForConversation(conversation).find((item) => item.id === conversation.provider);
    if (!provider?.capabilities.controlActions?.includes('goal')) {
      setLastError(t('sess.goalUnsupported'));
      return false;
    }
    try {
      await sendProtocolCommand({ id: createRequestId('goal'), type: 'conversation.goal', payload: {
        conversationId: conversation.v2ConversationId, action, ...(action === 'set' ? { objective } : {}),
      } }, 45_000);
      return true;
    } catch (error) {
      setLastError(error instanceof Error ? error.message : t('sess.operationFailed'));
      return false;
    }
  }, [getConversationContext, sendProtocolCommand]);
  const sendSlashCommand = useCallback(
    (input: string, conversationId = activeConversationRef.current) => {
      const trimmed = input.trim();
      if (!trimmed.startsWith('/')) {
        if (ensureConversationAgent(conversationId)) void sendV2Prompt(trimmed, conversationId);
        return;
      }

      const [command, ...rest] = trimmed.slice(1).trim().split(/\s+/);
      let lower = command.toLowerCase();
      // The command's argument text as typed, for commands that take free text.
      let argumentText = trimmed.slice(1).trim().slice(command.length).trim();
      const context = getConversationContext(conversationId);

      if (!context) {
        desktopAlert(t('alert.noWorkspace'), t('alert.pickWorkspace'));
        return;
      }

      const { workspace } = context;
      // Every command runs in an agent conversation: a draft gets its agent first.
      const conversation = ensureConversationAgent(conversationId);
      if (!conversation) return;
      if (conversation.provider === 'pi') {
        const route = routePiSlashCommand(input, getProviderCommandCatalog(conversation.id));
        if (route.kind === 'blocked') { toast.warning(t('sess.piCommand'), { description: route.message }); return; }
        if (route.kind === 'native') {
          void sendV2Prompt(route.input, conversation.id).then(accepted => {
            if (accepted) setConversationChatDraft(conversation.id, current => current.trim() === input.trim() ? '' : current);
          });
          return;
        }
        if (route.command === 'commands') { refreshProviderCommands(); return; }
        lower = route.command;
        argumentText = route.args;
      }
      if (lower === 'memory' || lower === 'memories') {
        openSlashCommandActionPage(workspace, conversation, '/memory');
        return;
      }
      // The backend refuses compaction of private conversations.
      if (lower === 'compact' && conversation.provider !== 'pi' && isPrivateConversation(conversation)) {
        setLastError(t('private.compactRefused'));
        return;
      }
      if (lower === 'compact' || lower === 'retry' || lower === 'resume') {
        if (refuseClaudeOperation(conversation)) return;
        const provider = providersForConversation(conversation).find((item) => item.id === conversation.provider);
        const nativeAction = provider?.capabilities.controlActions?.includes(lower) === true;
        // Some providers expose these as catalog commands instead of control
        // actions (e.g. Claude /compact runs as a literal prompt).
        const promptCommand = conversation.provider
          ? findPromptCommand(providerCommands[conversation.provider as ProviderKind], lower)
          : undefined;
        if (!conversation.v2ConversationId || (!nativeAction && !promptCommand)) {
          setLastError(lower === 'resume' ? t('sess.resumeNeedsMessage') : t('sess.operationUnsupported'));
          return;
        }
        if (!nativeAction) {
          void sendV2Prompt(trimmed, conversation.id).then(accepted => {
            if (accepted && conversation.provider === 'claude-code') {
              setConversationChatDraft(conversation.id, current => current.trim() === trimmed ? '' : current);
            }
          });
          return;
        }
        const instructions = lower === 'compact' ? argumentText : '';
        if (instructions && provider?.capabilities.compactInstructions !== true) {
          setLastError(t('sess.compactNoInstructions'));
          return;
        }
        // An e2e backend cannot read the original request back (§7): retry
        // returns the `retryRequest` the latest user message carries, read
        // in full detail since summary pages leave it out. Messages written
        // before it existed fall back to the text this device decrypted.
        const v2Id = conversation.v2ConversationId;
        const retryFields = async (): Promise<Record<string, unknown> | null> => {
          if (lower !== 'retry' || !historyEncryptionRef.current?.e2eFor(backendIdForConversation(conversation.id))) return {};
          const timeline = conversationRecoveryRef.current?.get(v2Id)?.timeline ?? [];
          const sequence = historyRetrySequence(timeline);
          if (sequence === null) return null;
          const page = await decryptedHistoryReplay(v2Id, v2ApiForConversation(v2Id).replayEvents(v2Id, sequence - 1, 1), 'full');
          const request = historyRetryRequest(page.events.find((event) => event.sequence === sequence)?.payload);
          if (request) return { text: request.text, content: request.content };
          const prompt = historyRetryPrompt(timeline);
          return prompt === null ? null : { prompt };
        };
        void retryFields().then((fields) => {
          if (fields === null) {
            setLastError(t('history.retryNeedsPrompt'));
            return;
          }
          return sendProtocolCommand({ id: createRequestId(lower), type: `conversation.${lower}`, payload: {
            conversationId: v2Id,
            ...fields,
            ...(instructions ? { instructions } : {}),
          } }, undefined, backendIdForConversation(conversation.id)).then(() => recoverConversation(conversation.id));
        }).catch((error: unknown) => {
          if (!claudeRegionError(error)) setLastError(error instanceof Error ? error.message : t('sess.operationFailed'));
          void recoverConversation(conversation.id);
        });
        return;
      }
      if (lower === 'goal' && providersForConversation(conversation).find((item) => item.id === conversation.provider)
        ?.capabilities.controlActions?.includes('goal')) {
        // `/goal` alone opens the editor; pause, resume and clear act on the
        // goal; anything else (optionally after `set`) is the new objective.
        const subcommand = rest[0]?.toLowerCase() ?? '';
        const objective = subcommand === 'set' ? argumentText.slice(rest[0].length).trim() : argumentText;
        if (!objective) {
          openSlashCommandActionPage(workspace, conversation, '/goal');
        } else if (rest.length === 1 && (subcommand === 'pause' || subcommand === 'resume' || subcommand === 'clear')) {
          void sendConversationGoal(conversation.id, subcommand);
        } else {
          void sendConversationGoal(conversation.id, 'set', objective).then((accepted) => {
            if (accepted) setConversationChatDraft(conversation.id, current => current.trim() === trimmed ? '' : current);
          });
        }
        return;
      }
      // The agent's own prompt commands go to it as prompts; a few TodeX
      // commands map to v2 actions, and the rest run in the client.
      const promptCommand = conversation.provider
        ? findPromptCommand(providerCommands[conversation.provider as ProviderKind], lower)
        : undefined;
      if (promptCommand) {
        void sendV2Prompt(trimmed, conversation.id);
        return;
      }
      if (lower === 'fork') {
        forkConversation(conversation.id);
        return;
      }
      if (lower === 'rename') {
        renameConversation(conversation.id, rest.join(' '));
        return;
      }
      if (lower === 'archive') {
        removeConversation(conversation.id);
        return;
      }

      if (lower === 'permissions') {
        const presetName = rest[0]?.toLowerCase() ?? '';
        const preset = PERMISSION_PRESETS.find((candidate) => candidate.id === presetName || (presetName === 'ask' && candidate.id === 'default') || (presetName === 'auto' && candidate.id === 'auto-review') || candidate.profileId.toLowerCase() === presetName || candidate.title.toLowerCase() === presetName);
        if (preset) {
          void applyPermissionProfile(conversation.id, preset.profileId, preset.description, preset.approvalsReviewer);
          return;
        }
        openPermissionsMenu(conversation.id);
        return;
      }

      if (lower === 'approve' || lower === 'approval') {
        const deny = /^(deny|decline|reject|no)$/i.test(rest[0] ?? '');
        // The named request, else this conversation's oldest open one.
        const target = rest[1]
          ? pendingRequests.find((request) => request.requestId === rest[1])
          : pendingRequests.find((request) => request.data.conversationId === conversation.v2ConversationId);
        if (!target) {
          desktopAlert(t('alert.noPendingRequests'), t('alert.noPendingRequestsBody'));
          return;
        }
        sendApprovalResponse(!deny, target);
        return;
      }

      if (lower === 'clear' || lower === 'new') {
        createConversation(workspace.id);
        return;
      }

      if (lower === 'mention') {
        setConversationChatDraft(conversation.id, '@');
        setConversationComposerSelection(conversation.id, { start: 1, end: 1 });
        return;
      }

      if (lower === 'plan') {
        void applyConversationWorkMode(conversation.id, 'plan').then((selected) => {
          if (!selected || rest.length === 0) return;
          void sendV2Prompt(rest.join(' '), conversation.id);
        });
        return;
      }

      if (lower === 'diff') {
        openGitDiff(conversation.id);
        return;
      }

      if (lower === 'experimental') {
        openExperimentalFeatures(conversation.id);
        return;
      }

      if (lower === 'copy') {
        void copyLastAgentMessage(conversation.id);
        return;
      }

      setLastError(t('sess.operationUnsupported'));
    },
    [
      applyConversationWorkMode,
      applyPermissionProfile,
      copyLastAgentMessage,
      createConversation,
      decryptedHistoryReplay,
      ensureConversationAgent,
      forkConversation,
      previewCheckpoint,
      rollbackConversation,
      getConversationContext,
      getProviderCommandCatalog,
      sendConversationGoal,
      openExperimentalFeatures,
      openGitDiff,
      openPermissionsMenu,
      openSlashCommandActionPage,
      pendingRequests,
      providerCommands,
      recoverConversation,
      refreshProviderCommands,
      removeConversation,
      renameConversation,
      sendApprovalResponse,
      sendProtocolCommand,
      sendV2Prompt,
      setConversationChatDraft,
      setConversationComposerSelection,
      setLastError,
      v2ApiForConversation,
    ],
  );
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    if (!activeWorkspaceId) {
      const firstWorkspaceId = workspaces[0]?.id ?? '';
      if (firstWorkspaceId) {
        setActiveWorkspaceId(firstWorkspaceId);
      }
      return;
    }
    const workspace = workspaces.find((item) => item.id === activeWorkspaceId) ?? null;
    if (!workspace) {
      const firstWorkspaceId = workspaces[0]?.id ?? '';
      if (firstWorkspaceId !== activeWorkspaceId) {
        setActiveWorkspaceId(firstWorkspaceId);
        setActiveConversationId('');
      }
      return;
    }
    const workspaceConversations = conversations
      .filter((item) => item.workspaceId === workspace.id && item.archived !== true)
      .sort((left, right) => right.updatedAt - left.updatedAt);
    if (workspaceConversations.some((item) => item.id === activeConversationId)) {
      return;
    }
    if (workspaceConversations.length > 0) {
      setActiveConversationId(workspaceConversations[0].id);
      return;
    }
    const nextConversation = createDefaultConversation(workspace);
    setConversations((current) => {
      if (current.some((item) => item.id === nextConversation.id)) {
        return current;
      }
      return [nextConversation, ...current];
    });
    setActiveConversationId(nextConversation.id);
  }, [activeConversationId, activeWorkspaceId, conversations, hydrated, workspaces]);
  const stopThinking = useCallback((conversationId: string) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId) ?? null;
    const workspace = conversation
      ? stores.workspaces.get().find((item) => item.id === conversation.workspaceId) ?? null
      : null;
    if (!workspace || !conversation) {
      desktopAlert(t('alert.noWorkspace'), t('alert.pickWorkspace'));
      return;
    }
    if (isV2Conversation(conversation)) {
      const v2Id = conversation.v2ConversationId;
      if (!v2Id) {
        setLastError(t('sess.firstMessageCreating'));
        return;
      }
      // Name the turn on screen: if it already ended, the backend leaves a
      // newer turn running and answers `cancelled: false`.
      const turnId = conversationRecoveryRef.current?.get(v2Id)?.activeTurnId
        || pendingV2SubmissionsRef.current.get(conversation.id)?.turnId;
      void sendProtocolCommand(buildConversationCancelMessage(v2Id, turnId)).then((result) => {
        if (!isStaleCancelResult(result)) {
          appendTimeline(makeSystemEntry(t('sess.stopConfirmed'), t('sess.syncingTurn'), workspace.id, conversation.id));
        }
        // Either way the runtime resyncs, so a stale view picks up the turn
        // that is actually running.
        return recoverConversation(conversation.id);
      }).catch((error: unknown) => {
        setLastError(error instanceof Error ? error.message : t('sess.stopUnconfirmed'));
        void recoverConversation(conversation.id);
      });
    }
  }, [appendTimeline, recoverConversation, sendProtocolCommand]);
  const submitChat = useCallback((conversationId: string) => {
    const draftText = (stores.chatDrafts.get()[conversationId] ?? '').trim();
    const draftAttachments = composerAttachments[conversationId] ?? [];
    const skills = selectedSkills[conversationId] ?? [];
    if (!draftText && draftAttachments.length === 0 && skills.length === 0) {
      return;
    }
    const pendingUpload = liveComposerAttachments(draftText, draftAttachments).find((item) => item.uploadState);
    if (pendingUpload) {
      toast.danger(pendingUpload.uploadState === 'uploading' ? t('chat.uploadPending') : t('chat.uploadFailedBlocking', { name: pendingUpload.name }));
      return;
    }
    // The draft stays in the composer while a frozen backend wakes, then this runs again.
    const frozenBackend = backendIdForConversation(conversationId);
    if (backendWakeGateRef.current?.isFrozen(frozenBackend)) {
      void backendWakeGateRef.current.wake(frozenBackend).then(
        () => submitChatRef.current(conversationId),
        (error: unknown) => setLastError(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    // Pasted-text capsules are sent as the text they stand for.
    const { text: expandedText, attachments } = expandTextCapsules(draftText, draftAttachments);
    const text = expandedText.trim();
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noWorkspace'), t('alert.pickWorkspace'));
      return;
    }
    const { workspace } = context;
    // A draft without an agent gets one before anything is sent.
    const conversation = ensureConversationAgent(conversationId);
    if (!conversation || refuseClaudeOperation(conversation)) return;
    const isThinking = thinkingConversations[conversationId] === true;
    if (conversation.provider === 'pi' && text.startsWith('/')) {
      const route = routePiSlashCommand(text, getProviderCommandCatalog(conversation.id));
      if (route.kind !== 'native') { sendSlashCommand(text, conversationId); return; }
    }
    if (text === '/compact' && conversation.provider !== 'pi') {
      if (isThinking || pendingV2SubmissionsRef.current.has(conversationId)) {
        setLastError(t('sess.compactWait'));
        return;
      }
      sendSlashCommand(text, conversationId);
      if (conversation.provider !== 'claude-code') setConversationChatDraft(conversationId, '');
      return;
    }
    const mentionReferences = parseMentionReferences(text);
    if (mentionReferences.length > 0) {
      // Files named in a private conversation are not remembered.
      if (!isPrivateConversation(conversation)) rememberMentionReferences(workspace.id, mentionReferences);
      const mentionSummary = summarizeMentionReferences(mentionReferences);
      if (mentionSummary) {
        appendTimeline(makeSystemEntry(t('sess.filesReferenced'), mentionSummary, workspace.id, conversationId));
      }
    }
    const liveAttachments = liveComposerAttachments(text, attachments);
    if (liveAttachments.length > 0) {
      appendTimeline(makeSystemEntry(t('sess.attachmentsAttached'), attachmentSummary(liveAttachments), workspace.id, conversationId));
    }
    if (skills.length > 0) {
      appendTimeline(makeSystemEntry(t('sess.skillSelected'), selectedSkillSummary(skills), workspace.id, conversationId));
    }
    const clearSubmittedComposer = () => {
      setConversationChatDraft(conversationId, (current) => current.trim() === draftText ? '' : current);
      setConversationAttachments(conversationId, (current) => current === draftAttachments ? [] : current);
      setConversationSelectedSkills(conversationId, (current) => current === skills ? [] : current);
      setConversationComposerSelection(conversationId, DEFAULT_COMPOSER_SELECTION);
    };
    // An idle conversation whose daemon waits out a rate limit also queues
    // there; sendV2Prompt routes it.
    if (isThinking) {
      // A provider with its own native queue (and no backend queue) keeps it.
      const nativeQueue = providersForConversation(conversation).find(item => item.id === conversation.provider)?.capabilities.followUpQueue === true;
      if (conversation.v2ConversationId && nativeQueue && !providerHasBackendQueue(providersForConversation(conversation), conversation.provider)
        && !liveAttachments.length && !skills.length) {
        void controlConversation(conversationId, { action: 'queueAdd', itemId: createRequestId('queue'), text })
          .then(accepted => { if (accepted) clearSubmittedComposer(); });
        return;
      }
      // Otherwise only the backend queues; the composer keeps the message
      // until it is accepted (or held in memory for a conversation that has no
      // backend id yet), so a refusal never loses it.
      void queueWhileBusy(conversationId, { id: createRequestId('queued'), text, attachments: liveAttachments, skills })
        .then((queued) => { if (queued) clearSubmittedComposer(); });
      return;
    }
    const composerDraft = { text: draftText, attachments: draftAttachments, skills };
    void sendV2Prompt(text, conversationId, skills, attachments, composerDraft).then((accepted) => {
      if (accepted) clearSubmittedComposer();
    });
  }, [appendTimeline, composerAttachments, controlConversation, ensureConversationAgent, getConversationContext, queueWhileBusy, rememberMentionReferences, selectedSkills, sendSlashCommand, sendV2Prompt, setConversationAttachments, setConversationChatDraft, setConversationComposerSelection, setConversationSelectedSkills, thinkingConversations, getProviderCommandCatalog, stores]);
  const submitChatRef = useRef(submitChat);
  submitChatRef.current = submitChat;
  // Backend/app release versions are expected to ship in lockstep; dev builds
  // (DEV0.0.0 / 0.0.0) on either side skip the check entirely.
  const versionMismatch = useMemo(
    () => isVersionMismatch(__TODEX_BUILD_VERSION__, serverVersion?.version),
    [serverVersion],
  );
  /** Fetch the full events covering an expanded folded group's stub sequences
   * and merge them into the projected timeline. Stubs are batched into
   * contiguous ranges so sparse groups skip unrelated payloads. Rejects when
   * the backend cannot be read so the UI can offer a retry. */
  /** Fetch the full events of folded rows, each given as the inclusive
   * journal range [firstSequence, sequence] it was built from, and merge them
   * into the projection. */
  const hydrateProcessGroup = useCallback(async (conversationId: string, ranges: ReadonlyArray<readonly [number, number]>) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId ?? conversationId;
    const api = v2ApiForConversation(v2Id);
    const merged = mergeSequenceRanges(ranges);
    if (!merged.length) return false;
    const events: ConversationEvent[] = [];
    for (const [fromSequence, toSequence] of merged) {
      let cursor = fromSequence - 1;
      while (cursor < toSequence) {
        const page = await decryptedHistoryReplay(v2Id, api.replayEvents(v2Id, cursor, Math.min(500, toSequence - cursor)), 'full');
        let reached = false;
        for (const event of page.events) {
          if (event.sequence > cursor && event.sequence <= toSequence) {
            events.push(event);
            cursor = event.sequence;
            reached = true;
          }
        }
        if (!reached || !page.hasMore) break;
      }
    }
    return events.length > 0
      && (conversationRecoveryRef.current?.hydrate(v2Id, conversation?.workspaceId ?? '', events) ?? false);
  }, [decryptedHistoryReplay, v2ApiForConversation]);
  // Kept referentially stable: the composer @-mention effect depends on this
  // callback, and a new identity per render would re-fire (and discard) the
  // lookup on every unrelated session update.
  const fetchWorkspaceEntries = useCallback(async (cwd: string, query: string, limit?: number) => {
    const api = backendApi(settings);
    return api.listWorkspaceEntries(cwd, query, limit);
  }, [settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Stable for the same reason as fetchWorkspaceEntries: the composer @ssh:
  // effect depends on it.
  const fetchSshHosts = useCallback(async () => {
    const api = backendApi(settings);
    return api.listSshHosts();
  }, [settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Stable for the composer @agent: effect, like fetchSshHosts.
  const fetchAgentPresets = useCallback(async () => {
    const api = backendApi(settings);
    return api.listAgentPresets();
  }, [settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Stable for the composer's custom agent dialog, like fetchSshHosts.
  const fetchAgentCalling = useCallback(async () => {
    const api = backendApi(settings);
    return api.getAgentCalling();
  }, [settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Stable for the composer @app: effect, like fetchSshHosts.
  const fetchHostApps = useCallback(async () => {
    const api = backendApi(settings);
    return api.listComputerApps();
  }, [settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);

  return {
    applyConversationModelSelection,
    callMcpTool,
    capabilityManager,
    copyLastAgentMessage,
    deleteConversation,
    exportConversationMarkdown,
    fetchAgentCalling,
    fetchAgentPresets,
    fetchHostApps,
    fetchSshHosts,
    fetchWorkspaceEntries,
    forgetDeletedConversations,
    getHistoryStorage,
    getMcpServerConfig,
    hydrateProcessGroup,
    openSlashCommandActionPage,
    previewSkillResource,
    purgeConversations,
    refreshMcpServer,
    sendAgentMessage,
    sendApprovalResponse,
    sendConversationGoal,
    sendSlashCommand,
    stopThinking,
    submitChat,
    toggleCatalogSkill,
    updateScheduledConversation,
    uploadComposerFile,
    versionMismatch,
  };
}

export type SessionCommands = ReturnType<typeof useSessionCommands>;
