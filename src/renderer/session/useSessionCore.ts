import { type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ConversationStores, createConversationStores } from './conversationStore';
import { useWorkbenchSharing } from './useWorkbenchSharing';
import { useSmartWorkMode } from './smartWorkMode';
import { useCompletionNotifications } from './completionNotifications';
import type { AgentBrowserFrame } from '@todex/protocol/agentDesktop';
import { type BackendContinuation, type BackendLink, type BackendLinkStatus, type BackendPrepareGate, type BackendPrepareProgress, type BackendWakeGate, CONVERSATION_LIST_IDLE_POLL_MS, CONVERSATION_LIST_POLL_MS, CONVERSATION_LIST_UPDATE_DEBOUNCE_MS, type DiscoveryProgress, EMPTY_PROVIDER_COMMANDS, EMPTY_PROVIDER_MODELS, EMPTY_PROVIDER_MODELS_META, EMPTY_PROVIDERS, emptyDiscoveryProgress, IDLE_BACKEND_LINK, LEGACY_QUEUED_FOLLOW_UPS_KEY, LEGACY_RATE_LIMITS_KEY, NO_PINNED_CONVERSATIONS, type PinnedConversations, type ProviderModelCatalog, type ProviderModelMetaCatalog, sameIdList, type SubmissionDraft } from './sessionInternals';
import { type ProtocolCommand, ProtocolCommandError, ProtocolCommands } from './protocolCommands';
import { LiveTranscripts } from './liveTranscripts';
import { type AgentPreset, type ContextCompactionState, contextCompactionStatus, type ConversationEvent, type ConversationManifest, type ConversationReplay, type MemoryEntry, type PermissionMode, type ProviderCommandDescriptor, type ProviderCommandsResponse, type ProviderDescriptor, type ProviderKind, type ProviderModelDescriptor, type ProviderModelsResponse, type SubagentRun } from '@todex/protocol/v2';
import { type SendProtocolMessageFn, useTerminalSessions } from './terminal/useTerminalSessions';
import { backendApi, type ComposerAttachmentDraft, type ComposerSelection, type ConversationContextUsage, conversationPermissionMode, type ConversationRecord, DEFAULT_COMPOSER_SELECTION, defaultSettings, type EarlierHistoryStatus, EXPERIMENTAL_FEATURE_DEFAULTS, type ExperimentalFeatureSettings, type GitDiffState, isNoneWorkspaceId, isPrivateConversation, isReadOnlyConversation, mergeManifestConversations, mergeModelCatalog, type PendingJsonSave, type PendingSocketFrame, providerModelPreferenceKey, type ProviderModelPreferences, type QueuedChatSubmission, resolveProviderModel, resolveProviderReasoningEffort, type SelectedSkillAttachment, settingsFromProfile, type TerminalClientState, type TimelineEntry, type UsageRecord, type WorkspaceMentionHistory } from './helpers';
import { ConnectionSettings, createRequestId, ServerEvent, WorkspaceRecord } from '@todex/protocol/todex';
import type { BackendConnectionProfile } from './backendColors';
import { conversationReadFrame, ReadReporter, readSequenceOf } from '@todex/protocol/readPositions';
import { t } from '../i18n';
import { ownerBackendId, resolveNoWorkspaceBackendId } from './backendRouting';
import type { HistoryEncryptionSession } from './useHistoryEncryption';
import type { MeshGroupsSession } from './useMeshGroups';
import { historyTailCache } from './historyCache';
import { useStoreSelector } from './store/createStore';
import { platform } from '../platform';
import type { SentAttachmentRecord } from './sentAttachments';
import { PiExtensionEffects } from './piExtensionEffects';
import type { ConversationRuntime, ExtensionEditorRequest, FollowUpQueueState } from '@todex/protocol/conversationRuntime';
import type { ProviderCommandCatalog } from './providerCommands';
import { CompanionCatalogCache } from './companionCatalogCache';
import { agentCallChildrenByParent } from './sidebarAgentCalls';
import type { CatalogState } from '../screens/CapabilitiesPanel';
import { type ClaudeRegionBlock, claudeRegionCapability, claudeRegionError } from './claudeRegion';
import type { AgentCallSession } from '@todex/protocol/agentCalling';
import { type ConversationOpenStatus, ConversationRecovery } from './conversationRecovery';
import type { TurnOutline } from '@todex/protocol/turnOutline';
import { ConversationEventBatcher } from '@todex/protocol/frameBatch';
import { ManifestEpochs } from './workspaceDirectorySync';
import { type LegacyFollowUps, restoreQueuedFollowUps } from './queuedFollowUps';
import { loadJson, saveJson } from '../lib/storage';
import type { OpenPanelFn } from './sessionInternals';

