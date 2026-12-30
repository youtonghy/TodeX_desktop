import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BACKEND_CONTINUATION_SETTLE_MS, type BackendContinuation, LAST_SEQUENCE_WRITE_MS, READ_MARK_INTERVAL_MS, RETAINED_CONVERSATION_RUNTIMES, RETAINED_CONVERSATION_TAILS, RETAINED_TAIL_ROWS, type SubmissionDraft, TURN_OUTLINE_MAX_PAGES, TURN_OUTLINE_PAGE_LIMIT, TURN_REVEAL_CONTEXT_EVENTS, TURN_REVEAL_MAX_PAGES, TURN_REVEAL_PAGE_LIMIT, withEntry } from '../sessionInternals';
import { backendRateLimitState } from '../sessionRateLimit';
import { t } from '../../i18n';
import { type ConversationContext, type ConversationRecord, defaultConnectionHealth, formatResetInstant, hasBackendQueue, isPrivateConversation, MAX_USAGE_RECORDS, type MentionReference, type TimelineEntry, workspaceForConversation, type WorkspaceMentionHistory } from '../helpers';
import { smartRunFinished } from '../smartWorkMode';
import { historyRetryRequest } from '@todex/protocol/historyEncryption';
import { attachmentsFromRequestContent, bindSentAttachmentEvents, groupAttachmentRefillRanges, isAttachmentPayloadUnreadable, type AttachmentRefillTarget } from '../sentAttachments';
import { piExtensionPlainText } from '../../components/piExtensionPresentation';
import { toast } from '../../components/ui/toast-store';
import { canApplyPluginDraft } from '../piExtensionEffects';
import { canonicalConversationEventType, type ConversationEvent, type ConversationTurnsPage } from '@todex/protocol/v2';
import { awaitedBackgroundTasks, type ConversationRuntime, parseFollowUpQueue } from '@todex/protocol/conversationRuntime';
import { isActiveAgentCallStatus } from '@todex/protocol/agentCalling';
import { claudeRegionError } from '../claudeRegion';
import { type EarlierHistoryResult, isConversationRuntimeBusy } from '../conversationRecovery';
import { mergeTurnOutline, newestLabeledTurn, newestUnlabeledTurn, type TurnOutline } from '@todex/protocol/turnOutline';
import { historyTailCache } from '../historyCache';
import { classifyPendingRequest, normalizeServerUrl, normalizeWorkspacePath, PendingRequest, WorkspaceRecord } from '@todex/protocol/todex';
import { useStoreSelector } from '../store/createStore';
import { sameRecordValues } from '../conversationStore';
import { normalizeBackendLabelColor } from '../backendColors';
import { watchedReadConversationIds } from '../conversationAttention';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';
import type { ProviderCatalog } from '../provider/useProviderCatalog';

export type UseConversationRecoveryCoordinatorDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
  catalog: ProviderCatalog;
};

