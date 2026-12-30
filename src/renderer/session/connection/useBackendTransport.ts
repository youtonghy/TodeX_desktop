import { type SetStateAction, useCallback, useEffect, useMemo, useRef } from 'react';
import { buildHttpUrl, ConnectionSettings, createRequestId, eventPayloadData, normalizeServerUrl, ServerEvent } from '@todex/protocol/todex';
import { BACKEND_READY_NOTICE_DELAY_MS, BACKEND_READY_TIMEOUT_MS, backendApi, backendFetch, backendTransport, CONNECTION_HEALTH_INTERVAL_MS, CONNECTION_HEALTH_TIMEOUT_MS, connectionErrorText, type ConnectionHealth, type ConversationRecord, describeTransportFailure, DEVICE_SECRET_STORAGE_KEY, extractProtocolError, isNoneWorkspaceId, makeSystemEntry, MAX_PENDING_DECRYPT_CHARS, MAX_PENDING_SOCKET_FRAMES, mergeManifestConversations, nextSocketBacklogStreak, normalizeServerVersion, type PendingSocketFrame, profileFromSettings, readBackendError, scheduleMessageTask, sendSocketText, SOCKET_EVENT_BATCH_SIZE, SOCKET_FRAME_DECODE_BATCH_SIZE, SOCKET_FRAME_DECODE_BUDGET_MS, SOCKET_LIVENESS_MAX_FAILURES, SOCKET_LIVENESS_TIMEOUT_MS, SOCKET_VERIFICATION_TIMEOUT_MS, SOCKET_WATCHDOG_INTERVAL_MS, type TimelineTarget, type TransportFailure, UNPAIRED_TRANSPORT } from '../helpers';
import { CONVERSATION_WARM_ID_PREFIX, isConversationWarmRequestId, shouldWarmConversation } from '../conversationWarm';
import { historyErrorMessage, useHistoryEncryption } from '../useHistoryEncryption';
import { t } from '../../i18n';
import { claudeRegionCapability, claudeRegionError } from '../claudeRegion';
import { AGENT_BROWSER_UNWATCH_ID_PREFIX, AGENT_BROWSER_WATCH_ID_PREFIX, type AgentBrowserFrame, isAgentBrowserWatchRequestId } from '@todex/protocol/agentDesktop';
import { CONVERSATION_READ_EVENT, parseConversationReadPosition } from '@todex/protocol/readPositions';
import { HISTORY_ENCRYPTION_UPDATED, HISTORY_KEY_REQUIRED } from '@todex/protocol/historyEncryption';
import { MESH_UPDATED_EVENT, type MeshLink, useMeshGroups } from '../useMeshGroups';
import { backendRemovalHeir, buildWorkspaceById, dropBackendRecords, isStandbyProfile, moveBackendRecords, moveProfileKeyedEntries, ownerBackendId, sameDaemonProfiles } from '../backendRouting';
import { CONVERSATION_LIST_UPDATED, HISTORY_ENCRYPTION_CAPABILITY, normalizeConversationEvent, parseConversationListUpdate } from '@todex/protocol/v2';
import { historyTailCache } from '../historyCache';
import { IDLE_BACKEND_LINK, type LiveConversationControl, NO_DEVICES, SOCKET_OPEN_TIMEOUT_MS, V2_SUBSCRIBE_BACKFILL_LIMIT, V2_WS_SUBSCRIPTION_BUDGET, withEntry } from '../sessionInternals';
import { isConversationRuntimeBusy } from '../conversationRecovery';
import { type ProtocolCommand, ProtocolCommandError } from '../protocolCommands';
import { deviceIdentityFromSecret } from '@todex/protocol/deviceAuth';
import { inspectServerUrl, nextReconnectDelayMs, probeBackendConnection } from '@todex/protocol/connectionProbe';
import { platform } from '../../platform';
import { ConnectionError } from '@todex/protocol/connectionError';
import { type SecureSocket, verifyTransportPolicy } from '@todex/protocol/secureTransport';
import { type SocketVerification, startSocketVerification } from '@todex/protocol/socketVerification';
import { TRANSPORT_V2_WS_CLOSE_CODE, TransportCryptoError } from '@todex/protocol/secureChannel';
import type { BackendConnectionProfile } from '../backendColors';
import { copySshPasswords } from '../../lib/sshPasswordStore';
import { configureKanbanSync } from '../kanbanTasks';
import { removeSecret } from '../../lib/storage';
import { ipcFetchImplFor, isIpcServerUrl } from '@todex/protocol/ipcServerUrl';
import { toast } from '../../components/ui/toast-store';
import type { SessionCore } from '../useSessionCore';
import type { SessionPersistence } from '../persistence/useSessionPersistence';
import type { ProviderCatalog } from '../provider/useProviderCatalog';
import type { ConversationRecoveryCoordinator } from '../conversation/useConversationRecoveryCoordinator';

export type UseBackendTransportDeps = {
  core: SessionCore;
  persistence: SessionPersistence;
  catalog: ProviderCatalog;
  recovery: ConversationRecoveryCoordinator;
};

