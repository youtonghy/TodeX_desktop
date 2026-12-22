import { useCallback } from 'react';
import { activeConversationSchedule, attachmentPrompt, attachmentTextBlock, backendApi, type ComposerAttachmentDraft, connectionErrorText, conversationFromManifest, conversationPermissionCapabilities, type ConversationRecord, formatResetInstant, hasBackendQueue, isDefaultConversationTitle, isNoneWorkspaceId, isPrivateConversation, isV2Conversation, liveComposerAttachments, makeSystemEntry, type SelectedSkillAttachment, selectedSkillSummary } from '../helpers';
import { type AgentProviderRestartResult, CONVERSATION_BACKGROUND_TASKS_STOP, type ManagedProviderAgent, type PromptContentRef, type PromptSkillRef, PROVIDER_DISPLAY_NAMES, providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import { uploadedPromptContent } from '@todex/protocol/promptUploads';
import { createRequestId, WorkspaceRecord } from '@todex/protocol/todex';
import { isSmartWorkModeProvider, SMART_EXECUTE_PERMISSIONS, smartPromptFields, smartPromptPhase, smartStages, smartWorkModeAvailable } from '../smartWorkMode';
import { toast } from '../../components/ui/toast-store';
import { t } from '../../i18n';
import { desktopAlert } from '../../lib/desktopAlert';
import { providerPrivateMode } from '../privateConversations';
import { historyTailCache } from '../historyCache';
import { replaceKanbanTaskConversationById } from '../kanbanTasks';
import { claudeRegionCapability, claudeRegionError } from '../claudeRegion';
import { ConnectionError } from '@todex/protocol/connectionError';
import type { ExtensionEditorRequest } from '@todex/protocol/conversationRuntime';
import { isConversationRuntimeBusy } from '../conversationRecovery';
import { clearWarmThrottle, CONVERSATION_WARM_ID_PREFIX } from '../conversationWarm';
import type { SubmissionDraft } from '../sessionInternals';
import { backendRateLimitState } from '../sessionRateLimit';
import { prepareSentAttachments } from '../sentAttachments';
import { ProtocolCommandError } from '../protocolCommands';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';
import type { ConversationRecoveryCoordinator } from '../conversation/useConversationRecoveryCoordinator';
import type { BackendTransport } from '../connection/useBackendTransport';
import type { ConversationActions } from '../conversation/useConversationActions';

export type UsePromptSubmissionDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
  recovery: ConversationRecoveryCoordinator;
  transport: BackendTransport;
  conversationActions: ConversationActions;
};