export function useConversationRecoveryCoordinator({ core, persistence, catalog }: UseConversationRecoveryCoordinatorDeps) {
  const {
    activeConversationId,
    activeConversationRef,
    backendConnections,
    backendContinuationsRef,
    backendIdForConversation,
    closeSocket,
    controlDraftsRef,
    controlRequestsRef,
    conversationEventBatcherRef,
    conversationHasPendingWork,
    conversationRecoveryRef,
    conversations,
    decryptedHistoryReplay,
    extensionEffectsRef,
    historyEncryptionRef,
    hydrated,
    isConversationPinned,
    isPrivateBackendConversation,
    linksRef,
    loadAgentPresetsFor,
    loadCheckpointsRef,
    mainChatVisible,
    notifyTurnCompletedRef,
    patchLinkStatus,
    pendingV2SubmissionsRef,
    pinnedConversations,
    projectedRuntimeListsRef,
    providersForConversation,
    pruneConversationState,
    readReporterFor,
    readSyncBackends,
    readSyncBackendsRef,
    recoveringConversations,
    refreshFollowUpQueueRef,
    runtimeUpdateRef,
    sentAttachmentRecordsRef,
    setAgentCallsByConversation,
    setCommandEpochs,
    setCompactionByConversation,
    setContextUsageByConversation,
    setControlStatusByConversation,
    setConversationAttachments,
    setConversationChatDraft,
    setConversationRuntimeById,
    setConversationSelectedSkills,
    setConversationThinking,
    setConversationTurnId,
    setConversations,
    setEarlierHistory,
    setLastError,
    setLinkStatusByBackend,
    setMemoryEntriesByConversation,
    setMentionHistory,
    setOpenStatusByConversation,
    setPendingPluginDrafts,
    setProviderCommandCatalogs,
    setRecoveringConversations,
    setStoppingProviderRuntimes,
    setSubagentsByConversation,
    setSubmissionStatusByConversation,
    setTurnOutlines,
    setUsageRecords,
    setWorkspaceTombstones,
    setWorkspaces,
    settings,
    settledV2TurnsRef,
    showClaudeRegionBlock,
    stampTimelineEntry,
    stores,
    subscribeV2ConversationRef,
    turnOutlineLoadsRef,
    turnOutlinesRef,
    v2ApiForConversation,
    v2Conversations,
  } = core;
  const {
    updateSentAttachmentRecords,
  } = persistence;
  const {
    activeConversation,
  } = catalog;

  const restoreSubmissionDraft = useCallback((conversationId: string, submission: SubmissionDraft) => {
    setConversationChatDraft(conversationId, (current) => current || submission.text);
    setConversationAttachments(conversationId, (current) => current.length ? current : submission.attachments);
    setConversationSelectedSkills(conversationId, (current) => current.length ? current : submission.skills);
  }, [setConversationChatDraft, setConversationAttachments, setConversationSelectedSkills]);
  const restoreRegionSubmission = useCallback((conversationId: string, draft: SubmissionDraft) => {
    setConversationChatDraft(conversationId, current => current.trim() === draft.text.trim()
      ? current : [draft.text, current].filter(part => part.trim()).join('\n\n'));
    setConversationAttachments(conversationId, current => [
      ...draft.attachments.filter(attachment => !current.some(other => other.id === attachment.id)), ...current,
    ]);
    setConversationSelectedSkills(conversationId, current => [
      ...draft.skills.filter(skill => !current.some(other => other.name === skill.name && other.path === skill.path)), ...current,
    ]);
  }, [setConversationChatDraft, setConversationAttachments, setConversationSelectedSkills]);
  const restorePendingSubmission = useCallback((conversationId: string) => {
    const submission = pendingV2SubmissionsRef.current.get(conversationId);
    if (submission) restoreSubmissionDraft(conversationId, submission);
  }, [restoreSubmissionDraft]);
  /** A prompt failed in a conversation whose daemon holds the queue. Whether
   * the daemon continues it after a rate limit shows only in the queue
   * snapshot it publishes right after the failure (§6.7); error text is not
   * consulted. Resolves true when the daemon queued a continuation — the
   * prompt stays out of the composer — and false after the prompt went back
   * to the composer with the failure reported. One decision per turn. */
  const awaitBackendContinuation = useCallback((conversationId: string, turnId: string, submission: SubmissionDraft, message: string) => {
    const key = `${conversationId}:${turnId}`;
    const existing = backendContinuationsRef.current.get(key);
    if (existing) return existing.decided;
    let resolve!: (continued: boolean) => void;
    const entry: BackendContinuation = {
      conversationId,
      done: false,
      decided: new Promise<boolean>((settle) => { resolve = settle; }),
      decide: (queue) => {
        if (entry.done) return;
        entry.done = true;
        clearTimeout(entry.timer);
        const rateLimit = backendRateLimitState(queue);
        if (rateLimit.continues) {
          setLastError(t('sess.sessionLimitReached', {
            reset: Number.isFinite(rateLimit.resumeAt) ? formatResetInstant(rateLimit.resumeAt) : '—' }));
          resolve(true);
          return;
        }
        restoreSubmissionDraft(conversationId, submission);
        setLastError(message || t('sess.taskExecFailed'));
        resolve(false);
      },
    };
    // An empty queue publishes nothing after an ordinary failure: ask for the
    // snapshot once the daemon has had time to settle the turn.
    entry.timer = setTimeout(() => {
      void refreshFollowUpQueueRef.current(conversationId).finally(() => {
        const v2Id = stores.conversations.get().find((item) => item.id === conversationId)?.v2ConversationId;
        entry.decide(v2Id ? conversationRecoveryRef.current?.get(v2Id)?.followUps : undefined);
      });
    }, BACKEND_CONTINUATION_SETTLE_MS);
    backendContinuationsRef.current.set(key, entry);
    // Settled decisions stay so a late prompt ACK reuses them; keep a few.
    if (backendContinuationsRef.current.size > 64) {
      backendContinuationsRef.current.delete(backendContinuationsRef.current.keys().next().value!);
    }
    return entry.decided;
  }, [restoreSubmissionDraft, setLastError]);
  useEffect(() => () => {
    for (const entry of backendContinuationsRef.current.values()) clearTimeout(entry.timer);
  }, []);
  const lastSequenceTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** A smart conversation's phase follows the backend: an approved plan
   * (`plan_handoff`) moves it on to execution, the agent entering Plan mode on
   * its own (`plan_reentered`) back to planning. A live event always
   * applies; a replayed one only when it is newer than the last time the
   * phase was set, so replay never undoes a later manual choice. Not
   * remembered as the agent's run modes. */
  const applySmartPhaseEvent = (localId: string, sequence: number, live: boolean, phase: 'plan' | 'execute') => {
    const record = stores.conversations.get().find((item) => item.id === localId);
    if (record?.mode !== 'smart') return;
    if (!live && sequence <= (record.smartPhaseSequence ?? 0)) return;
    if (record.smartPhase === phase && (record.smartPhaseSequence ?? 0) >= sequence) return;
    updateConversation(localId, { smartPhase: phase, smartPhaseSequence: Math.max(sequence, record.smartPhaseSequence ?? 0) });
  };
  /** Turns whose `plan_handoff` applies from the next message: they only
   * approved a plan, so their completion does not end the smart run. */
  const deferredSmartHandoffsRef = useRef(new Set<string>());
  /** Smart is one-shot: a completed execution turn sends the conversation
   * back to the implement work mode (see `smartRunFinished`). */
  const finishSmartRun = (localId: string, sequence: number, turnId: string) => {
    const deferred = Boolean(turnId) && deferredSmartHandoffsRef.current.has(`${localId}:${turnId}`);
    const record = stores.conversations.get().find((item) => item.id === localId);
    if (!record || !smartRunFinished(record, sequence, deferred)) return;
    updateConversation(localId, { mode: 'implement', smartPhase: undefined, smartPhaseSequence: undefined });
  };
  /** Receipts read back from storage hold only ids: a shown message they
   * belong to is read once in full detail, whose `retryRequest` holds the
   * text and attachments it was sent with. Messages without one keep what
   * the summary shows. */
  const refilledAttachmentEvents = useRef(new Set<string>());
  const refillingAttachmentEvents = useRef(new Set<string>());
  const attachmentRefillFailedAt = useRef(new Map<string, number>());
  const attachmentRefillQueueRef = useRef<Array<{ localId: string; v2Id: string; afterSequence: number; limit: number; targets: AttachmentRefillTarget[]; pagesLeft: number }>>([]);
  const attachmentRefillActiveRef = useRef(0);
  const ATTACHMENT_REFILL_RETRY_MS = 15_000;
  const ATTACHMENT_REFILL_CONCURRENCY = 2;
  const ATTACHMENT_REFILL_MAX_CONTINUATIONS = 4;
  const drainAttachmentRefillQueue = () => {
    while (attachmentRefillActiveRef.current < ATTACHMENT_REFILL_CONCURRENCY && attachmentRefillQueueRef.current.length > 0) {
      const task = attachmentRefillQueueRef.current.shift()!;
      attachmentRefillActiveRef.current += 1;
      void (async () => {
        const queuedForContinuation = new Set<string>();
        try {
          const page = await decryptedHistoryReplay(
            task.v2Id,
            v2ApiForConversation(task.v2Id).replayEvents(task.v2Id, task.afterSequence, task.limit),
            'full',
          );
          const eventsBySequence = new Map<number, ConversationEvent>();
          let maxReturnedSeq = task.afterSequence;
          for (const event of page.events) {
            eventsBySequence.set(event.sequence, event);
            if (event.sequence > maxReturnedSeq) maxReturnedSeq = event.sequence;
          }
          const updates = new Map<string, NonNullable<ReturnType<typeof historyRetryRequest>>>();
          const missingBeyondPage: AttachmentRefillTarget[] = [];
          const failedNow = Date.now();
          for (const target of task.targets) {
            const event = eventsBySequence.get(target.sequence);
            if (!event) {
              if (page.hasMore && target.sequence > maxReturnedSeq && maxReturnedSeq > task.afterSequence && task.pagesLeft > 0) {
                missingBeyondPage.push(target);
              } else {
                // Missing from a complete page or continuation cap reached: cool down and retry on reopen.
                attachmentRefillFailedAt.current.set(target.eventId, failedNow);
              }
              continue;
            }
            if (event.eventId && event.eventId !== target.eventId) {
              // Event identity mismatch (e.g. history rewritten): do not mark settled.
              attachmentRefillFailedAt.current.set(target.eventId, failedNow);
              continue;
            }
            if (isAttachmentPayloadUnreadable(event.payload)) {
              // Detail still locked or corrupt (either raw `$enc` or decrypted
              // envelope flagged `detailLocked`/`detailCorrupt`): keep retryable
              // with cooldown and never mark permanently settled.
              attachmentRefillFailedAt.current.set(target.eventId, failedNow);
              continue;
            }
            const request = historyRetryRequest(event.payload);
            if (request) updates.set(target.eventId, request);
            refilledAttachmentEvents.current.add(target.eventId);
            attachmentRefillFailedAt.current.delete(target.eventId);
          }
          if (updates.size > 0) {
            updateSentAttachmentRecords(sentAttachmentRecordsRef.current.map((item) => {
              if (!item.restored || item.conversationId !== task.localId || !item.eventId) return item;
              const request = updates.get(item.eventId);
              if (!request) return item;
              const attachments = attachmentsFromRequestContent(item.eventId, request.content);
              return {
                conversationId: item.conversationId,
                requestId: item.requestId,
                eventId: item.eventId,
                ...(item.turnId ? { turnId: item.turnId } : {}),
                text: request.text,
                attachments,
              };
            }));
          }
          if (missingBeyondPage.length > 0) {
            const maxTargetSeq = missingBeyondPage[missingBeyondPage.length - 1].sequence;
            for (const target of missingBeyondPage) queuedForContinuation.add(target.eventId);
            attachmentRefillQueueRef.current.push({
              localId: task.localId,
              v2Id: task.v2Id,
              afterSequence: maxReturnedSeq,
              limit: Math.max(1, maxTargetSeq - maxReturnedSeq),
              targets: missingBeyondPage,
              pagesLeft: task.pagesLeft - 1,
            });
          }
        } catch (error: unknown) {
          const failedNow = Date.now();
          for (const target of task.targets) {
            attachmentRefillFailedAt.current.set(target.eventId, failedNow);
          }
          console.warn('attachments: reading sent messages back failed', error);
        } finally {
          for (const target of task.targets) {
            if (!queuedForContinuation.has(target.eventId)) {
              refillingAttachmentEvents.current.delete(target.eventId);
            }
          }
          attachmentRefillActiveRef.current = Math.max(0, attachmentRefillActiveRef.current - 1);
          drainAttachmentRefillQueue();
        }
      })();
    }
  };
  const refillSentAttachments = (
    localId: string,
    v2Id: string,
    timeline: readonly TimelineEntry[],
    appliedEvents?: readonly ConversationEvent[],
  ) => {
    const now = Date.now();
    // 1. Hydrate directly from already-fetched full events before issuing any HTTP read.
    if (appliedEvents && appliedEvents.length > 0) {
      const retryByEventId = new Map<string, NonNullable<ReturnType<typeof historyRetryRequest>>>();
      for (let i = 0; i < appliedEvents.length; i++) {
        const event = appliedEvents[i];
        const req = historyRetryRequest(event.payload);
        if (req && event.eventId) retryByEventId.set(event.eventId, req);
      }
      if (retryByEventId.size > 0) {
        let changed = false;
        const hydrated = sentAttachmentRecordsRef.current.map((item) => {
          if (!item.restored || item.conversationId !== localId || !item.eventId) return item;
          const request = retryByEventId.get(item.eventId);
          if (!request) return item;
          changed = true;
          refilledAttachmentEvents.current.add(item.eventId);
          attachmentRefillFailedAt.current.delete(item.eventId);
          const attachments = attachmentsFromRequestContent(item.eventId, request.content);
          return {
            conversationId: item.conversationId,
            requestId: item.requestId,
            eventId: item.eventId,
            ...(item.turnId ? { turnId: item.turnId } : {}),
            text: request.text,
            attachments,
          };
        });
        if (changed) updateSentAttachmentRecords(hydrated);
      }
    }

    // 2. Collect remaining restored receipts visible in the timeline and enqueue dense ranges
    // onto the shared session-level concurrency scheduler.
    let outgoingById: Map<string, TimelineEntry> | null = null;
    const targets: AttachmentRefillTarget[] = [];
    for (const record of sentAttachmentRecordsRef.current) {
      if (!record.restored || record.conversationId !== localId || !record.eventId) continue;
      if (refilledAttachmentEvents.current.has(record.eventId) || refillingAttachmentEvents.current.has(record.eventId)) continue;
      const failedAt = attachmentRefillFailedAt.current.get(record.eventId);
      if (failedAt !== undefined && now - failedAt < ATTACHMENT_REFILL_RETRY_MS) continue;
      if (!outgoingById) {
        outgoingById = new Map();
        for (let i = 0; i < timeline.length; i++) {
          const item = timeline[i];
          if (item.kind === 'outgoing') outgoingById.set(item.id, item);
        }
      }
      const entry = outgoingById.get(record.eventId);
      if (!entry || entry.detailLocked || typeof entry.sequence !== 'number') continue;
      refillingAttachmentEvents.current.add(record.eventId);
      targets.push({ eventId: record.eventId, sequence: entry.sequence });
    }
    if (targets.length === 0) return;

    const ranges = groupAttachmentRefillRanges(targets);
    for (const range of ranges) {
      attachmentRefillQueueRef.current.push({
        localId,
        v2Id,
        afterSequence: range.afterSequence,
        limit: range.limit,
        targets: range.targets,
        pagesLeft: ATTACHMENT_REFILL_MAX_CONTINUATIONS,
      });
    }
    drainAttachmentRefillQueue();
  };
  runtimeUpdateRef.current = (state, appliedEvents, recovering, live) => {
    const conversation = stores.conversations.get().find((item) => item.v2ConversationId === state.conversationId || item.id === state.conversationId);
    if (!conversation) return;
    const localId = conversation.id;
    setConversationRuntimeById((current) => ({ ...current, [localId]: state }));
    setPendingPluginDrafts(current => {
      const request = current[localId];
      return request && (request.runtimeId !== state.extensionUi.runtimeId || request.eventId !== state.extensionUi.editorRequest?.eventId || state.providerRuntime?.status === 'stopped')
        ? { ...current, [localId]: undefined } : current;
    });
    for (const event of appliedEvents) {
      const effect = extensionEffectsRef.current.consume(event, state);
      if (effect?.kind === 'notice') {
        const title = t('sess.piNoticeTitle', { conversation: conversation.title || t('sess.piConversation'), level: effect.notice.level === 'error' ? t('pi.noticeError') : effect.notice.level === 'warning' ? t('pi.noticeWarning') : t('pi.noticeInfo') });
        // The notice is the conversation's content: its history entry keeps
        // only the conversation, and a private one's is never stored.
        const options = {
          description: piExtensionPlainText(effect.notice.message).slice(0, 300), timeout: 6000,
          conversationId: localId, workspaceId: conversation.workspaceId,
          ...(isPrivateConversation(conversation) ? { ephemeral: true } : {}),
        };
        if (effect.notice.level === 'error') toast.danger(title, options);
        else if (effect.notice.level === 'warning') toast.warning(title, options);
        else toast.info(title, options);
      } else if (effect?.kind === 'editor') {
        if (canApplyPluginDraft(stores.chatDrafts.get()[localId] ?? '')) {
          setConversationChatDraft(localId, effect.request.text);
          setPendingPluginDrafts(current => ({ ...current, [localId]: undefined }));
        } else setPendingPluginDrafts(current => ({ ...current, [localId]: effect.request }));
      }
    }
    if (state.pendingControl) {
      controlRequestsRef.current.set(localId, state.pendingControl.requestId);
      setControlStatusByConversation(current => withEntry(current, localId, state.pendingControl!.status));
    } else if (!state.activeTurnId) {
      controlRequestsRef.current.delete(localId);
      setControlStatusByConversation(current => withEntry(current, localId, undefined));
    }
    setRecoveringConversations((current) => (current[localId] === recovering ? current : { ...current, [localId]: recovering }));
    const boundAttachments = bindSentAttachmentEvents(sentAttachmentRecordsRef.current, localId, appliedEvents);
    if (boundAttachments !== sentAttachmentRecordsRef.current) updateSentAttachmentRecords(boundAttachments);
    if (conversation.v2ConversationId) refillSentAttachments(localId, conversation.v2ConversationId, state.timeline, appliedEvents);
    stores.timeline.replaceConversation(localId, state.timeline.map((entry) => stampTimelineEntry(entry, localId)));
    const hasEarlier = conversationRecoveryRef.current?.hasEarlierHistory(state.conversationId) ?? false;
    setEarlierHistory((current) => {
      const existing = current[localId];
      if (existing?.hasMore === hasEarlier) return current;
      return { ...current, [localId]: { ...existing, hasMore: hasEarlier, loading: existing?.loading ?? false } };
    });
    if (state.contextUsage) setContextUsageByConversation((current) => current[localId] === state.contextUsage ? current : { ...current, [localId]: state.contextUsage! });
    setCompactionByConversation((current) => current[localId] === state.compaction ? current : { ...current, [localId]: state.compaction });
    const projected = projectedRuntimeListsRef.current.get(localId);
    projectedRuntimeListsRef.current.set(localId, { subagents: state.subagents, agentCalls: state.agentCalls, usageRecords: state.usageRecords });
    if (projected?.subagents !== state.subagents) {
      setSubagentsByConversation((current) => ({ ...current, [localId]: state.subagents.map((run) => ({ ...run, conversationId: localId })) }));
    }
    if (projected?.agentCalls !== state.agentCalls) {
      setAgentCallsByConversation((current) => ({ ...current, [localId]: state.agentCalls }));
      // A call that just started from a preset draws its avatar at once.
      loadAgentPresetsFor(backendIdForConversation(localId), state.agentCalls.map((call) => call.presetId));
    }
    setMemoryEntriesByConversation((current) => current[localId] === state.memoryEntries ? current : { ...current, [localId]: state.memoryEntries });
    if (projected?.usageRecords !== state.usageRecords) {
      setUsageRecords((current) => [
        ...state.usageRecords.map((record) => ({ ...record, conversationId: localId,
          provider: record.provider === 'unknown' ? conversation.provider || 'unknown' : record.provider,
          model: record.model === 'unknown' ? conversation.model || 'unknown' : record.model,
        })),
        ...current.filter((record) => record.conversationId !== localId),
      ].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_USAGE_RECORDS));
    }
    let completedAt = 0;
    for (const event of appliedEvents) {
      const data = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown> : {};
      const type = canonicalConversationEventType(event);
      const turnId = typeof data.turnId === 'string' ? data.turnId : '';
      const requestId = data.clientRequestId ?? data.requestId;
      const submission = pendingV2SubmissionsRef.current.get(localId);
      if (submission && requestId === submission.requestId && turnId) {
        submission.turnId = turnId;
        submission.phase = 'running';
        setSubmissionStatusByConversation((current) => ({ ...current, [localId]: 'running' }));
      }
      if (type === 'provider.event' && data.providerMethod === 'plan_handoff') {
        const metadata = data.metadata && typeof data.metadata === 'object' ? data.metadata as Record<string, unknown> : {};
        if (turnId && metadata.applied === 'next_turn') {
          deferredSmartHandoffsRef.current.add(`${localId}:${turnId}`);
          if (deferredSmartHandoffsRef.current.size > 256) {
            deferredSmartHandoffsRef.current.delete(deferredSmartHandoffsRef.current.keys().next().value!);
          }
        }
        applySmartPhaseEvent(localId, event.sequence, live.has(event.sequence), 'execute');
      }
      if (type === 'turn.completed') finishSmartRun(localId, event.sequence, turnId);
      // A new checkpoint (or a rollback) changes which replies can be rolled
      // back to; only news for open conversations (main or side) is fetched.
      if ((type === 'checkpoint.created' || type === 'checkpoint.restored')
        && (!recovering || live.has(event.sequence)) && (localId === activeConversationRef.current || isConversationPinned(localId))) {
        loadCheckpointsRef.current(localId);
      }
      if (type === 'provider.event' && data.providerMethod === 'plan_reentered') applySmartPhaseEvent(localId, event.sequence, live.has(event.sequence), 'plan');
      if (type === 'followups.updated') {
        // The daemon's queue after a failure tells whether it continues the
        // prompt. A snapshot that neither continues nor pauses predates it.
        const queue = parseFollowUpQueue(data);
        if (queue.paused || backendRateLimitState(queue).continues) {
          for (const entry of backendContinuationsRef.current.values()) {
            if (entry.conversationId === localId && !entry.done) entry.decide(queue);
          }
        }
      }
      if (type === 'control.completed' || type === 'control.rejected') {
        const id = typeof data.requestId === 'string' ? data.requestId : '';
        const draft = controlDraftsRef.current.get(id);
        if (draft && type === 'control.completed') {
          setConversationChatDraft(draft.conversationId, current => current.trim() === draft.text.trim() ? '' : current);
        }
        controlDraftsRef.current.delete(id);
      }
      if (type === 'control.unknown' && data.requestId === controlRequestsRef.current.get(localId)) {
        setControlStatusByConversation(current => withEntry(current, localId, 'unknown'));
      }
      if ((type === 'control.completed' || type === 'control.rejected')
        && data.requestId === controlRequestsRef.current.get(localId)) {
        controlRequestsRef.current.delete(localId);
        setControlStatusByConversation(current => withEntry(current, localId, undefined));
        if (type === 'control.rejected') setLastError(typeof data.message === 'string' ? data.message : t('sess.agentControlRejected'));
      }
      if (['turn.completed', 'turn.cancelled', 'turn.failed', 'turn.interrupted'].includes(type)) {
        // A realtime frame is news even when it lands inside a history replay.
        const replayed = recovering && !live.has(event.sequence);
        const regionBlock = type === 'turn.failed' ? claudeRegionError(data) : undefined;
        if (regionBlock && !replayed) {
          const rejectionId = typeof requestId === 'string' && requestId ? requestId : ['turn', localId, turnId || event.sequence].join(':');
          showClaudeRegionBlock(regionBlock, backendIdForConversation(localId), rejectionId);
        }
        completedAt = Math.max(completedAt, Date.parse(event.time) || Date.now());
        // Extensions can change their catalog or native session during a turn;
        // Claude's slash-command catalog likewise only arrives once a turn's
        // initialize exchange has run.
        if (conversation.provider === 'pi' || conversation.provider === 'claude-code') setCommandEpochs(current => (current[localId] ?? 0) >= event.sequence
          ? current : { ...current, [localId]: event.sequence });
        const settledKey = turnId ? `${state.conversationId}:${turnId}` : '';
        const firstSettle = Boolean(settledKey) && !settledV2TurnsRef.current.has(settledKey);
        if (turnId) {
          settledV2TurnsRef.current.set(settledKey, regionBlock ? 'turn.failed.region' : type);
          if (settledV2TurnsRef.current.size > 2000) settledV2TurnsRef.current.delete(settledV2TurnsRef.current.keys().next().value!);
        }
        const waitingForBackgroundWork = awaitedBackgroundTasks(state.backgroundTasks).length > 0
          || state.agentCalls.some((call) => isActiveAgentCallStatus(call.status));
        if (type === 'turn.completed' && firstSettle && !replayed && !waitingForBackgroundWork) {
          notifyTurnCompletedRef.current(localId, state, turnId);
        }
        // A daemon that holds the queue handles rate limits itself — for every
        // client and with no window open — and reports them only through its
        // queue snapshot, so its error text is not parsed.
        const backendQueued = hasBackendQueue(providersForConversation(stores.conversations.get().find((item) => item.id === localId)), stores.conversations.get().find((item) => item.id === localId));
        if (submission && turnId && submission.turnId === turnId) {
          if (regionBlock) {
            restoreRegionSubmission(localId, submission.composerDraft ?? submission);
          } else if (type === 'turn.failed' && backendQueued) {
            void awaitBackendContinuation(localId, turnId, submission,
              typeof data.message === 'string' ? data.message : '');
          } else if (type === 'turn.failed') {
            restorePendingSubmission(localId);
            setLastError(typeof data.message === 'string' ? data.message : t('sess.taskExecFailed'));
          }
          pendingV2SubmissionsRef.current.delete(localId);
          setSubmissionStatusByConversation((current) => ({ ...current, [localId]: undefined }));
        }
      }
    }
    setConversationTurnId(localId, state.activeTurnId);
    const pending = pendingV2SubmissionsRef.current.get(localId);
    setConversationThinking(localId, Boolean(state.activeTurnId) || pending?.phase === 'sending');
    // The record's high-water mark follows the runtime: right away when a
    // turn ends, otherwise at most every LAST_SEQUENCE_WRITE_MS, so a stream
    // of deltas does not rewrite the conversation list (and re-render the
    // app) for each one. Recovery reads the runtime's own sequence.
    const writeLastSequence = () => {
      lastSequenceTimersRef.current.delete(localId);
      setConversations((current) => {
        const index = current.findIndex((item) => item.id === localId);
        if (index < 0) return current;
        const applied = stores.runtime.get()[localId]?.appliedSequence ?? state.appliedSequence;
        const lastSequence = Math.max(current[index].lastSequence ?? 0, applied);
        const lastCompletedAt = Math.max(current[index].lastCompletedAt ?? 0, completedAt);
        if (lastSequence === current[index].lastSequence && lastCompletedAt === current[index].lastCompletedAt) return current;
        const next = [...current];
        next[index] = { ...next[index], lastSequence, lastCompletedAt };
        return next;
      });
    };
    const pendingWrite = lastSequenceTimersRef.current.get(localId);
    if (completedAt > 0) {
      if (pendingWrite) clearTimeout(pendingWrite);
      writeLastSequence();
    } else if (!pendingWrite && state.appliedSequence > (conversation.lastSequence ?? 0)) {
      lastSequenceTimersRef.current.set(localId, setTimeout(writeLastSequence, LAST_SEQUENCE_WRITE_MS));
    }
  };
  useEffect(() => () => {
    for (const timer of lastSequenceTimersRef.current.values()) clearTimeout(timer);
  }, []);
  /** Open a conversation lazily: only the newest history window is fetched
   * from the journal tail; earlier events page in on scroll. Falls back to a
   * full forward replay when the runtime is already initialized. */
  const openConversation = useCallback(async (conversationId: string) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId || item.v2ConversationId === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!v2Id || !conversation) return;
    // Allow previously failed attachment refills for this conversation to retry on reopen.
    for (const record of sentAttachmentRecordsRef.current) {
      if (record.restored && record.conversationId === conversation.id && record.eventId) {
        attachmentRefillFailedAt.current.delete(record.eventId);
      }
    }
    const status = conversation.nativeStatus ?? '';
    await conversationRecoveryRef.current!.open(v2Id, conversation.workspaceId, {
      highWater: conversation.lastSequence ?? 0,
      turnActive: status === 'running' || status === 'waiting_permission',
    });
    await refreshFollowUpQueueRef.current(conversation.id);
  }, []);
  const recoverConversation = useCallback(async (conversationId: string) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId || item.v2ConversationId === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!v2Id || !conversation) return;
    // Explicit recovery / reconnect invalidates any cached turn-outline freshness.
    turnOutlineSyncMetaRef.current.delete(conversation.id);
    // Without a loaded runtime a forward replay would read the whole journal;
    // open lazily from the tail instead. A failed open retries as an open so
    // its status settles.
    if (!conversationRecoveryRef.current!.get(v2Id) || conversationRecoveryRef.current!.openStatus(v2Id) === 'failed') {
      await openConversation(conversation.id);
      return;
    }
    await conversationRecoveryRef.current!.recover(v2Id, conversation.workspaceId, conversation.lastSequence ?? 0);
  }, [openConversation]);
  /** Fetch and prepend the next older history page. Resolves false when no
   * earlier events remain or a page is in flight. Every call fetches, so an
   * explicit retry after a failure goes through here; automatic triggers
   * check `canAutoLoadEarlierHistory` first. */
  const loadEarlierHistory = useCallback(async (conversationId: string, limit?: number) => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId;
    const recovery = conversationRecoveryRef.current;
    if (!conversation || !v2Id || !recovery || recovery.isLoadingEarlier(v2Id) || !recovery.hasEarlierHistory(v2Id)) {
      return false;
    }
    setEarlierHistory((current) => ({ ...current, [conversation.id]: { hasMore: true, loading: true } }));
    let result: EarlierHistoryResult | undefined;
    try {
      result = await recovery.loadEarlier(v2Id, conversation.workspaceId, limit);
      return result.hasMore;
    } finally {
      const failed = !result || result.failed === true;
      setEarlierHistory((current) => ({
        ...current,
        [conversation.id]: { hasMore: recovery.hasEarlierHistory(v2Id), loading: false,
          ...(failed ? { failed } : {}), ...(result?.capped ? { capped: true } : {}) },
      }));
    }
  }, []);
  const TURN_OUTLINE_FRESH_MS = 30_000;
  const turnOutlineSyncMetaRef = useRef(new Map<string, { v2Id: string; highWater: number; checkedAt: number; complete: boolean; socket: unknown }>());
  useEffect(() => {
    const alive = new Set(conversations.map((item) => item.id));
    for (const id of [...turnOutlineSyncMetaRef.current.keys()]) {
      if (!alive.has(id)) turnOutlineSyncMetaRef.current.delete(id);
    }
  }, [conversations]);
  const sameTurnOutline = (left: TurnOutline | undefined, right: TurnOutline): boolean => {
    if (!left) return false;
    if (left.sequences.length !== right.sequences.length) return false;
    for (let i = 0; i < left.sequences.length; i++) {
      if (left.sequences[i] !== right.sequences[i]) return false;
    }
    const leftKeys = Object.keys(left.previews);
    const rightKeys = Object.keys(right.previews);
    if (leftKeys.length !== rightKeys.length) return false;
    for (let i = 0; i < leftKeys.length; i++) {
      const key = Number(leftKeys[i]);
      if (left.previews[key] !== right.previews[key]) return false;
    }
    return true;
  };
  /** Loads a conversation's turn outline: the copy cached on this device
   * first, then the prompts the backend lists after the newest labelled one,
   * then labels for older prompts page by page. Single-flight; a failure
   * leaves the outline as it was (the navigator then lists loaded turns). */
  const loadTurnOutline = useCallback((conversationId: string): Promise<void> => {
    const inflight = turnOutlineLoadsRef.current.get(conversationId);
    if (inflight) return inflight;
    const conversation = stores.conversations.get().find((item) => item.id === conversationId);
    const v2Id = conversation?.v2ConversationId;
    if (!conversation || !v2Id) return Promise.resolve();
    const backendId = backendIdForConversation(v2Id);
    const currentSocket = linksRef.current.get(backendId)?.socket ?? null;
    const requestHighWater = Math.max(
      conversation.lastSequence ?? 0,
      stores.runtime.get()[conversationId]?.appliedSequence ?? 0,
    );
    const existingOutline = turnOutlinesRef.current[conversationId];
    const syncMeta = turnOutlineSyncMetaRef.current.get(conversationId);
    if (
      existingOutline
      && syncMeta
      && syncMeta.v2Id === v2Id
      && syncMeta.socket === currentSocket
      && syncMeta.complete
      && syncMeta.highWater === requestHighWater
      && Date.now() - syncMeta.checkedAt < TURN_OUTLINE_FRESH_MS
      && newestUnlabeledTurn(existingOutline) === 0
    ) {
      return Promise.resolve();
    }
    const cacheable = !isPrivateBackendConversation(v2Id);
    const publish = (outline: TurnOutline) => {
      if (sameTurnOutline(turnOutlinesRef.current[conversationId], outline)) return false;
      turnOutlinesRef.current = { ...turnOutlinesRef.current, [conversationId]: outline };
      setTurnOutlines((current) => ({ ...current, [conversationId]: outline }));
      return true;
    };
    const decrypt = <P extends Pick<ConversationTurnsPage, 'events' | 'frames'>>(page: P) => {
      const history = historyEncryptionRef.current;
      return history ? history.decryptPage(backendId, v2Id, page, 'summary') : Promise.resolve(page);
    };
    const work = (async () => {
      let outline = turnOutlinesRef.current[conversationId];
      if (!outline && cacheable && historyTailCache) {
        const cached = await historyTailCache.readOutline(backendId, v2Id);
        if (cached) {
          const page = await decrypt({ events: cached.events as ConversationEvent[], frames: cached.frames });
          outline = mergeTurnOutline(undefined, { sequences: cached.sequences, events: page.events });
          publish(outline);
        }
      }
      const api = v2ApiForConversation(v2Id);
      const fetchPage = async (options: { afterSequence?: number; beforeSequence?: number }) => {
        const page = await api.conversationTurns(v2Id, { ...options, limit: TURN_OUTLINE_PAGE_LIMIT });
        const decrypted = await decrypt(page);
        const merged = mergeTurnOutline(outline, decrypted);
        const changed = !sameTurnOutline(outline, merged);
        outline = merged;
        if (changed) {
          if (cacheable) historyTailCache?.captureOutline(backendId, v2Id, page);
          publish(outline);
        }
        return decrypted;
      };
      await fetchPage({ afterSequence: newestLabeledTurn(outline) });
      // Pages only move down: a prompt the backend could not read stays
      // unlabelled instead of being asked for again.
      let below = Number.MAX_SAFE_INTEGER;
      for (let pages = 0; pages < TURN_OUTLINE_MAX_PAGES; pages++) {
        const before = newestUnlabeledTurn(outline!, below);
        if (!before) break;
        const page = await fetchPage({ beforeSequence: before });
        if (!page.hasMore) break;
        below = page.beforeSequence + 1;
      }
      if (outline) {
        const latestHighWater = Math.max(
          stores.conversations.get().find((item) => item.id === conversationId)?.lastSequence ?? 0,
          stores.runtime.get()[conversationId]?.appliedSequence ?? 0,
        );
        const latestSocket = linksRef.current.get(backendId)?.socket ?? null;
        // Only mark the outline fresh at the high-water confirmed when the
        // request started; if new events landed or the socket changed while
        // `/turns` was in flight, leave it uncached so the next open rechecks.
        if (latestHighWater === requestHighWater && latestSocket === currentSocket && newestUnlabeledTurn(outline) === 0) {
          turnOutlineSyncMetaRef.current.set(conversationId, {
            v2Id,
            highWater: requestHighWater,
            checkedAt: Date.now(),
            complete: true,
            socket: currentSocket,
          });
        } else {
          turnOutlineSyncMetaRef.current.delete(conversationId);
        }
      }
    })().catch((error: unknown) => {
      turnOutlineSyncMetaRef.current.delete(conversationId);
      console.warn('[turn-outline] load failed', error);
    }).finally(() => {
      turnOutlineLoadsRef.current.delete(conversationId);
    });
    turnOutlineLoadsRef.current.set(conversationId, work);
    return work;
  }, []);
  /** Pages history in until the prompt at `sequence` is loaded. Resolves
   * whether it is; false when paging failed or the conversation already
   * holds as many rows as the session keeps. */
  const revealTurn = useCallback(async (conversationId: string, sequence: number): Promise<boolean> => {
    const v2Id = stores.conversations.get().find((item) => item.id === conversationId)?.v2ConversationId;
    const recovery = conversationRecoveryRef.current;
    if (!v2Id || !recovery) return false;
    for (let pages = 0; pages < TURN_REVEAL_MAX_PAGES; pages++) {
      const floor = recovery.historyFloor(v2Id);
      if (floor < sequence) return true;
      if (recovery.isLoadingEarlier(v2Id)) {
        await loadEarlierHistory(conversationId).catch(() => false);
        continue;
      }
      // The target and a few events of the turn before it.
      await loadEarlierHistory(conversationId, Math.min(TURN_REVEAL_PAGE_LIMIT, floor - sequence + 1 + TURN_REVEAL_CONTEXT_EVENTS));
      if (recovery.historyFloor(v2Id) === floor) return false;
    }
    return recovery.historyFloor(v2Id) < sequence;
  }, [loadEarlierHistory]);
  // Returning to a conversation lets it page history in on its own again.
  useEffect(() => {
    if (!activeConversationId) return;
    setEarlierHistory((current) => {
      const status = current[activeConversationId];
      if (!status?.failed) return current;
      const { failed: _failed, ...rest } = status;
      return { ...current, [activeConversationId]: rest };
    });
  }, [activeConversationId]);
  /** A lost prompt ACK leaves the submission 'unknown'. Replaying the journal
   * settles it: a recorded turn binds its clientRequestId and flips the phase
   * to 'running'; a complete replay without a match means the prompt never
   * reached the backend, so the draft returns to the composer. */
  const reconcilePendingSubmission = useCallback(async (conversationId: string) => {
    const submission = pendingV2SubmissionsRef.current.get(conversationId);
    if (submission?.phase !== 'unknown') return;
    const settled = () => pendingV2SubmissionsRef.current.get(conversationId) !== submission
      || submission.phase !== 'unknown' || Boolean(submission.turnId);
    const unfinished = () => {
      const v2Id = stores.conversations.get().find((item) => item.id === conversationId)?.v2ConversationId;
      return !v2Id || (conversationRecoveryRef.current?.isRecovering(v2Id) ?? true);
    };
    await recoverConversation(conversationId);
    if (settled() || unfinished()) return;
    // The ACK can be lost while the backend is still journaling the prompt;
    // allow one settle window before concluding it never arrived.
    await new Promise((resolve) => setTimeout(resolve, 4000));
    if (settled()) return;
    await recoverConversation(conversationId);
    if (settled() || unfinished()) return;
    restorePendingSubmission(conversationId);
    pendingV2SubmissionsRef.current.delete(conversationId);
    updateSentAttachmentRecords(sentAttachmentRecordsRef.current.filter((record) =>
      record.conversationId !== conversationId || record.requestId !== submission.requestId || Boolean(record.eventId)));
    setSubmissionStatusByConversation((current) => ({ ...current, [conversationId]: undefined }));
    setConversationThinking(conversationId, false);
    setLastError(t('sess.sendRestoredDraft'));
  }, [recoverConversation, restorePendingSubmission, setConversationThinking, updateSentAttachmentRecords, setLastError]);
  // Runtime caches are only invalid when a profile is re-pointed or
  // re-paired (or removed). Its socket closes, queued commands addressed to
  // the old endpoint are dropped, and projections reopen from the journal;
  // changing focus between backends keeps everything.
  const runtimeEndpointsRef = useRef<Map<string, string> | null>(null);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  useEffect(() => {
    if (!hydrated) return;
    const previous = runtimeEndpointsRef.current;
    const next = new Map(backendConnections.map((profile) => [profile.id, JSON.stringify([
      normalizeServerUrl(profile.serverUrl), profile.deviceSecret, profile.encryptionProtocol, profile.encryptionPublicKey, profile.transportVerified,
    ])]));
    runtimeEndpointsRef.current = next;
    if (!previous) return;
    const changed = [...previous].filter(([backendId, endpoint]) => next.get(backendId) !== endpoint).map(([backendId]) => backendId);
    if (!changed.length) return;
    for (const backendId of changed) {
      const link = linksRef.current.get(backendId);
      if (!link) continue;
      closeSocket(backendId, false);
      link.commands.dispose();
      if (next.has(backendId)) {
        // Connects again on Connect or once pairing completes.
        patchLinkStatus(backendId, { state: 'idle', error: '', health: defaultConnectionHealth, serverVersion: null, starting: false });
      } else {
        linksRef.current.delete(backendId);
        setLinkStatusByBackend(({ [backendId]: _removed, ...rest }) => rest);
      }
    }
    // Only the conversations of the changed backends reopen from the journal.
    const changedIds = new Set(changed);
    conversationEventBatcherRef.current?.flush();
    const recovery = conversationRecoveryRef.current;
    const released: string[] = [];
    for (const v2Id of recovery?.loadedConversationIds() ?? []) {
      if (!changedIds.has(backendIdForConversation(v2Id))) continue;
      recovery?.release(v2Id);
      const localId = stores.conversations.get().find((item) => item.v2ConversationId === v2Id || item.id === v2Id)?.id;
      if (localId) released.push(localId);
      for (const key of [...settledV2TurnsRef.current.keys()]) {
        if (key.startsWith(`${v2Id}:`)) settledV2TurnsRef.current.delete(key);
      }
    }
    if (released.length) {
      const withoutReleased = <T,>(current: Record<string, T>) => {
        if (!released.some((id) => id in current)) return current;
        const next = { ...current };
        for (const id of released) delete next[id];
        return next;
      };
      for (const id of released) projectedRuntimeListsRef.current.delete(id);
      setConversationRuntimeById(withoutReleased);
      setRecoveringConversations(withoutReleased);
      setOpenStatusByConversation(withoutReleased);
      setEarlierHistory(withoutReleased);
      setTurnOutlines(withoutReleased);
      pruneConversationState(released);
    }
    // Agent extension state and command catalogs are rebuilt on demand.
    extensionEffectsRef.current.reset();
    setPendingPluginDrafts({});
    setProviderCommandCatalogs({});
    setCommandEpochs({});
    setStoppingProviderRuntimes({});
    setRuntimeRevision((value) => value + 1);
  }, [backendConnections, closeSocket, hydrated, patchLinkStatus]);
  useEffect(() => {
    if (!hydrated || !activeConversation?.v2ConversationId || !settings.serverUrl.trim()) return;
    void openConversation(activeConversation.id);
    // An opened conversation must hold a live subscription even when it was
    // past the auto-subscribe budget at connect time; the helper evicts the
    // oldest background subscription if needed.
    if (activeConversation.archived !== true) {
      subscribeV2ConversationRef.current(activeConversation.v2ConversationId, {
        afterSequence: Math.max(
          conversationRecoveryRef.current?.get(activeConversation.v2ConversationId)?.appliedSequence ?? 0,
          activeConversation.lastSequence ?? 0,
        ),
        limit: 200,
      });
    }
  }, [activeConversation?.id, activeConversation?.v2ConversationId, hydrated, openConversation, runtimeRevision, settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified]);
  // Pinned conversations (side chats) open and subscribe like the active
  // one, once they exist on the backend.
  const pinnedV2Key = useMemo(() => pinnedConversations.ids
    .map((id) => conversations.find((item) => item.id === id && item.archived !== true)?.v2ConversationId ? id : '')
    .filter(Boolean)
    .join('\n'), [conversations, pinnedConversations.ids]);
  useEffect(() => {
    if (!hydrated || !pinnedV2Key || !settings.serverUrl.trim()) return;
    for (const id of pinnedV2Key.split('\n')) {
      const conversation = stores.conversations.get().find((item) => item.id === id);
      const v2Id = conversation?.v2ConversationId;
      if (!conversation || !v2Id) continue;
      setEarlierHistory((current) => {
        const status = current[id];
        if (!status?.failed) return current;
        const { failed: _failed, ...rest } = status;
        return { ...current, [id]: rest };
      });
      void openConversation(id);
      subscribeV2ConversationRef.current(v2Id, {
        afterSequence: Math.max(conversationRecoveryRef.current?.get(v2Id)?.appliedSequence ?? 0, conversation.lastSequence ?? 0),
        limit: 200,
      });
    }
  }, [hydrated, openConversation, pinnedV2Key, runtimeRevision, settings.serverUrl, settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, stores]);
  // Only recently viewed conversations keep their projected history in
  // memory, the less recent ones trimmed to their newest rows. Older ones,
  // and runtimes live frames created for conversations
  // never opened here, are released and reopen lazily from the journal tail;
  // busy conversations (running, awaiting approval, queued or unconfirmed
  // prompts, loading) are always kept.
  const recentConversationIdsRef = useRef<string[]>([]);
  const releaseIdleConversationRuntimes = useCallback(() => {
    const recovery = conversationRecoveryRef.current;
    if (!recovery) return;
    const localIdFor = (v2Id: string) => stores.conversations.get().find((item) => item.v2ConversationId === v2Id || item.id === v2Id)?.id;
    // A pinned (side) conversation is on screen, so it is kept like a busy one.
    const busy = (localId: string, state: ConversationRuntime | undefined) =>
      Boolean(state && isConversationRuntimeBusy(state)) || conversationHasPendingWork(localId) || isConversationPinned(localId);
    const recent = recentConversationIdsRef.current;
    const kept: string[] = [];
    const released: string[] = [];
    for (const [index, localId] of recent.entries()) {
      const v2Id = stores.conversations.get().find((item) => item.id === localId)?.v2ConversationId;
      const state = v2Id ? recovery.get(v2Id) : undefined;
      if (index < RETAINED_CONVERSATION_RUNTIMES || busy(localId, state)) kept.push(localId);
      else if (!v2Id || !state) continue; // nothing loaded to release
      else if (index < RETAINED_CONVERSATION_TAILS && recovery.trim(v2Id, RETAINED_TAIL_ROWS)) kept.push(localId);
      else if (recovery.release(v2Id)) released.push(localId);
      else kept.push(localId); // a page is in flight; retry on the next sweep
    }
    const recentIds = new Set(recent);
    for (const v2Id of recovery.loadedConversationIds()) {
      const localId = localIdFor(v2Id);
      if (localId && recentIds.has(localId)) continue;
      if (localId && busy(localId, recovery.get(v2Id))) continue;
      if (!localId && isConversationRuntimeBusy(recovery.get(v2Id)!)) continue;
      if (recovery.release(v2Id) && localId) released.push(localId);
    }
    recentConversationIdsRef.current = kept;
    if (!released.length) return;
    const releasedIds = new Set(released);
    const withoutReleased = <T,>(current: Record<string, T>) => {
      if (!released.some((id) => id in current)) return current;
      const next = { ...current };
      for (const id of released) delete next[id];
      return next;
    };
    for (const id of released) projectedRuntimeListsRef.current.delete(id);
    setConversationRuntimeById(withoutReleased);
    setRecoveringConversations(withoutReleased);
    setOpenStatusByConversation(withoutReleased);
    setEarlierHistory(withoutReleased);
    pruneConversationState(released);
    stores.timeline.removeConversations(releasedIds);
  }, [isConversationPinned]);
  useEffect(() => {
    if (!activeConversationId) return;
    recentConversationIdsRef.current = [activeConversationId, ...recentConversationIdsRef.current.filter((id) => id !== activeConversationId)];
    releaseIdleConversationRuntimes();
    void historyTailCache?.flushAll();
  }, [activeConversationId, releaseIdleConversationRuntimes]);
  // Background conversations settle without a switch; each manifest refresh
  // releases the ones that went idle.
  useEffect(() => {
    releaseIdleConversationRuntimes();
  }, [releaseIdleConversationRuntimes, v2Conversations]);
  const getConversationContext = useCallback((conversationId = activeConversationRef.current): ConversationContext | null => {
    const conversation = stores.conversations.get().find((item) => item.id === conversationId) ?? null;
    const workspace = conversation
      ? stores.workspaces.get().find((item) => item.id === conversation.workspaceId) ?? null
      : null;
    return workspace && conversation ? { workspace: workspaceForConversation(workspace, conversation), conversation } : null;
  }, []);
  // Open permission requests of every projected conversation (a resolved one
  // leaves its runtime's `pendingPermissions`).
  // Re-renders the session only when a conversation's open permissions change.
  const permissionRuntimes = useStoreSelector(stores.runtime, (runtimes) => {
    const next: Record<string, { conversationId: string; pendingPermissions: ConversationRuntime['pendingPermissions']; caughtUp: boolean }> = {};
    for (const [localId, state] of Object.entries(runtimes)) {
      next[localId] = { conversationId: state.conversationId, pendingPermissions: state.pendingPermissions, caughtUp: state.appliedSequence >= state.highWaterSequence };
    }
    return next;
  }, (left, right) => sameRecordValues(left, right, (a, b) => a.conversationId === b.conversationId && a.pendingPermissions === b.pendingPermissions && a.caughtUp === b.caughtUp));
  const pendingRequests = useMemo<PendingRequest[]>(() => {
    const open = new Map<string, PendingRequest>();
    for (const [localId, state] of Object.entries(permissionRuntimes)) {
      if (recoveringConversations[localId] || !state.caughtUp) continue;
      const conversation = conversations.find((item) => item.id === localId);
      for (const permission of state.pendingPermissions) {
        const request = classifyPendingRequest({ type: 'conversation.permission.request', payload: {
          ...permission.payload, requestId: permission.id, permissionId: permission.id,
          conversationId: state.conversationId, sessionId: conversation?.sessionId,
        } });
        if (request) open.set(request.requestId, request);
      }
    }
    return [...open.values()];
  }, [permissionRuntimes, recoveringConversations, conversations]);
  // Edits the record the sidebar lists for `id` (the first): another
  // backend's workspace at the same path keeps its own settings.
  const updateWorkspace = useCallback((id: string, patch: Partial<WorkspaceRecord>) => {
    setWorkspaces((current) => {
      const target = current.find((workspace) => workspace.id === id);
      return current.map((workspace) =>
        workspace === target
          ? {
              ...workspace,
              ...patch,
              updatedAt: Date.now(),
              // A changed path needs a fresh backend verdict.
              ...(patch.path !== undefined && normalizeWorkspacePath(patch.path) !== normalizeWorkspacePath(workspace.path)
                ? { pathMissing: undefined }
                : null),
            }
          : workspace,
      );
    });
  }, []);
  const clearWorkspaceTombstone = useCallback((path: string, backendConnectionId: string | null) => {
    const key = normalizeWorkspacePath(path);
    const next = stores.workspaceTombstones.get().filter((item) => {
      if (normalizeWorkspacePath(item.path) !== key) {
        return true;
      }
      const scope = item.backendConnectionId ?? null;
      return scope !== null && scope !== backendConnectionId;
    });
    if (next.length !== stores.workspaceTombstones.get().length) {
      setWorkspaceTombstones(next);
    }
  }, []);
  const updateConversation = useCallback((id: string, patch: Partial<ConversationRecord>) => {
    setConversations((current) =>
      current.map((conversation) => {
        if (conversation.id !== id) return conversation;
        return { ...conversation, ...patch, updatedAt: Date.now() };
      }),
    );
  }, []);
  // Read marking goes through a dedicated path: bumping updatedAt or
  // lastCompletedAt would disturb sidebar ordering and turn bookkeeping.
  const markConversationRead = useCallback((conversationId: string, seenUntil = Date.now()) => {
    setConversations((current) => {
      const index = current.findIndex((item) => item.id === conversationId);
      if (index < 0) return current;
      // Already read past everything it shows: no write, no re-render.
      if ((current[index].lastReadAt ?? 0) >= seenUntil) return current;
      // seenUntil may carry a backend clock ahead of this one (turn times).
      const next = [...current];
      next[index] = { ...next[index], lastReadAt: Math.max(Date.now(), seenUntil) };
      return next;
    });
  }, []);
  /** Reports what this device shows of a conversation as its shared read
   * position (TodeX_backend docs/API.md "已读位置"): the newest sequence the
   * runtime applied. The record moves at once so the dot clears before the
   * backend answers. Private conversations and backends without `readSync`
   * keep only the local lastReadAt. */
  const reportConversationRead = useCallback((conversationId: string) => {
    const record = stores.conversations.get().find((item) => item.id === conversationId);
    if (!record?.v2ConversationId || isPrivateConversation(record)) return;
    const backendId = backendIdForConversation(record.id);
    if (!readSyncBackendsRef.current[backendId]) return;
    const applied = stores.runtime.get()[conversationId]?.appliedSequence ?? 0;
    if (applied <= 0) return;
    // Always inform `ReadReporter` (which tracks server-confirmed `known` and
    // `inFlight` positions) so an earlier failed send retries on refocus or
    // reopen even after the local UI optimistically cleared its unread dot.
    readReporterFor(backendId).mark(record.v2ConversationId, applied);
    setConversations((current) => {
      const index = current.findIndex((item) => item.id === conversationId);
      if (index < 0 || (current[index].readSequence ?? -1) >= applied) return current;
      const next = [...current];
      next[index] = { ...next[index], readSequence: applied };
      return next;
    });
  }, []);
  const setConversationLabelColor = useCallback((conversationId: string, labelColor?: string) => {
    updateConversation(conversationId, { labelColor: normalizeBackendLabelColor(labelColor) });
  }, [updateConversation]);
  // A conversation counts as read while it is on screen in a focused window:
  // opening it, refocusing the app, or watching replies stream in all clear
  // the unread marker. Activity that lands while hidden stays unread. Only
  // new activity (a later row, completion or status) re-marks it.
  //
  // The stores are watched here instead of selected during render: a
  // streamed delta moves its row's time, and a render-time selector re-ran
  // the whole app for every delta. Row changes re-mark at most every
  // READ_MARK_INTERVAL_MS (the trailing one lands too); record changes, such
  // as a turn completing, re-mark at once so no unread dot flashes up. On a
  // backend with readSync the mark is also reported as the shared read
  // position; its version arriving (readSyncBackends) reports what is shown.
  const visiblePinnedKey = pinnedConversations.visibleIds.join('\n');
  useEffect(() => {
    const watched = watchedReadConversationIds(
      activeConversationId,
      mainChatVisible,
      visiblePinnedKey ? visiblePinnedKey.split('\n') : [],
    );
    const stops = watched.map(watchConversationRead);
    return () => { for (const stop of stops) stop(); };
    // Marks `conversationId` read while it is on screen (see above).
    function watchConversationRead(conversationId: string) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let lastMarkAt = 0;
      const attentionAt = () => {
        const latest = stores.timeline.getSummary(conversationId)?.latestAt ?? 0;
        const record = stores.conversations.get().find((item) => item.id === conversationId);
        return Math.max(latest, record?.updatedAt ?? 0, record?.lastCompletedAt ?? 0);
      };
      const markRead = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
        lastMarkAt = Date.now();
        markConversationRead(conversationId, attentionAt() || Date.now());
        reportConversationRead(conversationId);
      };
      const scheduleMark = () => {
        if (timer !== undefined) return;
        const wait = READ_MARK_INTERVAL_MS - (Date.now() - lastMarkAt);
        if (wait <= 0) markRead();
        else timer = setTimeout(markRead, wait);
      };
      markRead();
      let lastApplied = stores.runtime.get()[conversationId]?.appliedSequence ?? 0;
      const unsubscribeRuntime = stores.runtime.subscribe(() => {
        const applied = stores.runtime.get()[conversationId]?.appliedSequence ?? 0;
        if (applied === lastApplied) return;
        lastApplied = applied;
        markRead();
      });
      const unsubscribeTimeline = stores.timeline.subscribeConversation(conversationId, scheduleMark);
      const unsubscribeConversations = stores.conversations.subscribe(markRead);
      window.addEventListener('focus', markRead);
      document.addEventListener('visibilitychange', markRead);
      return () => {
        if (timer !== undefined) clearTimeout(timer);
        unsubscribeRuntime();
        unsubscribeTimeline();
        unsubscribeConversations();
        window.removeEventListener('focus', markRead);
        document.removeEventListener('visibilitychange', markRead);
      };
    }
  }, [activeConversationId, mainChatVisible, markConversationRead, readSyncBackends, reportConversationRead, stores, visiblePinnedKey]);
  const appendTimeline = useCallback((entry: TimelineEntry) => {
    stores.timeline.prependEntry(entry);
  }, [stores]);
  const rememberMentionReferences = useCallback((workspaceId: string, references: MentionReference[]) => {
    const files = references
      .filter((reference) => reference.kind === 'file')
      .map((reference) => reference.value.trim())
      .filter(Boolean);

    if (!files.length) {
      return;
    }

    setMentionHistory((current) => {
      const existing = current.find((item) => item.workspaceId === workspaceId);
      const merged = [...files, ...(existing?.files ?? [])]
        .filter((file, index, list) => list.findIndex((candidate) => candidate === file) === index)
        .slice(0, 20);
      const nextRecord: WorkspaceMentionHistory = {
        workspaceId,
        files: merged,
        updatedAt: Date.now(),
      };
      return [nextRecord, ...current.filter((item) => item.workspaceId !== workspaceId)].slice(0, 50);
    });
  }, []);

  return {
    appendTimeline,
    awaitBackendContinuation,
    clearWorkspaceTombstone,
    getConversationContext,
    loadEarlierHistory,
    loadTurnOutline,
    openConversation,
    pendingRequests,
    permissionRuntimes,
    pinnedV2Key,
    recentConversationIdsRef,
    reconcilePendingSubmission,
    recoverConversation,
    rememberMentionReferences,
    revealTurn,
    setConversationLabelColor,
    updateConversation,
    updateWorkspace,
  };
}

export type ConversationRecoveryCoordinator = ReturnType<typeof useConversationRecoveryCoordinator>;
