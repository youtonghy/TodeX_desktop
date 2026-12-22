import { useCallback, useEffect, useRef, useState } from 'react';
import { activeConversationSchedule, attachmentPrompt, type ConversationRecord, DEFAULT_COMPOSER_SELECTION, expandTextCapsules, hasBackendQueue, isNoneWorkspaceId, isPrivateConversation, isReadOnlyConversation, isV2Conversation, liveComposerAttachments, makeSystemEntry, parseMentionReferences, providerHasBackendQueue, providerHasBackendQueueControl, providerModelPreferenceKey, providerSupportsScheduledConversations, type QueuedChatSubmission, type SelectedSkillAttachment, selectedSkillSummary } from '../helpers';
import { t } from '../../i18n';
import { parseConversationSchedule, type PromptContentRef, type ProviderKind } from '@todex/protocol/v2';
import { prepareSentAttachments } from '../sentAttachments';
import { conversationScheduleFrame, followUpQueueFrame } from '@todex/protocol/conversationCommands';
import { createRequestId } from '@todex/protocol/todex';
import { ProtocolCommandError } from '../protocolCommands';
import { claudeRegionCapability, claudeRegionError } from '../claudeRegion';
import { type FollowUpQueueState, parseFollowUpQueue } from '@todex/protocol/conversationRuntime';
import { toast } from '../../components/ui/toast-store';
import { desktopAlert } from '../../lib/desktopAlert';
import { resolveScheduleAgentConfig, type ScheduleAgentConfig } from '../scheduleConfig';
import { smartWorkModeAvailable } from '../smartWorkMode';
import { attachKanbanTask, detachKanbanTask, getKanbanTasks, type KanbanTask, kanbanTaskCanStartConversation, kanbanTaskConversationIds, kanbanTaskDraftText, replaceKanbanTaskConversationById } from '../kanbanTasks';
import { type ComposerSendMode, LEGACY_QUEUED_FOLLOW_UPS_KEY } from '../sessionInternals';
import { providerPrivateMode } from '../privateConversations';
import { saveJson } from '../../lib/storage';
import { type LegacyAddResult, type LegacyQueueTarget, migrateLegacyFollowUps } from '../queuedFollowUps';
import { HISTORY_READ_ONLY } from '@todex/protocol/historyEncryption';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';
import type { ConversationRecoveryCoordinator } from '../conversation/useConversationRecoveryCoordinator';
import type { BackendTransport } from '../connection/useBackendTransport';
import type { ConversationActions } from '../conversation/useConversationActions';
import type { PromptSubmission } from '../composer/usePromptSubmission';

export type UseSchedulingAndQueueDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
  recovery: ConversationRecoveryCoordinator;
  transport: BackendTransport;
  conversationActions: ConversationActions;
  submission: PromptSubmission;
};

