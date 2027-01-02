import { chatRenderItemKey, ENTRANCE_ARM_DELAY_MS, isChatReminderEntry, isHttpUrl, NO_AGENT_CALLS, NO_BACKGROUND_TOOLS, NO_SUBAGENT_RUNS, type Props, rowHasAgentCallTool, rowHasSubagentSteps } from './ChatTimelineParts';
import { useT } from '../../i18n';
import { backendApi, canAutoLoadEarlierHistory, type ComposerAttachmentDraft, isPrivateConversation, modelDisplayLabel, STREAMING_REPLY_PLACEHOLDER, workspaceForConversation, workspaceLinkTarget } from '../../session/helpers';
import { useConversationDraft, useConversationRuntime, useConversationTimeline } from '../../session/conversationStore';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComposerMatch, ReferenceComposerHandle } from '../ReferenceComposer';
import { transcriptSeparator, useVoiceInput, useVoiceServiceOn, voiceInputSupported } from '../../session/voiceInput';
import { buildEntryReferenceSuggestions, type CustomAgentMention, formatCustomAgentMention, referenceMenuState, type ReferenceSuggestion, TYPED_ENTRY_FETCH_LIMIT, WORKBENCH_REFERENCE_TYPES } from '@todex/protocol/referenceMenu';
import { workbenchScopeKey } from '../../session/workbenchLayout';
import { hydrateWorkbenchItemsForScope, useWorkbenchItemsForScope } from '../../session/workbenchTabs';
import { useRadialMenuTrigger } from '@/components/ui/radial-menu';
import { useFeatureModes } from '../../session/featureToggles';
import type { SshHost } from '@todex/protocol/ssh';
import type { HostApp } from '@todex/protocol/agentDesktop';
import { ConnectionError } from '@todex/protocol/connectionError';
import type { AgentPreset, ProviderKind } from '@todex/protocol/v2';
import type { Token } from '@/components/base/token-input/token-input';
import { referenceChip } from '../../session/composerTokens';
import { useAgentDesktopPreferences } from '../../session/agentDesktopPreferences';
import { buildChatRenderItems, isChatTimelineEntry, latestIncomingEntryIds, sortChatEntries } from '../conversationTimeline';
import type { ChatTurn } from './TurnNavigator';
import { outlineTurns } from '@todex/protocol/turnOutline';
import { awaitedBackgroundTasks } from '@todex/protocol/conversationRuntime';
import { activeAgentCallsForConversation } from '../../session/sidebarAgentCalls';
import { selectionInside } from '../../lib/selection';
import { type ChatQuote, focusSideChat, useFocusedSideChat } from '../../screens/focusedSideChat';
import { externalHref, type MarkdownComponents } from '@/components/ui/markdown';
import { baseMarkdownComponents } from '../markdownComponents';
import { platform } from '../../platform';
import { systemShellPathResolver } from '../../session/hostPaths';
import { isLocalBackendUrl } from '@todex/protocol/mobileParity';
import { mapBackendPathToHost } from '@todex/protocol/pathMapping';
import type { FileSystemContextMenuTarget } from '../workbench/FileSystemContextMenu';

