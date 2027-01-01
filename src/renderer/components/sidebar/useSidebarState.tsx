import { useT } from '../../i18n';
import { useSidebarPins } from '../../session/useSidebarPins';
import { useFeatureModes, useFeaturesMoreOpen } from '../../session/featureToggles';
import { useKanbanTasks } from '../../session/kanbanTasks';
import { platform } from '../../platform';
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { connectionStateLabel, conversationDisplayTitle, getConversationStatus, healthLabelOf, isListedConversation, isNoneWorkspaceId, isPrivateConversation, isReadOnlyConversation, NONE_WORKSPACE_ID, noneWorkspaceRowBackendId, noneWorkspaceRowId, workspaceDisplayName } from '../../session/helpers';
import type { TodeXSession } from '../../session/useTodeXSession';
import { ownerBackendId } from '../../session/backendRouting';
import type { WorkspaceRecord } from '@todex/protocol/todex';
import {
  collectWorkspaceIds,
  createBigWorkspace,
  createWorkspaceFolder,
  DEFAULT_BIG_WORKSPACE_ID,
  deleteWorkspaceFolder,
  dissolveBigWorkspace,
  findWorkspaceTreeNode,
  isWorkspaceNodeDescendant,
  listWorkspaceFolderTargets,
  moveWorkspaceTreeNode,
  newBigWorkspaceId,
  newWorkspaceFolderId,
  promoteNodeToBigWorkspace,
  reconcileBigWorkspaces,
  renameBigWorkspace,
  renameWorkspaceTreeNode,
  reorderOrMergeBigWorkspace,
  toggleWorkspaceNodeAsFolder,
  type BigWorkspace,
  type WorkspaceTreeNode,
} from '@todex/protocol/workspaceTree';
import {
  type ContextMenu,
  DOCS_DISMISSED_KEY,
  isNoneRowId,
  NO_ROWS,
  NONE_GROUP_ID,
  pageCount,
  pageSlice,
  sameDropTarget,
  sameTimelineInfo,
  type SidebarDragSource,
  type SidebarDropTarget,
  type TimelineInfo,
  workspaceIdOfRow,
} from './sidebarPrimitives';
import { setGroupCollapsed, useSidebarGroupCollapse } from '../../session/useSidebarGroupCollapse';
import {
  expandBigWorkspace,
  setBigWorkspaceCollapsed,
  setStoredBigWorkspaces,
  toggleBigWorkspaceCollapsed,
  useCollapsedBigWorkspaces,
  useStoredBigWorkspaces,
} from '../../session/workspaceTreeStore';
import { useNotificationFeed } from '../../session/notificationFeed';
import type { NotificationCenterItem } from '@/components/application/notification-center/notification-center';
import { relativeTime } from '../../lib/relativeTime';
import { useSidebarIconMotion, useSidebarLayout, useSidebarPaging, useSidebarWorkspaceExpansion } from '../../session/sidebarLayout';
import { useAppShortcuts } from '../../lib/shortcuts';
import { cx } from '@/utils/cx';
import { sameRecordValues, useConversationSummariesSelector, useRuntimeSelector, useTimelineSelector } from '../../session/conversationStore';
import { awaitedBackgroundTasks, type ConversationRuntime } from '@todex/protocol/conversationRuntime';
import { nestSideChats } from '../../session/sidebarSideChats';
import { searchConversations } from '../../session/conversationSearch';
import { toast } from '@/components/ui/toast-store';
import { hasActiveAgentCalls, sidebarAgentCalls } from '../../session/sidebarAgentCalls';
import type { Props } from '../AppSidebar';

function filterOfflineTreeNodes(nodes: readonly WorkspaceTreeNode[], offlineIds: ReadonlySet<string>): WorkspaceTreeNode[] {
  const out: WorkspaceTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'workspace') {
      if (!node.workspaceId || !offlineIds.has(node.workspaceId)) out.push(node);
      continue;
    }
    const children = filterOfflineTreeNodes(node.children ?? [], offlineIds);
    const selfOnline = Boolean(node.workspaceId && !offlineIds.has(node.workspaceId));
    if (selfOnline || children.length > 0 || !node.workspaceId) {
      if (node.workspaceId && offlineIds.has(node.workspaceId) && children.length === 0) continue;
      out.push({ ...node, children });
    }
  }
  return out;
}

function matchTreeNodes(
  nodes: readonly WorkspaceTreeNode[],
  query: string,
  rowById: ReadonlyMap<string, WorkspaceRecord>,
  fallbackFolderName: string,
): WorkspaceTreeNode[] {
  if (!query) return [...nodes];
  const hit = (text: string) => text.toLocaleLowerCase().includes(query);
  const out: WorkspaceTreeNode[] = [];
  for (const node of nodes) {
    const ws = node.workspaceId ? rowById.get(node.workspaceId) : undefined;
    const label = ws ? workspaceDisplayName(ws) : (node.name || fallbackFolderName);
    if (node.kind === 'workspace') {
      if (hit(label)) out.push(node);
      continue;
    }
    if (hit(label)) {
      out.push(node);
      continue;
    }
    const children = matchTreeNodes(node.children ?? [], query, rowById, fallbackFolderName);
    if (children.length > 0) out.push({ ...node, children });
  }
  return out;
}

export type SidebarPointerGesture = {
  key: string;
  toggleKey: string | null;
  x: number;
  y: number;
  moved: boolean;
  dragged: boolean;
};