export function useBackendTransport({ core, persistence, catalog, recovery }: UseBackendTransportDeps) {
  const {
    activeBackendConnectionId,
    activeBackendConnectionIdRef,
    activeConversationRef,
    activeWorkspaceRef,
    agentBrowserWatchersRef,
    autoConnectEnabled,
    backendConnections,
    backendConnectionsRef,
    backendEndpointsKey,
    backendIdForConversation,
    backendIdForPayload,
    backendWakeGateRef,
    closeSocket,
    connectionRoutingRef,
    controlDraftsRef,
    controlRequestsRef,
    conversationEventBatcherRef,
    conversationHasPendingWork,
    conversationRecoveryRef,
    extensionEffectsRef,
    handleTerminalEvent,
    historyEncryptionRef,
    hydrated,
    isConversationPinned,
    isPrivateBackendConversation,
    linkFor,
    linkStatusByBackend,
    linksRef,
    manifestRunModes,
    meshGroupsRef,
    noWorkspaceBackendIdRef,
    noteTerminalReplayRef,
    noteTerminalFeaturesRef,
    openPanel,
    patchLinkStatus,
    pendingServerEventFrameRef,
    pendingServerEventsRef,
    pendingSocketFrameDrainRef,
    pendingSocketFramesRef,
    pendingV2SubmissionsRef,
    profileFor,
    providerModelPreferencesRef,
    rawProtocolSenderRef,
    readReporterFor,
    readReportersRef,
    refuseClaudeOperation,
    refuseReadOnlyWrite,
    scheduleConversationListRefresh,
    sendProtocolCommandRef,
    sendProtocolMessageRef,
    setActiveConversationId,
    setActiveWorkspaceId,
    setAutoConnectEnabled,
    setBackendConnections,
    setBackendProviders,
    setCheckpointBackends,
    setControlStatusByConversation,
    setConversations,
    setDirectorySyncByBackend,
    setLastError,
    setLinkStatusByBackend,
    setNoneBackendSelection,
    setPreferences,
    setProviderModelPreferences,
    setReadSyncBackends,
    setV2ConversationsByBackend,
    setWorkspaceTombstones,
    setWorkspaces,
    showClaudeRegionBlock,
    stores,
    subscribeV2ConversationRef,
    turnIdsRef,
    v2ConversationsByBackend,
    v2ProvidersByBackend,
    withDecryptedTitles,
  } = core;
  const {
    syncWorkspacesFromBackend,
  } = persistence;
  const {
    activeConversation,
  } = catalog;
  const {
    appendTimeline,
    openConversation,
    reconcilePendingSubmission,
    recoverConversation,
  } = recovery;

  /** Frames outside the conversation event stream: terminal output, and
   * the backend's top-level `error` events (a stream that lagged or closed,
   * a frame it could not parse). */
  const projectServerEvent = useCallback((event: ServerEvent) => {
    const data = eventPayloadData(event);
    if (handleTerminalEvent(event, data)) return;
    const protocolError = extractProtocolError(event.type, data);
    if (protocolError) setLastError(protocolError);
  }, [handleTerminalEvent]);
  const scheduleServerEventDrain = useCallback(() => {
    if (pendingServerEventFrameRef.current !== null) {
      return;
    }

    pendingServerEventFrameRef.current = scheduleMessageTask(() => {
      pendingServerEventFrameRef.current = null;
      const batch = pendingServerEventsRef.current.splice(0, SOCKET_EVENT_BATCH_SIZE);
      batch.forEach(projectServerEvent);

      if (pendingServerEventsRef.current.length > 0) {
        scheduleServerEventDrain();
      }
    });
  }, [projectServerEvent]);
  const enqueueServerEvent = useCallback((event: ServerEvent) => {
    pendingServerEventsRef.current.push(event);
    scheduleServerEventDrain();
  }, [scheduleServerEventDrain]);
  /** Connection failures of a background backend stay on its own status (the
   * sidebar and Settings show them); the focused backend's also reach the
   * shared error notice. */
  const reportLinkError = useCallback((backendId: string, message: string) => {
    patchLinkStatus(backendId, { error: message });
    if (backendId === activeBackendConnectionIdRef.current) setLastError(message);
  }, [patchLinkStatus]);
  const decodeSocketFrame = useCallback((frame: PendingSocketFrame) => {
    const { backendId } = frame;
    const link = linksRef.current.get(backendId);
    if (!link || frame.generation !== link.generation) {
      return;
    }

    try {
      const text = frame.data;
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const messageType = typeof parsed.type === 'string' ? parsed.type : '';
      // Anything else may depend on the events received before it (a
      // command result, a legacy frame): project those first.
      if (messageType !== 'conversation.event') conversationEventBatcherRef.current?.flush();
      if (messageType === 'server.result') {
        const id = typeof parsed.id === 'string' ? parsed.id : '';
        // Warming is fire-and-forget; nothing waits for its result.
        if (isConversationWarmRequestId(id)) return;
        const payload = parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload)
          ? parsed.payload as Record<string, unknown> : {};
        const subscribedConversationId = link.pendingSubscribes.get(id);
        link.pendingSubscribes.delete(id);
        if (subscribedConversationId && payload.hasMore === true) {
          // The capped backfill stopped short of the high-water mark. Record
          // the target high-water mark for an open or opening conversation so
          // it catches up over HTTP once any in-flight open/recovery settles,
          // without forcing unopened background conversations to replay.
          const conversation = stores.conversations.get().find((item) => item.v2ConversationId === subscribedConversationId);
          const ackLastSequence = typeof payload.lastSequence === 'number' && Number.isFinite(payload.lastSequence)
            ? payload.lastSequence
            : 0;
          if (conversation) {
            const targetHighWater = Math.max(conversation.lastSequence ?? 0, ackLastSequence);
            conversationRecoveryRef.current?.noteHasMore(subscribedConversationId, conversation.workspaceId, targetHighWater);
          }
        }
        link.commands.resolve(id, payload);
        return;
      }
      if (messageType === 'server.error') {
        const payload = parsed.payload as { code?: unknown; message?: unknown; conversationId?: unknown } | undefined;
        const code = typeof payload?.code === 'string' ? payload.code : '';
        const detail = historyErrorMessage(code) ?? (typeof payload?.message === 'string' ? payload.message : t('sess.v2CommandFailed'));
        const message = code ? `[${code}] ${detail}` : detail;
        const requestId = typeof parsed.id === 'string' ? parsed.id : '';
        const regionBlock = claudeRegionError(payload);
        if (regionBlock) showClaudeRegionBlock(regionBlock, backendId, requestId);
        if (parsed.id === undefined) return;
        if (isAgentBrowserWatchRequestId(requestId)) {
          // A live view that cannot start falls back to screenshots; it is not
          // the user's failure to report.
          console.warn('Agent browser watch request failed', message);
          return;
        }
        // Warming is best-effort, and older backends do not know the command.
        if (isConversationWarmRequestId(requestId)) return;
        const failedSubscribe = link.pendingSubscribes.get(requestId);
        if (failedSubscribe) {
          link.pendingSubscribes.delete(requestId);
          link.subscriptions.delete(failedSubscribe);
        }
        // A subscription task that died server-side already released its slot;
        // drop the local marker so a later subscribe is not deduped away.
        const endedConversationId = typeof payload?.conversationId === 'string' ? payload.conversationId : '';
        if (endedConversationId) link.subscriptions.delete(endedConversationId);
        // A busy conversation's prompt may still join the backend queue;
        // sendV2Prompt reports the conflict itself when it cannot.
        // Read reports are best effort and say so themselves.
        const callerReports = (code === 'CONFLICT' && link.commands.typeOf(requestId) === 'conversation.prompt')
          || link.commands.typeOf(requestId) === CONVERSATION_READ_EVENT;
        // No recipient to encrypt the write for: register this device again.
        if (code === HISTORY_KEY_REQUIRED) void historyEncryptionRef.current?.keyRequired(backendId);
        link.commands.reject(requestId, message, code);
        if (!callerReports && !regionBlock) setLastError(message);
        return;
      }
      if (messageType === HISTORY_ENCRYPTION_UPDATED) {
        historyEncryptionRef.current?.receiveUpdate(backendId, parsed.payload);
        return;
      }
      if (messageType === MESH_UPDATED_EVENT) {
        meshGroupsRef.current?.receiveEvent(backendId, parsed.payload);
        return;
      }
      // A group node's standby link: its daemon's events reach this client
      // over IPC, where its records are filed.
      if (isStandbyProfile(profileFor(backendId))) return;
      if (messageType === CONVERSATION_LIST_UPDATED) {
        if (parseConversationListUpdate(parsed.payload)) scheduleConversationListRefresh(backendId);
        return;
      }
      if (messageType === CONVERSATION_READ_EVENT) {
        // Another device (or this one) saw the conversation up to here.
        const position = parseConversationReadPosition(parsed.payload);
        if (!position) return;
        readReporterFor(backendId).learn(position.conversationId, position.readSequence);
        setConversations((current) => {
          const index = current.findIndex((item) => item.v2ConversationId === position.conversationId
            && backendIdForConversation(item.id) === backendId);
          if (index < 0 || (current[index].readSequence ?? -1) >= position.readSequence) return current;
          const next = [...current];
          next[index] = { ...next[index], readSequence: position.readSequence };
          return next;
        });
        return;
      }
      if (messageType === 'agentBrowser.frame') {
        const frame = parsed.payload as AgentBrowserFrame | undefined;
        if (frame?.conversationId) agentBrowserWatchersRef.current.get(frame.conversationId)?.forEach(listener => listener(frame));
        return;
      }
      if (messageType === 'conversation.event') {
        const raw = (parsed.payload ?? parsed) as Record<string, unknown>;
        const rawConversationId = typeof raw.conversationId === 'string' ? raw.conversationId : '';
        const generation = frame.generation;
        // Encrypted payloads are opened before normalization; per
        // conversation the arrival order is kept even when a wrap is fetched.
        const deliver = (opened: Record<string, unknown>) => {
          if (generation !== linksRef.current.get(backendId)?.generation) return;
          const event = normalizeConversationEvent(opened);
          if (!event) throw new Error(t('sess.invalidConversationEvent'));
          // Only this backend's conversations take its events, even if
          // another backend reuses an id.
          const conversation = stores.conversations.get().find((item) => (
            (item.v2ConversationId === event.conversationId || item.id === event.conversationId)
            && backendIdForConversation(item.id) === backendId
          ));
          if (conversation) {
            if (parsed.delivery === 'live') extensionEffectsRef.current.markLive(event);
            conversationEventBatcherRef.current!.push(event.conversationId, conversation.workspaceId, event);
          }
        };
        const history = historyEncryptionRef.current;
        if (rawConversationId && !isPrivateBackendConversation(rawConversationId)) historyTailCache?.capture(backendId, rawConversationId, [raw], parsed.frames);
        if (!history || !rawConversationId) deliver(raw);
        else history.receiveSocketEvent(backendId, rawConversationId, raw, parsed.frames, parsed.delivery === 'replay' ? 'summary' : 'full', deliver, setLastError, text.length);
        return;
      }
      // Terminal output skips the event queue when nothing waits there (order
      // is kept): an echo reaches the terminal within the same task.
      if (messageType === 'terminal.output' && pendingServerEventsRef.current.length === 0) {
        projectServerEvent(parsed as unknown as ServerEvent);
        return;
      }
      enqueueServerEvent(parsed as unknown as ServerEvent);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : 'failed to parse websocket message');
    }
  }, [enqueueServerEvent, projectServerEvent, scheduleConversationListRefresh]);
  const scheduleSocketFrameDrain = useCallback(() => {
    if (pendingSocketFrameDrainRef.current !== null) {
      return;
    }

    pendingSocketFrameDrainRef.current = scheduleMessageTask(() => {
      pendingSocketFrameDrainRef.current = null;
      const startedAt = Date.now();
      let processed = 0;

      while (
        pendingSocketFramesRef.current.length > 0 &&
        processed < SOCKET_FRAME_DECODE_BATCH_SIZE
      ) {
        const frame = pendingSocketFramesRef.current.shift();
        if (!frame) {
          break;
        }
        const owner = linksRef.current.get(frame.backendId);
        if (owner) owner.pendingFrames = Math.max(0, owner.pendingFrames - 1);
        decodeSocketFrame(frame);
        processed += 1;
        if (Date.now() - startedAt >= SOCKET_FRAME_DECODE_BUDGET_MS) {
          break;
        }
      }

      if (pendingSocketFramesRef.current.length > 0) {
        scheduleSocketFrameDrain();
      }
    });
  }, [decodeSocketFrame]);
  const enqueueSocketFrame = useCallback((frame: PendingSocketFrame) => {
    const link = linksRef.current.get(frame.backendId);
    if (!link) return;
    // Frames still waiting for decryption count too: they were decoded, but
    // their events are held until a wrap is fetched or a frame inflated.
    const decrypting = historyEncryptionRef.current?.liveDecryptBacklog(frame.backendId);
    if (link.pendingFrames + (decrypting?.events ?? 0) >= MAX_PENDING_SOCKET_FRAMES
      || (decrypting?.chars ?? 0) >= MAX_PENDING_DECRYPT_CHARS) {
      // The renderer fell too far behind this backend's socket. Drop its
      // backlog and reconnect it like any transient drop (other backends keep
      // theirs): resubscribing replays each conversation from its cursor, and
      // gaps recover over REST.
      closeSocket(frame.backendId, false);
      // Back off across repeated drops: markVerified zeroes the attempt
      // counter on every successful reconnect.
      const streak = nextSocketBacklogStreak(link.backlogStreak, Date.now());
      link.backlogStreak = streak;
      link.reconnectAttempt = Math.max(link.reconnectAttempt, streak.count - 1);
      link.lastFailureRetryable = true;
      patchLinkStatus(frame.backendId, { state: 'closed' });
      reportLinkError(frame.backendId, t('sess.socketBacklog'));
      return;
    }
    pendingSocketFramesRef.current.push(frame);
    link.pendingFrames += 1;
    scheduleSocketFrameDrain();
  }, [closeSocket, patchLinkStatus, reportLinkError, scheduleSocketFrameDrain]);
  /** Raw `{id, type, payload}` frame on a backend's /v2/ws socket (the one
   * the frame addresses when no backend is named): the secure socket checks
   * the 8 MiB frame limit before sealing, then sends. Returns null when the
   * frame never left (socket closed) and throws ConnectionError on oversize
   * payloads. */
  const sendRawProtocolFrame = useCallback((message: { id: string; type: string; payload: Record<string, unknown> }, backendId = backendIdForPayload(message.payload)) => {
    const link = linksRef.current.get(backendId);
    const socket = link?.socket;
    if (!link || !socket?.ready || !link.verified) {
      return null;
    }
    let frame: string;
    try {
      frame = JSON.stringify(message);
    } catch (error) {
      setLastError(error instanceof Error ? error.message : t('sess.serializeFailed'));
      return null;
    }
    sendSocketText(socket, frame);
    return message;
  }, []);
  /** Streams the conversation's agent browser tab while subscribed; returns
   * the unsubscribe. */
  const watchAgentBrowser = useCallback((conversationId: string, listener: (frame: AgentBrowserFrame) => void) => {
    const watchers = agentBrowserWatchersRef.current;
    let listeners = watchers.get(conversationId);
    if (!listeners) {
      listeners = new Set();
      watchers.set(conversationId, listeners);
      sendRawProtocolFrame({ id: createRequestId(AGENT_BROWSER_WATCH_ID_PREFIX), type: 'agentBrowser.watch', payload: { conversationId } });
    }
    listeners.add(listener);
    return () => {
      const current = watchers.get(conversationId);
      if (!current?.delete(listener) || current.size) return;
      watchers.delete(conversationId);
      sendRawProtocolFrame({ id: createRequestId(AGENT_BROWSER_UNWATCH_ID_PREFIX), type: 'agentBrowser.unwatch', payload: { conversationId } });
    };
  }, [sendRawProtocolFrame]);
  const unsubscribeV2Conversation = useCallback((v2ConversationId: string, backendId = backendIdForConversation(v2ConversationId)) => {
    if (!linksRef.current.get(backendId)?.subscriptions.delete(v2ConversationId)) return;
    sendRawProtocolFrame({
      id: createRequestId('unsub'),
      type: 'conversation.unsubscribe',
      payload: { conversationId: v2ConversationId },
    }, backendId);
  }, [sendRawProtocolFrame]);
  /** Send `conversation.subscribe` on the owning backend's socket within its
   * budget. When the budget is full, the oldest background subscription is
   * unsubscribed first; the active conversation is never evicted. Returns
   * false when the frame could not be sent or no slot could be freed. */
  const subscribeV2Conversation = useCallback((
    v2ConversationId: string,
    options?: { afterSequence?: number; limit?: number },
  ): boolean => {
    const backendId = backendIdForConversation(v2ConversationId);
    const link = linksRef.current.get(backendId);
    // Not connected yet: the connection subscribes it once it opens.
    if (!link?.verified) return false;
    const subscribed = link.subscriptions;
    if (subscribed.has(v2ConversationId)) {
      // Refresh recency so active conversations are not evicted first.
      subscribed.delete(v2ConversationId);
      subscribed.add(v2ConversationId);
      return true;
    }
    // Conversations on screen (the active one and pinned side chats) are
    // never evicted.
    const viewedV2Ids = new Set(stores.conversations.get().flatMap((item) => (
      item.v2ConversationId && (item.id === activeConversationRef.current || isConversationPinned(item.id))
        ? [item.v2ConversationId] : []
    )));
    while (subscribed.size >= V2_WS_SUBSCRIPTION_BUDGET) {
      const evict = [...subscribed].find((id) => !viewedV2Ids.has(id));
      if (!evict) return false;
      unsubscribeV2Conversation(evict, backendId);
    }
    const requestId = createRequestId('sub');
    const sent = sendRawProtocolFrame({
      id: requestId,
      type: 'conversation.subscribe',
      payload: {
        conversationId: v2ConversationId,
        afterSequence: options?.afterSequence ?? 0,
        limit: options?.limit ?? 200,
        // Backfill like HTTP history pages: folded process events, and capped
        // so a stale cursor cannot stream a whole journal over the socket
        // (servers without these fields ignore them).
        detail: 'summary',
        backfillLimit: V2_SUBSCRIBE_BACKFILL_LIMIT,
        historyEncryption: HISTORY_ENCRYPTION_CAPABILITY,
      },
    }, backendId);
    if (!sent) return false;
    subscribed.add(v2ConversationId);
    link.pendingSubscribes.set(requestId, v2ConversationId);
    return true;
  }, [isConversationPinned, sendRawProtocolFrame, unsubscribeV2Conversation]);
  subscribeV2ConversationRef.current = subscribeV2Conversation;
  rawProtocolSenderRef.current = (backendId, message) => Boolean(sendRawProtocolFrame(message, backendId));
  // Pre-start the open conversation's agent process so its first prompt starts
  // faster: on opening it, and on every verified connection to its backend.
  const conversationWarmSentAtRef = useRef(new Map<string, number>());
  const activeConversationBackendId = activeConversation ? backendIdForConversation(activeConversation.id) : '';
  const activeConversationLink = linkStatusByBackend[activeConversationBackendId] ?? IDLE_BACKEND_LINK;
  const activeConversationConnected = activeConversationLink.state === 'open';
  const activeClaudeRegionBlock = claudeRegionCapability(activeConversation?.provider, v2ProvidersByBackend[activeConversationBackendId]);
  useEffect(() => {
    const conversation = activeConversation;
    const v2Id = conversation?.v2ConversationId;
    if (!activeConversationConnected || !conversation || !v2Id || conversation.archived === true || activeClaudeRegionBlock) return;
    const runtime = conversationRecoveryRef.current?.get(v2Id);
    const busy = Boolean(runtime && isConversationRuntimeBusy(runtime)) || conversationHasPendingWork(conversation.id);
    const now = Date.now();
    if (!shouldWarmConversation(v2Id, now, conversationWarmSentAtRef.current, busy)) return;
    const sent = sendRawProtocolFrame({ id: createRequestId(CONVERSATION_WARM_ID_PREFIX), type: 'conversation.warm', payload: { conversationId: v2Id } }, activeConversationBackendId);
    if (sent) conversationWarmSentAtRef.current.set(v2Id, now);
    // Busy state is sampled when the conversation opens or the connection is
    // (re)established; it is deliberately not a dependency.
  }, [activeConversation?.id, activeConversation?.v2ConversationId, activeClaudeRegionBlock, activeConversationBackendId, activeConversationConnected, activeConversationLink.epoch, sendRawProtocolFrame]);
  /** A command on a backend's socket; without a backend it goes to the one
   * owning the conversation the command names (else the focused backend). */
  const sendProtocolCommand = useCallback((message: ProtocolCommand, timeoutMs = 15_000, backendId = backendIdForPayload(message.payload)) => (
    profileFor(backendId)
      ? linkFor(backendId).commands.request(message, timeoutMs)
      : Promise.reject(new ProtocolCommandError(t('sidebar.backendRemoved'), 'not-sent', message.id))
  ), []);
  sendProtocolCommandRef.current = sendProtocolCommand;
  // History encryption runs per backend over each backend's own socket.
  // Keyed by content so health probes do not re-run its effects.
  const historyLinksKey = JSON.stringify(backendConnections.map((profile) => {
    const status = linkStatusByBackend[profile.id];
    return [
      profile.id,
      status?.state === 'open',
      status?.serverVersion ? status.serverVersion.historyEncryption === 1 : null,
      status?.serverVersion?.historyWrapsBatch === 1,
    ];
  }));
  const stableHistoryLinks = useMemo(() => Object.fromEntries(
    (JSON.parse(historyLinksKey) as [string, boolean, boolean | null, boolean][]).map(([backendId, connected, supported, wrapsBatch]) => [
      backendId, { connected, supported: supported ?? undefined, wrapsBatch },
    ]),
  ), [historyLinksKey]);
  const historyEncryption = useHistoryEncryption({
    backends: stableHistoryLinks,
    // A device group's devices are let in once, history included.
    autoGrantRecipients: (backendId) => meshGroupsRef.current?.autoGrantRecipients(backendId) ?? NO_DEVICES,
    // This app's other profiles of the same daemon hold their own keys on
    // this computer: history moves between them without asking.
    siblingProfiles: (backendId) => sameDaemonProfiles(backendConnectionsRef.current, backendId).flatMap((profile) => {
      const identity = deviceIdentityFromSecret(profile.deviceSecret);
      return identity ? [{ backendId: profile.id, deviceId: identity.deviceId }] : [];
    }),
    focusBackendId: activeBackendConnectionId,
    sendCommand: (backendId, message, timeoutMs) => sendProtocolCommand(message, timeoutMs, backendId),
    // Keys arrived: drop the projections (of the named conversations, or
    // all) that hold locked rows and reopen the visible conversation so it
    // decrypts now.
    onUnlocked: (conversationIds) => {
      const recovery = conversationRecoveryRef.current;
      if (!recovery) return;
      const viewed = new Map(stores.conversations.get().flatMap((item) => (
        item.v2ConversationId && (item.id === activeConversationRef.current || isConversationPinned(item.id))
          ? [[item.v2ConversationId, item.id] as const] : []
      )));
      const reopen: string[] = [];
      for (const id of conversationIds ?? recovery.loadedConversationIds()) {
        if (!recovery.get(id)?.timeline.some((entry) => entry.detailLocked)) continue;
        const localId = viewed.get(id);
        if (recovery.release(id) && localId) reopen.push(localId);
      }
      for (const localId of reopen) void openConversation(localId);
    },
  });
  historyEncryptionRef.current = historyEncryption;
  useEffect(() => {
    historyTailCache?.setRecipientResolver(async (backendId) => historyEncryptionRef.current?.localRecipientId(backendId));
    // Tails changed while reading are written before the window goes away.
    const flush = () => { if (document.visibilityState === 'hidden') void historyTailCache?.flushAll(); };
    const flushOnExit = () => { void historyTailCache?.flushAll(); };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flushOnExit);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flushOnExit);
    };
  }, []);
  // A revoked device says so once instead of only showing locked rows.
  const historyRevoked = historyEncryption.revoked;
  useEffect(() => {
    if (historyRevoked) setLastError(t('history.accessRevoked'));
  }, [historyRevoked]);
  // Encrypted manifest titles (§3.2): decrypt what is new on each backend,
  // then re-merge the listed manifests once more titles are readable.
  const { decryptManifestTitles: decryptTitles, titleRevision: decryptedTitleRevision } = historyEncryption;
  useEffect(() => {
    for (const [backendId, manifests] of Object.entries(v2ConversationsByBackend)) {
      if (!stableHistoryLinks[backendId]?.connected) continue;
      void decryptTitles(backendId, manifests);
    }
  }, [decryptTitles, stableHistoryLinks, v2ConversationsByBackend]);
  useEffect(() => {
    if (!decryptedTitleRevision) return;
    setConversations((current) => Object.entries(v2ConversationsByBackend).reduce(
      (merged, [backendId, manifests]) => mergeManifestConversations(merged, withDecryptedTitles(backendId, manifests), stores.workspaces.get(), backendId, manifestRunModes(backendId)),
      current,
    ));
  }, [decryptedTitleRevision]);
  const controlConversation = useCallback(async (conversationId: string, control: LiveConversationControl): Promise<boolean> => {
    const conversation = stores.conversations.get().find(item => item.id === conversationId);
    if (refuseReadOnlyWrite(conversation)) return false;
    if (conversation && (control.action === 'steer' || control.action === 'queueAdd' || control.action === 'configure')
      && refuseClaudeOperation(conversation)) return false;
    const turnId = turnIdsRef.current[conversationId];
    if (!conversation?.v2ConversationId || !turnId || controlRequestsRef.current.has(conversationId)) {
      setLastError(t('sess.turnEndedUnconfirmed'));
      return false;
    }
    const requestId = createRequestId('control');
    controlRequestsRef.current.set(conversationId, requestId);
    if (control.action === 'queueAdd' || control.action === 'steer') {
      controlDraftsRef.current.set(requestId, { conversationId, text: control.text });
      if (controlDraftsRef.current.size > 64) controlDraftsRef.current.delete(controlDraftsRef.current.keys().next().value!);
    }
    setControlStatusByConversation(current => withEntry(current, conversationId, 'pending'));
    try {
      const result = await sendProtocolCommand({ id: requestId, type: 'conversation.control', payload: {
        conversationId: conversation.v2ConversationId, expectedTurnId: turnId, control,
      } }, 35_000, backendIdForConversation(conversation.id));
      if (result.status === 'targetUnavailable') throw new Error(t('sess.turnEndedNotApplied'));
      if (controlRequestsRef.current.get(conversationId) === requestId) {
        controlRequestsRef.current.delete(conversationId);
        setControlStatusByConversation(current => withEntry(current, conversationId, undefined));
      }
      return true;
    } catch (error) {
      const unknown = error instanceof ProtocolCommandError && error.state === 'unknown';
      if (controlRequestsRef.current.get(conversationId) === requestId) {
        if (!unknown) controlRequestsRef.current.delete(conversationId);
        setControlStatusByConversation(current => withEntry(current, conversationId, unknown ? 'unknown' : undefined));
      }
      if (!claudeRegionError(error)) setLastError(error instanceof Error ? error.message : t('sess.agentControlFailed'));
      if (unknown) await recoverConversation(conversationId);
      return false;
    }
  }, [recoverConversation, sendProtocolCommand]);
  const pushSystem = useCallback(
    (title: string, subtitle = '') => {
      appendTimeline(makeSystemEntry(title, subtitle, activeWorkspaceRef.current, activeConversationRef.current));
    },
    [appendTimeline],
  );
  const refreshServerVersion = useCallback(async (backendId: string) => {
    const profile = profileFor(backendId);
    if (!profile) return;
    try {
      // Signed so the daemon also returns its data and workspace paths;
      // tunnelled like every other call when a key is pinned.
      const response = await backendFetch(profile, {
        method: 'GET',
        path: '/v2/version',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw await readBackendError(response, '/v2/version');
      const json = normalizeServerVersion((await response.json()) as Record<string, unknown>);
      patchLinkStatus(backendId, { serverVersion: json });
      const readSync = json.readSync === 1;
      setReadSyncBackends((current) => (Boolean(current[backendId]) === readSync ? current : { ...current, [backendId]: readSync }));
      const checkpoints = json.checkpoints === 1;
      setCheckpointBackends((current) => (Boolean(current[backendId]) === checkpoints ? current : { ...current, [backendId]: checkpoints }));
      noteTerminalFeaturesRef.current(backendId, {
        snapshot: (json.terminalSnapshot ?? 0) >= 1,
        flow: (json.terminalFlow ?? 0) >= 1,
      });
      noteTerminalReplayRef.current(backendId, (json.terminalReplay ?? 0) >= 1);
    } catch (error) {
      patchLinkStatus(backendId, { serverVersion: null });
      noteTerminalFeaturesRef.current(backendId, { snapshot: false, flow: false });
      noteTerminalReplayRef.current(backendId, false);
      reportLinkError(backendId, error instanceof Error ? error.message : 'failed to fetch /v2/version');
    }
  }, [patchLinkStatus, reportLinkError]);
  const checkConnectionHealth = useCallback(async (backendId: string) => {
    const profile = profileFor(backendId);
    const link = linksRef.current.get(backendId);
    if (!profile?.serverUrl.trim() || !link || link.transportFailure || link.readyWait) return;
    // A frozen (paused) daemon cannot answer; it is woken on demand instead.
    if (backendWakeGateRef.current?.isFrozen(backendId)) return;
    const probeId = link.healthProbeSeq + 1;
    link.healthProbeSeq = probeId;
    const stale = () => link.healthProbeSeq !== probeId || link.transportFailure || Boolean(link.readyWait)
      || linksRef.current.get(backendId) !== link;
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONNECTION_HEALTH_TIMEOUT_MS);

    patchLinkStatus(backendId, (current) => {
      const status = current.health.status === 'online' ? 'online' : 'checking';
      // Online stays online while the probe runs: no new object, no render.
      return current.health.status === status && !current.health.error ? {} : { health: { ...current.health, status, error: '' } };
    });

    try {
      const response = await (ipcFetchImplFor(profile.serverUrl) ?? fetch)(buildHttpUrl(profile.serverUrl, '/health'), {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      if (stale()) {
        return;
      }
      if (!response.ok) {
        throw new Error(`health endpoint returned ${response.status}`);
      }
      // Quantize latency so the sidebar badge color only changes when the
      // connection quality actually shifts, not on every probe.
      const latencyBucket = latencyMs <= 100 ? 100 : latencyMs <= 300 ? 300 : 600;
      patchLinkStatus(backendId, (current) => {
        const health = current.health;
        const currentBucket = health.latencyMs === null ? null : health.latencyMs <= 100 ? 100 : health.latencyMs <= 300 ? 300 : 600;
        if (health.status === 'online' && currentBucket === latencyBucket && !health.error && !health.code) return {};
        return { health: { status: 'online', latencyMs, lastCheckedAt: Date.now(), error: '', code: '' } };
      });
    } catch (error) {
      if (stale()) {
        return;
      }
      const isAbort = error instanceof Error && error.name === 'AbortError';
      patchLinkStatus(backendId, { health: {
        status: 'offline',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        error: isAbort ? t('sess.healthCheckTimeout') : error instanceof Error ? error.message : t('sess.healthCheckFailed'),
      } });
    } finally {
      clearTimeout(timeoutId);
    }
  }, [patchLinkStatus]);
  // Every connected (or connecting) backend is probed on its own.
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    // A hidden window shows no badge: probing pauses and resumes on return.
    const probeAll = () => {
      if (document.visibilityState === 'hidden') return;
      for (const backendId of linksRef.current.keys()) void checkConnectionHealth(backendId);
    };
    probeAll();
    const intervalId = setInterval(probeAll, CONNECTION_HEALTH_INTERVAL_MS);
    document.addEventListener('visibilitychange', probeAll);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', probeAll);
    };
  }, [backendEndpointsKey, checkConnectionHealth, hydrated]);
  /** Open (or reopen) one backend's socket. */
  const connectBackend = useCallback((backendId: string) => {
    // A disabled profile's backend is served by another profile; a group
    // node's profile still connects, as the standby link of the group.
    const target = profileFor(backendId);
    if (target?.disabled && !isStandbyProfile(target)) return;
    const link = linkFor(backendId);
    link.manualDisconnect = false;
    setAutoConnectEnabled(true);
    closeSocket(backendId, false);
    const generation = link.generation;
    const attempt = new AbortController();
    link.attempt = attempt;
    link.transportFailure = false;
    const isAttemptCurrent = () => linksRef.current.get(backendId) === link && link.generation === generation
      && link.attempt === attempt && !attempt.signal.aborted;
    const setHealth = (health: Partial<ConnectionHealth>) => patchLinkStatus(backendId, (current) => ({ health: { ...current.health, ...health } }));
    const failTransport = (failure: TransportFailure) => {
      if (link.attempt !== attempt) return;
      // A definitive failure stops the reconnect loop and keeps the health
      // poll from overwriting the message; a retryable one only reports.
      link.transportFailure = !failure.retryable;
      closeSocket(backendId, false);
      link.lastFailureRetryable = failure.retryable;
      patchLinkStatus(backendId, { state: 'error' });
      reportLinkError(backendId, failure.message);
      patchLinkStatus(backendId, { health: { status: 'offline', latencyMs: null, lastCheckedAt: Date.now(), error: failure.message, code: failure.code } });
    };
    const profile = profileFor(backendId);
    patchLinkStatus(backendId, { state: 'connecting', error: '' });
    if (backendId === activeBackendConnectionIdRef.current) setLastError('');
    setHealth({ status: 'checking', error: '', code: '' });

    void (async () => {
      const inspected = inspectServerUrl(profile?.serverUrl ?? '');
      if (inspected.error) {
        link.lastFailureRetryable = inspected.error.retryable;
        patchLinkStatus(backendId, { state: 'error' });
        reportLinkError(backendId, inspected.error.userMessage);
        setHealth({
          status: 'offline',
          latencyMs: null,
          lastCheckedAt: Date.now(),
          error: inspected.error.userMessage,
          code: inspected.error.code,
        });
        return;
      }

      const insecureReason = platform.backendUrlProblem(inspected.origin);
      if (insecureReason) {
        const error = ConnectionError.invalidServerUrl(insecureReason);
        link.lastFailureRetryable = false;
        patchLinkStatus(backendId, { state: 'error' });
        reportLinkError(backendId, insecureReason);
        setHealth({
          status: 'offline',
          latencyMs: null,
          lastCheckedAt: Date.now(),
          error: insecureReason,
          code: error.code,
        });
        return;
      }

      const transportProfile = { ...profile!, serverUrl: inspected.origin };
      // A starting backend accepts the connection but answers only once it
      // has loaded, so the policy read, the first request, waits for that
      // instead of timing out; the steps after it then answer promptly.
      link.readyWait = attempt;
      const startingNotice = setTimeout(() => {
        if (isAttemptCurrent()) patchLinkStatus(backendId, { starting: true });
      }, BACKEND_READY_NOTICE_DELAY_MS);
      try {
        await verifyTransportPolicy(transportProfile, { signal: attempt.signal, timeoutMs: BACKEND_READY_TIMEOUT_MS });
      } catch (error) {
        if (!isAttemptCurrent()) return;
        failTransport(describeTransportFailure(error)
          ?? { message: t('transport.cannotConfirmPolicy'), retryable: true, code: 'backend_unreachable' });
        return;
      } finally {
        clearTimeout(startingNotice);
        if (link.readyWait === attempt) {
          link.readyWait = null;
          patchLinkStatus(backendId, { starting: false });
        }
      }
      if (!isAttemptCurrent()) return;
      const transport = backendTransport(transportProfile);
      const probe = await probeBackendConnection({ serverUrl: inspected.origin, transport });
      if (!isAttemptCurrent()) return;
      const probedVersion = probe.version ? {
        name: probe.version.name,
        version: probe.version.version,
        data_dir: probe.version.dataDir || '',
        workspace_root: probe.version.workspaceRoot || '',
        scratch_workspace_root: probe.version.scratchWorkspaceRoot || '',
        historyEncryption: probe.version.historyEncryption,
        historyWrapsBatch: probe.version.historyWrapsBatch,
        listEvents: probe.version.listEvents,
        deployment: probe.version.deployment,
        pathMappings: probe.version.pathMappings,
        uploadLink: probe.version.uploadLink,
      } : null;
      if (!probe.ok || probe.error) {
        const error = probe.error ?? ConnectionError.unreachable('backend probe failed');
        const transportFailure = describeTransportFailure(error);
        if (transportFailure) {
          failTransport(transportFailure);
          return;
        }
        link.lastFailureRetryable = error.retryable;
        patchLinkStatus(backendId, { state: 'error' });
        reportLinkError(backendId, connectionErrorText(error));
        setHealth({
          status: 'offline',
          latencyMs: null,
          lastCheckedAt: Date.now(),
          error: connectionErrorText(error),
          code: error.code,
        });
        if (probedVersion) patchLinkStatus(backendId, { serverVersion: probedVersion });
        if (probe.providers.length) {
          setBackendProviders(backendId, probe.providers);
        }
        return;
      }

      setBackendProviders(backendId, probe.providers);
      if (probedVersion) patchLinkStatus(backendId, { serverVersion: probedVersion });
      patchLinkStatus(backendId, { health: {
        status: 'checking',
        latencyMs: null,
        lastCheckedAt: Date.now(),
        error: '',
        code: '',
      } });

      let verification: SocketVerification | null = null;
      let verified = false;
      let cryptoFailed = false;
      let socket: SecureSocket;
      const isSocketCurrent = () => isAttemptCurrent() && link.socket === socket;
      const markVerified = () => {
        if (!isSocketCurrent() || !socket.ready) return;
        verified = true;
        link.verified = true;
        // Server-side subscriptions are per-socket; this socket starts empty.
        link.subscriptions.clear();
        link.pendingSubscribes.clear();
        // So are live browser views: watch again what is still on screen.
        for (const watched of agentBrowserWatchersRef.current.keys()) {
          if (backendIdForConversation(watched) !== backendId) continue;
          const watchFrame = JSON.stringify({ id: createRequestId(AGENT_BROWSER_WATCH_ID_PREFIX), type: 'agentBrowser.watch', payload: { conversationId: watched } });
          sendSocketText(socket, watchFrame);
        }
        // The backend may have restarted meanwhile: the warm effect, rerun by
        // the connection epoch, warms the open conversation again.
        for (const v2Id of [...conversationWarmSentAtRef.current.keys()]) {
          if (backendIdForConversation(v2Id) === backendId) conversationWarmSentAtRef.current.delete(v2Id);
        }
        link.reconnectAttempt = 0;
        link.lastFailureRetryable = true;
        patchLinkStatus(backendId, (current) => ({ state: 'open', epoch: current.epoch + 1, error: '', openedAt: Date.now() }));
        void checkConnectionHealth(backendId);
        void refreshServerVersion(backendId);
        // A standby link only keeps this device in its group: no workspaces,
        // conversations or subscriptions (the IPC profile has them).
        if (isStandbyProfile(profileFor(backendId))) {
          link.commands.flush();
          return;
        }
        // Only the open conversation replays history eagerly. Other
        // conversations subscribe at their known high-water mark and
        // recover on demand (open, or a live event exposing a gap), so a
        // reconnect no longer replays every journal at once.
        const foregroundConversation = stores.conversations.get().find(
          (item) => item.id === activeConversationRef.current,
        );
        const ownsForeground = Boolean(foregroundConversation) && backendIdForConversation(foregroundConversation!.id) === backendId;
        // Returning to a backend continues its history where it stopped:
        // a loaded conversation catches up from its cursor, an unloaded one
        // opens lazily from the journal tail.
        if (ownsForeground && foregroundConversation?.v2ConversationId) {
          void openConversation(foregroundConversation.id);
        }
        // Side chats on this backend are on screen too.
        const initialWorkspacesById = buildWorkspaceById(stores.workspaces.get());
        const fallbackBackendId = noWorkspaceBackendIdRef.current;
        for (const pinned of stores.conversations.get()) {
          if (pinned.id === foregroundConversation?.id || !pinned.v2ConversationId || !isConversationPinned(pinned.id)) continue;
          if (ownerBackendId(pinned, initialWorkspacesById.get(pinned.workspaceId), fallbackBackendId) === backendId) void openConversation(pinned.id);
        }
        // Prompt submissions whose ACK was lost are reconciled against the
        // journal: delivered ones resume tracking, the rest return to drafts.
        for (const [pendingId, pending] of pendingV2SubmissionsRef.current) {
          if (pending.phase === 'unknown' && backendIdForConversation(pendingId) === backendId) void reconcilePendingSubmission(pendingId);
        }
        void (async () => {
          await syncWorkspacesFromBackend(backendId);
          if (!isSocketCurrent()) return;
          const workspacesById = buildWorkspaceById(stores.workspaces.get());
          const noneBackend = noWorkspaceBackendIdRef.current;
          const candidates = stores.conversations.get().filter((conversation) => (
            Boolean(conversation.v2ConversationId) && conversation.archived !== true
            && ownerBackendId(conversation, workspacesById.get(conversation.workspaceId), noneBackend) === backendId
          ));
          // The foreground conversation must keep its live subscription even
          // when the list exceeds the server's per-socket subscription cap.
          const onScreen = (conversation: ConversationRecord) =>
            (conversation.id === foregroundConversation?.id ? 2 : 0) + (isConversationPinned(conversation.id) ? 1 : 0);
          candidates.sort((left, right) => onScreen(right) - onScreen(left));
          for (const conversation of candidates) {
            if (link.subscriptions.size >= V2_WS_SUBSCRIPTION_BUDGET) break;
            const v2ConversationId = conversation.v2ConversationId as string;
            try {
              // Conversations whose last recovery was cut short resume here.
              if (conversationRecoveryRef.current?.isRecovering(v2ConversationId)) {
                void openConversation(conversation.id);
              }
              subscribeV2Conversation(v2ConversationId, {
                // Subscribe at the known high-water mark instead of
                // replaying the backfill; a stale cursor still surfaces
                // missed events, and gaps trigger an on-demand recover.
                afterSequence: Math.max(
                  conversationRecoveryRef.current?.get(v2ConversationId)?.appliedSequence ?? 0,
                  conversation.lastSequence ?? 0,
                ),
                limit: 200,
              });
            } catch {
              // subscribe is best-effort after resume
            }
          }
        })();
        link.commands.flush();
      };
      const failVerification = (error: unknown) => {
        // The verifier's verdict is authoritative even when the socket
        // already closed mid-handshake; only a newer connection attempt or
        // our own abort may supersede it.
        if (link.attempt !== attempt) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        const failure = describeTransportFailure(error)
          ?? { message: t('transport.notVerified'), retryable: false, code: 'protocol_mismatch' as const };
        if (failure.retryable) {
          if (!isSocketCurrent()) return;
          // Transient drop mid-handshake: supersede this socket so its
          // onClose no-ops, then let the reconnect effect retry.
          closeSocket(backendId, false);
          link.lastFailureRetryable = true;
          patchLinkStatus(backendId, { state: 'closed' });
          return;
        }
        socket.close();
        failTransport(failure);
      };

      try {
        socket = transport.openSocket({
          query: { historyEncryption: String(HISTORY_ENCRYPTION_CAPABILITY) },
          onOpen: () => {
            if (!isSocketCurrent()) return;
            if (!socket.encrypted) {
              markVerified();
              return;
            }
            // The first sealed frame is a ping: its pong proves the server
            // opened it with the pinned key (a wrong key closes with 4400).
            verification = startSocketVerification((text) => sendSocketText(socket, text), {
              signal: attempt.signal,
              timeoutMs: SOCKET_VERIFICATION_TIMEOUT_MS,
            });
            void verification.done.then(markVerified, failVerification);
          },
          onMessage: (text) => {
            if (!isSocketCurrent()) return;
            // The verifier alone reads messages until its challenge succeeds.
            if (!verified) {
              verification?.handleMessage(text);
              return;
            }
            enqueueSocketFrame({ data: text, backendId, generation });
          },
          onError: (error) => {
            if (!isSocketCurrent()) return;
            if (error instanceof TransportCryptoError) {
              // The socket already closed with 4400; onClose reports it.
              cryptoFailed = true;
              return;
            }
            const message = socket.encrypted && !verified
              ? t('transport.notVerified')
              : ConnectionError.websocketFailed(inspected.origin).userMessage;
            link.lastFailureRetryable = true;
            patchLinkStatus(backendId, { state: 'error' });
            reportLinkError(backendId, message);
            setHealth({ status: 'offline', error: message, code: 'websocket_failed' });
          },
          onClose: (event) => {
            if (!isSocketCurrent()) return;
            verification?.fail();
            link.verified = false;
            link.socket = null;
            attempt.abort();
            link.commands.disconnect();
            if (cryptoFailed || event.code === TRANSPORT_V2_WS_CLOSE_CODE) {
              // A transport crypto failure: reconnect with a fresh handshake
              // and tell the user how to recover if it keeps happening.
              const failure = describeTransportFailure(new TransportCryptoError('socket closed')) as TransportFailure;
              link.lastFailureRetryable = true;
              patchLinkStatus(backendId, { state: 'error' });
              reportLinkError(backendId, failure.message);
              setHealth({ status: 'offline', error: failure.message, code: failure.code });
              return;
            }
            if (socket.encrypted && !verified) {
              // A drop before the encrypted handshake finishes is transient;
              // keep auto-reconnect alive instead of latching an error.
              link.lastFailureRetryable = true;
              patchLinkStatus(backendId, { state: 'closed' });
              reportLinkError(backendId, t('transport.notVerified'));
              return;
            }
            patchLinkStatus(backendId, (current) => ({ state: current.state === 'open' || current.state === 'connecting' ? 'closed' : current.state }));
          },
        });
      } catch (error) {
        if (!isAttemptCurrent()) return;
        failTransport(describeTransportFailure(error)
          ?? { message: error instanceof Error ? error.message : t('transport.invalidKey'), retryable: false, code: 'encryption_required' });
        return;
      }
      link.socket = socket;
      // An endpoint that accepts the upgrade but never opens (no hello, a
      // lost IPC open event) would otherwise stay "connecting" for good:
      // give up and let the reconnect backoff try again.
      const openTimer = setTimeout(() => {
        if (!isSocketCurrent() || socket.ready) return;
        link.socket = null;
        link.verified = false;
        link.lastFailureRetryable = true;
        attempt.abort();
        link.commands.disconnect();
        socket.close();
        patchLinkStatus(backendId, { state: 'closed' });
        reportLinkError(backendId, t('sess.socketOpenTimeout'));
      }, SOCKET_OPEN_TIMEOUT_MS);
      attempt.signal.addEventListener('abort', () => clearTimeout(openTimer), { once: true });
    })().catch((error: unknown) => {
      if (!isAttemptCurrent()) return;
      link.lastFailureRetryable = true;
      patchLinkStatus(backendId, { state: 'error' });
      const message = error instanceof Error ? error.message : t('sess.backendConnectFailed');
      reportLinkError(backendId, message);
      setHealth({ status: 'offline', latencyMs: null, lastCheckedAt: Date.now(), error: message, code: 'backend_unreachable' });
    });
  }, [checkConnectionHealth, closeSocket, enqueueSocketFrame, openConversation, patchLinkStatus, reconcilePendingSubmission, refreshServerVersion, reportLinkError, setBackendProviders, subscribeV2Conversation, syncWorkspacesFromBackend]);
  /** Connect a backend (the focused one when none is named). */
  const connect = useCallback((backendId = activeBackendConnectionIdRef.current) => connectBackend(backendId), [connectBackend]);
  /** Disconnect a backend (the focused one when none is named); `manual`
   * keeps it disconnected until Connect. */
  const disconnect = useCallback((backendId = activeBackendConnectionIdRef.current, manual = true) => closeSocket(backendId, manual), [closeSocket]);
  // Each backend reconnects on its own after a retryable drop, with jittered
  // backoff so backends that dropped together do not retry in lockstep.
  useEffect(() => {
    if (!hydrated || !autoConnectEnabled) {
      return;
    }
    for (const [backendId, status] of Object.entries(linkStatusByBackend)) {
      const link = linksRef.current.get(backendId);
      if (!link || link.manualDisconnect || link.reconnectTimer) continue;
      if (status.state !== 'closed' && status.state !== 'error') continue;
      if (!link.lastFailureRetryable) continue;
      const delay = nextReconnectDelayMs(link.reconnectAttempt);
      link.reconnectAttempt += 1;
      link.reconnectTimer = setTimeout(() => {
        link.reconnectTimer = null;
        // A definitive failure may land after this timer was scheduled (the
        // encrypted-socket verifier can reject after the socket closes).
        if (linksRef.current.get(backendId) === link && !link.manualDisconnect && link.lastFailureRetryable) {
          connectBackend(backendId);
        }
      }, delay);
    }
  }, [autoConnectEnabled, connectBackend, hydrated, linkStatusByBackend]);
  useEffect(() => () => {
    for (const link of linksRef.current.values()) {
      if (link.reconnectTimer) clearTimeout(link.reconnectTimer);
      link.reconnectTimer = null;
    }
  }, []);
  // Backstop for the event-driven reconnect above: a socket can die without a
  // usable close event (sleep/wake, renderer churn, missed state transitions),
  // and state latches like manualDisconnect can silently suppress retries.
  // The watchdog reconnects whenever a socket is observably dead, and pings
  // an open socket so a half-open TCP connection is also detected.
  const linkStatusRef = useRef(linkStatusByBackend);
  linkStatusRef.current = linkStatusByBackend;
  useEffect(() => {
    if (!hydrated || !autoConnectEnabled) return;
    const tick = () => {
      for (const [backendId, link] of linksRef.current) {
        if (link.manualDisconnect) continue;
        const socket = link.socket;
        if (!socket || socket.closed) {
          link.verified = false;
          link.watchdogFailures = 0;
          const state = linkStatusRef.current[backendId]?.state;
          if (state === 'open') patchLinkStatus(backendId, { state: 'closed' });
          // Never connected, or waiting for Connect after a re-point.
          if (!state || state === 'idle' || state === 'connecting' || !link.lastFailureRetryable) continue;
          // A scheduled reconnect keeps its jittered backoff.
          if (link.reconnectTimer) continue;
          connectBackend(backendId);
          continue;
        }
        if (!socket.ready || !link.verified) continue;
        const livenessProbe = socket;
        void sendProtocolCommand({ id: createRequestId('watchdog'), type: 'server.ping', payload: {} }, SOCKET_LIVENESS_TIMEOUT_MS, backendId)
          .then(() => {
            link.watchdogFailures = 0;
          })
          .catch(() => {
            if (link.socket !== livenessProbe) return;
            link.watchdogFailures += 1;
            if (link.watchdogFailures < SOCKET_LIVENESS_MAX_FAILURES) return;
            link.watchdogFailures = 0;
            closeSocket(backendId, false);
            patchLinkStatus(backendId, { state: 'closed' });
          });
      }
    };
    const intervalId = setInterval(tick, SOCKET_WATCHDOG_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [autoConnectEnabled, closeSocket, connectBackend, hydrated, patchLinkStatus, sendProtocolCommand]);
  // At startup every backend with a server URL connects. Backends added or
  // re-pointed later connect on Connect, or once pairing completes.
  const autoConnectStartedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || !autoConnectEnabled || autoConnectStartedRef.current) {
      return;
    }
    autoConnectStartedRef.current = true;
    for (const profile of backendConnectionsRef.current) {
      if (profile.serverUrl.trim() && (!profile.disabled || isStandbyProfile(profile)) && !linksRef.current.has(profile.id)) connectBackend(profile.id);
    }
  }, [autoConnectEnabled, connectBackend, hydrated]);
  // Pairing approved a backend: connect it once the profile carrying the new
  // credentials has been committed.
  const pairingConnectPendingRef = useRef(new Set<string>());
  useEffect(() => {
    if (!pairingConnectPendingRef.current.size) return;
    const pending = [...pairingConnectPendingRef.current];
    pairingConnectPendingRef.current.clear();
    for (const backendId of pending) {
      if (profileFor(backendId)) connectBackend(backendId);
    }
  }, [backendConnections, connectBackend]);
  const sendProtocolMessage = useCallback(
    (
      type: string,
      payload: Record<string, unknown>,
      requestId = createRequestId('msg'),
      target?: TimelineTarget,
      backendId = target?.conversationId ? backendIdForConversation(target.conversationId) : backendIdForPayload(payload),
    ) => {
      const link = linksRef.current.get(backendId);
      if (!link?.socket?.ready || !link.verified) {
        if (autoConnectEnabled && profileFor(backendId)?.serverUrl.trim() && !link?.manualDisconnect) {
          setLastError(t('sess.reconnecting'));
          connectBackend(backendId);
        } else {
          setLastError(t('sess.connectBackendFirst'));
        }
        return false;
      }

      let message: { id: string; type: string; payload: Record<string, unknown> } | null;
      try {
        message = sendRawProtocolFrame({ id: requestId, type, payload }, backendId);
      } catch (error: unknown) {
        setLastError(
          error instanceof ConnectionError ? connectionErrorText(error) : t('sess.sendFailed'),
        );
        return false;
      }
      if (!message) {
        setLastError(t('sess.connectBackendFirst'));
        return false;
      }
      return true;
    },
    [appendTimeline, autoConnectEnabled, connectBackend, sendRawProtocolFrame],
  );
  sendProtocolMessageRef.current = sendProtocolMessage;
  const updateBackendConnection = useCallback((id: string, requested: Partial<BackendConnectionProfile>) => {
    // A self-hosted deployment fixes each backend's address.
    const { serverUrl: _pinned, ...unpinned } = requested;
    const patch: Partial<BackendConnectionProfile> = platform.deployment ? unpinned : requested;
    setBackendConnections((current) => current.map((profile) => {
      if (profile.id !== id) return profile;
      const originChanged = patch.serverUrl !== undefined
        && normalizeServerUrl(profile.serverUrl) !== normalizeServerUrl(patch.serverUrl);
      // A new origin drops the device key and the transport pin unless the
      // patch sets them itself.
      return {
        ...profile,
        ...(originChanged ? UNPAIRED_TRANSPORT : {}),
        ...patch,
        updatedAt: Date.now(),
      };
    }));
  }, []);
  /** Updates app-wide preferences; changed transport fields re-point the
   * focused backend's profile (they belong to a backend, not the app). */
  const setSettings = useCallback((value: SetStateAction<ConnectionSettings>) => {
    const current = connectionRoutingRef.current;
    const next = typeof value === 'function' ? value(current) : value;
    setPreferences(next);
    const patch: Partial<BackendConnectionProfile> = {};
    if (next.serverUrl !== current.serverUrl) patch.serverUrl = next.serverUrl;
    if (next.deviceSecret !== current.deviceSecret) patch.deviceSecret = next.deviceSecret;
    if (next.tenantId !== current.tenantId) patch.tenantId = next.tenantId;
    if (next.encryptionProtocol !== current.encryptionProtocol) patch.encryptionProtocol = next.encryptionProtocol;
    if (next.encryptionPublicKey !== current.encryptionPublicKey) patch.encryptionPublicKey = next.encryptionPublicKey;
    if (next.transportVerified !== current.transportVerified) patch.transportVerified = next.transportVerified;
    const focusId = activeBackendConnectionIdRef.current;
    if (Object.keys(patch).length && profileFor(focusId)) updateBackendConnection(focusId, patch);
  }, [updateBackendConnection]);
  // Device pairing approved the device and the transport key it verified:
  // one profile update pins both, then the backend connects once the profile
  // carrying them has been committed (see the pairing effect).
  const onDevicePairingApproved = useCallback((
    profileId: string,
    credentials: Pick<BackendConnectionProfile, 'deviceSecret' | 'encryptionProtocol' | 'encryptionPublicKey' | 'transportVerified'>,
  ) => {
    updateBackendConnection(profileId, credentials);
    pairingConnectPendingRef.current.add(profileId);
  }, [updateBackendConnection]);
  const addBackendConnection = useCallback((profile?: Partial<BackendConnectionProfile>) => {
    // A self-hosted deployment fixes the backend list (its settings hide
    // the add button); stay on the first backend instead.
    if (platform.deployment) return backendConnectionsRef.current[0];
    // Device groups pick the id first, to store the history key under it.
    const id = profile?.id ?? createRequestId('backend');
    // A new backend never inherits the current device key or transport pin.
    const next: BackendConnectionProfile = { ...profileFromSettings(connectionRoutingRef.current, t('session.newBackend'), id), ...UNPAIRED_TRANSPORT, ...profile, id, createdAt: Date.now(), updatedAt: Date.now() };
    setBackendConnections((current) => [...current, next]);
    return next;
  }, []);
  /** Files what this app keeps per profile under `toId`, a profile of the
   * same daemon as `fromId`: workspaces and conversations (one copy of each
   * id the daemon issued), provider model preferences, and saved SSH
   * passwords (copied; `fromId` keeps its own). */
  const fileProfileRecordsUnder = useCallback((fromId: string, toId: string) => {
    const moved = moveBackendRecords({
      workspaces: stores.workspaces.get(),
      conversations: stores.conversations.get(),
      tombstones: stores.workspaceTombstones.get(),
    }, fromId, toId);
    setWorkspaces(moved.workspaces);
    setConversations(moved.conversations);
    setWorkspaceTombstones(moved.tombstones);
    const keptConversationId = moved.conversationIds.get(activeConversationRef.current);
    if (keptConversationId) setActiveConversationId(keptConversationId);
    setNoneBackendSelection((current) => (current === fromId ? toId : current));
    setProviderModelPreferences((current) => {
      const next = moveProfileKeyedEntries(current, fromId, toId);
      providerModelPreferencesRef.current = next;
      return next;
    });
    const target = profileFor(toId);
    if (!target) return;
    void backendApi(target).listSshHosts()
      .then(({ hosts }) => copySshPasswords(fromId, toId, hosts.map((host) => host.alias)))
      .catch((error: unknown) => {
        console.warn('saved SSH passwords were not copied to the backend profile now holding them', error);
      });
  }, []);
  /** Drops the records filed under removed backend `fromId` from this device. */
  const dropProfileRecords = useCallback((fromId: string) => {
    const dropped = dropBackendRecords({
      workspaces: stores.workspaces.get(),
      conversations: stores.conversations.get(),
      tombstones: stores.workspaceTombstones.get(),
    }, (backendId) => backendId === fromId);
    setWorkspaces(dropped.workspaces);
    setConversations(dropped.conversations);
    setWorkspaceTombstones(dropped.tombstones);
    stores.timeline.removeConversations(dropped.conversationIds);
    const activeDropped = stores.workspaces.get().some((workspace) => workspace.id === activeWorkspaceRef.current && workspace.backendConnectionId === fromId);
    if (activeDropped || dropped.conversationIds.has(activeConversationRef.current)) {
      const next = dropped.workspaces[0];
      setActiveWorkspaceId(next?.id ?? '');
      setActiveConversationId(dropped.conversations.find((conversation) => conversation.workspaceId === next?.id)?.id ?? '');
    }
    setNoneBackendSelection((current) => (current === fromId ? '' : current));
  }, []);
  /** The workspaces this device drops when the backend profiles `ids` are
   * removed: those of each one no remaining profile of its daemon takes
   * over. */
  const workspacesLostWithBackends = useCallback((ids: readonly string[]) => {
    const removed = new Set(ids);
    const profiles = backendConnectionsRef.current;
    const lost = new Set(ids.filter((id) => !backendRemovalHeir(profiles.filter((profile) => profile.id === id || !removed.has(profile.id)), id)));
    return stores.workspaces.get().filter((workspace) => lost.has(workspace.backendConnectionId ?? '') && !isNoneWorkspaceId(workspace.id));
  }, []);
  /** Removes a backend profile: its connection closes, and its device key
   * and history keys are forgotten. The last backend cannot be removed. */
  const removeBackendConnection = useCallback((id: string) => {
    const profiles = backendConnectionsRef.current;
    if (platform.deployment || profiles.length <= 1 || !profiles.some((profile) => profile.id === id)) return;
    // Another profile of the same daemon (enabled first, else the group
    // standby that takes the data back) keeps what was filed under this one;
    // without one, its workspaces and conversations leave this device (the
    // daemon keeps them).
    const heir = backendRemovalHeir(profiles, id);
    if (heir) fileProfileRecordsUnder(id, heir.id);
    else dropProfileRecords(id);
    closeSocket(id, true);
    linksRef.current.get(id)?.commands.dispose();
    linksRef.current.delete(id);
    readReportersRef.current.get(id)?.dispose();
    readReportersRef.current.delete(id);
    configureKanbanSync(id, null);
    setLinkStatusByBackend(({ [id]: _removed, ...rest }) => rest);
    setV2ConversationsByBackend(({ [id]: _removed, ...rest }) => rest);
    setDirectorySyncByBackend(({ [id]: _removed, ...rest }) => rest);
    void removeSecret(`${DEVICE_SECRET_STORAGE_KEY}.${id}`).catch((error) => {
      setLastError(error instanceof Error ? error.message : t('sess.credentialClearFailed'));
    });
    void historyTailCache?.forgetBackend(id);
    void historyEncryptionRef.current?.forgetBackend(id).catch((error: unknown) => {
      setLastError(error instanceof Error ? error.message : t('history.keyFailed'));
    });
    setBackendConnections((current) => current.filter((profile) => profile.id !== id));
  }, [closeSocket, dropProfileRecords, fileProfileRecordsUnder]);
  /** Hands backend `loserId` over to `winnerId`, a profile of the same
   * daemon (its IPC connection, say): the loser disconnects and stays
   * disabled, the winner is enabled and connects, and the loser's workspaces
   * and conversations move to the winner, so the ids the daemon issued are
   * listed once. The loser keeps its device key and history key, so the
   * swap can be undone the same way. */
  const replaceBackendConnection = useCallback((loserId: string, winnerId: string) => {
    const profiles = backendConnectionsRef.current;
    const winner = profiles.find((profile) => profile.id === winnerId);
    if (loserId === winnerId || !winner || !profiles.some((profile) => profile.id === loserId)) return;
    // Drop the loser's link first: workspace saves only reach linked
    // backends, so its emptied scope is never pushed to the daemon.
    closeSocket(loserId, true);
    linksRef.current.get(loserId)?.commands.dispose();
    linksRef.current.delete(loserId);
    configureKanbanSync(loserId, null);
    setLinkStatusByBackend(({ [loserId]: _removed, ...rest }) => rest);
    setV2ConversationsByBackend(({ [loserId]: _removed, ...rest }) => rest);
    setDirectorySyncByBackend(({ [loserId]: _removed, ...rest }) => rest);
    fileProfileRecordsUnder(loserId, winnerId);
    setBackendConnections((current) => current.map((profile) => {
      if (profile.id === loserId) return { ...profile, disabled: true, updatedAt: Date.now() };
      if (profile.id === winnerId && profile.disabled) {
        const { disabled: _disabled, ...enabled } = profile;
        return { ...enabled, updatedAt: Date.now() };
      }
      return profile;
    }));
    if (winner.disabled) pairingConnectPendingRef.current.add(winnerId);
    // A group node keeps its link as the standby that holds this device in
    // the group; only its data moved.
    if (profiles.find((profile) => profile.id === loserId)?.mesh) pairingConnectPendingRef.current.add(loserId);
  }, [closeSocket, fileProfileRecordsUnder]);
  /** A standby group node profile whose IPC profile is gone carries its
   * daemon's data again: it is enabled and reconnects as a full backend. */
  const resumeStandbyConnection = useCallback((id: string) => {
    if (!isStandbyProfile(profileFor(id))) return;
    // The records an IPC profile of this daemon took over (it was swapped
    // out, so it stays disabled) come back with the data.
    for (const ipc of sameDaemonProfiles(backendConnectionsRef.current, id)) {
      if (ipc.disabled && isIpcServerUrl(ipc.serverUrl)) fileProfileRecordsUnder(ipc.id, id);
    }
    setBackendConnections((current) => current.map((profile) => {
      if (profile.id !== id) return profile;
      const { disabled: _disabled, ...enabled } = profile;
      return { ...enabled, updatedAt: Date.now() };
    }));
    pairingConnectPendingRef.current.add(id);
  }, [fileProfileRecordsUnder]);
  // Device groups: one profile per node of each group, kept in step with
  // the group's roster (useMeshGroups). Keyed by content so health probes
  // do not re-run its effects.
  const meshLinksKey = JSON.stringify(backendConnections.map((profile) => {
    const status = linkStatusByBackend[profile.id];
    return [profile.id, status?.state ?? 'idle', status?.serverVersion ? status.serverVersion.mesh === 1 : null, status?.serverVersion?.meshHub === true];
  }));
  const meshLinks = useMemo(() => Object.fromEntries(
    (JSON.parse(meshLinksKey) as [string, MeshLink['state'], boolean | null, boolean][]).map(([backendId, state, mesh, hub]) => [
      backendId, { state, mesh: mesh ?? undefined, ...(hub ? { hub } : {}) },
    ]),
  ), [meshLinksKey]);
  const meshGroups = useMeshGroups({
    hydrated,
    profiles: backendConnections,
    links: meshLinks,
    send: (profileId, frame, timeoutMs) => sendProtocolCommand({ id: createRequestId('mesh'), ...frame }, timeoutMs, profileId),
    addProfile: (profile) => { addBackendConnection(profile); },
    updateProfile: updateBackendConnection,
    removeProfile: removeBackendConnection,
    approveCredentials: onDevicePairingApproved,
    history: {
      authorizeDevice: async (profileId, deviceId, historyKey) => { await historyEncryptionRef.current?.authorizeDevice(profileId, deviceId, historyKey); },
    },
    deviceName: platform.productName,
    onNotice: (notice) => {
      if (notice.kind === 'removed') {
        toast.warning(t('mesh.removedNotice', { name: notice.groupName }));
        return;
      }
      toast.info(t('mesh.joinRequestedNotice', { name: notice.request.deviceName, group: notice.request.groupName }), {
        description: t('mesh.joinRequestedCode', { code: notice.request.verificationCode }),
        timeout: 0,
        actionProps: { children: t('mesh.review'), onPress: () => openPanel('MeshGroups') },
      });
    },
  });
  meshGroupsRef.current = meshGroups;

  return {
    addBackendConnection,
    connect,
    connectBackend,
    controlConversation,
    conversationWarmSentAtRef,
    disconnect,
    historyEncryption,
    linkStatusRef,
    meshGroups,
    onDevicePairingApproved,
    pushSystem,
    removeBackendConnection,
    replaceBackendConnection,
    resumeStandbyConnection,
    sendProtocolCommand,
    sendRawProtocolFrame,
    setSettings,
    subscribeV2Conversation,
    unsubscribeV2Conversation,
    updateBackendConnection,
    watchAgentBrowser,
    workspacesLostWithBackends,
  };
}

export type BackendTransport = ReturnType<typeof useBackendTransport>;