export function useChatPanelState(props: Props) {
  const { session, conversationId, variant = 'main', focused = false } = props;

  const t = useT();
  const side = variant === 'side';
  const conversation = conversationId === undefined
    ? session.activeConversation
    : session.conversations.find((item) => item.id === conversationId) ?? null;
  const ownWorkspaceRecord = conversationId === undefined ? undefined : session.workspaces.find((item) => item.id === conversation?.workspaceId);
  const workspace = conversationId === undefined
    ? session.activeWorkspace
    : ownWorkspaceRecord ? workspaceForConversation(ownWorkspaceRecord, conversation) : null;
  // Subscribed here, not read from `session`: typing re-renders this panel only.
  const draft = useConversationDraft(session.stores, conversation?.id);
  const composerRef = useRef<ReferenceComposerHandle>(null);
  // Attachment reads are async; insert against the live draft, not the render
  // that started the read.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const conversationIdRef = useRef(conversation?.id);
  conversationIdRef.current = conversation?.id;
  const voiceBackendId = conversation?.backendConnectionId ?? session.activeBackendConnectionId;
  const voiceApi = () => backendApi(session.settingsForBackend(voiceBackendId));
  const voiceServiceOn = useVoiceServiceOn(
    voiceBackendId,
    voiceInputSupported() && Boolean(session.backendLinkStatus[voiceBackendId]?.serverVersion?.transcription),
    voiceApi,
  );
  const voice = useVoiceInput({
    target: conversation?.id ?? '',
    backendId: voiceBackendId,
    api: voiceApi,
    // The transcript only joins the draft; sending it stays the user's step.
    onTranscript: (conversationId, text) => {
      const composer = composerRef.current;
      if (!composer || conversationIdRef.current !== conversationId) {
        session.setConversationChatDraft(conversationId, (current) => `${current}${transcriptSeparator(current)}${text}`);
        return;
      }
      // Unfocused, the editor inserts at the end.
      const caret = composer.caretEdge();
      composer.insertText(`${!caret || caret.atEnd ? transcriptSeparator(draftRef.current) : ''}${text}`);
    },
  });
  // The `@`, `/` or `#` match the composer's menu follows (TokenInput finds it
  // at the caret; chips never take part in a match).
  const [composerMatch, setComposerMatch] = useState<ComposerMatch | null>(null);
  const mention = conversation && composerMatch?.trigger === '@' ? { query: composerMatch.query } : null;
  const capability = conversation && composerMatch?.trigger === '#' ? { query: composerMatch.query } : null;
  const capabilityActive = Boolean(capability);
  // `@` opens a type menu; `@type:query` searches one type (see referenceMenu).
  // Nothing is searched until a type is chosen.
  const referenceState = mention ? referenceMenuState(mention.query, WORKBENCH_REFERENCE_TYPES) : null;
  const referenceType = referenceState?.stage === 'item' ? referenceState.type : null;
  const referenceQuery = referenceState?.stage === 'item' ? referenceState.query : '';
  // Sidebar terminals belong to the active Workbench scope (shared by the main
  // chat and any side chat open beside it).
  const workbenchConversation = side ? (session.activeConversation ?? conversation) : conversation;
  const workbenchWorkspace = side ? (session.activeWorkspace ?? workspace) : workspace;
  const terminalWorkbenchScopeKey = session.hydrated && session.workbenchSharingHydrated
    ? workbenchScopeKey(
      session.workbenchSharing,
      workbenchWorkspace?.backendConnectionId || session.activeBackendConnectionId || session.settings.serverUrl,
      workbenchWorkspace?.id || '',
      workbenchConversation?.id || '',
    )
    : '';
  const terminalWorkbenchEphemeral = session.workbenchSharing === 'conversation' && isPrivateConversation(workbenchConversation);
  const workbenchItems = useWorkbenchItemsForScope(referenceType === 'terminal' ? terminalWorkbenchScopeKey : '');
  useEffect(() => {
    if (referenceType !== 'terminal' || !terminalWorkbenchScopeKey || workbenchItems !== undefined || terminalWorkbenchEphemeral) return;
    void hydrateWorkbenchItemsForScope(terminalWorkbenchScopeKey);
  }, [referenceType, terminalWorkbenchEphemeral, terminalWorkbenchScopeKey, workbenchItems]);
  // Workspace entries back the `@file:` / `@folder:` lists.
  const entryMode = referenceType === 'file' || referenceType === 'folder' ? referenceType : null;
  const [entryResults, setEntryResults] = useState<{ mode: string; query: string; items: ReferenceSuggestion[]; truncated: boolean }>(
    { mode: '', query: '', items: [], truncated: false });
  const [mentionSearchPending, setMentionSearchPending] = useState(false);
  const [expandedProcessIds, setExpandedProcessIds] = useState<Set<string>>(() => new Set());
  const [processGroupLoad, setProcessGroupLoad] = useState<Record<string, 'loading' | 'error'>>({});
  const [isDraggingAttachment, setIsDraggingAttachment] = useState(false);
  const [schedulingSend, setSchedulingSend] = useState(false);
  /** The send button's wheel: open, and whether a long press still holds it. */
  const [sendWheel, setSendWheel] = useState<{ dragging: boolean } | null>(null);
  /** Wraps the send button: the wheel fans out around it. */
  const sendButtonRef = useRef<HTMLSpanElement>(null);
  const sendWheelTrigger = useRadialMenuTrigger((dragging) => setSendWheel({ dragging }));
  const features = useFeatureModes();
  // A kanban task scheduled from the board opens here with the picker up.
  const scheduleRequested = Boolean(conversation) && session.composerScheduleRequest === conversation?.id;
  const { requestComposerSchedule } = session;
  useEffect(() => {
    if (!scheduleRequested) return;
    setSchedulingSend(true);
    requestComposerSchedule(null);
  }, [requestComposerSchedule, scheduleRequested]);
  /** Files kept for retrying a failed upload, by attachment id. */
  const uploadBlobsRef = useRef(new Map<string, Blob>());
  /** A drag that started inside the composer moves its own text. */
  const internalDragRef = useRef(false);
  // Let go of retry copies once their attachment is gone (sent or removed).
  useEffect(() => {
    const live = new Set(Object.values(session.composerAttachments).flat().map((item) => item.id));
    for (const id of uploadBlobsRef.current.keys()) if (!live.has(id)) uploadBlobsRef.current.delete(id);
  }, [session.composerAttachments]);
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachmentDraft | null>(null);
  const isComposingRef = useRef(false);
  useEffect(() => {
    let active = true;
    if (!entryMode || !workspace) {
      setMentionSearchPending(false);
      return () => { active = false; };
    }
    setMentionSearchPending(true);
    // The backend has no kind filter: fetch more and filter here.
    const settle = (items: ReferenceSuggestion[], truncated: boolean) => {
      if (!active) return;
      setEntryResults({ mode: entryMode, query: referenceQuery, items, truncated });
      setMentionSearchPending(false);
    };
    void session.fetchWorkspaceEntries(workspace.path, referenceQuery, TYPED_ENTRY_FETCH_LIMIT)
      .then((result) => settle(
        buildEntryReferenceSuggestions(result.entries, entryMode),
        result.entries.length >= TYPED_ENTRY_FETCH_LIMIT))
      .catch(() => settle([], false));
    return () => { active = false; };
  }, [entryMode, referenceQuery, workspace?.path, session.fetchWorkspaceEntries]);
  // `@ssh:` hosts come from the backend once and are filtered client-side;
  // the list stays cached for the mounted panel.
  const [sshHosts, setSshHosts] = useState<SshHost[] | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'ssh' || sshHosts !== null) {
      return () => { active = false; };
    }
    void session.fetchSshHosts()
      .then((result) => { if (active) setSshHosts(result.hosts); })
      .catch(() => { if (active) setSshHosts([]); });
    return () => { active = false; };
  }, [referenceType, sshHosts, session.fetchSshHosts]);
  // `@app:` lists apps on the backend host the same way. A 409 means
  // Computer Use is off and a 404 a backend without the list; both show as
  // the empty text instead of an error.
  const [hostApps, setHostApps] = useState<{ apps: HostApp[]; empty?: 'off' | 'unsupported' | 'failed' } | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'app') {
      // Off and failed are retried on the next @app:, so turning Computer
      // Use on in Settings shows the list without reopening the panel.
      if (hostApps?.empty === 'off' || hostApps?.empty === 'failed') setHostApps(null);
      return () => { active = false; };
    }
    if (hostApps !== null) {
      return () => { active = false; };
    }
    void session.fetchHostApps()
      .then((result) => { if (active) setHostApps({ apps: result.apps }); })
      .catch((error: unknown) => {
        if (!active) return;
        const status = error instanceof ConnectionError ? error.httpStatus : undefined;
        if (status !== 409 && status !== 404) console.warn('Could not list backend apps', error);
        setHostApps({ apps: [], empty: status === 409 ? 'off' : status === 404 ? 'unsupported' : 'failed' });
      });
    return () => { active = false; };
  }, [referenceType, hostApps, session.fetchHostApps]);
  // `@agent:` lists the backend's agent presets the same way; a 404 is a
  // backend without presets.
  const [agentPresets, setAgentPresets] = useState<{ presets: AgentPreset[]; empty?: 'unsupported' | 'failed' } | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'agent') {
      // A failed list is retried on the next @agent:; a fresh one also picks
      // up presets created in Settings meanwhile.
      if (agentPresets?.empty !== 'unsupported') setAgentPresets(null);
      return () => { active = false; };
    }
    if (agentPresets !== null) {
      return () => { active = false; };
    }
    void session.fetchAgentPresets()
      .then((result) => { if (active) setAgentPresets({ presets: result.presets }); })
      .catch((error: unknown) => {
        if (!active) return;
        const status = error instanceof ConnectionError ? error.httpStatus : undefined;
        if (status !== 404) console.warn('Could not list agent presets', error);
        setAgentPresets({ presets: [], empty: status === 404 ? 'unsupported' : 'failed' });
      });
    return () => { active = false; };
  }, [referenceType, agentPresets, session.fetchAgentPresets]);
  // "Custom…" in that list: the composer holds the `@agent:` text while the
  // dialog is open, and takes the chip (or null, cancelled) once it has closed
  // and given up the focus it contains.
  const [pickingAgent, setPickingAgent] = useState(false);
  const agentPickRef = useRef<{ picked: CustomAgentMention | null; settle: (chip: Omit<Token, 'id'> | null) => void } | null>(null);
  const settleAgentPick = () => {
    const pick = agentPickRef.current;
    agentPickRef.current = null;
    pick?.settle(pick.picked && referenceChip(formatCustomAgentMention(pick.picked)));
  };
  const pickCustomAgent = () => new Promise<Omit<Token, 'id'> | null>((settle) => {
    agentPickRef.current = { picked: null, settle };
    setPickingAgent(true);
  });
  useEffect(() => { if (!pickingAgent) settleAgentPick(); }, [pickingAgent]);
  // Another conversation's draft never takes the pick.
  useEffect(() => () => setPickingAgent(false), [conversation?.id]);
  const agentModelName = useCallback((agent: string, model: string) => {
    const live = session.providerModels[agent as ProviderKind];
    const models = live?.length ? live : session.v2Providers.find((item) => item.id === agent)?.models;
    return models?.find((item) => item.id === model)?.displayName || modelDisplayLabel(model, session.modelCatalog);
  }, [session.providerModels, session.v2Providers, session.modelCatalog]);
  // This conversation's rows (and runtime), from the session stores: they
  // keep their identity, and this panel does not re-render, while other
  // conversations stream.
  const conversationTimeline = useConversationTimeline(session.stores, conversation?.id);
  const conversationRuntime = useConversationRuntime(session.stores, conversation?.id);
  const agentDesktopPreferences = useAgentDesktopPreferences();
  const chatEntries = useMemo(() => sortChatEntries(conversationTimeline
    .filter((entry) => isChatTimelineEntry(entry) && !isChatReminderEntry(entry))), [conversationTimeline]);
  const items = useMemo(() => buildChatRenderItems(chatEntries), [chatEntries]);
  // Rows with Agent Calling tools, the only ones that read agent calls.
  const agentCallRowKeys = useMemo(() => new Set(items.filter(rowHasAgentCallTool).map(chatRenderItemKey)), [items]);
  const subagentRowKeys = useMemo(() => new Set(items.filter(rowHasSubagentSteps).map(chatRenderItemKey)), [items]);
  // Loaded user rows plus the prompts of the turn outline whose history is
  // not loaded, so the navigator reaches every turn of the conversation.
  const turnOutline = conversation?.id ? session.turnOutlines?.[conversation.id] : undefined;
  const prevChatTurnsRef = useRef<ChatTurn[]>([]);
  const chatTurns = useMemo<ChatTurn[]>(() => {
    const next = outlineTurns(turnOutline, items.flatMap((item) => (
      item.type === 'entry' && item.entry.kind === 'outgoing'
        ? [{ id: item.entry.id, sequence: item.entry.firstSequence ?? item.entry.sequence, preview: item.entry.subtitle.trim() }]
        : []
    ))).map((turn) => ({
      id: turn.id ?? `turn-sequence-${turn.sequence}`,
      preview: turn.preview,
      sequence: turn.sequence,
      loaded: Boolean(turn.id),
    }));
    const prev = prevChatTurnsRef.current;
    if (
      prev.length === next.length
      && prev.every((turn, index) => (
        turn.id === next[index].id
        && turn.sequence === next[index].sequence
        && turn.loaded === next[index].loaded
        && turn.preview === next[index].preview
      ))
    ) {
      return prev;
    }
    prevChatTurnsRef.current = next;
    return next;
  }, [items, turnOutline]);
  const actionableIncoming = useMemo(() => latestIncomingEntryIds(chatEntries), [chatEntries]);
  const latestReplyId = useMemo(() => {
    for (let index = chatEntries.length - 1; index >= 0; index--) {
      if (actionableIncoming.has(chatEntries[index].id)) return chatEntries[index].id;
    }
    return undefined;
  }, [actionableIncoming, chatEntries]);
  const checkpointList = conversation?.id ? session.checkpointTurns[conversation.id] : undefined;
  const checkpointTurnIds = useMemo(() => new Set(checkpointList ?? []), [checkpointList]);
  const sentHistory = useMemo(() => {
    const texts: string[] = [];
    for (const entry of chatEntries) {
      if (entry.kind !== 'outgoing' || entry.subtitle === STREAMING_REPLY_PLACEHOLDER) continue;
      const text = entry.subtitle.trim();
      if (text && texts[texts.length - 1] !== text) texts.push(text);
    }
    return texts;
  }, [chatEntries]);
  const sentHistoryBrowseRef = useRef<{ conversationId: string; index: number; recalled: string } | null>(null);
  // Background tasks the agent still waits on; the calls that launched them
  // read as running.
  const runtimeBackgroundTasks = conversationRuntime?.backgroundTasks;
  // Agent calls give their tool rows a stop button, and active ones keep the
  // parent conversation visibly waiting after its turn hands off to them.
  const agentCalls = conversationRuntime?.agentCalls ?? NO_AGENT_CALLS;
  const agentCallChildren = conversation?.v2ConversationId
    ? session.agentCallChildren.get(conversation.v2ConversationId)
    : undefined;
  const activeAgentCalls = useMemo(
    () => activeAgentCallsForConversation({ live: agentCalls, children: agentCallChildren }),
    [agentCalls, agentCallChildren],
  );
  const [stoppingWaitingSubagents, setStoppingWaitingSubagents] = useState(false);
  useEffect(() => {
    setStoppingWaitingSubagents(false);
  }, [conversation?.id, activeAgentCalls.length]);
  // Subagent runs name the subagent rows folded into a trace.
  const subagentRuns = conversationRuntime?.subagents ?? NO_SUBAGENT_RUNS;
  const backgroundTasks = useMemo(() => awaitedBackgroundTasks(runtimeBackgroundTasks ?? []), [runtimeBackgroundTasks]);
  const backgroundToolIds = useMemo(() => {
    const ids = backgroundTasks.flatMap(task => task.toolUseId ? [task.toolUseId] : []);
    return ids.length ? new Set(ids) : NO_BACKGROUND_TOOLS;
  }, [backgroundTasks]);
  // Every loaded row stays mounted; only history that is not loaded yet pages
  // in, when the reader scrolls near the top.
  const oldestItemKey = items[0] ? chatRenderItemKey(items[0]) : '';
  const messagesRef = useRef<HTMLDivElement>(null);
  const [quote, setQuote] = useState<{ text: string; left: number; top: number; messageId?: string } | null>(null);
  useEffect(() => {
    const update = () => {
      const container = messagesRef.current;
      const inside = container ? selectionInside(container) : null;
      if (!inside) {
        setQuote(null);
        return;
      }
      const anchor = window.getSelection()?.anchorNode;
      const element = anchor instanceof Element ? anchor : anchor?.parentElement;
      const messageId = element?.closest('[data-message-id]')?.getAttribute('data-message-id') ?? undefined;
      setQuote({ ...inside, messageId });
    };
    const hide = () => setQuote(null);
    document.addEventListener('selectionchange', update);
    document.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('scroll', hide, true);
    };
  }, []);
  // A side chat on screen takes quotes from the main chat's selection; the
  // main chat offers that next to quoting into its own composer.
  const addQuoteRef = useRef<((quote: ChatQuote) => void) | null>(null);
  const focusedSideId = side && focused ? conversation?.id ?? '' : '';
  useEffect(() => (focusedSideId
    ? focusSideChat({ conversationId: focusedSideId, addQuote: (item) => addQuoteRef.current?.(item) })
    : undefined), [focusedSideId]);
  const focusedSideChat = useFocusedSideChat();
  const sideQuoteTarget = !side && focusedSideChat && focusedSideChat.conversationId !== conversation?.id ? focusedSideChat : null;
  const workspacePath = workspace?.path;
  const conversationServerUrl = session.settingsForBackend(voiceBackendId).serverUrl;
  const conversationServerVersion = session.backendLinkStatus[voiceBackendId]?.serverVersion;
  const conversationDeployment = conversationServerVersion?.deployment ?? 'host';
  const conversationPathMappings = conversationServerVersion?.pathMappings;
  const hostPathFor = useMemo(() => (platform.files ? systemShellPathResolver({
    loopback: isLocalBackendUrl(conversationServerUrl),
    deployment: conversationDeployment,
    pathMappings: conversationPathMappings ?? [],
    windows: platform.os === 'win32',
  }, mapBackendPathToHost) : null), [conversationDeployment, conversationPathMappings, conversationServerUrl]);
  const [fileLinkMenu, setFileLinkMenu] = useState<FileSystemContextMenuTarget | null>(null);
  const closeFileLinkMenu = useCallback(() => setFileLinkMenu(null), []);
  const markdownComponents = useMemo<MarkdownComponents>(() => ({
    ...baseMarkdownComponents,
    a: ({ href, children, node: _node, ref: _ref, ...props }) => {
      const target = workspaceLinkTarget(href, workspacePath);
      // Loopback pages open in the Workbench browser tab (where the host has
      // one) and workspace files in the Files preview; other http(s) links
      // open outside the app (a new browser tab, or the system browser).
      const external = !target && isHttpUrl(href);
      const hostPath = target && target.kind !== 'browser-url' ? hostPathFor?.(target.filePath) ?? null : null;
      return (
        <a
          {...props}
          href={href}
          {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          onClick={(event) => {
            if (!target) {
              // A path that resolves to nothing would navigate the app itself.
              if (!externalHref(href)) event.preventDefault();
              return;
            }
            event.preventDefault();
            if (target.kind === 'browser-url') {
              session.openPanel('Browser', { url: target.url });
            } else if (target.kind === 'browser-file') {
              session.openPanel('Browser', { filePath: target.filePath });
            } else {
              session.openPanel('FilePreview', { filePath: target.filePath });
            }
          }}
          onContextMenu={hostPath ? (event) => {
            event.preventDefault();
            event.stopPropagation();
            setFileLinkMenu({ hostPath, x: event.clientX, y: event.clientY });
          } : undefined}
        >
          {children}
        </a>
      );
    },
  }), [workspacePath, session.openPanel, hostPathFor]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const lastScrollRef = useRef({ top: 0, height: 0 });
  const [isAtBottom, setIsAtBottom] = useState(true);
  const scrollToLatest = (behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior });
  };
  const earlierHistoryStatus = conversation?.id ? session.earlierHistory?.[conversation.id] : undefined;
  /** Records where the viewport sat before an earlier-history prepend so the
   * rendered rows can be shifted back onto the same content. */
  const historyAnchorRef = useRef<{ conversationId: string; scrollHeight: number; scrollTop: number; oldestEntryId: string } | null>(null);
  /** Automatic triggers skip a conversation whose last page failed; `retry`
   * is the explicit request that fetches it again. */
  const requestEarlierHistory = (retry = false) => {
    const element = scrollRef.current;
    if (!element || !conversation || historyAnchorRef.current) return;
    const anchor = {
      conversationId: conversation.id,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      oldestEntryId: oldestItemKey,
    };
    if (retry ? !earlierHistoryStatus?.failed || earlierHistoryStatus.loading : !canAutoLoadEarlierHistory(earlierHistoryStatus)) return;
    historyAnchorRef.current = anchor;
    void session.loadEarlierHistory(conversation.id);
  };
  // The turn being read: the last user message whose top has passed a line
  // just below the viewport top (the newest one once scrolled to the bottom).
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const activeTurnFrameRef = useRef(0);
  const updateActiveTurn = () => {
    const viewport = scrollRef.current;
    const list = messagesRef.current;
    if (!viewport || !list || chatTurns.length === 0) return;
    if (atBottomRef.current) {
      setActiveTurnId(chatTurns[chatTurns.length - 1].id);
      return;
    }
    const turnIds = new Set(chatTurns.map((turn) => turn.id));
    const line = viewport.getBoundingClientRect().top + 96;
    // Above the first loaded user row the reader is still in that turn's
    // history, not in an unloaded earlier one.
    let current = (chatTurns.find((turn) => turn.loaded) ?? chatTurns[0]).id;
    for (const row of list.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const id = row.dataset.messageId ?? '';
      if (!turnIds.has(id)) continue;
      if (row.getBoundingClientRect().top > line) break;
      current = id;
    }
    setActiveTurnId(current);
  };
  const updateActiveTurnRef = useRef(updateActiveTurn);
  updateActiveTurnRef.current = updateActiveTurn;
  const scheduleActiveTurnUpdate = useCallback(() => {
    if (activeTurnFrameRef.current) return;
    activeTurnFrameRef.current = requestAnimationFrame(() => {
      activeTurnFrameRef.current = 0;
      updateActiveTurnRef.current();
    });
  }, []);
  /** Scrolls a mounted message to the top of the viewport; false when it is not mounted. */
  const scrollMessageToTop = (id: string, behavior: ScrollBehavior = 'smooth') => {
    const viewport = scrollRef.current;
    const target = messagesRef.current?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (!viewport || !target) return false;
    const offset = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTo({ top: viewport.scrollTop + offset - 16, behavior });
    setActiveTurnId(id);
    return true;
  };
  const updateScrollPosition = () => {
    const element = scrollRef.current;
    if (!element) return;
    const previous = lastScrollRef.current;
    lastScrollRef.current = { top: element.scrollTop, height: element.scrollHeight };
    // Distance alone cannot tell a reader from the follow mode: a slow scroll
    // up stays inside the bottom band, so the next streamed event snapped it
    // back down. Any upward move by the reader leaves follow mode at once;
    // a shrinking scrollHeight clamps scrollTop without the reader moving.
    const scrolledUp = element.scrollTop < previous.top && element.scrollHeight >= previous.height;
    const atBottom = !scrolledUp && element.scrollHeight - element.scrollTop - element.clientHeight < 120;
    atBottomRef.current = atBottom;
    setIsAtBottom(atBottom);
    if (element.scrollTop < 240) requestEarlierHistory();
    // Measuring every user row on each scroll event forced a layout per
    // event; once per frame is enough for the turn navigator.
    scheduleActiveTurnUpdate();
  };
  useLayoutEffect(() => {
    const anchor = historyAnchorRef.current;
    const element = scrollRef.current;
    if (!element) return;
    if (anchor && anchor.conversationId === conversation?.id) {
      if (oldestItemKey !== anchor.oldestEntryId) {
        // Older rows mounted above the viewport: compensate by the height they
        // added so the visible content does not move.
        historyAnchorRef.current = null;
        element.scrollTop = anchor.scrollTop + (element.scrollHeight - anchor.scrollHeight);
      } else if (!earlierHistoryStatus?.loading) {
        // The page resolved without new rows (empty or fully deduplicated).
        historyAnchorRef.current = null;
      }
    }
    // Content shorter than the viewport, or a reader already parked at the
    // top, cannot produce another scroll event: fetch from here.
    if (canAutoLoadEarlierHistory(earlierHistoryStatus)
      && (element.scrollHeight <= element.clientHeight || (!atBottomRef.current && element.scrollTop < 240))) {
      requestEarlierHistory();
    }
  }, [conversationTimeline, oldestItemKey, earlierHistoryStatus?.loading, conversation?.id]);
  useEffect(() => {
    atBottomRef.current = true;
    lastScrollRef.current = { top: 0, height: 0 };
    setIsAtBottom(true);
    historyAnchorRef.current = null;
    scrollToLatest();
  }, [conversation?.id]);
  // Following a stream reads scrollHeight, which forces a layout: commits
  // landing in the same frame share one.
  const followFrameRef = useRef(0);
  useEffect(() => {
    if (!atBottomRef.current || followFrameRef.current) return;
    followFrameRef.current = requestAnimationFrame(() => {
      followFrameRef.current = 0;
      if (atBottomRef.current) scrollToLatest();
    });
  }, [conversationTimeline]);
  useEffect(() => () => {
    // Reset as well: a pending id left behind (StrictMode replays this
    // cleanup on mount) would block every later frame.
    cancelAnimationFrame(followFrameRef.current);
    cancelAnimationFrame(activeTurnFrameRef.current);
    followFrameRef.current = 0;
    activeTurnFrameRef.current = 0;
  }, []);
  useEffect(scheduleActiveTurnUpdate, [chatTurns, scheduleActiveTurnUpdate]);
  useEffect(() => {
    if (conversation?.id) void session.loadTurnOutline?.(conversation.id);
  }, [conversation?.id]);
  /** A turn picked in the navigator whose history is still loading. */
  const [revealing, setRevealing] = useState<{ conversationId: string; sequence: number } | null>(null);
  const selectTurn = (id: string) => {
    const turn = chatTurns.find((item) => item.id === id);
    if (!conversation || !turn) return;
    if (turn.loaded || !turn.sequence) {
      scrollMessageToTop(id);
      return;
    }
    const target = { conversationId: conversation.id, sequence: turn.sequence };
    // The reader leaves follow mode now: pages landing meanwhile must not
    // pull the view back to the newest message.
    atBottomRef.current = false;
    cancelAnimationFrame(followFrameRef.current);
    followFrameRef.current = 0;
    setRevealing(target);
    void session.revealTurn(target.conversationId, target.sequence).then((revealed) => {
      if (!revealed) setRevealing((current) => (current === target ? null : current));
    });
  };
  // Once the picked turn's row mounted, scroll to it.
  useEffect(() => {
    if (!revealing) return;
    if (revealing.conversationId !== conversation?.id) {
      setRevealing(null);
      return;
    }
    const turn = chatTurns.find((item) => item.sequence === revealing.sequence && item.loaded);
    if (!turn || !scrollMessageToTop(turn.id, 'auto')) return;
    setRevealing(null);
    // Rows paged in just now may still change height (folded groups,
    // Markdown) after this commit: land on the row again once they settled.
    const frame = requestAnimationFrame(() => scrollMessageToTop(turn.id, 'auto'));
    return () => cancelAnimationFrame(frame);
  }, [chatTurns, revealing, conversation?.id]);
  // Rows on screen when a conversation opens stay still; rows that arrive
  // later in a live turn blur in (see RowEntrance).
  const [entranceArmedFor, setEntranceArmedFor] = useState<string | null>(null);
  useEffect(() => {
    const id = conversation?.id;
    if (!id) return;
    const timer = window.setTimeout(() => setEntranceArmedFor(id), ENTRANCE_ARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [conversation?.id]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  return {
    actionableIncoming,
    activeAgentCalls,
    activeTurnId,
    addQuoteRef,
    agentCallRowKeys,
    agentCalls,
    agentDesktopPreferences,
    agentModelName,
    agentPickRef,
    agentPresets,
    backgroundTasks,
    backgroundToolIds,
    capability,
    capabilityActive,
    chatEntries,
    chatTurns,
    checkpointTurnIds,
    composerMatch,
    composerRef,
    closeFileLinkMenu,
    conversation,
    conversationIdRef,
    conversationRuntime,
    conversationTimeline,
    draft,
    draftRef,
    earlierHistoryStatus,
    entranceArmedFor,
    entryMode,
    entryResults,
    expandedProcessIds,
    features,
    fileInputRef,
    fileLinkMenu,
    historyAnchorRef,
    hostApps,
    internalDragRef,
    isAtBottom,
    isComposingRef,
    isDraggingAttachment,
    items,
    latestReplyId,
    markdownComponents,
    mentionSearchPending,
    messagesRef,
    pickCustomAgent,
    pickingAgent,
    previewAttachment,
    processGroupLoad,
    quote,
    referenceQuery,
    referenceState,
    referenceType,
    requestEarlierHistory,
    revealing,
    schedulingSend,
    scrollRef,
    scrollToLatest,
    selectTurn,
    sendButtonRef,
    sendWheel,
    sendWheelTrigger,
    sentHistory,
    sentHistoryBrowseRef,
    setComposerMatch,
    setExpandedProcessIds,
    setIsDraggingAttachment,
    setPickingAgent,
    setPreviewAttachment,
    setProcessGroupLoad,
    setQuote,
    setSchedulingSend,
    setSendWheel,
    side,
    sideQuoteTarget,
    sshHosts,
    stoppingWaitingSubagents,
    setStoppingWaitingSubagents,
    subagentRowKeys,
    subagentRuns,
    t,
    terminalWorkbenchEphemeral,
    terminalWorkbenchScopeKey,
    updateScrollPosition,
    uploadBlobsRef,
    voice,
    voiceServiceOn,
    workbenchItems,
    workspace,
  };
}

export type ChatPanelState = ReturnType<typeof useChatPanelState>;