export function useSidebarState(props: Props) {
  const {
    session,
    open,
    onOpenChange,
    mobile = false,
    className,
    onEditWorkspace,
    onSelectConversation,
  } = props;

  const t = useT();
  const isOpen = mobile || open;
  const { pins, togglePin } = useSidebarPins();
  const features = useFeatureModes();
  const featuresMoreOpen = useFeaturesMoreOpen();
  const allKanbanTasks = useKanbanTasks();
  const kanbanTasks = features.kanban === 'off' ? [] : allKanbanTasks;
  const insetChrome = platform.windowChrome === 'hidden-inset';

  const conversationTaskMetaMap = useMemo(() => {
    const map: Record<string, { count: number; pending: number }> = {};
    for (const task of kanbanTasks) {
      if (!task.conversationId || task.deletedAt) continue;
      const meta = map[task.conversationId] ??= { count: 0, pending: 0 };
      meta.count += 1;
      if (task.status !== 'done') meta.pending += 1;
    }
    return map;
  }, [kanbanTasks]);

  const activeRowId = isNoneWorkspaceId(session.activeWorkspaceId) ? noneWorkspaceRowId(session.noWorkspaceBackendId) : session.activeWorkspaceId;
  const standalonePageActive = Boolean(props.homeActive) || Boolean(props.terminalActive) || Boolean(props.kanbanActive) || Boolean(props.arrangeActive) || Boolean(props.profileActive);
  const selectedRowId = standalonePageActive ? '' : activeRowId;
  const selectedConversationId = standalonePageActive ? null : session.activeConversationId;

  const rowIdOf = useCallback((conversation: TodeXSession['conversations'][number]) => (
    isNoneWorkspaceId(conversation.workspaceId)
      ? noneWorkspaceRowId(ownerBackendId(conversation, null, session.noWorkspaceBackendId))
      : conversation.workspaceId
  ), [session.noWorkspaceBackendId]);

  const workspaceConversations = useMemo(() => (
    session.conversations.filter(
      (conversation) => rowIdOf(conversation) === activeRowId && !conversation.archived && isListedConversation(conversation),
    )
  ), [activeRowId, rowIdOf, session.conversations]);

  const containerProfileIds = platform.containers.useProfileIds();
  const noneBackendsInUse = useMemo(() => new Set(session.conversations
    .filter((conversation) => isNoneWorkspaceId(conversation.workspaceId) && !conversation.archived && isListedConversation(conversation))
    .map((conversation) => ownerBackendId(conversation, null, session.noWorkspaceBackendId))), [session.conversations, session.noWorkspaceBackendId]);

  const ownWorkspaces = useMemo(() => {
    const enabled = session.backendConnections.filter((profile) => !profile.disabled);
    const seen = new Set<string>();
    const listed = session.workspaces.filter((workspace) => !isNoneWorkspaceId(workspace.id) && (
      !workspace.backendConnectionId || enabled.some((profile) => profile.id === workspace.backendConnectionId)
    ) && !seen.has(workspace.id) && Boolean(seen.add(workspace.id)));
    const none = session.workspaces.find((workspace) => isNoneWorkspaceId(workspace.id));
    if (!none) return listed;
    const profiles = enabled
      .filter((profile) => !platform.containers.isContainerProfile(profile, containerProfileIds) || noneBackendsInUse.has(profile.id))
      .sort((a, b) => a.createdAt - b.createdAt);
    const grouped = profiles.length > 1;
    const rows = profiles.map((profile, index): WorkspaceRecord => ({
      ...none,
      id: noneWorkspaceRowId(profile.id),
      name: grouped ? profile.name : t('sidebar.noWorkspace'),
      groupId: grouped ? NONE_GROUP_ID : undefined,
      groupName: grouped ? t('sidebar.noWorkspace') : undefined,
      backendConnectionId: profile.id,
      sortOrder: index,
    }));
    return [...rows, ...listed];
  }, [session.workspaces, session.backendConnections, containerProfileIds, noneBackendsInUse, t]);

  const openWorkspaceRow = (rowId: string) => {
    const noneBackendId = noneWorkspaceRowBackendId(rowId);
    if (noneBackendId === null) session.selectWorkspace(rowId);
    else session.selectWorkspace(NONE_WORKSPACE_ID, noneBackendId || undefined);
  };

  const rowById = useMemo(() => new Map(ownWorkspaces.map((workspace) => [workspace.id, workspace])), [ownWorkspaces]);
  const splitNone = ownWorkspaces.filter((workspace) => isNoneRowId(workspace.id)).length > 1;

  const duplicateWorkspaceNames = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const workspace of session.workspaces) {
      const name = workspaceDisplayName(workspace);
      if (seen.has(name)) duplicates.add(name);
      else seen.add(name);
    }
    return duplicates;
  }, [session.workspaces]);

  const workspaceLastActivity = useMemo(() => {
    const latest = new Map<string, number>();
    for (const conversation of session.conversations) {
      const rowId = rowIdOf(conversation);
      if (conversation.updatedAt > (latest.get(rowId) ?? 0)) latest.set(rowId, conversation.updatedAt);
    }
    return latest;
  }, [session.conversations, rowIdOf]);

  const { collapsedGroups, toggleGroupCollapsed, expandGroup } = useSidebarGroupCollapse();
  const storedBigWorkspaces = useStoredBigWorkspaces();
  const collapsedBigWorkspaces = useCollapsedBigWorkspaces();
  const collapsedGroupsRef = useRef(collapsedGroups);
  collapsedGroupsRef.current = collapsedGroups;
  const collapsedBigWorkspacesRef = useRef(collapsedBigWorkspaces);
  collapsedBigWorkspacesRef.current = collapsedBigWorkspaces;

  const dragSourceRef = useRef<SidebarDragSource | null>(null);
  const pointerGestureRef = useRef<SidebarPointerGesture | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<SidebarDropTarget | null>(null);
  const [creatingFolder, setCreatingFolder] = useState<{ bigWorkspaceId: string; parentNodeId?: string | null } | null>(null);
  const [creatingBigWorkspace, setCreatingBigWorkspace] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null);
  const [renamingBigWorkspace, setRenamingBigWorkspace] = useState<{ id: string; name: string } | null>(null);
  const [renaming, setRenaming] = useState<{ kind: 'workspace' | 'conversation'; id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<{ kind: 'workspace' | 'conversation'; id: string; local?: boolean; backendConnectionId?: string } | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  const offlineBackends = session.backendConnections.filter((profile) => (
    profile.id !== session.activeBackendConnectionId && profile.serverUrl.trim()
    && session.backendLinkStatus[profile.id]?.state !== 'open'
  )).length;
  const healthColor: 'success' | 'warning' | 'danger' = session.connectionState !== 'open'
    ? 'danger'
    : offlineBackends === 0 && session.connectionHealth.latencyMs !== null && session.connectionHealth.latencyMs <= 100
      ? 'success'
      : 'warning';
  const focusConnectionLabel = session.connectionState === 'open'
    ? healthLabelOf(session.connectionHealth)
    : session.backendStarting
      ? t('conn.backendStarting')
      : connectionStateLabel(session.connectionState);
  const connectionLabel = offlineBackends > 0
    ? `${focusConnectionLabel} · ${t('sidebar.backendsOffline', { n: offlineBackends })}`
    : focusConnectionLabel;

  const [contextMenu, setContextMenu] = useState<ContextMenu>(null);
  const lastContextMenuRef = useRef<ContextMenu>(contextMenu);
  if (contextMenu) lastContextMenuRef.current = contextMenu;
  const menu = contextMenu ?? lastContextMenuRef.current;

  const feed = useNotificationFeed();
  const unreadNotifications = feed.filter((item) => !item.read).length;
  const restoredTitle = (item: (typeof feed)[number]) => session.conversations.find((conversation) => conversation.id === item.conversationId)?.title?.trim() || t('notify.restoredConversation');
  const restoredDescription = (item: (typeof feed)[number]) => (item.kind !== 'conversation' ? t('notify.restoredNotice')
    : item.status === 'success' ? t('notify.restoredReply') : t('notify.restoredRequest'));
  const notificationItems: NotificationCenterItem[] = feed.map((item) => ({
    id: item.id,
    category: item.kind === 'conversation' ? 'mentions' : 'system',
    group: '',
    title: item.restored ? restoredTitle(item) : item.title,
    description: item.restored ? restoredDescription(item) : item.description,
    timestamp: relativeTime(item.at),
    unread: !item.read,
    status: item.status,
    actions: item.kind === 'conversation' && item.conversationId ? [{ id: 'open', label: t('notify.openConversation') }] : undefined,
  }));

  const [docsDismissed, setDocsDismissed] = useState(() => {
    try { return window.localStorage.getItem(DOCS_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const dismissDocs = () => {
    setDocsDismissed(true);
    try { window.localStorage.setItem(DOCS_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const query = searchQuery.trim().toLocaleLowerCase();
  const asideRef = useRef<HTMLElement>(null);

  const [conversationsCollapsed, setConversationsCollapsed] = useState(false);
  const [showOfflineWorkspaces, setShowOfflineWorkspaces] = useState(false);
  const [conversationPageState, setConversationPage] = useState(1);

  useEffect(() => {
    setConversationPage(1);
  }, [activeRowId]);

  const rail = !isOpen;
  const unifiedLayout = useSidebarLayout() === 'unified';
  const animatedIcons = useSidebarIconMotion() === 'animated';
  const paging = useSidebarPaging();
  const nested = unifiedLayout && !rail && !query;
  const { expandedWorkspaces, toggleWorkspaceExpanded, expandWorkspace } = useSidebarWorkspaceExpansion();
  const [rowConversationPages, setRowConversationPages] = useState<Record<string, number>>({});

  useEffect(() => {
    if (unifiedLayout && activeRowId) expandWorkspace(activeRowId);
  }, [unifiedLayout, activeRowId, expandWorkspace]);

  useEffect(() => {
    if (!rail) return;
    setSearchActive(false);
    setSearchQuery('');
  }, [rail]);

  useAppShortcuts({
    quickSearch: () => {
      if (asideRef.current?.closest('[inert]')) return;
      if (rail) onOpenChange?.(true);
      setSearchActive(true);
    },
  });

  const shellClassName = cx(
    'relative',
    !mobile && 'transition-[width,padding] duration-300 ease-in-out motion-reduce:transition-none',
    className,
  );
  const chromeStrip = insetChrome ? <div aria-hidden="true" className="window-drag -mx-3 -mt-3 h-7 shrink-0" /> : null;

  const sameInfo = useMemo(
    () => sameTimelineInfo(Object.fromEntries(session.conversations.map((conversation) => [conversation.id, conversation.lastReadAt ?? 0]))),
    [session.conversations],
  );
  const timelineInfoMap = useConversationSummariesSelector(session.stores, (summaries) => {
    const map: Record<string, TimelineInfo> = {};
    for (const [id, summary] of Object.entries(summaries)) {
      map[id] = {
        latestAt: summary.latestAt,
        latestEntry: summary.latestEntry,
        latestIncomingAt: summary.latestIncomingAt,
        firstPrompt: summary.firstPrompt,
        firstPromptAt: summary.firstPromptAt,
      };
    }
    return map;
  }, sameInfo);
  const searchTimeline = useTimelineSelector(session.stores, (timeline) => (query ? timeline : NO_ROWS), Object.is, Boolean(query));
  const followUpsById = useRuntimeSelector(session.stores, (runtimes) => {
    const map: Record<string, ConversationRuntime['followUps']> = {};
    for (const [id, runtime] of Object.entries(runtimes)) if (runtime.followUps) map[id] = runtime.followUps;
    return map;
  }, sameRecordValues);
  const runtimeBackgroundWaits = useRuntimeSelector(session.stores, (runtimes) => {
    const map: Record<string, boolean> = {};
    for (const [id, runtime] of Object.entries(runtimes)) if (awaitedBackgroundTasks(runtime.backgroundTasks).length > 0) map[id] = true;
    return map;
  }, sameRecordValues);
  const backgroundWaits = useMemo(() => {
    const map: Record<string, boolean> = { ...runtimeBackgroundWaits };
    for (const conversation of session.conversations) {
      if (map[conversation.id]) continue;
      if (hasActiveAgentCalls({
        live: session.agentCallsByConversation[conversation.id],
        children: conversation.v2ConversationId ? session.agentCallChildren.get(conversation.v2ConversationId) : undefined,
      })) {
        map[conversation.id] = true;
      }
    }
    return map;
  }, [runtimeBackgroundWaits, session.conversations, session.agentCallsByConversation, session.agentCallChildren]);
  const statusSession = useMemo(
    () => ({ activeConversationId: session.activeConversationId, turnIds: session.turnIds, backgroundWaits, readSyncBackends: session.readSyncBackends }),
    [session.activeConversationId, session.turnIds, backgroundWaits, session.readSyncBackends],
  );

  const workspaceStatusMap = useMemo(() => {
    const rank = { working: 3, issue: 2, unread: 1 } as const;
    const map: Record<string, keyof typeof rank> = {};
    for (const conversation of session.conversations) {
      if (!conversation.workspaceId || conversation.archived || !isListedConversation(conversation)) continue;
      const status = getConversationStatus(statusSession, conversation, timelineInfoMap[conversation.id]?.latestEntry, timelineInfoMap[conversation.id]?.latestIncomingAt);
      if (!status) continue;
      const rowId = rowIdOf(conversation);
      const current = map[rowId];
      if (!current || rank[status.kind] > rank[current]) {
        map[rowId] = status.kind;
      }
    }
    return map;
  }, [session, statusSession, timelineInfoMap, rowIdOf]);

  const folderStatusOf = useCallback((node: WorkspaceTreeNode) => {
    const rank = { working: 3, issue: 2, unread: 1 } as const;
    let best: { kind: keyof typeof rank; style?: string } | null = null;
    for (const wsId of collectWorkspaceIds([node])) {
      const kind = workspaceStatusMap[wsId];
      if (kind && (!best || rank[kind] > rank[best.kind])) {
        best = { kind, style: rowById.get(wsId)?.ringStyle };
      }
    }
    return best;
  }, [workspaceStatusMap, rowById]);

  const statusLabel = (kind: 'working' | 'issue' | 'unread') => (kind === 'working' ? t('sidebar.statusWorking') : kind === 'issue' ? t('sidebar.statusIssue') : t('sidebar.statusUnread'));

  const sortedWorkspaces = useMemo(
    () => [...ownWorkspaces].sort((a, b) => Number(isNoneRowId(b.id)) - Number(isNoneRowId(a.id)) || Number(pins.workspace.includes(b.id)) - Number(pins.workspace.includes(a.id)) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.createdAt - b.createdAt) || a.id.localeCompare(b.id)),
    [ownWorkspaces, pins.workspace],
  );

  const compareConversations = useCallback((a: TodeXSession['conversations'][number], b: TodeXSession['conversations'][number]) => {
    const pinOrder = Number(pins.conversation.includes(b.id)) - Number(pins.conversation.includes(a.id));
    if (pinOrder) return pinOrder;
    const aTime = a.lastCompletedAt || a.createdAt || 0;
    const bTime = b.lastCompletedAt || b.createdAt || 0;
    if (bTime !== aTime) return bTime - aTime;
    if ((b.createdAt || 0) !== (a.createdAt || 0)) return (b.createdAt || 0) - (a.createdAt || 0);
    return a.id.localeCompare(b.id);
  }, [pins.conversation]);

  const sortedConversations = useMemo(
    () => [...workspaceConversations].sort(compareConversations),
    [workspaceConversations, compareConversations],
  );

  const transcriptLinks = useSyncExternalStore(session.liveTranscripts.subscribe, session.liveTranscripts.snapshot);
  const { conversationsByRow, rowSideChats } = useMemo(() => {
    const byRow = new Map<string, TodeXSession['conversations']>();
    const sideChats = new Map<string, TodeXSession['conversations']>();
    if (!unifiedLayout) return { conversationsByRow: byRow, rowSideChats: sideChats };
    for (const conversation of session.conversations) {
      if (conversation.archived || !isListedConversation(conversation)) continue;
      const rowId = rowIdOf(conversation);
      const list = byRow.get(rowId);
      if (list) list.push(conversation);
      else byRow.set(rowId, [conversation]);
    }
    for (const [rowId, list] of byRow) {
      const { top, childrenOf } = nestSideChats(list.sort(compareConversations), transcriptLinks);
      byRow.set(rowId, top);
      for (const [parentId, children] of childrenOf) sideChats.set(parentId, children);
    }
    return { conversationsByRow: byRow, rowSideChats: sideChats };
  }, [unifiedLayout, session.conversations, rowIdOf, compareConversations, transcriptLinks]);

  // Multi-BigWorkspace tree reconciled against live workspaces.
  const bigWorkspaces = useMemo(
    () => reconcileBigWorkspaces(storedBigWorkspaces, sortedWorkspaces, t('sidebar.workspaces'), { isPinnedTop: isNoneRowId }),
    [storedBigWorkspaces, sortedWorkspaces, t],
  );
  const bigWorkspacesRef = useRef<BigWorkspace[]>(bigWorkspaces);
  bigWorkspacesRef.current = bigWorkspaces;

  const offlineWorkspaceIds = useMemo(() => new Set(ownWorkspaces
    .filter((workspace) => workspace.id !== activeRowId
      && session.backendLinkStatus[workspace.backendConnectionId || session.activeBackendConnectionId]?.state !== 'open')
    .map((workspace) => workspace.id)), [ownWorkspaces, activeRowId, session.backendLinkStatus, session.activeBackendConnectionId]);

  const hideOfflineWorkspaces = !query && !showOfflineWorkspaces && offlineWorkspaceIds.size > 0;
  const newFolderFallbackName = t('sidebar.newFolderName');

  const visibleBigWorkspaces = useMemo(() => {
    return bigWorkspaces.flatMap((bw): BigWorkspace[] => {
      const onlineItems = hideOfflineWorkspaces ? filterOfflineTreeNodes(bw.items, offlineWorkspaceIds) : bw.items;
      if (!query) return [{ ...bw, items: onlineItems }];
      if (bw.name.toLocaleLowerCase().includes(query)) return [{ ...bw, items: onlineItems }];
      const matchedItems = matchTreeNodes(onlineItems, query, rowById, newFolderFallbackName);
      return matchedItems.length > 0 ? [{ ...bw, items: matchedItems }] : [];
    });
  }, [bigWorkspaces, hideOfflineWorkspaces, offlineWorkspaceIds, query, rowById, newFolderFallbackName]);

  const matchedWorkspaceCount = useMemo(() => {
    const ids = new Set<string>();
    for (const bw of visibleBigWorkspaces) {
      for (const id of collectWorkspaceIds(bw.items)) ids.add(id);
    }
    return ids.size;
  }, [visibleBigWorkspaces]);

  const isFolderFolded = useCallback(
    (folderId: string) => !query && collapsedGroups.includes(folderId),
    [query, collapsedGroups],
  );

  const isBigWorkspaceCollapsed = useCallback(
    (bigWorkspaceId: string) => !query && collapsedBigWorkspaces.includes(bigWorkspaceId),
    [query, collapsedBigWorkspaces],
  );

  const commitBigWorkspaces = useCallback((next: BigWorkspace[]) => {
    setStoredBigWorkspaces(next);
  }, []);

  const workspaceById = useMemo(() => new Map(session.workspaces.map((workspace) => [workspace.id, workspace])), [session.workspaces]);
  const listSideChats = useMemo(() => nestSideChats(sortedConversations, transcriptLinks), [sortedConversations, transcriptLinks]);

  const { matchedConversations, searchSnippets } = useMemo(() => {
    if (!query) return { matchedConversations: listSideChats.top, searchSnippets: new Map<string, string>() };
    const hidden = new Set(session.workspaces.filter((workspace) => workspace.pathMissing).map((workspace) => workspace.id));
    const messagesById = new Map<string, string[]>();
    for (const entry of searchTimeline) {
      if (!entry.conversationId || !entry.subtitle) continue;
      const message = entry.kind === 'outgoing'
        || (entry.kind === 'incoming' && (!entry.category || entry.category === 'assistant_final' || entry.category === 'assistant_progress'));
      if (!message) continue;
      const texts = messagesById.get(entry.conversationId);
      if (texts) texts.push(entry.subtitle);
      else messagesById.set(entry.conversationId, [entry.subtitle]);
    }
    const hits = searchConversations(
      session.conversations.filter((conversation) => workspaceById.has(conversation.workspaceId)).sort(compareConversations),
      query,
      (conversation) => conversationDisplayTitle(conversation, timelineInfoMap[conversation.id]?.firstPrompt ?? ''),
      hidden,
      (conversation) => [conversation.preview ?? '', ...(messagesById.get(conversation.id) ?? [])],
    );
    return {
      matchedConversations: hits.map((hit) => hit.conversation),
      searchSnippets: new Map(hits.flatMap((hit) => (hit.snippet ? [[hit.conversation.id, hit.snippet] as const] : []))),
    };
  }, [sortedConversations, listSideChats, query, session.conversations, session.workspaces, searchTimeline, timelineInfoMap, workspaceById, compareConversations]);

  const conversationPages = pageCount(matchedConversations.length);
  const conversationPage = Math.min(conversationPageState, conversationPages);
  const displayedConversations = useMemo(() => {
    return query ? matchedConversations : pageSlice(matchedConversations, conversationPage, paging);
  }, [matchedConversations, query, conversationPage, paging]);

  // Drag-and-drop delegated on the entire workspaces area (supports nested folders + cross-big-workspace + big-workspace reorder/merge + drop-to-new-big-workspace).
  const [workspaceArea, setWorkspaceArea] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!workspaceArea) return;
    const finish = () => {
      dragSourceRef.current = null;
      if (pointerGestureRef.current) {
        pointerGestureRef.current.dragged = true;
        pointerGestureRef.current.moved = true;
      }
      setDraggingKey(null);
      setDropTarget(null);
    };
    const markDraggable = () => {
      workspaceArea.querySelectorAll<HTMLElement>('[data-tree-drag]').forEach((el) => {
        if (!el.draggable) el.draggable = true;
      });
    };
    markDraggable();
    const observer = new MutationObserver(markDraggable);
    observer.observe(workspaceArea, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-tree-drag'] });

    const parseDragEl = (target: EventTarget | null) => {
      const el = target instanceof Element ? target.closest<HTMLElement>('[data-tree-drag]') : null;
      const raw = el?.dataset.treeDrag ?? '';
      if (!el || !raw) return null;
      if (raw.startsWith('node:')) {
        const rest = raw.slice('node:'.length);
        const sep = rest.indexOf(':');
        if (sep < 0) return null;
        return {
          el,
          key: raw,
          source: { kind: 'ws-node' as const, bigWorkspaceId: rest.slice(0, sep), nodeId: rest.slice(sep + 1) },
          nodeKind: el.dataset.nodeKind as 'workspace' | 'folder' | undefined,
          isNone: el.dataset.nodeNone === 'true',
        };
      }
      if (raw.startsWith('bigws:')) {
        const bigWorkspaceId = raw.slice('bigws:'.length);
        if (!bigWorkspaceId) return null;
        return {
          el,
          key: raw,
          source: { kind: 'bigws' as const, bigWorkspaceId },
        };
      }
      return null;
    };

    const resolveTarget = (event: globalThis.DragEvent): SidebarDropTarget | null => {
      const source = dragSourceRef.current;
      if (!source) return null;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (!targetEl) return null;

      if (source.kind === 'bigws') {
        const sec = targetEl.closest<HTMLElement>('[data-bigws-section]');
        const dstId = sec?.dataset.bigwsSection;
        if (!sec || !dstId || dstId === source.bigWorkspaceId) return null;
        const rect = sec.getBoundingClientRect();
        const fraction = (event.clientY - rect.top) / Math.max(rect.height, 1);
        const position = fraction < 0.28 ? 'before' : fraction > 0.72 ? 'after' : 'into';
        return { kind: 'bigws', bigWorkspaceId: dstId, position };
      }

      // source.kind === 'ws-node'
      if (targetEl.closest('[data-new-bigws-drop]')) {
        return { kind: 'new-bigws' };
      }

      const hit = parseDragEl(targetEl);
      if (hit && hit.source.kind === 'ws-node') {
        const dstBwId = hit.source.bigWorkspaceId;
        const dstNodeId = hit.source.nodeId;
        if (dstNodeId === source.nodeId) return null;
        if (dstBwId === source.bigWorkspaceId) {
          const bw = bigWorkspacesRef.current.find((item) => item.id === dstBwId);
          if (bw && isWorkspaceNodeDescendant(bw.items, source.nodeId, dstNodeId)) return null;
        }
        const rect = hit.el.getBoundingClientRect();
        const fraction = (event.clientY - rect.top) / Math.max(rect.height, 1);
        if (fraction < 0.25) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'before' };
        if (fraction > 0.75) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'after' };
        if (hit.nodeKind === 'folder') return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'into' };
        if (!hit.isNone) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'merge' };
        return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'after' };
      }

      const sec = targetEl.closest<HTMLElement>('[data-bigws-section]');
      const dstBwId = sec?.dataset.bigwsSection;
      if (dstBwId) return { kind: 'bigws-root', bigWorkspaceId: dstBwId };
      return null;
    };

    const start = (event: globalThis.DragEvent) => {
      const hit = parseDragEl(event.target);
      if (!hit) return;
      // Do not stop propagation: React Aria's usePress listens for dragstart at
      // the React root to cancel an active press (critical in WebKit/Safari
      // where pointercancel does not fire when native dragging begins).
      if (pointerGestureRef.current) {
        pointerGestureRef.current.dragged = true;
        pointerGestureRef.current.moved = true;
      } else {
        pointerGestureRef.current = {
          key: hit.el.dataset.key ?? '',
          toggleKey: null,
          x: event.clientX,
          y: event.clientY,
          moved: true,
          dragged: true,
        };
      }
      dragSourceRef.current = hit.source;
      setDraggingKey(hit.key);
      event.dataTransfer?.setData('text/plain', hit.key);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    };

    const over = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const target = resolveTarget(event);
      if (!target) {
        setDropTarget(null);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      setDropTarget((current) => (sameDropTarget(current, target) ? current : target));
    };

    const drop = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const source = dragSourceRef.current;
      const target = resolveTarget(event);
      event.preventDefault();
      finish();
      if (!target) return;
      const current = bigWorkspacesRef.current;

      if (source.kind === 'bigws' && target.kind === 'bigws') {
        const wasCollapsed = collapsedBigWorkspacesRef.current.includes(source.bigWorkspaceId);
        const mergedFolderId = target.position === 'into' ? newWorkspaceFolderId() : undefined;
        const next = reorderOrMergeBigWorkspace(current, source.bigWorkspaceId, target.bigWorkspaceId, target.position, mergedFolderId);
        commitBigWorkspaces(next);
        if (target.position === 'into') {
          if (wasCollapsed && mergedFolderId) setGroupCollapsed(mergedFolderId, true);
          expandBigWorkspace(target.bigWorkspaceId);
        }
        return;
      }

      if (source.kind === 'ws-node') {
        if (target.kind === 'new-bigws') {
          const sourceNode = findWorkspaceTreeNode(current, source.nodeId)?.node;
          const keepCollapsed = Boolean(
            sourceNode && sourceNode.kind === 'folder' && !sourceNode.workspaceId
            && collapsedGroupsRef.current.includes(source.nodeId),
          );
          const bigId = newBigWorkspaceId();
          const next = promoteNodeToBigWorkspace(current, source.nodeId, { id: bigId });
          commitBigWorkspaces(next);
          if (keepCollapsed) setBigWorkspaceCollapsed(bigId, true);
          else expandBigWorkspace(bigId);
          const created = next.find((bw) => bw.id === bigId);
          if (created) setRenamingBigWorkspace({ id: created.id, name: created.name });
          return;
        }
        if (target.kind === 'node' || target.kind === 'bigws-root') {
          const folderId = newWorkspaceFolderId();
          const next = moveWorkspaceTreeNode(current, source.nodeId, target, { id: folderId, fallbackName: newFolderFallbackName });
          commitBigWorkspaces(next);
          expandBigWorkspace(target.bigWorkspaceId);
          if (target.kind === 'node' && target.position === 'into') expandGroup(target.nodeId);
          if (target.kind === 'node' && target.position === 'merge') {
            const created = findWorkspaceTreeNode(next, folderId)?.node;
            if (created) {
              expandGroup(created.id);
              setRenamingFolder({ id: created.id, name: created.name });
            }
          }
        }
      }
    };

    workspaceArea.addEventListener('dragstart', start);
    workspaceArea.addEventListener('dragover', over);
    workspaceArea.addEventListener('drop', drop);
    workspaceArea.addEventListener('dragend', finish);
    return () => {
      observer.disconnect();
      workspaceArea.removeEventListener('dragstart', start);
      workspaceArea.removeEventListener('dragover', over);
      workspaceArea.removeEventListener('drop', drop);
      workspaceArea.removeEventListener('dragend', finish);
    };
  }, [workspaceArea, commitBigWorkspaces, expandGroup, newFolderFallbackName]);

  useEffect(() => {
    const close = () => setContextMenu(null);
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, []);

  const openBigWsContextMenu = (event: MouseEvent, bigWorkspaceId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind: 'bigws', id: bigWorkspaceId, x: event.clientX, y: event.clientY });
  };
  const openWsNodeContextMenu = (event: MouseEvent, bigWorkspaceId: string, nodeId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind: 'ws-node', bigWorkspaceId, id: nodeId, x: event.clientX, y: event.clientY });
  };
  const openConversationContextMenu = (event: MouseEvent, conversationId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind: 'conversation', id: conversationId, x: event.clientX, y: event.clientY });
  };
  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const contextBigWorkspace = menu?.kind === 'bigws'
    ? bigWorkspaces.find((bw) => bw.id === menu.id)
    : undefined;
  const contextNodeLocation = menu?.kind === 'ws-node'
    ? findWorkspaceTreeNode(bigWorkspaces, menu.id)
    : null;
  const contextNode = contextNodeLocation?.node;
  const contextWorkspace = contextNode?.workspaceId ? rowById.get(contextNode.workspaceId) : undefined;
  const contextIsNone = Boolean(
    contextNode && (
      contextNode.id === `wf_${NONE_GROUP_ID}`
      || (contextNode.workspaceId && isNoneRowId(contextNode.workspaceId))
    ),
  );
  const contextMoveFolders = useMemo(() => {
    if (menu?.kind !== 'ws-node' || contextIsNone) return [];
    return listWorkspaceFolderTargets(bigWorkspaces, menu.id).filter((item) => item.folderId !== `wf_${NONE_GROUP_ID}`);
  }, [menu, contextIsNone, bigWorkspaces]);
  const contextOtherBigWorkspaces = useMemo(() => {
    if (!contextNodeLocation || contextIsNone) return [];
    return bigWorkspaces.filter((bw) => bw.id !== contextNodeLocation.bigWorkspace.id);
  }, [contextNodeLocation, contextIsNone, bigWorkspaces]);

  const contextReadOnly = menu?.kind === 'conversation'
    && isReadOnlyConversation(session.conversations.find((item) => item.id === menu.id));
  const contextPrivate = menu?.kind === 'conversation'
    && isPrivateConversation(session.conversations.find((item) => item.id === menu.id));

  const runTreeAction = (next: BigWorkspace[]) => {
    commitBigWorkspaces(next);
    setContextMenu(null);
  };

  const handleCreateFolder = (bigWorkspaceId: string, name: string, parentNodeId?: string | null) => {
    const id = newWorkspaceFolderId();
    commitBigWorkspaces(createWorkspaceFolder(bigWorkspacesRef.current, bigWorkspaceId, { id, name, parentNodeId }));
    expandBigWorkspace(bigWorkspaceId);
    if (parentNodeId) expandGroup(parentNodeId);
    expandGroup(id);
  };

  const handleCreateBigWorkspace = (name: string, memberNodeIds: string[]) => {
    const id = newBigWorkspaceId();
    commitBigWorkspaces(createBigWorkspace(bigWorkspacesRef.current, { id, name, memberNodeIds }));
    expandBigWorkspace(id);
  };

  const handleToggleWorkspaceAsFolder = (nodeId: string) => {
    const loc = findWorkspaceTreeNode(bigWorkspacesRef.current, nodeId);
    if (!loc) return;
    const turningIntoFolder = loc.node.kind === 'workspace';
    runTreeAction(toggleWorkspaceNodeAsFolder(bigWorkspacesRef.current, nodeId));
    if (turningIntoFolder) expandGroup(nodeId);
  };

  const handlePromoteToBigWorkspace = (nodeId: string) => {
    const id = newBigWorkspaceId();
    const next = promoteNodeToBigWorkspace(bigWorkspacesRef.current, nodeId, { id });
    runTreeAction(next);
    expandBigWorkspace(id);
  };

  const handleDeleteFolder = (nodeId: string) => {
    runTreeAction(deleteWorkspaceFolder(bigWorkspacesRef.current, nodeId));
  };

  const handleDissolveBigWorkspace = (bigWorkspaceId: string) => {
    runTreeAction(dissolveBigWorkspace(bigWorkspacesRef.current, bigWorkspaceId));
  };

  const handleMoveNodeToFolder = (nodeId: string, bigWorkspaceId: string, folderId: string) => {
    runTreeAction(moveWorkspaceTreeNode(
      bigWorkspacesRef.current,
      nodeId,
      { kind: 'node', bigWorkspaceId, nodeId: folderId, position: 'into' },
      { id: newWorkspaceFolderId(), fallbackName: newFolderFallbackName },
    ));
    expandBigWorkspace(bigWorkspaceId);
    expandGroup(folderId);
  };

  const handleMoveNodeToBigWorkspace = (nodeId: string, bigWorkspaceId: string) => {
    runTreeAction(moveWorkspaceTreeNode(
      bigWorkspacesRef.current,
      nodeId,
      { kind: 'bigws-root', bigWorkspaceId },
      { id: newWorkspaceFolderId(), fallbackName: newFolderFallbackName },
    ));
    expandBigWorkspace(bigWorkspaceId);
  };

  const runWorkspaceContextAction = (action: 'rename' | 'edit' | 'pin' | 'delete') => {
    if (!contextNode?.workspaceId) return;
    const rowId = contextNode.workspaceId;
    if (action === 'pin') {
      togglePin('workspace', rowId);
      setContextMenu(null);
      return;
    }
    const workspace = session.workspaces.find((item) => item.id === rowId);
    if (!workspace) return;
    if (action === 'rename') setRenaming({ kind: 'workspace', id: workspace.id, name: workspace.name });
    else if (action === 'edit') onEditWorkspace(workspace.id);
    else if (action === 'delete') setDeleting({ kind: 'workspace', id: workspace.id, backendConnectionId: workspace.backendConnectionId ?? undefined });
    setContextMenu(null);
  };

  const runConversationContextAction = (action: 'rename' | 'fork' | 'pin' | 'delete') => {
    if (menu?.kind !== 'conversation') return;
    if (action === 'pin') {
      togglePin('conversation', menu.id);
      setContextMenu(null);
      return;
    }
    const conversation = session.conversations.find((item) => item.id === menu.id);
    if (!conversation) return;
    if (action === 'rename') setRenaming({ kind: 'conversation', id: conversation.id, name: conversationDisplayTitle(conversation, timelineInfoMap[conversation.id]?.firstPrompt ?? '') });
    else if (action === 'fork') session.forkConversation(conversation.id);
    else if (action === 'delete') setDeleting({ kind: 'conversation', id: conversation.id, local: !conversation.v2ConversationId });
    setContextMenu(null);
  };

  const confirmDelete = async () => {
    if (!deleting || deletePending) return;
    if (deleting.kind === 'workspace') {
      session.removeWorkspace(deleting.id, deleting.backendConnectionId);
      setDeleting(null);
      return;
    }
    setDeletePending(true);
    try {
      const outcome = await session.deleteConversation(deleting.id);
      if (outcome.status === 'skipped') {
        toast.warning(outcome.code === 'CONFLICT' ? t('sidebar.deleteRunning') : outcome.message || t('sidebar.deleteFailed'));
      }
      setDeleting(null);
    } catch (error) {
      toast.danger(t('sidebar.deleteFailed'), { description: error instanceof Error ? error.message : undefined });
    } finally {
      setDeletePending(false);
    }
  };

  const agentCallsOf = (conversation: TodeXSession['conversations'][number]) => sidebarAgentCalls({
    live: session.agentCallsByConversation[conversation.id],
    children: conversation.v2ConversationId ? session.agentCallChildren.get(conversation.v2ConversationId) : undefined,
    selected: conversation.id === selectedConversationId,
  });

  const openAgentCall = (parentId: string, childId: string) => {
    void session.openAgentCallConversation(parentId, childId)
      .then(() => onSelectConversation?.())
      .catch((error: unknown) => toast.danger(error instanceof Error ? error.message : t('agentCalls.parentMissing')));
  };

  return {
    activeRowId,
    agentCallsOf,
    animatedIcons,
    asideRef,
    backgroundWaits,
    bigWorkspaces,
    bigWorkspacesRef,
    chromeStrip,
    closeContextMenu,
    collapsedBigWorkspaces,
    collapsedGroups,
    commitBigWorkspaces,
    confirmDelete,
    connectionLabel,
    contextBigWorkspace,
    contextIsNone,
    contextMenu,
    contextMoveFolders,
    contextNode,
    contextNodeLocation,
    contextOtherBigWorkspaces,
    contextPrivate,
    contextReadOnly,
    contextWorkspace,
    conversationPage,
    conversationPages,
    conversationTaskMetaMap,
    conversationsByRow,
    conversationsCollapsed,
    creatingBigWorkspace,
    creatingFolder,
    deletePending,
    deleting,
    dismissDocs,
    displayedConversations,
    docsDismissed,
    dragSourceRef,
    draggingKey,
    dropTarget,
    duplicateWorkspaceNames,
    expandedWorkspaces,
    features,
    featuresMoreOpen,
    feed,
    folderStatusOf,
    followUpsById,
    handleCreateBigWorkspace,
    handleCreateFolder,
    handleDeleteFolder,
    handleDissolveBigWorkspace,
    handleMoveNodeToBigWorkspace,
    handleMoveNodeToFolder,
    handlePromoteToBigWorkspace,
    handleToggleWorkspaceAsFolder,
    healthColor,
    isBigWorkspaceCollapsed,
    isFolderFolded,
    listSideChats,
    matchedConversations,
    matchedWorkspaceCount,
    menu,
    nested,
    notificationItems,
    offlineWorkspaceIds,
    openAgentCall,
    openBigWsContextMenu,
    openConversationContextMenu,
    openWorkspaceRow,
    openWsNodeContextMenu,
    ownWorkspaces,
    paging,
    pins,
    pointerGestureRef,
    query,
    rail,
    renameBigWorkspace: (id: string, name: string) => commitBigWorkspaces(renameBigWorkspace(bigWorkspacesRef.current, id, name)),
    renameFolder: (id: string, name: string) => commitBigWorkspaces(renameWorkspaceTreeNode(bigWorkspacesRef.current, id, name)),
    renaming,
    renamingBigWorkspace,
    renamingFolder,
    rowById,
    rowConversationPages,
    rowIdOf,
    rowSideChats,
    runConversationContextAction,
    runWorkspaceContextAction,
    searchActive,
    searchQuery,
    searchSnippets,
    selectedConversationId,
    selectedRowId,
    setContextMenu,
    setConversationPage,
    setConversationsCollapsed,
    setCreatingBigWorkspace,
    setCreatingFolder,
    setDeleting,
    setRenaming,
    setRenamingBigWorkspace,
    setRenamingFolder,
    setRowConversationPages,
    setSearchActive,
    setSearchQuery,
    setShowOfflineWorkspaces,
    setWorkspaceArea,
    shellClassName,
    showOfflineWorkspaces,
    splitNone,
    statusLabel,
    statusSession,
    t,
    timelineInfoMap,
    toggleBigWorkspaceCollapsed,
    toggleGroupCollapsed,
    toggleWorkspaceExpanded,
    unreadNotifications,
    visibleBigWorkspaces,
    workspaceById,
    workspaceConversations,
    workspaceLastActivity,
    workspaceStatusMap,
  };
}

export type SidebarState = ReturnType<typeof useSidebarState>;