export function usePromptSubmission({ core, persistence, recovery, transport, conversationActions }: UsePromptSubmissionDeps) {
  const {
    activeBackendConnectionId,
    activeBackendConnectionIdRef,
    activeConversationRef,
    autoConnectEnabled,
    backendConnections,
    backendIdForConversation,
    backendPrepareGateRef,
    bumpManifestEpoch,
    capabilityCatalogsRef,
    conversationHasPendingWork,
    conversationRecoveryRef,
    flushHeldFollowUpsRef,
    historyEncryptionRef,
    linksRef,
    liveTranscripts,
    modelCatalogCacheRef,
    modelDiscoveryRef,
    noWorkspaceBackendIdRef,
    pendingPluginDrafts,
    pendingV2ConversationCreatesRef,
    pendingV2FirstPromptsRef,
    pendingV2SubmissionsRef,
    profileFor,
    providerModelsByBackendRef,
    providersForConversation,
    queueV2FollowUpRef,
    refuseClaudeOperation,
    refuseReadOnlyWrite,
    resolvePermissionMode,
    sentAttachmentRecordsRef,
    setBackendProviders,
    setConversationAttachments,
    setConversationChatDraft,
    setConversationSelectedSkills,
    setConversationThinking,
    setConversations,
    setLastError,
    setModelDiscoveryNonce,
    setPendingPluginDrafts,
    setPreparingByConversation,
    setStoppingBackgroundTasks,
    setStoppingProviderRuntimes,
    setSubmissionStatusByConversation,
    setV2ConversationsByBackend,
    settings,
    settledV2TurnsRef,
    showClaudeRegionBlock,
    smartSkillWarningsRef,
    smartWorkModeRef,
    stores,
    v2ProvidersByBackendRef,
    v2ProvidersRef,
  } = core;
  const {
    updateSentAttachmentRecords,
  } = persistence;
  const {
    appendTimeline,
    awaitBackendContinuation,
    getConversationContext,
    reconcilePendingSubmission,
    recoverConversation,
    updateConversation,
  } = recovery;
  const {
    connectBackend,
    conversationWarmSentAtRef,
    sendProtocolCommand,
    sendRawProtocolFrame,
    subscribeV2Conversation,
  } = transport;
  const {
    restartSmartPlanForSkills,
  } = conversationActions;

  const promptSkillsFromAttachments = useCallback((skills: SelectedSkillAttachment[]): PromptSkillRef[] => {
    return skills
      .filter((skill) => Boolean(skill.resourceId))
      .map((skill) => ({ resourceId: skill.resourceId as string, name: skill.name }));
  }, []);
  const promptContentFromAttachments = useCallback((attachments: ComposerAttachmentDraft[]): PromptContentRef[] => {
    const content: PromptContentRef[] = [];
    const imageBudget = { used: 0 };
    for (const attachment of attachments) {
      // Uploaded files are named by their path on the backend's machine.
      if (attachment.uploadedPath) {
        content.push(uploadedPromptContent({ path: attachment.uploadedPath, name: attachment.name, mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes }, imageBudget));
        continue;
      }
      if (attachment.kind === 'image' && attachment.dataUrl) {
        const comma = attachment.dataUrl.indexOf(',');
        if (comma >= 0) {
          content.push({ type: 'image', data: attachment.dataUrl.slice(comma + 1), mimeType: attachment.mimeType });
        }
        continue;
      }
      if (attachment.kind === 'reference') {
        content.push({ type: 'text', text: attachmentTextBlock(attachment) });
        continue;
      }
      if (typeof attachment.textContent === 'string') {
        content.push({ type: 'text', text: `[附件: ${attachment.name}]\n${attachment.textContent}` });
      }
    }
    return content;
  }, []);
  /** `conversation.prompt` fields shared by direct sends and backend queue
   * items: permissions, work mode, model, skills and content. */
  const v2PromptFields = useCallback((
    conversation: ConversationRecord,
    workspace: WorkspaceRecord,
    permissionMode: string,
    text: string,
    skills: SelectedSkillAttachment[],
    attachments: ComposerAttachmentDraft[],
    // Items the client adds itself (a live transcript announcement).
    extraContent: PromptContentRef[] = [],
  ): Record<string, unknown> => {
    const skillRefs = promptSkillsFromAttachments(skills);
    const content = [...promptContentFromAttachments(attachments), ...extraContent];
    if (conversation.mode === 'smart' && isSmartWorkModeProvider(conversation.provider)) {
      // Smart work mode: the phase's configured model and effort; a plan also
      // carries the plan skill and what to run once it is approved.
      const provider = conversation.provider;
      const stages = smartStages(smartWorkModeRef.current, provider);
      const backendId = backendIdForConversation(conversation.id);
      const catalog = capabilityCatalogsRef.current[provider];
      const liveModels = providerModelsByBackendRef.current[backendId]?.[provider];
      const providerModels = liveModels?.length
        ? liveModels
        : providersForConversation(conversation).find((item) => item.id === provider)?.models ?? [];
      const phase = smartPromptPhase(stages, conversation.smartPhase ?? 'plan', skills);
      const supportsReplan = conversationPermissionCapabilities(conversation, providersForConversation(conversation))?.supportsReplan === true;
      const smart = smartPromptFields(stages, SMART_EXECUTE_PERMISSIONS[provider], phase, providerModels,
        catalog?.status === 'ready' ? catalog.skills?.skills : undefined, supportsReplan);
      if (!smart) throw new Error(t('sess.smartModelUnset', { agent: providerDisplayName(provider) }));
      const warningKey = `${conversation.id}\n${smart.missingSkill ?? ''}`;
      if (smart.missingSkill && !smartSkillWarningsRef.current.has(warningKey)) {
        smartSkillWarningsRef.current.add(warningKey);
        toast.warning(t('smart.skillMissing', { skill: smart.missingSkill }));
      }
      const refs = smart.skill && !skillRefs.some((item) => item.resourceId === smart.skill!.resourceId)
        ? [...skillRefs, smart.skill] : skillRefs;
      return {
        text,
        permissionMode: smart.permissionMode ?? permissionMode,
        workMode: smart.workMode,
        model: smart.model,
        ...(smart.reasoningEffort ? { reasoningEffort: smart.reasoningEffort } : {}),
        ...(smart.afterPlan ? { afterPlan: smart.afterPlan } : {}),
        ...(smart.replan ? { replan: smart.replan } : {}),
        ...(refs.length ? { skills: refs } : {}),
        ...(content.length ? { content } : {}),
      };
    }
    const model = conversation.provider === 'codex'
      ? conversation.model || workspace.model || settings.defaultModel || undefined
      : conversation.model || undefined;
    const reasoningEffort = conversation.reasoningEffort || undefined;
    return {
      text,
      permissionMode,
      workMode: conversation.mode === 'plan' ? 'plan' : 'implement',
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(skillRefs.length ? { skills: skillRefs } : {}),
      ...(content.length ? { content } : {}),
    };
  }, [promptContentFromAttachments, promptSkillsFromAttachments, settings.defaultModel]);
  const materializeV2Conversation = useCallback(async (
    conversationId: string,
    firstMessageText: string,
  ): Promise<ConversationRecord | null> => {
    const existing = pendingV2ConversationCreatesRef.current.get(conversationId);
    if (existing) {
      return existing;
    }

    const pending = (async () => {
      const context = getConversationContext(conversationId);
      if (!context) {
        desktopAlert(t('alert.noConversation'), t('alert.pickWorkspaceAndConversation'));
        return null;
      }
      const { workspace, conversation } = context;
      if (conversation.v2ConversationId) {
        return conversation;
      }
      if (refuseClaudeOperation(conversation)) return null;
      const backendConnectionId = conversation.backendConnectionId
        || workspace.backendConnectionId
        || (isNoneWorkspaceId(workspace.id) ? noWorkspaceBackendIdRef.current || null : null);
      const backendProfile = backendConnectionId ? profileFor(backendConnectionId) : undefined;
      // The backend may first need the agent installed or its config copied
      // over (a TodeX container); the send waits for it.
      const prepareGate = backendPrepareGateRef.current;
      const prepareBackendId = backendIdForConversation(conversationId);
      if (prepareGate && prepareBackendId && conversation.provider) {
        try {
          const prepared = await prepareGate.prepare(
            prepareBackendId,
            conversation.provider as ProviderKind,
            (progress) => setPreparingByConversation((current) => ({ ...current, [conversationId]: progress })),
          );
          if (prepared?.installed) {
            const { providers: fresh } = await backendApi(profileFor(prepareBackendId) ?? settings).listProviders();
            v2ProvidersByBackendRef.current = { ...v2ProvidersByBackendRef.current, [prepareBackendId]: fresh };
            setBackendProviders(prepareBackendId, fresh);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setLastError(message);
          desktopAlert(t('alert.backendPrepareFailed'), message);
          return null;
        } finally {
          setPreparingByConversation(({ [conversationId]: _done, ...rest }) => rest);
        }
      }
      const providers = (backendConnectionId ? v2ProvidersByBackendRef.current[backendConnectionId] : undefined) ?? v2ProvidersRef.current;
      const provider = providers.find(
        (item) => item.id === conversation.provider && item.available,
      );
      if (!provider) {
        const descriptor = providers.find((item) => item.id === conversation.provider);
        desktopAlert(t('alert.agentUnavailable'), descriptor?.unavailableReason || t('alert.agentUnavailableBody'));
        return null;
      }
      const title = conversation.title.trim();
      const isDefaultTitle = isDefaultConversationTitle(title);
      const firstMessageTitle = firstMessageText.trim().slice(0, 18);
      // A private conversation needs a real workspace and an agent that can
      // hold one.
      const ephemeral = isPrivateConversation(conversation);
      if (ephemeral && (isNoneWorkspaceId(workspace.id) || !providerPrivateMode(provider))) {
        desktopAlert(t('alert.createConversationFailed'), t(isNoneWorkspaceId(workspace.id) ? 'private.needsWorkspace' : 'private.agentUnsupported'));
        return null;
      }

      try {
        if (!backendProfile && provider.id === 'claude-code') throw new Error(t('sidebar.backendRemoved'));
        const api = backendApi(backendProfile ?? settings);
        const requestedTitle = isDefaultTitle ? firstMessageTitle || undefined : title || undefined;
        const created = await api.createConversation({
          provider: provider.id,
          // None: the backend creates this conversation's own folder.
          ...(isNoneWorkspaceId(workspace.id) ? { scratchWorkspace: true } : { workspace: workspace.path }),
          title: requestedTitle,
          providerProfile: conversation.providerProfile && provider.profiles.includes(conversation.providerProfile)
            ? conversation.providerProfile
            : provider.profiles[0],
          ...(ephemeral ? { ephemeral: true } : {}),
        });
        if (backendConnectionId) bumpManifestEpoch(backendConnectionId);
        if (ephemeral && created.ephemeral !== true) {
          // An older daemon ignored `ephemeral` and journaled the conversation
          // on disk: delete it right away so nothing of it survives.
          await api.deleteConversation(created.id).catch((error: unknown) => {
            console.error('Failed to delete the non-private conversation', error);
          });
          throw new Error(t('private.backendUnsupported'));
        }
        if (ephemeral && backendConnectionId) historyTailCache?.exclude(backendConnectionId, created.id);
        const latestConversation = stores.conversations.get().find((item) => item.id === conversationId)
          ?? conversation;
        // The backend seals the title; keep the one asked for (or the local
        // one) instead of the provider name until this device reads it.
        if (backendConnectionId && requestedTitle) historyEncryptionRef.current?.rememberTitle(backendConnectionId, created, requestedTitle);
        const readableTitle = created.title || requestedTitle;
        const record: ConversationRecord = {
          ...latestConversation,
          ...conversationFromManifest(readableTitle ? { ...created, title: readableTitle } : created, workspace.id),
          id: latestConversation.id,
          sessionId: latestConversation.sessionId,
          backendConnectionId,
          model: latestConversation.model,
          reasoningEffort: latestConversation.reasoningEffort,
          permissionMode: latestConversation.permissionMode,
          mode: latestConversation.mode,
        };
        const replaceConversation = (items: ConversationRecord[]) => [
          record,
          ...items.filter((item) => (
            item.id !== conversationId
            && item.id !== created.id
            && item.v2ConversationId !== created.id
          )),
        ];
        setConversations(replaceConversation);
        replaceKanbanTaskConversationById(conversationId, created.id);
        if (backendConnectionId) {
          setV2ConversationsByBackend((current) => ({
            ...current,
            [backendConnectionId]: [created, ...(current[backendConnectionId] ?? []).filter((item) => item.id !== created.id)],
          }));
        }
        void recoverConversation(record.id);
        subscribeV2Conversation(created.id, { afterSequence: 0, limit: 200 });
        return record;
      } catch (error) {
        const regionBlock = claudeRegionError(error);
        if (regionBlock) {
          showClaudeRegionBlock(regionBlock, backendConnectionId ?? '');
          return null;
        }
        const message = error instanceof ConnectionError
          ? `${connectionErrorText(error)}（${error.technicalDetails}）`
          : error instanceof Error ? error.message : t('alert.createConversationFailed');
        setLastError(message);
        desktopAlert(t('alert.createConversationFailed'), message);
        return null;
      }
    })();

    pendingV2ConversationCreatesRef.current.set(conversationId, pending);
    try {
      return await pending;
    } finally {
      if (pendingV2ConversationCreatesRef.current.get(conversationId) === pending) {
        pendingV2ConversationCreatesRef.current.delete(conversationId);
      }
    }
  }, [activeBackendConnectionId, backendConnections, getConversationContext, recoverConversation, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl, subscribeV2Conversation]);
  /** Applies (or dismisses) the editor draft a Pi extension proposed while
   * the composer held the user's own text. */
  const handlePluginDraft = useCallback((conversationId: string, request: ExtensionEditorRequest, replace: boolean) => {
    const current = pendingPluginDrafts[conversationId];
    const runtime = stores.runtime.get()[conversationId];
    if (current?.eventId !== request.eventId || current.eventId !== runtime?.extensionUi.editorRequest?.eventId || current.runtimeId !== runtime?.extensionUi.runtimeId
      || runtime.providerRuntime?.status === 'stopped') return;
    if (replace) setConversationChatDraft(conversationId, current.text);
    setPendingPluginDrafts(items => ({ ...items, [conversationId]: undefined }));
  }, [pendingPluginDrafts, setConversationChatDraft, stores]);
  const stopProviderRuntime = useCallback(async (conversationId: string) => {
    const conversation = stores.conversations.get().find(item => item.id === conversationId);
    if (!conversation?.v2ConversationId) return;
    setStoppingProviderRuntimes(current => ({ ...current, [conversationId]: true }));
    try {
      await sendProtocolCommand({ id: createRequestId('runtime-stop'), type: 'conversation.runtime.stop',
        payload: { conversationId: conversation.v2ConversationId } });
      await recoverConversation(conversationId);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : t('sess.piStopFailed'));
    } finally { setStoppingProviderRuntimes(current => ({ ...current, [conversationId]: false })); }
  }, [sendProtocolCommand, recoverConversation, setLastError]);
  /** Refreshes discovered models and restarts idle resident connections for
   * `agent` on `backendId` after leaving its account settings with saved edits. */
  const refreshAfterAgentProviderChange = useCallback(async (backendId: string, agent: ManagedProviderAgent) => {
    modelCatalogCacheRef.current.invalidateWhere((key) => {
      try {
        const parsed = JSON.parse(key) as unknown;
        return Array.isArray(parsed) && parsed[0] === backendId && parsed[1] === agent;
      } catch {
        return false;
      }
    });
    if (backendId === activeBackendConnectionIdRef.current) {
      modelDiscoveryRef.current.loaded.delete(agent);
      setModelDiscoveryNonce((value) => value + 1);
    }
    const profile = profileFor(backendId);
    if (!profile) return;
    let result: AgentProviderRestartResult | null = null;
    try {
      result = await backendApi(profile).restartIdleAgentProvider(agent);
    } catch (error) {
      const details = error instanceof ConnectionError ? error.technicalDetails : '';
      const message = error instanceof Error ? error.message : '';
      const notFound = details.includes('HTTP 404') || details.includes('NOT_FOUND') || message.includes('404');
      if (!notFound) {
        console.warn(`${agent} restart-idle failed`, error);
        return;
      }
      // Older backends without `/restart-idle`: stop the active conversation's
      // runtime when it is idle and supports `conversation.runtime.stop`.
      const current = stores.conversations.get().find((item) => item.id === activeConversationRef.current);
      const currentBackendId = current ? backendIdForConversation(current.id) : '';
      const descriptor = v2ProvidersByBackendRef.current[backendId]?.find((item) => item.id === agent);
      const runtime = current?.v2ConversationId ? conversationRecoveryRef.current?.get(current.v2ConversationId) : undefined;
      const busy = !current || Boolean(runtime && isConversationRuntimeBusy(runtime)) || conversationHasPendingWork(current.id);
      if (current?.v2ConversationId && currentBackendId === backendId && current.provider === agent && descriptor?.capabilities.runtimeStop && !busy && current.ephemeral !== true) {
        try {
          await sendProtocolCommand({
            id: createRequestId('runtime-stop'),
            type: 'conversation.runtime.stop',
            payload: { conversationId: current.v2ConversationId },
          }, 15_000, backendId);
          result = { restarted: true, stoppedCount: 1, skippedBusy: false };
        } catch (stopError) {
          console.warn(`${agent} fallback runtime.stop failed`, stopError);
        }
      }
    }
    const matchingV2Ids = stores.conversations.get().flatMap((item) => (
      item.v2ConversationId && item.provider === agent && backendIdForConversation(item.id) === backendId
        ? [item.v2ConversationId] : []
    ));
    clearWarmThrottle(conversationWarmSentAtRef.current, matchingV2Ids);
    const active = stores.conversations.get().find((item) => item.id === activeConversationRef.current);
    const activeV2Id = active?.v2ConversationId;
    if (active && activeV2Id && active.provider === agent && backendIdForConversation(active.id) === backendId && active.archived !== true && active.ephemeral !== true && (result?.restarted || !result?.skippedBusy)) {
      const regionBlocked = claudeRegionCapability(active.provider, v2ProvidersByBackendRef.current[backendId]);
      const runtime = conversationRecoveryRef.current?.get(activeV2Id);
      const busy = Boolean(runtime && isConversationRuntimeBusy(runtime)) || conversationHasPendingWork(active.id);
      if (!regionBlocked && !busy) {
        const sent = sendRawProtocolFrame({ id: createRequestId(CONVERSATION_WARM_ID_PREFIX), type: 'conversation.warm', payload: { conversationId: activeV2Id } }, backendId);
        if (sent) conversationWarmSentAtRef.current.set(activeV2Id, Date.now());
      }
    }
    const agentName = PROVIDER_DISPLAY_NAMES[agent] ?? agent;
    if (result?.restarted) toast.success(t('ap.restarted', { agent: agentName }));
    else if (result?.skippedBusy) toast.info(t('ap.restartSkippedBusy', { agent: agentName }));
  }, [backendIdForConversation, sendProtocolCommand, sendRawProtocolFrame, stores]);
  /** Stops the background tasks a conversation still waits on after its turn
   * ended. The backend journals them as ended, which clears the waiting state. */
  const stopBackgroundTasks = useCallback(async (conversationId: string) => {
    const conversation = stores.conversations.get().find(item => item.id === conversationId);
    if (!conversation?.v2ConversationId) return;
    setStoppingBackgroundTasks(current => ({ ...current, [conversationId]: true }));
    try {
      const result = await sendProtocolCommand({ id: createRequestId('background-stop'), type: CONVERSATION_BACKGROUND_TASKS_STOP,
        payload: { conversationId: conversation.v2ConversationId } });
      // Nothing was running any more: resync a view still waiting on it.
      if (!Array.isArray(result.stoppedTaskIds) || result.stoppedTaskIds.length === 0) await recoverConversation(conversationId);
    } catch (error) {
      toast.danger(t('sess.backgroundStopFailed'), { description: error instanceof Error ? error.message : undefined });
    } finally { setStoppingBackgroundTasks(current => ({ ...current, [conversationId]: false })); }
  }, [sendProtocolCommand, recoverConversation, stores]);
  const sendV2Prompt = useCallback(
    async (
      text: string,
      conversationId = activeConversationRef.current,
      skills: SelectedSkillAttachment[] = [],
      rawAttachments: ComposerAttachmentDraft[] = [],
      composerDraft?: SubmissionDraft,
    ): Promise<boolean> => {
      const context = getConversationContext(conversationId);
      if (!context) {
        desktopAlert(t('alert.noConversation'), t('alert.pickWorkspaceAndConversation'));
        return false;
      }
      const { workspace, conversation } = context;
      if (refuseReadOnlyWrite(conversation)) return false;
      if (refuseClaudeOperation(conversation)) return false;
      // Reference attachments only send while their [引用:name] token is in the text.
      const attachments = liveComposerAttachments(text, rawAttachments);
      if (!isV2Conversation(conversation) || !conversation.provider) {
        desktopAlert(t('alert.notV2'), t('alert.notV2Body'));
        return false;
      }

      const permissionMode = resolvePermissionMode(conversation, workspace);
      if (!permissionMode) {
        setLastError(t('sess.permissionSelectRequired'));
        return false;
      }
      const permissionConfig = conversationPermissionCapabilities(conversation, providersForConversation(conversation));
      if (conversation.mode === 'plan' && !permissionConfig?.supportsPlan) {
        setLastError(t('sess.planModeUnsupported'));
        return false;
      }
      if (conversation.mode === 'smart' && !smartWorkModeAvailable(conversation.provider, permissionConfig)) {
        setLastError(t('sess.smartModeUnsupported'));
        return false;
      }

      if (pendingV2SubmissionsRef.current.has(conversation.id)) {
        setLastError(t('sess.previousPending'));
        return false;
      }
      const isFirstPrompt = !conversation.v2ConversationId;
      if (isFirstPrompt && pendingV2FirstPromptsRef.current.has(conversation.id)) {
        return false;
      }
      const restoreSubmission = () => {
        setConversationChatDraft(conversation.id, (current) => current || text);
        if (skills.length > 0) {
          setConversationSelectedSkills(conversation.id, (current) => current.length > 0 ? current : skills);
        }
        if (attachments.length > 0) {
          setConversationAttachments(conversation.id, (current) => current.length > 0 ? current : attachments);
        }
      };
      // Inside a provider rate-limit window every send route lands here, so a
      // single gate holds it until the reset passes. The daemon reports its
      // wait in the queue snapshot and takes the prompt into its queue, behind
      // the continuation it starts at `resumeAt`.
      const backendQueued = hasBackendQueue(providersForConversation(conversation), conversation);
      const backendWait = backendQueued && conversation.v2ConversationId
        ? backendRateLimitState(conversationRecoveryRef.current?.get(conversation.v2ConversationId)?.followUps) : null;
      // A scheduled conversation's backend holds everything sent to it until
      // its time, behind the same queue.
      const schedule = backendQueued ? activeConversationSchedule(conversation) : undefined;
      if (schedule) {
        const queued = await queueV2FollowUpRef.current(conversation.id,
          { id: createRequestId('queued'), text, attachments, skills });
        if (!queued) {
          restoreSubmission();
          return false;
        }
        return true;
      }
      if (backendWait?.waiting) {
        const queued = await queueV2FollowUpRef.current(conversation.id,
          { id: createRequestId('queued'), text, attachments, skills });
        if (!queued) {
          restoreSubmission();
          return false;
        }
        appendTimeline(makeSystemEntry(t('sess.sessionLimitQueued'), t('sess.sessionLimitQueuedHint', {
          reset: Number.isFinite(backendWait.resumeAt) ? formatResetInstant(backendWait.resumeAt) : '—' }), workspace.id, conversation.id));
        return true;
      }
      const promptBackendId = backendIdForConversation(conversation.id);
      const promptLink = linksRef.current.get(promptBackendId);
      if (!promptLink?.socket?.ready || !promptLink.verified) {
        if (autoConnectEnabled && !promptLink?.manualDisconnect) {
          setLastError(t('sess.reconnecting'));
          connectBackend(promptBackendId);
        } else {
          setLastError(t('sess.connectBackendFirst'));
        }
        restoreSubmission();
        return false;
      }
      // A side chat reading another conversation sends with its file
      // brought up to date, so the agent never reads an old transcript.
      let liveContent: PromptContentRef[] = [];
      if (liveTranscripts.get(conversation.id)) {
        try {
          await liveTranscripts.sync(conversation.id);
          liveContent = liveTranscripts.promptContent(conversation.id);
        } catch (error) {
          setLastError(t('sideChat.transcriptSyncFailed', { error: error instanceof Error ? error.message : String(error) }));
          restoreSubmission();
          return false;
        }
      }
      const requestId = createRequestId('prompt');
      const submission = { text, skills, attachments, requestId, composerDraft, phase: 'sending' as 'sending' | 'running' | 'unknown', turnId: undefined as string | undefined };
      pendingV2SubmissionsRef.current.set(conversation.id, submission);
      setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: 'sending' }));

      if (isFirstPrompt) {
        pendingV2FirstPromptsRef.current.add(conversation.id);
      }
      setConversationThinking(conversation.id, true);
      try {
        const readyConversation = conversation.v2ConversationId
          ? conversation
          : await materializeV2Conversation(
            conversation.id,
            text || attachmentPrompt(attachments) || selectedSkillSummary(skills),
          );
        const v2Id = readyConversation?.v2ConversationId;
        if (!readyConversation || !v2Id || refuseClaudeOperation(readyConversation)) {
          setConversationThinking(conversation.id, false);
          pendingV2SubmissionsRef.current.delete(conversation.id);
          setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: undefined }));
          restoreSubmission();
          return false;
        }

        if (attachments.length) {
          const previews = await prepareSentAttachments(attachments);
          updateSentAttachmentRecords([
            ...sentAttachmentRecordsRef.current.filter((record) => record.requestId !== requestId || record.conversationId !== conversation.id),
            { conversationId: conversation.id, requestId, text, attachments: previews },
          ]);
        }
        const result = await sendProtocolCommand({
          id: requestId,
          type: 'conversation.prompt',
          payload: {
            conversationId: v2Id,
            clientRequestId: requestId,
            ...v2PromptFields(readyConversation, workspace, permissionMode, text, skills, attachments, liveContent),
          },
        }, undefined, promptBackendId);
        for (const item of liveContent) if (item.type === 'file') liveTranscripts.announced(conversation.id, item.path);
        updateConversation(readyConversation.id, { permissionMode,
          mode: readyConversation.mode === 'plan' || readyConversation.mode === 'smart' ? readyConversation.mode : 'implement' });
        restartSmartPlanForSkills(readyConversation.id, skills);
        if (typeof result.turnId === 'string') submission.turnId = result.turnId;
        const terminal = submission.turnId ? settledV2TurnsRef.current.get(`${v2Id}:${submission.turnId}`) : undefined;
        if (terminal) {
          pendingV2SubmissionsRef.current.delete(conversation.id);
          setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: undefined }));
          if (terminal === 'turn.failed' && backendQueued) {
            // The turn failed before its ACK: the daemon's queue snapshot
            // tells whether it continues the prompt (then the composer clears).
            return awaitBackendContinuation(conversation.id, submission.turnId!, submission, '');
          }
          if (terminal === 'turn.failed.region') return false;
          if (terminal === 'turn.failed') {
            restoreSubmission();
            return false;
          }
        } else if (pendingV2SubmissionsRef.current.get(conversation.id) === submission) {
          submission.phase = 'running';
          setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: 'running' }));
        }
        if (!isFirstPrompt && isDefaultConversationTitle(conversation.title) && text.trim()) {
          updateConversation(conversation.id, { title: text.slice(0, 18), updatedAt: Date.now() });
        }
        return true;
      } catch (error) {
        if (error instanceof ProtocolCommandError && error.state === 'unknown') {
          if (submission.phase === 'running') {
            const v2Id = stores.conversations.get().find((item) => item.id === conversation.id)?.v2ConversationId;
            const terminal = submission.turnId ? settledV2TurnsRef.current.get(`${v2Id}:${submission.turnId}`) : undefined;
            return terminal !== 'turn.failed' && terminal !== 'turn.failed.region';
          }
          submission.phase = 'unknown';
          setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: 'unknown' }));
          setLastError(error.message);
          setConversationThinking(conversation.id, false);
          await reconcilePendingSubmission(conversation.id);
          const latest = pendingV2SubmissionsRef.current.get(conversation.id);
          const v2Id = stores.conversations.get().find((item) => item.id === conversation.id)?.v2ConversationId;
          const terminal = v2Id && submission.turnId ? settledV2TurnsRef.current.get(`${v2Id}:${submission.turnId}`) : undefined;
          if (terminal) {
            if (terminal === 'turn.failed' && backendQueued) {
              return awaitBackendContinuation(conversation.id, submission.turnId!, submission, '');
            }
            return terminal !== 'turn.failed' && terminal !== 'turn.failed.region';
          }
          return latest?.phase === 'running';
        }
        // The backend was busy after all (a turn started below the loaded
        // window, or on another device): hand the prompt to its queue under
        // the same id instead of reporting the conflict.
        if (error instanceof ProtocolCommandError && error.code === 'CONFLICT' && !isFirstPrompt
          && hasBackendQueue(providersForConversation(conversation), conversation)) {
          pendingV2SubmissionsRef.current.delete(conversation.id);
          setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: undefined }));
          const queued = await queueV2FollowUpRef.current(conversation.id, { id: requestId, text, attachments, skills });
          if (queued) return true;
          restoreSubmission();
          return false;
        }
        updateSentAttachmentRecords(sentAttachmentRecordsRef.current.filter((record) =>
          record.conversationId !== conversation.id || record.requestId !== requestId || Boolean(record.eventId)));
        setConversationThinking(conversation.id, false);
        const message = error instanceof ConnectionError
          ? connectionErrorText(error)
          : error instanceof Error ? error.message : t('sess.sendFailedShort');
        if (!claudeRegionError(error)) setLastError(message);
        pendingV2SubmissionsRef.current.delete(conversation.id);
        setSubmissionStatusByConversation((current) => ({ ...current, [conversation.id]: undefined }));
        restoreSubmission();
        return false;
      } finally {
        if (isFirstPrompt) {
          pendingV2FirstPromptsRef.current.delete(conversation.id);
          // Messages queued while the conversation was being created.
          void flushHeldFollowUpsRef.current(conversation.id);
        }
      }
    },
    [updateSentAttachmentRecords, appendTimeline, awaitBackendContinuation, getConversationContext, materializeV2Conversation, reconcilePendingSubmission, restartSmartPlanForSkills, v2PromptFields, sendProtocolCommand, setConversationAttachments, setConversationChatDraft, setConversationSelectedSkills, setConversationThinking, updateConversation, autoConnectEnabled, connectBackend],
  );

  return {
    handlePluginDraft,
    materializeV2Conversation,
    refreshAfterAgentProviderChange,
    sendV2Prompt,
    stopBackgroundTasks,
    stopProviderRuntime,
    v2PromptFields,
  };
}

export type PromptSubmission = ReturnType<typeof usePromptSubmission>;