export function useSchedulingAndQueue({ core, persistence, recovery, transport, conversationActions, submission }: UseSchedulingAndQueueDeps) {
  const {
    activeBackendConnectionIdRef,
    activeConversationRef,
    backendIdForConversation,
    backendWakeGateRef,
    composerAttachments,
    connectionState,
    conversationRecoveryRef,
    editFollowUpQueueRef,
    flushHeldFollowUpsRef,
    heldFollowUpsRef,
    hydrated,
    legacyFollowUpsLoaded,
    legacyFollowUpsRef,
    liveTranscripts,
    pendingV2FirstPromptsRef,
    pendingV2SubmissionsRef,
    providerModelPreferencesRef,
    providerModelsFor,
    providersForConversation,
    pruneConversationState,
    queueV2FollowUpRef,
    refreshFollowUpQueueRef,
    refuseClaudeOperation,
    refuseReadOnlyWrite,
    resolvePermissionMode,
    selectedSkills,
    sentAttachmentRecordsRef,
    setActiveConversationId,
    setConversationAttachments,
    setConversationChatDraft,
    setConversationComposerSelection,
    setConversationSelectedSkills,
    setConversationThinking,
    setConversations,
    setLastError,
    stores,
    thinkingConversations,
    thinkingConversationsRef,
    turnIdsRef,
    v2Providers,
    v2ProvidersByBackendRef,
    v2ProvidersRef,
  } = core;
  const {
    updateSentAttachmentRecords,
  } = persistence;
  const {
    appendTimeline,
    getConversationContext,
    rememberMentionReferences,
  } = recovery;
  const {
    linkStatusRef,
    sendProtocolCommand,
  } = transport;
  const {
    composerAttachmentsRef,
    createConversation,
    ensureConversationAgent,
    restartSmartPlanForSkills,
    selectConversation,
    selectedSkillsRef,
  } = conversationActions;
  const {
    materializeV2Conversation,
    sendV2Prompt,
    v2PromptFields,
  } = submission;

  /** Adds one message to the backend queue (`conversation.queue.add`) and
   * reports nothing itself. The item id doubles as the prompt's
   * clientRequestId, so re-adding after a lost ACK or a reload is idempotent.
   * `paused` enqueues it paused by the user (needs `backendQueueControl`). */
  const addFollowUp = useCallback(async (
    conversationId: string,
    item: QueuedChatSubmission,
    paused = false,
  ): Promise<{ status: 'queued' | 'started' } | { error: unknown }> => {
    const context = getConversationContext(conversationId);
    const v2Id = context?.conversation.v2ConversationId;
    if (!context || !v2Id) return { error: new Error(t('sess.sendFailedShort')) };
    const { workspace, conversation } = context;
    const permissionMode = resolvePermissionMode(conversation, workspace);
    if (!permissionMode) return { error: new Error(t('sess.permissionSelectRequired')) };
    const attachments = liveComposerAttachments(item.text, item.attachments);
    let fields: Record<string, unknown>;
    let liveContent: PromptContentRef[] = [];
    try {
      if (liveTranscripts.get(conversation.id)) {
        await liveTranscripts.sync(conversation.id);
        liveContent = liveTranscripts.promptContent(conversation.id);
      }
      fields = v2PromptFields(conversation, workspace, permissionMode, item.text, item.skills, attachments, liveContent);
    } catch (error) {
      return { error };
    }
    if (attachments.length && !sentAttachmentRecordsRef.current.some((record) =>
      record.conversationId === conversation.id && record.requestId === item.id)) {
      const previews = await prepareSentAttachments(attachments);
      updateSentAttachmentRecords([...sentAttachmentRecordsRef.current,
        { conversationId: conversation.id, requestId: item.id, text: item.text, attachments: previews }]);
    }
    try {
      const frame = followUpQueueFrame('add', v2Id, { ...fields, itemId: item.id, ...(paused ? { paused: true } : {}) });
      const result = await sendProtocolCommand({ id: createRequestId('queue-add'), ...frame }, undefined, backendIdForConversation(conversation.id));
      for (const content of liveContent) if (content.type === 'file') liveTranscripts.announced(conversation.id, content.path);
      const started = result.status === 'started';
      if (started) setConversationThinking(conversation.id, true);
      restartSmartPlanForSkills(conversation.id, item.skills);
      return { status: started ? 'started' : 'queued' };
    } catch (error) {
      if (!(error instanceof ProtocolCommandError && error.state === 'unknown')) {
        updateSentAttachmentRecords(sentAttachmentRecordsRef.current.filter((record) =>
          record.conversationId !== conversation.id || record.requestId !== item.id || Boolean(record.eventId)));
      }
      return { error };
    }
  }, [getConversationContext, liveTranscripts, restartSmartPlanForSkills, sendProtocolCommand, setConversationThinking, updateSentAttachmentRecords, v2PromptFields]);
  /** Hands a follow-up to the backend queue. Resolves 'started' when the
   * conversation was idle and the backend began it at once, false when it
   * was not accepted (the reason is reported). */
  const queueV2FollowUp = useCallback(async (
    conversationId: string,
    item: QueuedChatSubmission,
  ): Promise<'queued' | 'started' | false> => {
    const conversation = getConversationContext(conversationId)?.conversation;
    if (!conversation?.v2ConversationId) return false;
    if (refuseReadOnlyWrite(conversation)) return false;
    const result = await addFollowUp(conversationId, item);
    if ('error' in result) {
      if (!claudeRegionError(result.error)) setLastError(result.error instanceof Error ? result.error.message : t('sess.sendFailedShort'));
      return false;
    }
    return result.status;
  }, [addFollowUp, getConversationContext, setLastError]);
  useEffect(() => {
    queueV2FollowUpRef.current = queueV2FollowUp;
  }, [queueV2FollowUp]);
  /** Returns a message that never reached the backend queue to the composer,
   * in front of anything typed since. */
  const restoreQueuedMessage = useCallback((conversationId: string, item: QueuedChatSubmission) => {
    setConversationChatDraft(conversationId, (current) =>
      [item.text, current].filter((part) => part.trim()).join('\n\n'));
    setConversationAttachments(conversationId, (current) => [
      ...item.attachments.filter((attachment) => !current.some((other) => other.id === attachment.id)), ...current]);
    const skillKey = (skill: SelectedSkillAttachment) => skill.resourceId || `${skill.name}:${skill.path}`;
    setConversationSelectedSkills(conversationId, (current) => [
      ...item.skills.filter((skill) => !current.some((other) => skillKey(other) === skillKey(skill))), ...current]);
  }, [setConversationAttachments, setConversationChatDraft, setConversationSelectedSkills]);
  /** Submits the messages held while the conversation had no backend id (see
   * `queueWhileBusy`) once its first prompt settled. A refused one and the
   * rest go back to the composer, with the reason reported. */
  const flushHeldFollowUps = useCallback(async (conversationId: string) => {
    const held = heldFollowUpsRef.current.get(conversationId);
    if (!held?.length) return;
    heldFollowUpsRef.current.delete(conversationId);
    for (const [index, item] of held.entries()) {
      if (await queueV2FollowUp(conversationId, item)) continue;
      for (const rest of held.slice(index).reverse()) restoreQueuedMessage(conversationId, rest);
      setLastError(t('sess.queueHeldRestored'));
      return;
    }
  }, [queueV2FollowUp, restoreQueuedMessage, setLastError]);
  useEffect(() => {
    flushHeldFollowUpsRef.current = flushHeldFollowUps;
  }, [flushHeldFollowUps]);
  /** Queues a message sent while the agent is busy. Only the backend holds
   * the queue: 'queued' means it accepted the message; 'held' means the
   * conversation has no backend id yet (its first prompt is creating it), so
   * the message waits in memory and is submitted afterwards; false means it
   * was refused, with the reason reported — the caller keeps the message. */
  const queueWhileBusy = useCallback(async (conversationId: string, item: QueuedChatSubmission): Promise<'queued' | 'held' | false> => {
    const conversation = getConversationContext(conversationId)?.conversation;
    if (!conversation || refuseClaudeOperation(conversation)) return false;
    if (!isV2Conversation(conversation)) {
      setLastError(t('sess.queueUnsupported'));
      return false;
    }
    const providers = providersForConversation(conversation);
    if (!providers.some((provider) => provider.id === conversation.provider)) {
      setLastError(t('sess.connectBackendFirst'));
      return false;
    }
    if (!providerHasBackendQueue(providers, conversation.provider)) {
      setLastError(t('sess.queueNeedsUpgrade'));
      return false;
    }
    if (!conversation.v2ConversationId) {
      if (!pendingV2FirstPromptsRef.current.has(conversation.id)) {
        setLastError(t('sess.sendFailedShort'));
        return false;
      }
      heldFollowUpsRef.current.set(conversation.id, [...(heldFollowUpsRef.current.get(conversation.id) ?? []), item]);
      return 'held';
    }
    return await queueV2FollowUp(conversationId, item) ? 'queued' : false;
  }, [getConversationContext, queueV2FollowUp, setLastError]);
  /** Reads the backend queue into the runtime: the loaded window may not
   * hold its latest `followups.updated`. */
  const refreshFollowUpQueue = useCallback(async (conversationId: string): Promise<FollowUpQueueState | null> => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !v2Id || !hasBackendQueue(providersForConversation(conversation), conversation)) return null;
    try {
      const result = await sendProtocolCommand(
        { id: createRequestId('queue-list'), ...followUpQueueFrame('list', v2Id) },
        undefined,
        backendIdForConversation(conversationId),
      );
      const queue = parseFollowUpQueue(result.queue);
      conversationRecoveryRef.current?.adoptFollowUpQueue(v2Id, queue);
      return queue;
    } catch (error) {
      setLastError(error instanceof Error ? error.message : t('sess.requestFailed', { method: 'conversation.queue.list' }));
      return null;
    }
  }, [sendProtocolCommand, setLastError]);
  /** Removes one item, clears, resumes, or (`backendQueueControl`) pauses the backend queue. */
  const editFollowUpQueue = useCallback(async (conversationId: string, operation: 'remove' | 'clear' | 'resume' | 'pause', itemId?: string) => {
    const conversation = stores.conversations.get().find(item => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !v2Id) return false;
    if (operation === 'resume' && refuseClaudeOperation(conversation)) return false;
    try {
      const result = await sendProtocolCommand({ id: createRequestId(`queue-${operation}`),
        ...followUpQueueFrame(operation, v2Id, itemId ? { itemId } : {}) }, undefined, backendIdForConversation(conversationId));
      conversationRecoveryRef.current?.adoptFollowUpQueue(v2Id, parseFollowUpQueue(result.queue));
      return true;
    } catch (error) {
      if (!claudeRegionError(error)) setLastError(error instanceof Error ? error.message : t('sess.requestFailed', { method: `conversation.queue.${operation}` }));
      return false;
    }
  }, [sendProtocolCommand, setLastError]);
  /** Holds the conversation's backend queue until `at` (ISO instant), or
   * cancels its schedule with null. */
  const scheduleConversation = useCallback(async (conversationId: string, at: string | null) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !v2Id) return false;
    if (isPrivateConversation(conversation)) {
      setLastError(t('private.scheduleRefused'));
      return false;
    }
    try {
      if (at !== null && refuseClaudeOperation(conversation)) return false;
      const result = await sendProtocolCommand({ id: createRequestId('schedule'), ...conversationScheduleFrame(v2Id, at) }, undefined, backendIdForConversation(conversationId));
      if (result.queue !== undefined) conversationRecoveryRef.current?.adoptFollowUpQueue(v2Id, parseFollowUpQueue(result.queue));
      const schedule = parseConversationSchedule(result.schedule);
      const apply = (items: ConversationRecord[]) => items.map((item) => item.id === conversationId ? { ...item, schedule } : item);
      setConversations(apply);
      return true;
    } catch (error) {
      if (!claudeRegionError(error)) setLastError(error instanceof Error ? error.message : t('sess.requestFailed', { method: 'conversation.schedule' }));
      return false;
    }
  }, [sendProtocolCommand, setLastError]);
  /** Sends a scheduled conversation's held messages now: resuming its queue
   * ends the schedule on the backend. */
  const sendScheduledNow = useCallback(async (conversationId: string) => {
    if (!await editFollowUpQueue(conversationId, 'resume')) return false;
    const apply = (items: ConversationRecord[]) => items.map((item) => item.id === conversationId ? { ...item, schedule: undefined } : item);
    setConversations(apply);
    return true;
  }, [editFollowUpQueue]);
  /** Sends the composer's message at `at` (ISO instant) instead of now. A
   * draft is created on the backend first; the conversation is then
   * scheduled and the message joins its held queue, carrying the
   * conversation's current agent, model, effort and modes. Resolves whether
   * it was accepted; on a refusal the composer keeps the message and a
   * schedule this call set is withdrawn. */
  const scheduleChat = useCallback(async (conversationId: string, at: string): Promise<boolean> => {
    const draftText = (stores.chatDrafts.get()[conversationId] ?? '').trim();
    const draftAttachments = composerAttachments[conversationId] ?? [];
    const skills = selectedSkills[conversationId] ?? [];
    if (!draftText && draftAttachments.length === 0 && skills.length === 0) return false;
    // The time was picked before the message was sent; it may have passed since.
    if (!(Date.parse(at) > Date.now())) {
      setLastError(t('kanban.schedulePast'));
      return false;
    }
    const pendingUpload = liveComposerAttachments(draftText, draftAttachments).find((item) => item.uploadState);
    if (pendingUpload) {
      toast.danger(pendingUpload.uploadState === 'uploading' ? t('chat.uploadPending') : t('chat.uploadFailedBlocking', { name: pendingUpload.name }));
      return false;
    }
    const frozenBackend = backendIdForConversation(conversationId);
    if (backendWakeGateRef.current?.isFrozen(frozenBackend)) {
      try {
        await backendWakeGateRef.current.wake(frozenBackend);
      } catch (error) {
        setLastError(error instanceof Error ? error.message : String(error));
        return false;
      }
    }
    const { text: expandedText, attachments } = expandTextCapsules(draftText, draftAttachments);
    const text = expandedText.trim();
    const context = getConversationContext(conversationId);
    if (!context) {
      desktopAlert(t('alert.noWorkspace'), t('alert.pickWorkspace'));
      return false;
    }
    const conversation = ensureConversationAgent(conversationId);
    if (!conversation || refuseClaudeOperation(conversation) || refuseReadOnlyWrite(conversation)) return false;
    if (isPrivateConversation(conversation)) {
      setLastError(t('private.scheduleRefused'));
      return false;
    }
    if (thinkingConversations[conversationId] === true || pendingV2SubmissionsRef.current.has(conversationId)
      || pendingV2FirstPromptsRef.current.has(conversationId)) {
      setLastError(t('schedule.busy'));
      return false;
    }
    if (!providerSupportsScheduledConversations(providersForConversation(conversation), conversation.provider)) {
      setLastError(t('sess.scheduleNeedsUpgrade'));
      return false;
    }
    if (!resolvePermissionMode(conversation, context.workspace)) {
      setLastError(t('sess.permissionSelectRequired'));
      return false;
    }
    const liveAttachments = liveComposerAttachments(text, attachments);
    const record = conversation.v2ConversationId
      ? conversation
      : await materializeV2Conversation(conversation.id, text || attachmentPrompt(liveAttachments) || selectedSkillSummary(skills));
    if (!record?.v2ConversationId) return false;
    // An already scheduled conversation keeps its time; the message joins what it holds.
    const armed = !activeConversationSchedule(stores.conversations.get().find((item) => item.id === conversationId));
    if (armed && !await scheduleConversation(conversationId, at)) return false;
    const queued = await addFollowUp(conversationId, { id: createRequestId('queued'), text, attachments: liveAttachments, skills });
    if ('error' in queued) {
      if (!claudeRegionError(queued.error)) setLastError(queued.error instanceof Error ? queued.error.message : t('sess.sendFailedShort'));
      // A refused message leaves no empty schedule behind; one whose answer was lost may be held.
      if (armed && !(queued.error instanceof ProtocolCommandError && queued.error.state === 'unknown')) await scheduleConversation(conversationId, null);
      return false;
    }
    const mentionReferences = parseMentionReferences(text);
    if (mentionReferences.length > 0) rememberMentionReferences(context.workspace.id, mentionReferences);
    setConversationChatDraft(conversationId, (current) => current.trim() === draftText ? '' : current);
    setConversationAttachments(conversationId, (current) => current === draftAttachments ? [] : current);
    setConversationSelectedSkills(conversationId, (current) => current === skills ? [] : current);
    setConversationComposerSelection(conversationId, DEFAULT_COMPOSER_SELECTION);
    return true;
  }, [addFollowUp, composerAttachments, ensureConversationAgent, getConversationContext, materializeV2Conversation, rememberMentionReferences, scheduleConversation, selectedSkills, setConversationAttachments, setConversationChatDraft, setConversationComposerSelection, setConversationSelectedSkills, setLastError, thinkingConversations, stores]);
  /** Whether a conversation already holds real message or turn history
   * (distinct from metadata/queue events that advance `lastSequence`). */
  const hasConversationHistory = useCallback((conversationId: string): boolean => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    if (!conversation) return false;
    if (conversation.preview?.trim() || turnIdsRef.current[conversation.id] || thinkingConversationsRef.current[conversation.id] === true) {
      return true;
    }
    return stores.timeline.forConversation(conversation.id).some(
      (entry) => entry.kind === 'outgoing' || entry.kind === 'incoming',
    );
  }, [stores]);
  /** Resolves the current default Agent and model capabilities for scheduling on
   * `backendConnectionId` (preferring the active conversation on that backend). */
  const resolveDefaultScheduleConfig = useCallback((
    backendConnectionId: string,
    workspaceId?: string,
    providerOverride?: ProviderKind,
  ): ScheduleAgentConfig | null => {
    const resolvedBackend = backendConnectionId || activeBackendConnectionIdRef.current;
    const providers = v2ProvidersByBackendRef.current[resolvedBackend] ?? v2ProvidersRef.current;
    return resolveScheduleAgentConfig({
      backendConnectionId: resolvedBackend,
      workspaceId,
      providerOverride,
      providers,
      conversations: stores.conversations.get(),
      activeConversationId: activeConversationRef.current,
      workspaceBackendOf: (wsId) => stores.workspaces.get().find((item) => item.id === wsId)?.backendConnectionId ?? activeBackendConnectionIdRef.current,
      modelsOf: (provider) => providerModelsFor(resolvedBackend, provider),
      preferenceOf: (provider) => providerModelPreferencesRef.current[providerModelPreferenceKey(resolvedBackend, provider)],
      smartAvailable: smartWorkModeAvailable,
    });
  }, [providerModelsFor, stores]);
  /** Updates an existing unstarted local draft linked to `task`, or creates a
   * fresh unmaterialized local draft carrying `config` and `prompt`. */
  const prepareTaskDraft = useCallback((
    task: KanbanTask,
    config: ScheduleAgentConfig & { prompt: string; open?: boolean },
  ): ConversationRecord | null => {
    const allTasks = getKanbanTasks();
    const linkedIds = kanbanTaskConversationIds(task);
    const existing = linkedIds.length === 1
      ? stores.conversations.get().find((item) => item.id === linkedIds[0])
      : undefined;
    const isReusableLocalDraft = Boolean(
      existing
      && !existing.v2ConversationId
      && !existing.schedule
      && !existing.archived
      && !isPrivateConversation(existing)
      && !hasConversationHistory(existing.id),
    );
    const target = isReusableLocalDraft
      ? existing!
      : kanbanTaskCanStartConversation(task, allTasks)
        ? createConversation(task.workspaceId, {
            title: task.title,
            provider: config.provider,
            providerProfile: config.providerProfile,
            fresh: true,
            select: Boolean(config.open),
          })
        : null;
    if (!target) return null;

    const patch: Partial<ConversationRecord> = {
      provider: config.provider,
      providerProfile: config.providerProfile,
      model: config.model || undefined,
      reasoningEffort: config.reasoningEffort ?? null,
      permissionMode: config.permissionMode,
      mode: config.mode,
      updatedAt: Date.now(),
    };
    const nextRecord: ConversationRecord = { ...target, ...patch };
    setConversations((current) => current.map((item) => item.id === target.id ? nextRecord : item));
    if (!isReusableLocalDraft) attachKanbanTask(task.id, target.id);
    setConversationChatDraft(target.id, config.prompt);
    if (config.open) {
      selectConversation(task.workspaceId, target.id);
    }
    return nextRecord;
  }, [createConversation, hasConversationHistory, selectConversation, setConversationChatDraft, stores]);
  /** Schedules a Plan task without opening it (the Schedule page): uses an
   * existing unstarted local draft if present, or creates a fresh conversation
   * with the resolved default agent/capabilities and task draft. Resolves
   * whether it was scheduled. */
  const scheduleTaskAt = useCallback(async (
    task: KanbanTask,
    at: string,
    options?: { conversationId?: string; config?: Partial<ScheduleAgentConfig>; prompt?: string },
  ): Promise<boolean> => {
    const allTasks = getKanbanTasks();
    const candidateId = options?.conversationId
      ?? (kanbanTaskConversationIds(task).length === 1 ? kanbanTaskConversationIds(task)[0] : undefined);
    const existingDraft = candidateId
      ? stores.conversations.get().find((item) => (
          item.id === candidateId
          && !item.v2ConversationId
          && !item.schedule
          && !item.archived
          && !isPrivateConversation(item)
          && !hasConversationHistory(item.id)
        ))
      : undefined;

    if (existingDraft) {
      if (options?.config) {
        const patch: Partial<ConversationRecord> = {
          ...(options.config.provider !== undefined ? { provider: options.config.provider } : {}),
          ...(options.config.providerProfile !== undefined ? { providerProfile: options.config.providerProfile } : {}),
          ...('model' in options.config ? { model: options.config.model || undefined } : {}),
          ...('reasoningEffort' in options.config ? { reasoningEffort: options.config.reasoningEffort ?? null } : {}),
          ...(options.config.permissionMode !== undefined ? { permissionMode: options.config.permissionMode } : {}),
          ...(options.config.mode !== undefined ? { mode: options.config.mode } : {}),
          updatedAt: Date.now(),
        };
        setConversations((current) => current.map((item) => item.id === existingDraft.id ? { ...item, ...patch } : item));
      }
      const currentDraft = (stores.chatDrafts.get()[existingDraft.id] ?? '').trim();
      const hasContent = Boolean(
        currentDraft
        || composerAttachmentsRef.current[existingDraft.id]?.length
        || selectedSkillsRef.current[existingDraft.id]?.length,
      );
      if (options?.prompt !== undefined) {
        setConversationChatDraft(existingDraft.id, options.prompt);
      } else if (!hasContent) {
        setConversationChatDraft(existingDraft.id, kanbanTaskDraftText(task));
      }
      const scheduled = await scheduleChat(existingDraft.id, at);
      const record = stores.conversations.get().find((item) => item.id === existingDraft.id);
      if (record?.v2ConversationId) replaceKanbanTaskConversationById(existingDraft.id, record.v2ConversationId);
      return scheduled;
    }

    if (!kanbanTaskCanStartConversation(task, allTasks)) return false;
    const workspace = stores.workspaces.get().find((item) => item.id === task.workspaceId);
    const backendId = task.backendConnectionId || workspace?.backendConnectionId || activeBackendConnectionIdRef.current;
    const defaults = resolveDefaultScheduleConfig(backendId, task.workspaceId);
    const created = createConversation(task.workspaceId, {
      title: task.title,
      provider: options?.config?.provider ?? defaults?.provider,
      providerProfile: options?.config?.providerProfile ?? defaults?.providerProfile,
      fresh: true,
      select: false,
    });
    if (!created) return false;
    const patch: Partial<ConversationRecord> = {
      model: (options?.config && 'model' in options.config ? options.config.model : defaults?.model) || undefined,
      reasoningEffort: (options?.config && 'reasoningEffort' in options.config ? options.config.reasoningEffort : defaults?.reasoningEffort) ?? null,
      ...(options?.config?.permissionMode ?? defaults?.permissionMode ? { permissionMode: options?.config?.permissionMode ?? defaults?.permissionMode } : {}),
      mode: options?.config?.mode ?? defaults?.mode ?? 'implement',
    };
    setConversations((current) => current.map((item) => item.id === created.id ? { ...item, ...patch } : item));
    attachKanbanTask(task.id, created.id);
    setConversationChatDraft(created.id, options?.prompt ?? kanbanTaskDraftText(task));
    const scheduled = await scheduleChat(created.id, at);
    const record = stores.conversations.get().find((item) => item.id === created.id);
    if (record?.v2ConversationId) replaceKanbanTaskConversationById(created.id, record.v2ConversationId);
    else if (!scheduled) {
      // Nothing reached the backend: the task waits again, and the unused
      // draft is removed cleanly.
      detachKanbanTask(task.id, created.id);
      setConversationChatDraft(created.id, '');
      setConversations((current) => current.filter((item) => item.id !== created.id));
    }
    return scheduled;
  }, [createConversation, hasConversationHistory, resolveDefaultScheduleConfig, scheduleChat, setConversationChatDraft, stores]);
  /** A conversation whose composer should open its schedule picker once
   * shown (a kanban task scheduled from the board). */
  const [composerScheduleRequest, setComposerScheduleRequest] = useState<string | null>(null);
  /** How each composer's next message goes, set from the send button's
   * wheel and applied when it is sent; absent means "now". */
  const [composerSendModes, setComposerSendModes] = useState<Record<string, ComposerSendMode>>({});
  const setComposerSendMode = useCallback((conversationId: string, mode: ComposerSendMode | null) => {
    setComposerSendModes((current) => {
      if (!mode && !current[conversationId]) return current;
      const next = { ...current };
      if (mode) next[conversationId] = mode;
      else delete next[conversationId];
      return next;
    });
  }, []);
  /** Why the composer's message cannot go as a private conversation, or ''
   * (a real workspace, an agent that can keep one, no attachments: they were
   * uploaded where a private conversation's must not be). */
  const privateSendUnavailable = useCallback((conversationId: string): string => {
    const context = getConversationContext(conversationId);
    if (!context) return t('private.pickWorkspace');
    const { workspace, conversation } = context;
    if (isNoneWorkspaceId(workspace.id)) return t('private.needsWorkspace');
    const descriptor = providersForConversation(conversation).find((item) => item.id === conversation.provider);
    if (!descriptor?.available || !providerPrivateMode(descriptor)) return t('private.agentUnsupported');
    if ((composerAttachments[conversationId] ?? []).length > 0) return t('sendWheel.privateNoAttachments');
    return '';
  }, [composerAttachments, getConversationContext]);
  /** Creates a private (RAM-only) conversation on the workspace's backend
   * right away, so its id exists before attachments upload into its private
   * folder. The placeholder never persists and is dropped when the backend
   * refuses or cannot keep the conversation private. */
  const createPrivateConversation = useCallback(async (
    workspaceId: string,
    options?: { provider?: ProviderKind; providerProfile?: string },
  ): Promise<ConversationRecord | null> => {
    if (isNoneWorkspaceId(workspaceId)) {
      setLastError(t('private.needsWorkspace'));
      return null;
    }
    const created = createConversation(workspaceId, {
      fresh: true,
      ephemeral: true,
      ...(options?.provider ? { provider: options.provider } : {}),
      ...(options?.providerProfile ? { providerProfile: options.providerProfile } : {}),
    });
    if (!created) return null;
    const record = await materializeV2Conversation(created.id, '');
    if (record?.v2ConversationId && isPrivateConversation(record)) return record;
    setConversations((current) => current.filter((item) => item.id !== created.id));
    if (activeConversationRef.current === created.id) {
      const fallback = stores.conversations.get().find((item) => item.workspaceId === workspaceId && item.archived !== true && item.id !== created.id);
      setActiveConversationId(fallback?.id ?? '');
    }
    pruneConversationState([created.id], { drafts: true });
    return null;
  }, [createConversation, materializeV2Conversation, pruneConversationState, setLastError]);
  /** Sends the composer's message as a new private conversation in the same
   * workspace, with this conversation's agent, model and modes. The message
   * moves there and it opens; this conversation is left as it was (an unsent
   * draft gives way to it). Resolves whether the private one was created. */
  const sendPrivateChat = useCallback(async (conversationId: string): Promise<boolean> => {
    const reason = privateSendUnavailable(conversationId);
    if (reason) {
      setLastError(reason);
      return false;
    }
    const draftText = (stores.chatDrafts.get()[conversationId] ?? '').trim();
    const skills = selectedSkills[conversationId] ?? [];
    if (!draftText && skills.length === 0) return false;
    const source = getConversationContext(conversationId)?.conversation;
    if (!source) return false;
    const created = await createPrivateConversation(source.workspaceId, {
      ...(source.provider ? { provider: source.provider as ProviderKind } : {}),
      ...(source.providerProfile ? { providerProfile: source.providerProfile } : {}),
    });
    if (!created) return false;
    const record: ConversationRecord = {
      ...created,
      model: source.model,
      reasoningEffort: source.reasoningEffort,
      permissionMode: source.permissionMode,
      mode: source.mode,
    };
    setConversations((current) => current.map((item) => item.id === record.id ? record : item));
    setConversationChatDraft(conversationId, (current) => current.trim() === draftText ? '' : current);
    setConversationSelectedSkills(conversationId, (current) => current === skills ? [] : current);
    setConversationComposerSelection(conversationId, DEFAULT_COMPOSER_SELECTION);
    setComposerSendMode(conversationId, null);
    const { text } = expandTextCapsules(draftText, []);
    await sendV2Prompt(text.trim(), record.id, skills, [], { text: draftText, attachments: [], skills });
    return true;
  }, [createPrivateConversation, getConversationContext, privateSendUnavailable, selectedSkills, sendV2Prompt, setComposerSendMode, setConversationChatDraft, setConversationComposerSelection, setConversationSelectedSkills, setLastError, stores]);
  useEffect(() => {
    refreshFollowUpQueueRef.current = refreshFollowUpQueue;
    editFollowUpQueueRef.current = editFollowUpQueue;
  }, [editFollowUpQueue, refreshFollowUpQueue]);
  // One-time migration of the candidates older builds persisted: each moves
  // to its conversation's backend queue under its original id, then the local
  // copy goes. Anything undecidable (another backend, providers not loaded, an
  // old backend) stays stored and is retried on the next connection.
  const migratingFollowUpsRef = useRef(false);
  useEffect(() => {
    const legacy = legacyFollowUpsRef.current;
    if (!legacy || !legacyFollowUpsLoaded || !hydrated || connectionState !== 'open' || v2Providers.length === 0
      || migratingFollowUpsRef.current) return;
    migratingFollowUpsRef.current = true;
    const forget = (conversationId: string) => {
      const current = legacyFollowUpsRef.current;
      if (!current) return;
      const { [conversationId]: _removed, ...queues } = current.queues;
      const paused = current.paused.filter((id) => id !== conversationId);
      legacyFollowUpsRef.current = Object.keys(queues).length > 0 ? { queues, paused } : null;
      const stored = legacyFollowUpsRef.current && { version: 2, queues, paused };
      void saveJson(LEGACY_QUEUED_FOLLOW_UPS_KEY, stored ?? undefined).catch((error) =>
        setLastError(error instanceof Error ? error.message : t('sess.queueMigrationFailed')));
    };
    void migrateLegacyFollowUps(legacy, {
      resolve: (conversationId): LegacyQueueTarget => {
        const conversation = stores.conversations.get().find((item) => item.id === conversationId);
        if (!conversation || isReadOnlyConversation(conversation)) return { kind: 'gone' };
        // Each backend's queue is migrated once that backend is connected.
        const backendId = backendIdForConversation(conversation.id);
        if (!conversation.v2ConversationId || linkStatusRef.current[backendId]?.state !== 'open'
          || claudeRegionCapability(conversation.provider, v2ProvidersByBackendRef.current[backendId])
          || !providerHasBackendQueue(providersForConversation(conversation), conversation.provider)) return { kind: 'wait' };
        return { kind: 'ready', control: providerHasBackendQueueControl(providersForConversation(conversation), conversation.provider) };
      },
      add: async (conversationId, item, paused): Promise<LegacyAddResult> => {
        const result = await addFollowUp(conversationId, item, paused);
        if (!('error' in result)) return 'added';
        return result.error instanceof ProtocolCommandError && result.error.code === HISTORY_READ_ONLY ? 'gone' : 'failed';
      },
      settle: (conversationId, discarded) => {
        forget(conversationId);
        if (discarded.length === 0) return;
        const conversation = stores.conversations.get().find((item) => item.id === conversationId);
        const listing = discarded.map((item) => (item.text.trim() || attachmentPrompt(item.attachments)
          || selectedSkillSummary(item.skills)).slice(0, 200)).join('\n');
        const body = t('sess.queueDiscardedHint', { count: discarded.length, text: listing });
        if (conversation) {
          appendTimeline(makeSystemEntry(t('sess.queueDiscarded'), body, conversation.workspaceId, conversation.id));
        } else {
          setLastError(`${t('sess.queueDiscarded')}\n${body}`);
        }
      },
    }).catch((error) => {
      setLastError(error instanceof Error ? error.message : t('sess.queueMigrationFailed'));
    }).finally(() => { migratingFollowUpsRef.current = false; });
  }, [addFollowUp, appendTimeline, connectionState, hydrated, legacyFollowUpsLoaded, setLastError, v2Providers]);

  return {
    composerScheduleRequest,
    composerSendModes,
    createPrivateConversation,
    editFollowUpQueue,
    hasConversationHistory,
    prepareTaskDraft,
    privateSendUnavailable,
    queueWhileBusy,
    refreshFollowUpQueue,
    resolveDefaultScheduleConfig,
    scheduleChat,
    scheduleConversation,
    scheduleTaskAt,
    sendPrivateChat,
    sendScheduledNow,
    setComposerScheduleRequest,
    setComposerSendMode,
  };
}

export type SchedulingAndQueue = ReturnType<typeof useSchedulingAndQueue>;