export function useSessionCore(openPanel: OpenPanelFn) {
  // Session state outside React: high-frequency conversation state and the
  // records code reads synchronously (see conversationStore.ts).
  const storesRef = useRef<ConversationStores | null>(null);
  if (!storesRef.current) storesRef.current = createConversationStores();
  const stores = storesRef.current;
  const workbenchSharingState = useWorkbenchSharing();
  const smartWorkModeState = useSmartWorkMode();
  const smartWorkModeRef = useRef(smartWorkModeState.smartWorkMode);
  smartWorkModeRef.current = smartWorkModeState.smartWorkMode;
  /** Smart conversations warned once each about a configured plan skill
   * the catalog does not list (`conversationId\nskill`). */
  const smartSkillWarningsRef = useRef(new Set<string>());
  const completionNotificationsState = useCompletionNotifications();
  /** Live agent browser views: conversation → frame listeners. The socket
   * watches a conversation while it has listeners (re-sent on reconnect). */
  const agentBrowserWatchersRef = useRef(new Map<string, Set<(frame: AgentBrowserFrame) => void>>());
  // Every backend profile's connection, by profile id.
  const linksRef = useRef(new Map<string, BackendLink>());
  // Set during render so links created earlier send through the current code.
  const rawProtocolSenderRef = useRef<(backendId: string, message: ProtocolCommand) => boolean>(() => false);
  const linkFor = (backendId: string): BackendLink => {
    let link = linksRef.current.get(backendId);
    if (!link) {
      link = {
        socket: null, attempt: null, verified: false, transportFailure: false, generation: 0,
        commands: new ProtocolCommands((message) => rawProtocolSenderRef.current(backendId, message)),
        subscriptions: new Set(), pendingSubscribes: new Map(), reconnectAttempt: 0, backlogStreak: null,
        reconnectTimer: null, watchdogFailures: 0, manualDisconnect: false, lastFailureRetryable: true,
        readyWait: null, healthProbeSeq: 0, workspaceReady: false, workspaceSyncTimer: null, pendingFrames: 0,
      };
      linksRef.current.set(backendId, link);
    }
    return link;
  };
  useEffect(() => () => {
    for (const link of linksRef.current.values()) link.commands.dispose();
  }, []);
  const activeWorkspaceRef = useRef('');
  const activeConversationRef = useRef('');
  // Conversations shown beside the main one (workbench side chats). Each pin
  // keeps its conversation open, subscribed and in memory like the active
  // one; a visible pin also marks it read and keeps its notifications quiet.
  // Pins are counted per caller, so two views of one conversation unpin
  // independently.
  const conversationPinsRef = useRef(new Map<number, { conversationId: string; visible: boolean }>());
  const nextConversationPinRef = useRef(0);
  const [pinnedConversations, setPinnedConversations] = useState<PinnedConversations>(NO_PINNED_CONVERSATIONS);
  const publishConversationPins = useCallback(() => {
    const ids = new Set<string>();
    const visible = new Set<string>();
    for (const pin of conversationPinsRef.current.values()) {
      ids.add(pin.conversationId);
      if (pin.visible) visible.add(pin.conversationId);
    }
    const next = { ids: [...ids].sort(), visibleIds: [...visible].sort() };
    setPinnedConversations((current) => (
      sameIdList(current.ids, next.ids) && sameIdList(current.visibleIds, next.visibleIds) ? current : next
    ));
  }, []);
  /** Keeps `conversationId` live while it is shown outside the main view;
   * returns the function that releases this pin. */
  const pinConversation = useCallback((conversationId: string, visible: boolean) => {
    const token = ++nextConversationPinRef.current;
    conversationPinsRef.current.set(token, { conversationId, visible });
    publishConversationPins();
    return () => {
      if (conversationPinsRef.current.delete(token)) publishConversationPins();
    };
  }, [publishConversationPins]);
  const isConversationPinned = useCallback((conversationId: string, visibleOnly = false) => {
    for (const pin of conversationPinsRef.current.values()) {
      if (pin.conversationId === conversationId && (!visibleOnly || pin.visible)) return true;
    }
    return false;
  }, []);
  // Side conversations reading another conversation through a live file.
  const [liveTranscripts] = useState(() => new LiveTranscripts());
  // Whether the main ChatPanel is visible and unobstructed on screen. Starts
  // false so mounting on Home never marks the restored activeConversationId
  // read before App reports its visibility.
  const mainChatVisibleRef = useRef(false);
  const [mainChatVisible, setMainChatVisibleState] = useState(false);
  const setMainChatVisible = useCallback((visible: boolean) => {
    mainChatVisibleRef.current = visible;
    setMainChatVisibleState(visible);
  }, []);
  /** Whether the user is looking at `localId` right now: the main view (when
   * actually on screen) or a visible side view, in a focused, visible window. */
  const isViewingConversation = useCallback((localId: string) => (
    ((mainChatVisibleRef.current && activeConversationRef.current === localId) || isConversationPinned(localId, true))
    && document.visibilityState === 'visible'
    && document.hasFocus()
  ), [isConversationPinned]);
  const v2ProvidersRef = useRef<ProviderDescriptor[]>([]);
  const turnIdsRef = useRef<Record<string, string>>({});
  const thinkingConversationsRef = useRef<Record<string, boolean>>({});
  const backendWakeGateRef = useRef<BackendWakeGate | null>(null);
  const setBackendWakeGate = useCallback((gate: BackendWakeGate | null) => {
    backendWakeGateRef.current = gate;
  }, []);
  const backendPrepareGateRef = useRef<BackendPrepareGate | null>(null);
  const setBackendPrepareGate = useCallback((gate: BackendPrepareGate | null) => {
    backendPrepareGateRef.current = gate;
  }, []);
  const sendProtocolMessageRef = useRef<SendProtocolMessageFn>(() => false);
  const terminalByIdRef = useRef<Record<string, TerminalClientState>>({});
  const noteTerminalReplayRef = useRef<(backendId: string, replay: boolean) => void>(() => {});
  const noteTerminalFeaturesRef = useRef<(backendId: string, features: { snapshot: boolean; flow: boolean }) => void>(() => {});
  const providerModelPreferencesRef = useRef<ProviderModelPreferences>({});
  const providerModelsByBackendRef = useRef<Record<string, ProviderModelCatalog>>({});
  const pendingV2ConversationCreatesRef = useRef(new Map<string, Promise<ConversationRecord | null>>());
  const pendingV2FirstPromptsRef = useRef(new Set<string>());
  const pendingV2SubmissionsRef = useRef(new Map<string, SubmissionDraft & {
    requestId: string;
    turnId?: string;
    composerDraft?: SubmissionDraft;
    phase: 'sending' | 'running' | 'unknown';
  }>());
  const backendContinuationsRef = useRef(new Map<string, BackendContinuation>());
  /** Work the session still owes a conversation: a turn shown as running, a
   * prompt awaiting its turn, or a queued message waiting for the
   * conversation's backend id. */
  const conversationHasPendingWork = (localId: string) => thinkingConversationsRef.current[localId] === true
    || pendingV2SubmissionsRef.current.has(localId)
    || (heldFollowUpsRef.current.get(localId)?.length ?? 0) > 0;
  // Set during render (like rawProtocolSenderRef) so earlier effects can reach it.
  const subscribeV2ConversationRef = useRef<(v2ConversationId: string, options?: { afterSequence?: number; limit?: number }) => boolean>(() => false);
  const pendingJsonSavesRef = useRef(new Map<string, PendingJsonSave>());
  const pendingServerEventsRef = useRef<ServerEvent[]>([]);
  const pendingServerEventFrameRef = useRef<number | null>(null);
  const pendingSocketFramesRef = useRef<PendingSocketFrame[]>([]);
  const pendingSocketFrameDrainRef = useRef<number | null>(null);
  const capabilityWorkspaceRef = useRef('');
  // Discovery progress for the current backend + workspace. Effects re-run
  // on reconnect and only query providers that neither succeeded nor are
  // still in flight, so one failed probe (for example during a daemon
  // restart) recovers without re-querying every provider. Results are dropped
  // only when the scope object is replaced, not when an effect re-runs.
  const modelDiscoveryRef = useRef<DiscoveryProgress>(emptyDiscoveryProgress(''));
  const [modelDiscoveryNonce, setModelDiscoveryNonce] = useState(0);
  const commandDiscoveryRef = useRef<DiscoveryProgress>(emptyDiscoveryProgress(''));
  const capabilityRetryEpochRef = useRef(0);
  // Backends whose own sync just wrote the workspace list: their next save
  // would only echo it back.
  const workspaceBackendSkipNextSaveRef = useRef(new Set<string>());
  const workspaceMissingNotifiedRef = useRef(new Set<string>());
  const [hydrated, setHydrated] = useState(false);
  // A fresh install waits for the first Connect; afterwards every backend
  // with a server URL connects on its own.
  const [autoConnectEnabled, setAutoConnectEnabled] = useState(false);
  // App-wide preferences. Their transport fields only seed the first backend
  // profile of an older install; `settings` below carries the focused
  // backend's transport instead.
  const [preferences, setPreferences] = useState<ConnectionSettings>(defaultSettings);
  const [backendConnections, setBackendConnections] = useState<BackendConnectionProfile[]>([]);
  const backendConnectionsRef = useRef(backendConnections);
  backendConnectionsRef.current = backendConnections;
  // The sidebar lists None once per backend; this is the row last picked.
  const [noneBackendSelection, setNoneBackendSelection] = useState('');
  const noWorkspaceBackendIdRef = useRef('');
  const [linkStatusByBackend, setLinkStatusByBackend] = useState<Record<string, BackendLinkStatus>>({});
  /** Backends whose `/v2/version` reports `readSync` (TodeX_backend
   * docs/API.md "已读位置"): their conversations share one read position
   * across the owner's devices. Kept while a backend is unreachable, so its
   * status dots do not fall back to this device's own read times. */
  const [readSyncBackends, setReadSyncBackends] = useState<Record<string, boolean>>({});
  const readSyncBackendsRef = useRef(readSyncBackends);
  readSyncBackendsRef.current = readSyncBackends;
  /** Backends whose `/v2/version` reports `checkpoints`: they snapshot the
   * workspace after each turn, so a reply can be rolled back to. */
  const [checkpointBackends, setCheckpointBackends] = useState<Record<string, boolean>>({});
  const checkpointBackendsRef = useRef(checkpointBackends);
  checkpointBackendsRef.current = checkpointBackends;
  /** Turns with a workspace checkpoint, by local conversation id; loaded for
   * the open conversation and after each `checkpoint.*` event. */
  const [checkpointTurns, setCheckpointTurns] = useState<Record<string, readonly string[]>>({});
  const loadCheckpointsRef = useRef<(conversationId: string) => void>(() => {});
  /** Reports this device's read positions, one reporter per backend. */
  const readReportersRef = useRef(new Map<string, ReadReporter>());
  useEffect(() => () => {
    for (const reporter of readReportersRef.current.values()) reporter.dispose();
  }, []);
  const patchLinkStatus = useCallback((backendId: string, patch: Partial<BackendLinkStatus> | ((current: BackendLinkStatus) => Partial<BackendLinkStatus>)) => {
    setLinkStatusByBackend((current) => {
      const previous = current[backendId] ?? IDLE_BACKEND_LINK;
      const changes = typeof patch === 'function' ? patch(previous) : patch;
      const next = { ...previous, ...changes };
      if ((Object.keys(next) as (keyof BackendLinkStatus)[]).every((key) => next[key] === previous[key])) return current;
      return { ...current, [backendId]: next };
    });
  }, []);
  const profileFor = (backendId: string) => backendConnectionsRef.current.find((item) => item.id === backendId);
  // History reads follow the backend that owns the conversation, so a load
  // still in flight when the user switches away keeps reading the right
  // journal, and the next visit continues from where it stopped.
  const v2ApiForConversation = useCallback((conversationId: string) => {
    const profile = profileFor(backendIdForConversation(conversationId));
    // A removed backend's history is not read from another backend.
    if (!profile) throw new Error(t('sidebar.backendRemoved'));
    return backendApi(profile, { historyEncryption: true });
  }, []);
  /** Whether a backend conversation id belongs to a private conversation,
   * which the on-device history cache never stores. */
  function isPrivateBackendConversation(v2ConversationId: string): boolean {
    return stores.conversations.get().some((item) => item.v2ConversationId === v2ConversationId && isPrivateConversation(item));
  }
  /** Backend profile owning a conversation (the no-workspace backend for an
   * untagged None-workspace draft). */
  function backendIdForConversation(conversationId: string): string {
    const conversation = stores.conversations.get().find((item) => item.v2ConversationId === conversationId || item.id === conversationId);
    const workspace = stores.workspaces.get().find((item) => item.id === conversation?.workspaceId);
    return ownerBackendId(conversation, workspace, noWorkspaceBackendIdRef.current);
  }
  const sendProtocolCommandRef = useRef<(message: ProtocolCommand, timeoutMs?: number, backendId?: string) => Promise<Record<string, unknown>>>(
    (message) => Promise.reject(new ProtocolCommandError(t('sidebar.backendRemoved'), 'not-sent', message.id)),
  );
  function readReporterFor(backendId: string): ReadReporter {
    let reporter = readReportersRef.current.get(backendId);
    if (!reporter) {
      reporter = new ReadReporter({
        send: (conversationId, sequence) => sendProtocolCommandRef.current(
          { id: createRequestId('read'), ...conversationReadFrame(conversationId, sequence) }, 15_000, backendId,
        ),
        // Best effort: the next mark sends the position again.
        onError: (error) => console.warn('conversation.read failed', error instanceof Error ? error.message : error),
      });
      // Seed server-confirmed read positions already received in manifests so
      // removing the optimistic UI gate in `reportConversationRead` does not
      // trigger redundant initial marks while still retrying failed sends.
      const manifests = v2ConversationsByBackendRef.current[backendId];
      if (manifests) {
        for (const manifest of manifests) reporter.learn(manifest.id, readSequenceOf(manifest.readSequence));
      }
      readReportersRef.current.set(backendId, reporter);
    }
    return reporter;
  }
  /** Backend a protocol frame is for, read from what it addresses: a
   * conversation, a codex session, a workspace or a terminal. Anything else
   * goes to the focused backend. */
  function backendIdForPayload(payload: Record<string, unknown> | undefined): string {
    const text = (key: string) => (typeof payload?.[key] === 'string' ? payload[key] as string : '');
    const conversationId = text('conversationId');
    if (conversationId) return backendIdForConversation(conversationId);
    const sessionId = text('codexSessionId') || text('sessionId');
    if (sessionId) {
      const conversation = stores.conversations.get().find((item) => item.sessionId === sessionId);
      if (conversation) return backendIdForConversation(conversation.id);
      const workspace = stores.workspaces.get().find((item) => item.sessionId === sessionId);
      if (workspace) return ownerBackendId(null, workspace, noWorkspaceBackendIdRef.current);
    }
    const terminal = terminalByIdRef.current[text('terminalId')];
    if (terminal?.backendConnectionId) return terminal.backendConnectionId;
    const workspace = stores.workspaces.get().find((item) => item.id === text('workspaceId'));
    if (workspace) return ownerBackendId(null, workspace, noWorkspaceBackendIdRef.current);
    return activeBackendConnectionIdRef.current;
  }
  // End-to-end encrypted history: every page is decrypted before it reaches
  // the projection (set once the hook below has run).
  const historyEncryptionRef = useRef<HistoryEncryptionSession | null>(null);
  const meshGroupsRef = useRef<MeshGroupsSession | null>(null);
  const withDecryptedTitles = (backendId: string, manifests: ConversationManifest[]) =>
    historyEncryptionRef.current?.withDecryptedTitles(backendId, manifests) ?? manifests;
  const withDecryptedManifest = async (backendId: string, manifest: ConversationManifest): Promise<ConversationManifest> =>
    (await historyEncryptionRef.current?.withDecryptedTitle(backendId, manifest)) ?? manifest;
  /** `capture` hands a summary page's ciphertext to the history cache:
   * `start` begins a conversation's cached tail (a lazy window), `extend`
   * only grows one already captured. */
  const decryptedHistoryReplay = useCallback(async <P extends ConversationReplay>(conversationId: string, page: Promise<P>, detail: 'summary' | 'full', capture?: 'start' | 'extend'): Promise<P> => {
    const history = historyEncryptionRef.current;
    const result = await page;
    if (capture && detail === 'summary' && !isPrivateBackendConversation(conversationId)) {
      historyTailCache?.capture(backendIdForConversation(conversationId), conversationId, result.events, result.frames, { start: capture === 'start' });
    }
    return history ? history.decryptPage(backendIdForConversation(conversationId), conversationId, result, detail) : result;
  }, []);
  // Records live in the session stores (read and written synchronously);
  // the hook re-renders when they change.
  const workspaces = useStoreSelector(stores.workspaces, (value) => value);
  const setWorkspaces = stores.workspaces.set;
  const workspaceTombstones = useStoreSelector(stores.workspaceTombstones, (value) => value);
  const setWorkspaceTombstones = stores.workspaceTombstones.set;
  const conversations = useStoreSelector(stores.conversations, (value) => value);
  const setConversations = stores.conversations.set;
  const [directorySyncByBackend, setDirectorySyncByBackend] = useState<Record<string, 'loading' | 'ready' | 'error'>>({});
  const [activeWorkspaceId, setActiveWorkspaceId] = useState('');
  const [activeConversationId, setActiveConversationId] = useState('');
  const activeConversationRecord = conversations.find((item) => item.id === activeConversationId);
  // The None backend in view: the backend of the open None conversation,
  // else the None row last picked, else the first backend added that is not
  // a container (containers get no None row). New None conversations and
  // untagged None drafts belong to it.
  const enabledBackendConnections = useMemo(() => backendConnections.filter((profile) => !profile.disabled), [backendConnections]);
  const containerProfileIds = platform.containers.useProfileIds();
  const firstHostBackendId = useMemo(() => resolveNoWorkspaceBackendId(
    enabledBackendConnections.filter((profile) => !platform.containers.isContainerProfile(profile, containerProfileIds)),
  ), [containerProfileIds, enabledBackendConnections]);
  const noWorkspaceBackendId = resolveNoWorkspaceBackendId(
    enabledBackendConnections,
    isNoneWorkspaceId(activeConversationRecord?.workspaceId) ? activeConversationRecord?.backendConnectionId : null,
    noneBackendSelection,
    firstHostBackendId,
  );
  noWorkspaceBackendIdRef.current = noWorkspaceBackendId;
  // The focused backend serves the visible conversation (or workspace). It
  // only decides what the UI shows and where workspace-less panels act;
  // every backend stays connected regardless.
  const activeBackendConnectionId = ownerBackendId(
    activeConversationRecord,
    workspaces.find((item) => item.id === activeWorkspaceId),
    noWorkspaceBackendId,
  ) || (platform.deployment ? backendConnections[0]?.id : '') || 'default-backend';
  const activeBackendConnectionIdRef = useRef(activeBackendConnectionId);
  activeBackendConnectionIdRef.current = activeBackendConnectionId;
  const focusProfile = backendConnections.find((item) => item.id === activeBackendConnectionId);
  // Preferences plus the focused backend's transport, for everything that
  // talks to "the current backend" (discovery, panels, file pickers).
  const settings = useMemo(
    () => (focusProfile ? settingsFromProfile(focusProfile, preferences) : preferences),
    [focusProfile, preferences],
  );
  // The same for every backend, for panels that act on a backend picked
  // there rather than the focused one.
  const settingsByBackend = useMemo(() => {
    const map: Record<string, ConnectionSettings> = {};
    for (const profile of backendConnections) map[profile.id] = settingsFromProfile(profile, preferences);
    return map;
  }, [backendConnections, preferences]);
  const settingsForBackend = useCallback((backendId: string) => settingsByBackend[backendId] ?? settings, [settings, settingsByBackend]);
  const connectionRoutingRef = useRef(settings);
  connectionRoutingRef.current = settings;
  const focusLink = linkStatusByBackend[activeBackendConnectionId] ?? IDLE_BACKEND_LINK;
  const connectionState = focusLink.state;
  const connectionEpoch = focusLink.epoch;
  const connectionHealth = focusLink.health;
  const serverVersion = focusLink.serverVersion;
  const backendStarting = focusLink.starting;
  const [lastError, setLastErrorState] = useState('');
  // The same failure reported again within two seconds (retries, parallel
  // requests) is shown once.
  const lastErrorDedupeRef = useRef({ message: '', at: 0 });
  const setLastError = useCallback((value: string | ((current: string) => string)) => {
    setLastErrorState((current) => {
      const next = typeof value === 'function' ? value(current) : value;
      if (!next) return '';
      const now = Date.now();
      if (next === lastErrorDedupeRef.current.message && now - lastErrorDedupeRef.current.at < 2000) return current;
      lastErrorDedupeRef.current = { message: next, at: now };
      return next;
    });
  }, []);
  /** Legacy plaintext conversations are read-only: writes are refused here
   * (the backend would answer HISTORY_READ_ONLY). */
  const refuseReadOnlyWrite = (conversation: ConversationRecord | null | undefined): boolean => {
    if (!isReadOnlyConversation(conversation)) return false;
    setLastError(t(conversation?.legacyCodex ? 'sess.legacyCodexReadOnly' : 'history.readOnlyError'));
    return true;
  };
  const setTimeline = stores.timeline.set;
  const setSentAttachmentRecords = stores.sentAttachments.set;
  const sentAttachmentRecordsRef = useRef<SentAttachmentRecord[]>([]);
  const [mentionHistory, setMentionHistory] = useState<WorkspaceMentionHistory[]>([]);
  const [experimentalFeatures, setExperimentalFeatures] = useState<ExperimentalFeatureSettings>(EXPERIMENTAL_FEATURE_DEFAULTS);
  // Composer text and caret change on every keystroke: they live in stores,
  // not hook state, so typing re-renders only the composer that subscribes.
  const setChatDrafts = stores.chatDrafts.set;
  // Pi extensions: notices and editor drafts their events produce, and
  // runtimes being stopped from the extension panel.
  const extensionEffectsRef = useRef(new PiExtensionEffects());
  const [pendingPluginDrafts, setPendingPluginDrafts] = useState<Record<string, ExtensionEditorRequest | undefined>>({});
  const [stoppingProviderRuntimes, setStoppingProviderRuntimes] = useState<Record<string, boolean>>({});
  const [stoppingBackgroundTasks, setStoppingBackgroundTasks] = useState<Record<string, boolean>>({});
  // Per-conversation command catalogs (Pi session commands); an epoch bump
  // after a turn refetches them.
  const [providerCommandCatalogs, setProviderCommandCatalogs] = useState<Record<string, ProviderCommandCatalog>>({});
  const [commandEpochs, setCommandEpochs] = useState<Record<string, number>>({});
  const [commandCatalogRevision, setCommandCatalogRevision] = useState(0);
  const modelCatalogCacheRef = useRef(new CompanionCatalogCache<ProviderModelsResponse>());
  const commandCatalogCacheRef = useRef(new CompanionCatalogCache<ProviderCommandsResponse>());
  const invalidateBackendCatalogs = useCallback((backendId: string) => {
    const matchBackend = (key: string) => {
      try {
        const parsed = JSON.parse(key) as unknown;
        return Array.isArray(parsed) && parsed[0] === backendId;
      } catch {
        return false;
      }
    };
    modelCatalogCacheRef.current.invalidateWhere(matchBackend);
    commandCatalogCacheRef.current.invalidateWhere(matchBackend);
    setProviderModelsMetaByBackend((current) => {
      if (!(backendId in current)) return current;
      const next = { ...current };
      delete next[backendId];
      return next;
    });
  }, []);
  const refreshProviderCommands = useCallback(() => {
    commandCatalogCacheRef.current.clear();
    commandDiscoveryRef.current.loaded.clear();
    setCommandCatalogRevision(value => value + 1);
  }, []);
  const [controlStatusByConversation, setControlStatusByConversation] = useState<Record<string, 'pending' | 'unknown' | undefined>>({});
  const controlRequestsRef = useRef(new Map<string, string>());
  const controlDraftsRef = useRef(new Map<string, { conversationId: string; text: string }>());
  // Queued messages for a conversation that has no backend id yet (its first
  // prompt is still creating it). Memory only: they are submitted to the
  // backend queue once the id exists, or handed back to the composer.
  const heldFollowUpsRef = useRef(new Map<string, QueuedChatSubmission[]>());
  const [composerAttachments, setComposerAttachments] = useState<Record<string, ComposerAttachmentDraft[]>>({});
  const setComposerSelections = stores.composerSelections.set;
  const [selectedSkills, setSelectedSkills] = useState<Record<string, SelectedSkillAttachment[]>>({});
  const [turnIds, setTurnIds] = useState<Record<string, string>>({});
  const [thinkingConversations, setThinkingConversations] = useState<Record<string, boolean>>({});
  const [gitDiffByConversation, setGitDiffByConversation] = useState<Record<string, GitDiffState>>({});
  const gitDiffByConversationRef = useRef(gitDiffByConversation);
  gitDiffByConversationRef.current = gitDiffByConversation;
  const [selectedGitRepoByWorkspace, setSelectedGitRepoByWorkspace] = useState<Record<string, string>>({});
  const terminalSessions = useTerminalSessions({
    stores,
    settings,
    settingsForBackend,
    activeBackendConnectionIdRef,
    noWorkspaceBackendIdRef,
    activeWorkspaceRef,
    activeConversationRef,
    backendWakeGateRef,
    sendProtocolMessageRef,
    setLastError,
  });
  const {
    terminalById,
    setTerminalById,
    terminalStreams,
    handleTerminalEvent,
    seedTerminalState,
    startTerminalSession,
    sendTerminalInput,
    stopTerminalSession,
    resizeTerminalSession,
    requestTerminalStatus,
    requestTerminalSnapshot,
    pauseTerminalOutput,
    openTerminalSession,
    noteTerminalReplay,
    noteTerminalFeatures,
    clearTerminalOutput,
    stopTerminalsWhere,
  } = terminalSessions;
  terminalByIdRef.current = terminalById;
  noteTerminalReplayRef.current = noteTerminalReplay;
  noteTerminalFeaturesRef.current = noteTerminalFeatures;
  // Agent, model and command catalogs are per backend: every workspace reads
  // the catalog of its own backend, and switching back does not refetch blind.
  const [v2ProvidersByBackend, setV2ProvidersByBackend] = useState<Record<string, ProviderDescriptor[]>>({});
  // Conversation manifests as each backend last listed them.
  const [v2ConversationsByBackend, setV2ConversationsByBackend] = useState<Record<string, ConversationManifest[]>>({});
  const v2ConversationsByBackendRef = useRef(v2ConversationsByBackend);
  v2ConversationsByBackendRef.current = v2ConversationsByBackend;
  const v2Conversations = useMemo(() => Object.values(v2ConversationsByBackend).flat(), [v2ConversationsByBackend]);
  // Agent Calling children as each backend last listed them. They stay out
  // of `conversations` (and of everything that lists those); the sidebar
  // shows them under their parent.
  const [agentCallChildrenByBackend, setAgentCallChildrenByBackend] = useState<Record<string, ConversationManifest[]>>({});
  const agentCallChildren = useMemo(() => agentCallChildrenByParent(Object.values(agentCallChildrenByBackend).flat()), [agentCallChildrenByBackend]);
  /** Splits a backend's full list: the children are kept for the sidebar,
   * the listed conversations returned. */
  // Agent presets by id, for the avatars of the agents they start. Loaded
  // per backend when a listed child names a preset not known yet (a minute
  // apart at most), so an old backend or a quiet one costs nothing.
  const [agentPresetsById, setAgentPresetsById] = useState<Record<string, AgentPreset>>({});
  const agentPresetsByIdRef = useRef(agentPresetsById);
  agentPresetsByIdRef.current = agentPresetsById;
  const agentPresetLoadsRef = useRef(new Map<string, number>());
  /** Loads `backendId`'s presets when one of `presetIds` is not known yet. */
  const loadAgentPresetsFor = useCallback((backendId: string, presetIds: readonly (string | undefined)[]) => {
    const missing = presetIds.some((id) => id && !agentPresetsByIdRef.current[id]);
    const last = agentPresetLoadsRef.current.get(backendId) ?? 0;
    if (!missing || Date.now() - last < 60_000) return;
    const profile = profileFor(backendId);
    if (!profile) return;
    agentPresetLoadsRef.current.set(backendId, Date.now());
    backendApi(profile).listAgentPresets()
      .then(({ presets }) => setAgentPresetsById((current) => {
        const next = { ...current };
        for (const preset of presets) next[preset.id] = preset;
        return next;
      }))
      .catch(() => undefined);
  }, []);
  const takeAgentCallChildren = useCallback((backendId: string, manifests: ConversationManifest[]): ConversationManifest[] => {
    const children = manifests.filter((manifest) => manifest.parentConversationId);
    loadAgentPresetsFor(backendId, children.map((child) => child.agentPreset?.id));
    setAgentCallChildrenByBackend((current) => {
      const previous = current[backendId] ?? [];
      const same = previous.length === children.length && previous.every((item, index) => {
        const next = children[index];
        return item.id === next.id && item.status === next.status && item.updatedAt === next.updatedAt && item.agentPreset?.name === next.agentPreset?.name;
      });
      return same ? current : { ...current, [backendId]: children };
    });
    return children.length ? manifests.filter((manifest) => !manifest.parentConversationId) : manifests;
  }, [loadAgentPresetsFor]);
  const setBackendManifests = useCallback((backendId: string, manifests: ConversationManifest[]) => {
    const reporter = readReportersRef.current.get(backendId);
    if (reporter) for (const manifest of manifests) reporter.learn(manifest.id, readSequenceOf(manifest.readSequence));
    v2ConversationsByBackendRef.current = v2ConversationsByBackendRef.current[backendId] === manifests
      ? v2ConversationsByBackendRef.current
      : { ...v2ConversationsByBackendRef.current, [backendId]: manifests };
    setV2ConversationsByBackend((current) => (current[backendId] === manifests ? current : { ...current, [backendId]: manifests }));
  }, []);
  /** A complete conversation list of a backend: cached history of the
   * conversations it no longer has goes. */
  const retainCachedHistory = (backendId: string, manifests: readonly ConversationManifest[]) => {
    void historyTailCache?.retainConversations(backendId, new Set(manifests.map((manifest) => manifest.id)));
    // The same complete list tells which private conversations died with a
    // daemon restart (set once forgetDeletedConversations exists below).
    forgetVanishedPrivateRef.current(backendId, manifests);
  };
  const forgetVanishedPrivateRef = useRef<(backendId: string, manifests: readonly ConversationManifest[]) => void>(() => undefined);
  const [capabilityCatalogs, setCapabilityCatalogs] = useState<Partial<Record<ProviderKind, CatalogState>>>({});
  const capabilityCatalogsRef = useRef(capabilityCatalogs);
  capabilityCatalogsRef.current = capabilityCatalogs;
  const [providerModelsByBackend, setProviderModelsByBackend] = useState<Record<string, ProviderModelCatalog>>({});
  const [providerModelsMetaByBackend, setProviderModelsMetaByBackend] = useState<Record<string, ProviderModelMetaCatalog>>({});
  const [providerModelPreferences, setProviderModelPreferences] = useState<ProviderModelPreferences>({});
  const [providerCommandsByBackend, setProviderCommandsByBackend] = useState<Record<string, Partial<Record<ProviderKind, ProviderCommandDescriptor[]>>>>({});
  const v2Providers = v2ProvidersByBackend[activeBackendConnectionId] ?? EMPTY_PROVIDERS;
  const v2ProvidersByBackendRef = useRef(v2ProvidersByBackend);
  v2ProvidersByBackendRef.current = v2ProvidersByBackend;
  const [claudeRegionBlock, setClaudeRegionBlock] = useState<ClaudeRegionBlock>();
  const shownClaudeRegionRequests = useRef(new Set<string>());
  const showClaudeRegionBlock = useCallback((block: ClaudeRegionBlock, backendId: string, rejectionId?: string) => {
    if (rejectionId) {
      const key = JSON.stringify([backendId, rejectionId]);
      const shown = shownClaudeRegionRequests.current;
      if (shown.has(key)) return;
      shown.add(key);
      if (shown.size > 2000) shown.delete(shown.values().next().value!);
    }
    setClaudeRegionBlock(block);
  }, []);
  const dismissClaudeRegionBlock = useCallback(() => setClaudeRegionBlock(undefined), []);
  const refuseClaudeOperation = useCallback((conversation: ConversationRecord) => {
    const backendId = backendIdForConversation(conversation.id);
    const block = claudeRegionCapability(conversation.provider, v2ProvidersByBackendRef.current[backendId]);
    if (!block) return false;
    showClaudeRegionBlock({ kind: block }, backendId);
    return true;
  }, [showClaudeRegionBlock]);
  const getConversationProviderQuota = useCallback(async (conversationId: string, provider: string) => {
    const conversation = stores.conversations.get().find(item => item.id === conversationId);
    if (!conversation || conversation.provider !== provider || refuseClaudeOperation(conversation)) return null;
    const api = v2ApiForConversation(conversationId);
    if (provider === 'claude-code') return api.getClaudeProviderQuota();
    const result = await api.getProviderQuotas();
    return result.providers?.[provider] ?? null;
  }, [refuseClaudeOperation, stores, v2ApiForConversation]);
  const reportClaudeQuotaError = useCallback((error: unknown) => {
    const block = claudeRegionError(error);
    if (block) setClaudeRegionBlock(block);
    return Boolean(block);
  }, []);
  /** Agents of the backend serving a conversation. */
  const providersForConversation = (conversation: { id: string } | null | undefined): ProviderDescriptor[] => (
    (conversation ? v2ProvidersByBackendRef.current[backendIdForConversation(conversation.id)] : undefined) ?? v2ProvidersRef.current
  );
  /** The permission mode a conversation's next prompt runs with, so the
   * composer shows exactly what is sent. A record without its own mode
   * follows the mode last chosen for its agent on its backend. */
  const resolvePermissionMode = (
    conversation: ConversationRecord | null | undefined,
    workspace: WorkspaceRecord | null | undefined,
  ): PermissionMode | null => {
    const remembered = conversation?.provider
      ? providerModelPreferencesRef.current[
        providerModelPreferenceKey(backendIdForConversation(conversation.id), conversation.provider)
      ]?.lastPermissionMode
      : undefined;
    return conversationPermissionMode(conversation, workspace, providersForConversation(conversation), remembered);
  };
  /** Fixes the permission mode of a conversation first listed by `backendId`,
   * resolved as `resolvePermissionMode` would. */
  const manifestRunModes = (
    backendId: string,
    providers: ProviderDescriptor[] = v2ProvidersByBackendRef.current[backendId] ?? [],
  ) => (record: ConversationRecord, workspace: WorkspaceRecord) => {
    const remembered = record.provider
      ? providerModelPreferencesRef.current[providerModelPreferenceKey(backendId, record.provider)]?.lastPermissionMode
      : undefined;
    const permissionMode = conversationPermissionMode(record, workspace, providers, remembered);
    return permissionMode ? { permissionMode } : {};
  };
  const providerModels = providerModelsByBackend[activeBackendConnectionId] ?? EMPTY_PROVIDER_MODELS;
  const providerModelsMeta = providerModelsMetaByBackend[activeBackendConnectionId] ?? EMPTY_PROVIDER_MODELS_META;
  const providerCommands = providerCommandsByBackend[activeBackendConnectionId] ?? EMPTY_PROVIDER_COMMANDS;
  const setBackendProviders = useCallback((backendId: string, providers: ProviderDescriptor[]) => {
    setV2ProvidersByBackend((current) => {
      const previous = current[backendId];
      // Every connection probe returns a fresh array; keeping the old one when
      // nothing changed stops a reconnect from re-running all discovery.
      if (previous === providers || (previous && JSON.stringify(previous) === JSON.stringify(providers))) return current;
      return { ...current, [backendId]: providers };
    });
  }, []);
  const [contextUsageByConversation, setContextUsageByConversation] = useState<Record<string, ConversationContextUsage>>({});
  const [compactionByConversation, setCompactionByConversation] = useState<Record<string, ContextCompactionState & { recommended?: boolean }>>({});
  const [subagentsByConversation, setSubagentsByConversation] = useState<Record<string, SubagentRun[]>>({});
  /** Child conversations each conversation's agent called (Agent Calling), by local id. */
  const [agentCallsByConversation, setAgentCallsByConversation] = useState<Record<string, AgentCallSession[]>>({});
  const [memoryEntriesByConversation, setMemoryEntriesByConversation] = useState<Record<string, MemoryEntry[]>>({});
  const [usageRecords, setUsageRecords] = useState<UsageRecord[]>([]);
  const setConversationRuntimeById = stores.runtime.set;
  const [recoveringConversations, setRecoveringConversations] = useState<Record<string, boolean>>({});
  /** Lazy history opens in flight or failed, by local conversation id; set
   * before any runtime state exists, unlike recoveringConversations. */
  const [openStatusByConversation, setOpenStatusByConversation] = useState<Record<string, ConversationOpenStatus>>({});
  // Per-conversation lazy-history flags for the chat scroll sentinel.
  const [earlierHistory, setEarlierHistory] = useState<Record<string, EarlierHistoryStatus>>({});
  /** Turn outlines by local conversation id: every prompt of the journal,
   * so the turn navigator lists turns whose history is not loaded. */
  const [turnOutlines, setTurnOutlines] = useState<Record<string, TurnOutline>>({});
  const turnOutlinesRef = useRef(turnOutlines);
  turnOutlinesRef.current = turnOutlines;
  const turnOutlineLoadsRef = useRef(new Map<string, Promise<void>>());
  const [submissionStatusByConversation, setSubmissionStatusByConversation] = useState<Record<string, 'sending' | 'running' | 'unknown' | undefined>>({});
  /** First sends held while their backend gets ready (see BackendPrepareGate), by local conversation id. */
  const [preparingByConversation, setPreparingByConversation] = useState<Record<string, BackendPrepareProgress>>({});
  /** Agents a backend lacks but installs on a conversation's first send, as the desktop reported them. */
  const [installableProvidersByBackend, setInstallableProvidersByBackend] = useState<Record<string, ProviderKind[]>>({});
  const installableProvidersByBackendRef = useRef(installableProvidersByBackend);
  installableProvidersByBackendRef.current = installableProvidersByBackend;
  const setInstallableProviders = useCallback((backendId: string, providers: ProviderKind[]) => {
    setInstallableProvidersByBackend((current) => {
      const previous = current[backendId] ?? [];
      if (previous.length === providers.length && previous.every((item, index) => item === providers[index])) return current;
      const { [backendId]: _previous, ...rest } = current;
      return providers.length ? { ...rest, [backendId]: providers } : rest;
    });
  }, []);
  const settledV2TurnsRef = useRef(new Map<string, string>());
  /** Drops per-conversation state the app rebuilds when a conversation is
   * opened again (diff text, subagent and agent-call lists, memories); with
   * `drafts`, also what only a deleted conversation can lose (composer text,
   * attachments that may hold image data). Keeps long sessions bounded. */
  const pruneConversationState = useCallback((ids: readonly string[], { drafts = false }: { drafts?: boolean } = {}) => {
    if (!ids.length) return;
    const without = <T,>(current: Record<string, T>) => {
      if (!ids.some((id) => id in current)) return current;
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    };
    setGitDiffByConversation(without);
    setSubagentsByConversation(without);
    setAgentCallsByConversation(without);
    setMemoryEntriesByConversation(without);
    if (drafts) {
      setChatDrafts(without);
      setComposerSelections(without);
      setComposerAttachments(without);
      setSelectedSkills(without);
    }
  }, [setChatDrafts]);
  // Runtime entries keep their identity until an event changes them; reuse
  // the stamped copy so chat rows stay memoized while other rows stream.
  const stampedTimelineEntriesRef = useRef(new WeakMap<TimelineEntry, TimelineEntry>());
  const stampTimelineEntry = (entry: TimelineEntry, conversationId: string) => {
    const cached = stampedTimelineEntriesRef.current.get(entry);
    if (cached?.conversationId === conversationId) return cached;
    const stamped = { ...entry, conversationId };
    stampedTimelineEntriesRef.current.set(entry, stamped);
    return stamped;
  };
  const runtimeUpdateRef = useRef<(state: ConversationRuntime, applied: ConversationEvent[], recovering: boolean, live: ReadonlySet<number>) => void>(() => {});
  const notifyTurnCompletedRef = useRef<(localId: string, state: ConversationRuntime, turnId: string) => void>(() => {});
  const conversationRecoveryRef = useRef<ConversationRecovery | null>(null);
  // History replays fetch summary events only; folded process groups fetch
  // their full sequence range back when the user expands them.
  const tailCache = historyTailCache;
  if (!conversationRecoveryRef.current) conversationRecoveryRef.current = new ConversationRecovery(
    (id, after, limit) => decryptedHistoryReplay(id, v2ApiForConversation(id).replayEvents(id, after, limit, 'summary'), 'summary', 'extend'),
    (state, applied, recovering, live) => runtimeUpdateRef.current(state, applied, recovering, live), setLastError,
    (id, before, limit) => decryptedHistoryReplay(id, v2ApiForConversation(id).replayEventsBefore(id, before, limit, 'summary'), 'summary', 'start'),
    (id, status) => {
      const localId = stores.conversations.get().find((item) => item.v2ConversationId === id || item.id === id)?.id;
      if (!localId) return;
      setOpenStatusByConversation((current) => {
        if (current[localId] === status) return current;
        const next = { ...current };
        if (status) next[localId] = status;
        else delete next[localId];
        return next;
      });
    },
    (id) => {
      const localId = stores.conversations.get().find((item) => item.v2ConversationId === id || item.id === id)?.id;
      return Boolean(localId && conversationHasPendingWork(localId));
    },
    tailCache ? {
      read: async (id) => {
        const tail = await tailCache.read(backendIdForConversation(id), id);
        if (!tail) return null;
        const events = tail.events as ConversationEvent[];
        const page = await decryptedHistoryReplay(id, Promise.resolve({
          conversationId: id, fromSequence: events[0].sequence, nextSequence: events[events.length - 1].sequence + 1,
          hasMore: false, events, frames: tail.frames,
        }), 'summary');
        return page.events;
      },
      discard: (id) => { void tailCache.discard(backendIdForConversation(id), id); },
    } : undefined,
  );
  // Realtime events project once per animation frame: a streaming burst
  // costs one runtime batch and one timeline render instead of one per delta.
  const conversationEventBatcherRef = useRef<ConversationEventBatcher<ConversationEvent> | null>(null);
  if (!conversationEventBatcherRef.current) conversationEventBatcherRef.current = new ConversationEventBatcher<ConversationEvent>(
    (conversationId, workspaceId, events) => conversationRecoveryRef.current?.receive(conversationId, workspaceId, events),
    (error) => setLastError(error instanceof Error ? error.message : t('rec.submitFailed')),
  );
  // Runtime subagent and usage arrays keep their identity until an event
  // changes them; the copies stamped with local ids are only rebuilt then.
  const projectedRuntimeListsRef = useRef(new Map<string, Pick<ConversationRuntime, 'subagents' | 'agentCalls' | 'usageRecords'>>());
  useEffect(() => {
    setCompactionByConversation((current) => {
      const next = { ...current };
      for (const [conversationId, usage] of Object.entries(contextUsageByConversation)) {
        const status = contextCompactionStatus(usage.usedTokens, usage.contextWindow);
        next[conversationId] = {
          ...next[conversationId],
          status: next[conversationId]?.status && !['idle', 'recommended'].includes(next[conversationId].status) ? next[conversationId].status : status,
          recommended: status === 'recommended',
          usedTokens: usage.usedTokens,
          contextWindow: usage.contextWindow,
          updatedAt: new Date(usage.updatedAt).toISOString(),
        };
      }
      return next;
    });
  }, [contextUsageByConversation]);
  // The transport fields of every profile; list effects restart when one
  // backend is re-pointed, re-paired, disabled or enabled.
  const backendEndpointsKey = useMemo(() => JSON.stringify(backendConnections.map((profile) => [
    profile.id, profile.serverUrl, profile.deviceSecret, profile.encryptionProtocol, profile.encryptionPublicKey, profile.transportVerified, Boolean(profile.disabled),
  ])), [backendConnections]);
  const directorySyncStatus = directorySyncByBackend[activeBackendConnectionId] ?? (hydrated ? 'ready' : 'loading');
  // A conversation list requested before a create, fork or delete on its
  // backend is stale: merging it would drop the new conversation (or bring
  // the deleted one back) until the next poll, so it is skipped.
  const manifestEpochsRef = useRef(new ManifestEpochs());
  const conversationListEtagRef = useRef(new Map<string, string>());
  const conversationListInFlightRef = useRef(new Map<string, Promise<void>>());
  const conversationListRequestSeqRef = useRef(new Map<string, number>());
  const conversationListRefreshVersionRef = useRef(new Map<string, number>());
  const conversationListUpdateTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const workspacesEtagRef = useRef(new Map<string, string>());
  const manifestEpoch = (backendId: string) => manifestEpochsRef.current.current(backendId);
  const nextConversationListRequestSeq = (backendId: string) => {
    const seq = (conversationListRequestSeqRef.current.get(backendId) ?? 0) + 1;
    conversationListRequestSeqRef.current.set(backendId, seq);
    return seq;
  };
  const bumpManifestEpoch = (backendId: string) => {
    conversationListEtagRef.current.delete(backendId);
    nextConversationListRequestSeq(backendId);
    return manifestEpochsRef.current.bump(backendId);
  };
  /** Conditional `/v2/conversations` refresh with `If-None-Match`, per-backend
   * request sequence guard, and in-flight deduplication; `304 Not Modified`
   * skips re-parsing and preserves references. Notifications arriving while a
   * request is in flight bump the per-backend refresh version so one trailing
   * conditional refresh runs after it settles. */
  const refreshConversationList = useCallback((
    backendId: string,
    options: { force?: boolean; providers?: ProviderDescriptor[]; throwOnError?: boolean } = {},
  ): Promise<void> => {
    const profile = profileFor(backendId);
    if (!profile || !profile.serverUrl.trim() || profile.disabled) return Promise.resolve();
    if (!options.force) {
      const running = conversationListInFlightRef.current.get(backendId);
      if (running) return running;
    }
    const epoch = manifestEpoch(backendId);
    const requestSeq = nextConversationListRequestSeq(backendId);
    const startedVersion = conversationListRefreshVersionRef.current.get(backendId) ?? 0;
    const ifNoneMatch = options.force ? undefined : conversationListEtagRef.current.get(backendId);
    const run = backendApi(profile)
      .listConversationsConditional({ includeChildren: true, ifNoneMatch })
      .then((listed) => {
        if (manifestEpoch(backendId) !== epoch) return;
        if (conversationListRequestSeqRef.current.get(backendId) !== requestSeq) return;
        setDirectorySyncByBackend((current) => (current[backendId] === 'ready' ? current : { ...current, [backendId]: 'ready' }));
        if (listed.notModified) {
          if (listed.etag) conversationListEtagRef.current.set(backendId, listed.etag);
          return;
        }
        if (listed.etag) conversationListEtagRef.current.set(backendId, listed.etag);
        else conversationListEtagRef.current.delete(backendId);
        // Pass the complete unfiltered listing (including child conversations)
        // to cache retention BEFORE splitting children out for sidebar merge.
        retainCachedHistory(backendId, listed.data.conversations);
        const response = { conversations: takeAgentCallChildren(backendId, listed.data.conversations) };
        setBackendManifests(backendId, response.conversations);
        setConversations((current) => mergeManifestConversations(
          current,
          withDecryptedTitles(backendId, response.conversations),
          stores.workspaces.get(),
          backendId,
          manifestRunModes(backendId, options.providers),
        ));
      })
      .catch((error: unknown) => {
        if (options.throwOnError) throw error;
      })
      .finally(() => {
        if (conversationListInFlightRef.current.get(backendId) === run) {
          conversationListInFlightRef.current.delete(backendId);
          // A `conversation.list.updated` notification fired while this
          // request was in flight and its debounce timer already elapsed
          // (coalescing into `run`). Run one trailing check now.
          const latestVersion = conversationListRefreshVersionRef.current.get(backendId) ?? 0;
          if (latestVersion > startedVersion && !conversationListUpdateTimersRef.current.has(backendId)) {
            void refreshConversationList(backendId);
          }
        }
      });
    conversationListInFlightRef.current.set(backendId, run);
    return run;
  }, [setBackendManifests, takeAgentCallChildren]);
  const scheduleConversationListRefresh = useCallback((backendId: string, delayMs = CONVERSATION_LIST_UPDATE_DEBOUNCE_MS) => {
    conversationListRefreshVersionRef.current.set(
      backendId,
      (conversationListRefreshVersionRef.current.get(backendId) ?? 0) + 1,
    );
    const existing = conversationListUpdateTimersRef.current.get(backendId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      conversationListUpdateTimersRef.current.delete(backendId);
      void refreshConversationList(backendId);
    }, delayMs);
    conversationListUpdateTimersRef.current.set(backendId, timer);
  }, [refreshConversationList]);
  // Private conversations listed by a backend (created here or elsewhere)
  // are excluded from the on-device history cache before anything of them
  // could be flushed.
  useEffect(() => {
    if (!historyTailCache) return;
    for (const item of conversations) {
      if (isPrivateConversation(item) && item.v2ConversationId) historyTailCache.exclude(backendIdForConversation(item.id), item.v2ConversationId);
    }
  }, [conversations]);
  // Every enabled backend's agents and conversation list, loaded once per
  // endpoint change over HTTP. A disabled profile (swapped out for its
  // daemon's IPC profile, or a group standby) is not listed: it reaches a
  // daemon an enabled profile already lists, and would claim its new
  // conversations under a profile the sidebar does not show.
  useEffect(() => {
    if (!hydrated) return;
    const stops: Array<() => void> = [];
    for (const profile of backendConnectionsRef.current) {
      if (!profile.serverUrl.trim() || profile.disabled) continue;
      const api = backendApi(profile);
      const backendId = profile.id;
      let active = true;
      setDirectorySyncByBackend((current) => ({ ...current, [backendId]: 'loading' }));
      const firstEpoch = manifestEpoch(backendId);
      const requestSeq = nextConversationListRequestSeq(backendId);
      const ifNoneMatch = conversationListEtagRef.current.get(backendId);
      void Promise.allSettled([
        api.listProviders(),
        api.listConversationsConditional({ includeChildren: true, ifNoneMatch }),
      ]).then(([providersResult, listedResult]) => {
        if (!active) return;
        const providersList = providersResult.status === 'fulfilled' ? providersResult.value.providers : undefined;
        if (providersList) {
          setBackendProviders(backendId, providersList);
        }
        const isLatestListRequest = manifestEpoch(backendId) === firstEpoch
          && conversationListRequestSeqRef.current.get(backendId) === requestSeq;
        if (listedResult.status === 'fulfilled') {
          const listed = listedResult.value;
          if (isLatestListRequest) {
            if (listed.notModified) {
              if (listed.etag) conversationListEtagRef.current.set(backendId, listed.etag);
            } else {
              if (listed.etag) conversationListEtagRef.current.set(backendId, listed.etag);
              else conversationListEtagRef.current.delete(backendId);
              retainCachedHistory(backendId, listed.data.conversations);
              const conversations = { conversations: takeAgentCallChildren(backendId, listed.data.conversations) };
              setBackendManifests(backendId, conversations.conversations);
              setConversations((current) => mergeManifestConversations(
                current,
                withDecryptedTitles(backendId, conversations.conversations),
                stores.workspaces.get(),
                backendId,
                manifestRunModes(backendId, providersList ?? v2ProvidersByBackendRef.current[backendId] ?? []),
              ));
            }
            setDirectorySyncByBackend((current) => ({
              ...current,
              [backendId]: providersResult.status === 'fulfilled' ? 'ready' : 'error',
            }));
          } else if (providersResult.status === 'fulfilled') {
            setDirectorySyncByBackend((current) => (current[backendId] === 'loading' ? { ...current, [backendId]: 'ready' } : current));
          }
        } else if (isLatestListRequest) {
          // Only flag error and clear manifests if no newer list request superseded this initial load.
          setDirectorySyncByBackend((current) => ({ ...current, [backendId]: 'error' }));
          setBackendManifests(backendId, []);
        }
      });
      stops.push(() => {
        active = false;
        nextConversationListRequestSeq(backendId);
        conversationListEtagRef.current.delete(backendId);
      });
    }
    return () => stops.forEach((stop) => stop());
  }, [backendEndpointsKey, hydrated, setBackendManifests, setBackendProviders, takeAgentCallChildren]);
  // Periodic & focus/visibility conversation list refresh. Backends that push
  // `conversation.list.updated` over an open `/v2/ws` relax idle polling to
  // 5 minutes while keeping reconnect and focus refreshes immediate.
  const conversationPollModesKey = useMemo(() => JSON.stringify(backendConnections
    .filter((profile) => profile.serverUrl.trim() && !profile.disabled)
    .map((profile) => {
      const status = linkStatusByBackend[profile.id];
      return [profile.id, status?.state === 'open' && status?.serverVersion?.listEvents === 1];
    })), [backendConnections, linkStatusByBackend]);
  useEffect(() => {
    if (!hydrated) return;
    const entries = JSON.parse(conversationPollModesKey) as [string, boolean][];
    if (!entries.length) return;
    const timers = entries.map(([backendId, hasListEvents]) => setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void refreshConversationList(backendId);
    }, hasListEvents ? CONVERSATION_LIST_IDLE_POLL_MS : CONVERSATION_LIST_POLL_MS));
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      for (const [backendId] of entries) void refreshConversationList(backendId);
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      timers.forEach((timer) => clearInterval(timer));
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [conversationPollModesKey, hydrated, refreshConversationList]);
  // Each manifest refresh re-checks running conversations: a lazily loaded
  // runtime whose turn started below its window (or whose earlier search
  // failed) would otherwise stay idle with no stop control.
  useEffect(() => {
    const recovery = conversationRecoveryRef.current;
    if (!recovery) return;
    for (const manifest of v2Conversations) {
      if (manifest.status !== 'running' && manifest.status !== 'waiting_permission') continue;
      const state = recovery.get(manifest.id);
      if (state && !state.activeTurnId) void recovery.resolveTurn(manifest.id);
    }
  }, [v2Conversations]);
  const queueV2FollowUpRef = useRef<(conversationId: string, item: QueuedChatSubmission) => Promise<'queued' | 'started' | false>>(async () => false);
  const refreshFollowUpQueueRef = useRef<(conversationId: string) => Promise<FollowUpQueueState | null>>(async () => null);
  const editFollowUpQueueRef = useRef<(conversationId: string, operation: 'remove' | 'clear' | 'resume' | 'pause', itemId?: string) => Promise<boolean>>(async () => false);
  const flushHeldFollowUpsRef = useRef<(conversationId: string) => Promise<void>>(async () => undefined);
  // Display names for model ids an agent does not describe itself.
  const modelCatalog = useMemo(
    () => mergeModelCatalog(
      [],
      [
        settings.defaultModel,
        ...workspaces.map((workspace) => workspace.model),
      ],
    ),
    [settings.defaultModel, workspaces],
  );
  // Records without a backend tag belong to whichever backend is active.
  const providerModelsFor = useCallback((backendConnectionId: string | null | undefined, provider: ProviderKind | string) => (
    providerModelsByBackendRef.current[backendConnectionId || activeBackendConnectionIdRef.current]?.[provider as ProviderKind]
  ), []);
  const resolveRememberedProviderSelection = useCallback((
    backendConnectionId: string | null | undefined,
    provider: ProviderKind,
    requestedModel?: string | null,
    requestedEffort?: string | null,
    modelsOverride?: ProviderModelDescriptor[],
  ) => {
    const preference = providerModelPreferencesRef.current[
      providerModelPreferenceKey(backendConnectionId, provider)
    ];
    const models = modelsOverride ?? providerModelsFor(backendConnectionId, provider) ?? [];
    const modelDescriptor = resolveProviderModel(models, requestedModel, preference?.lastModel);
    const model = modelDescriptor?.id ?? requestedModel?.trim() ?? preference?.lastModel ?? '';
    const reasoningEffort = modelDescriptor
      ? resolveProviderReasoningEffort(modelDescriptor, [
          requestedEffort,
          preference?.reasoningByModel[modelDescriptor.id],
          modelDescriptor.defaultReasoningEffort,
        ])
      : requestedEffort ?? (model ? preference?.reasoningByModel[model] : undefined) ?? null;
    return { model, reasoningEffort, modelDescriptor };
  }, [providerModelsFor]);
  const rememberProviderModelSelection = useCallback((
    backendConnectionId: string | null | undefined,
    provider: ProviderKind,
    model: string,
    reasoningEffort: string | null,
  ) => {
    const nextModel = model.trim();
    if (!nextModel) return;
    const key = providerModelPreferenceKey(backendConnectionId, provider);
    setProviderModelPreferences((current) => {
      const previous = current[key] ?? { reasoningByModel: {} };
      const next = {
        ...current,
        [key]: {
          ...previous,
          lastModel: nextModel,
          reasoningByModel: reasoningEffort
            ? { ...previous.reasoningByModel, [nextModel]: reasoningEffort }
            : previous.reasoningByModel,
        },
      };
      providerModelPreferencesRef.current = next;
      return next;
    });
  }, []);
  const rememberProviderRunModes = useCallback((
    backendConnectionId: string | null | undefined,
    provider: ProviderKind | string | undefined,
    modes: { permissionMode?: PermissionMode; workMode?: 'plan' | 'implement' },
  ) => {
    if (!provider || (!modes.permissionMode && !modes.workMode)) return;
    const key = providerModelPreferenceKey(backendConnectionId, provider);
    setProviderModelPreferences((current) => {
      const previous = current[key] ?? { reasoningByModel: {} };
      const next = {
        ...current,
        [key]: {
          ...previous,
          ...(modes.permissionMode ? { lastPermissionMode: modes.permissionMode } : {}),
          ...(modes.workMode ? { lastWorkMode: modes.workMode } : {}),
        },
      };
      providerModelPreferencesRef.current = next;
      return next;
    });
  }, []);
  const setConversationChatDraft = useCallback((conversationId: string, value: SetStateAction<string>) => {
    if (!conversationId) {
      return;
    }
    setChatDrafts((current) => {
      const previous = current[conversationId] ?? '';
      const next = typeof value === 'function' ? value(previous) : value;
      if (next === previous) {
        return current;
      }
      return { ...current, [conversationId]: next };
    });
  }, []);
  const updateConversationList = useCallback(<Item,>(
    setter: (updater: (current: Record<string, Item[]>) => Record<string, Item[]>) => void,
    conversationId: string,
    value: SetStateAction<Item[]>,
  ) => {
    if (!conversationId) return;
    setter((current) => {
      const previous = current[conversationId] ?? [];
      const next = typeof value === 'function' ? value(previous) : value;
      if (next === previous) return current;
      if (next.length === 0) {
        const { [conversationId]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [conversationId]: next };
    });
  }, []);
  const setConversationAttachments = useCallback((conversationId: string, value: SetStateAction<ComposerAttachmentDraft[]>) => {
    updateConversationList(setComposerAttachments, conversationId, value);
  }, [updateConversationList]);
  const setConversationSelectedSkills = useCallback((conversationId: string, value: SetStateAction<SelectedSkillAttachment[]>) => {
    updateConversationList(setSelectedSkills, conversationId, value);
  }, [updateConversationList]);
  // Candidates an older build kept in the client move to the backend queue
  // once (see the migration effect further down); nothing about queued
  // messages is persisted by this client any more.
  const legacyFollowUpsRef = useRef<LegacyFollowUps<QueuedChatSubmission> | null>(null);
  const [legacyFollowUpsLoaded, setLegacyFollowUpsLoaded] = useState(false);
  useEffect(() => {
    let disposed = false;
    void loadJson<unknown>(LEGACY_QUEUED_FOLLOW_UPS_KEY, null).then((value) => {
      if (disposed) return;
      const legacy = restoreQueuedFollowUps<QueuedChatSubmission>(value);
      legacyFollowUpsRef.current = Object.keys(legacy.queues).length > 0 ? legacy : null;
      // Corrupt or empty leftovers carry nothing to migrate: drop the key.
      if (value !== null && !legacyFollowUpsRef.current) void saveJson(LEGACY_QUEUED_FOLLOW_UPS_KEY, undefined).catch(() => undefined);
      setLegacyFollowUpsLoaded(true);
    }).catch(() => {
      if (!disposed) setLegacyFollowUpsLoaded(true);
    });
    // The local rate-limit wait only served backends without a queue.
    void loadJson<unknown>(LEGACY_RATE_LIMITS_KEY, null).then((value) => {
      if (value !== null) return saveJson(LEGACY_RATE_LIMITS_KEY, undefined);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);
  const setConversationComposerSelection = useCallback((conversationId: string, value: SetStateAction<ComposerSelection>) => {
    if (!conversationId) {
      return;
    }
    setComposerSelections((current) => {
      const previous = current[conversationId] ?? DEFAULT_COMPOSER_SELECTION;
      const next = typeof value === 'function' ? value(previous) : value;
      if (next.start === previous.start && next.end === previous.end) {
        return current;
      }
      return { ...current, [conversationId]: next };
    });
  }, []);
  const setConversationTurnId = useCallback((conversationId: string, value: string) => {
    if (!conversationId) {
      return;
    }
    if (value) {
      turnIdsRef.current = { ...turnIdsRef.current, [conversationId]: value };
    } else {
      const { [conversationId]: _removed, ...rest } = turnIdsRef.current;
      turnIdsRef.current = rest;
    }
    setTurnIds((current) => {
      if ((current[conversationId] ?? '') === value) {
        return current;
      }
      if (!value) {
        const { [conversationId]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [conversationId]: value };
    });
  }, []);
  const setConversationThinking = useCallback((conversationId: string, value: boolean) => {
    if (!conversationId) {
      return;
    }
    thinkingConversationsRef.current = {
      ...thinkingConversationsRef.current,
      [conversationId]: value,
    };
    setThinkingConversations((current) => {
      if ((current[conversationId] === true) === value) {
        return current;
      }
      return { ...current, [conversationId]: value };
    });
  }, []);
  const closeSocket = useCallback((backendId: string, manual = true) => {
    const link = linksRef.current.get(backendId);
    if (!link) return;
    // Events this socket already delivered are valid; project them before
    // its generation ends.
    conversationEventBatcherRef.current?.flush();
    link.generation += 1;
    link.attempt?.abort();
    link.attempt = null;
    link.verified = false;
    link.healthProbeSeq += 1;
    link.commands.disconnect();
    if (manual) {
      link.manualDisconnect = true;
      patchLinkStatus(backendId, { state: 'closed' });
    }
    if (link.reconnectTimer) {
      clearTimeout(link.reconnectTimer);
      link.reconnectTimer = null;
    }
    if (link.workspaceSyncTimer) {
      clearTimeout(link.workspaceSyncTimer);
      link.workspaceSyncTimer = null;
    }
    link.workspaceReady = false;
    if (link.socket) {
      try {
        link.socket.close();
      } catch {
        // ignore
      }
      link.socket = null;
    }
    // Queued frames of this socket are dropped with it; other backends'
    // frames stay queued.
    pendingSocketFramesRef.current = pendingSocketFramesRef.current.filter((frame) => frame.backendId !== backendId);
    link.pendingFrames = 0;
    // So are its events still waiting for decryption.
    historyEncryptionRef.current?.dropLiveDecryption(backendId);
    conversationListEtagRef.current.delete(backendId);
    workspacesEtagRef.current.delete(backendId);
    invalidateBackendCatalogs(backendId);
    const pendingListTimer = conversationListUpdateTimersRef.current.get(backendId);
    if (pendingListTimer) {
      clearTimeout(pendingListTimer);
      conversationListUpdateTimersRef.current.delete(backendId);
    }
  }, [invalidateBackendCatalogs, patchLinkStatus]);

  return {
    activeBackendConnectionId,
    activeBackendConnectionIdRef,
    activeConversationId,
    activeConversationRef,
    activeWorkspaceId,
    activeWorkspaceRef,
    agentBrowserWatchersRef,
    agentCallChildren,
    agentCallsByConversation,
    agentPresetsById,
    autoConnectEnabled,
    backendConnections,
    backendConnectionsRef,
    backendContinuationsRef,
    backendEndpointsKey,
    backendIdForConversation,
    backendIdForPayload,
    backendPrepareGateRef,
    backendStarting,
    backendWakeGateRef,
    bumpManifestEpoch,
    capabilityCatalogs,
    capabilityCatalogsRef,
    capabilityRetryEpochRef,
    capabilityWorkspaceRef,
    checkpointBackends,
    checkpointBackendsRef,
    checkpointTurns,
    claudeRegionBlock,
    clearTerminalOutput,
    closeSocket,
    commandCatalogCacheRef,
    commandCatalogRevision,
    commandDiscoveryRef,
    commandEpochs,
    compactionByConversation,
    completionNotificationsState,
    composerAttachments,
    connectionEpoch,
    connectionHealth,
    connectionRoutingRef,
    connectionState,
    contextUsageByConversation,
    controlDraftsRef,
    controlRequestsRef,
    controlStatusByConversation,
    conversationEventBatcherRef,
    conversationHasPendingWork,
    conversationListEtagRef,
    conversationListUpdateTimersRef,
    conversationRecoveryRef,
    conversations,
    decryptedHistoryReplay,
    directorySyncStatus,
    dismissClaudeRegionBlock,
    earlierHistory,
    editFollowUpQueueRef,
    experimentalFeatures,
    extensionEffectsRef,
    flushHeldFollowUpsRef,
    forgetVanishedPrivateRef,
    getConversationProviderQuota,
    gitDiffByConversation,
    gitDiffByConversationRef,
    handleTerminalEvent,
    heldFollowUpsRef,
    historyEncryptionRef,
    hydrated,
    installableProvidersByBackend,
    installableProvidersByBackendRef,
    isConversationPinned,
    isPrivateBackendConversation,
    isViewingConversation,
    lastError,
    legacyFollowUpsLoaded,
    legacyFollowUpsRef,
    linkFor,
    linkStatusByBackend,
    linksRef,
    liveTranscripts,
    loadAgentPresetsFor,
    loadCheckpointsRef,
    mainChatVisible,
    manifestRunModes,
    memoryEntriesByConversation,
    mentionHistory,
    meshGroupsRef,
    modelCatalog,
    modelCatalogCacheRef,
    modelDiscoveryNonce,
    modelDiscoveryRef,
    noWorkspaceBackendId,
    noWorkspaceBackendIdRef,
    noteTerminalReplayRef,
    noteTerminalFeaturesRef,
    notifyTurnCompletedRef,
    openPanel,
    openStatusByConversation,
    openTerminalSession,
    patchLinkStatus,
    pendingJsonSavesRef,
    pendingPluginDrafts,
    pendingServerEventFrameRef,
    pendingServerEventsRef,
    pendingSocketFrameDrainRef,
    pendingSocketFramesRef,
    pendingV2ConversationCreatesRef,
    pendingV2FirstPromptsRef,
    pendingV2SubmissionsRef,
    pinConversation,
    pinnedConversations,
    preparingByConversation,
    profileFor,
    projectedRuntimeListsRef,
    providerCommandCatalogs,
    providerCommands,
    providerModelPreferences,
    providerModelPreferencesRef,
    providerModels,
    providerModelsByBackend,
    providerModelsByBackendRef,
    providerModelsFor,
    providerModelsMeta,
    providerModelsMetaByBackend,
    setProviderModelsMetaByBackend,
    providersForConversation,
    pruneConversationState,
    queueV2FollowUpRef,
    rawProtocolSenderRef,
    readReporterFor,
    readReportersRef,
    readSyncBackends,
    readSyncBackendsRef,
    recoveringConversations,
    refreshConversationList,
    refreshFollowUpQueueRef,
    refreshProviderCommands,
    refuseClaudeOperation,
    refuseReadOnlyWrite,
    rememberProviderModelSelection,
    rememberProviderRunModes,
    reportClaudeQuotaError,
    pauseTerminalOutput,
    requestTerminalSnapshot,
    requestTerminalStatus,
    resizeTerminalSession,
    resolvePermissionMode,
    resolveRememberedProviderSelection,
    runtimeUpdateRef,
    scheduleConversationListRefresh,
    seedTerminalState,
    selectedGitRepoByWorkspace,
    selectedSkills,
    sendProtocolCommandRef,
    sendProtocolMessageRef,
    sendTerminalInput,
    sentAttachmentRecordsRef,
    serverVersion,
    setActiveConversationId,
    setActiveWorkspaceId,
    setAgentCallsByConversation,
    setAutoConnectEnabled,
    setBackendConnections,
    setBackendPrepareGate,
    setBackendProviders,
    setBackendWakeGate,
    setCapabilityCatalogs,
    setChatDrafts,
    setCheckpointBackends,
    setCheckpointTurns,
    setCommandEpochs,
    setCompactionByConversation,
    setComposerAttachments,
    setComposerSelections,
    setContextUsageByConversation,
    setControlStatusByConversation,
    setConversationAttachments,
    setConversationChatDraft,
    setConversationComposerSelection,
    setConversationRuntimeById,
    setConversationSelectedSkills,
    setConversationThinking,
    setConversationTurnId,
    setConversations,
    setDirectorySyncByBackend,
    setEarlierHistory,
    setExperimentalFeatures,
    setGitDiffByConversation,
    setHydrated,
    setInstallableProviders,
    setLastError,
    setLinkStatusByBackend,
    setMainChatVisible,
    setMemoryEntriesByConversation,
    setMentionHistory,
    setModelDiscoveryNonce,
    setNoneBackendSelection,
    setOpenStatusByConversation,
    setPendingPluginDrafts,
    setPreferences,
    setPreparingByConversation,
    setProviderCommandCatalogs,
    setProviderCommandsByBackend,
    setProviderModelPreferences,
    setProviderModelsByBackend,
    setReadSyncBackends,
    setRecoveringConversations,
    setSelectedGitRepoByWorkspace,
    setSelectedSkills,
    setSentAttachmentRecords,
    setStoppingBackgroundTasks,
    setStoppingProviderRuntimes,
    setSubagentsByConversation,
    setSubmissionStatusByConversation,
    setTerminalById,
    setThinkingConversations,
    setTimeline,
    setTurnIds,
    setTurnOutlines,
    setUsageRecords,
    setV2ConversationsByBackend,
    setWorkspaceTombstones,
    setWorkspaces,
    settings,
    settingsForBackend,
    settledV2TurnsRef,
    showClaudeRegionBlock,
    smartSkillWarningsRef,
    smartWorkModeRef,
    smartWorkModeState,
    stampTimelineEntry,
    startTerminalSession,
    stopTerminalSession,
    stopTerminalsWhere,
    stoppingBackgroundTasks,
    stoppingProviderRuntimes,
    stores,
    subagentsByConversation,
    submissionStatusByConversation,
    subscribeV2ConversationRef,
    terminalById,
    terminalStreams,
    thinkingConversations,
    thinkingConversationsRef,
    turnIds,
    turnIdsRef,
    turnOutlineLoadsRef,
    turnOutlines,
    turnOutlinesRef,
    usageRecords,
    v2ApiForConversation,
    v2Conversations,
    v2ConversationsByBackend,
    v2Providers,
    v2ProvidersByBackend,
    v2ProvidersByBackendRef,
    v2ProvidersRef,
    withDecryptedManifest,
    withDecryptedTitles,
    workbenchSharingState,
    workspaceBackendSkipNextSaveRef,
    workspaceMissingNotifiedRef,
    workspaceTombstones,
    workspaces,
    workspacesEtagRef,
  };
}

export type SessionCore = ReturnType<typeof useSessionCore>;
