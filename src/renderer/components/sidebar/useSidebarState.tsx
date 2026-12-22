import { useT } from '../../i18n';
import { useSidebarPins } from '../../session/useSidebarPins';
import { useFeatureModes, useFeaturesMoreOpen } from '../../session/featureToggles';
import { useKanbanTasks } from '../../session/kanbanTasks';
import { platform } from '../../platform';
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { connectionStateLabel, conversationDisplayTitle, getConversationStatus, healthLabelOf, isListedConversation, isNoneWorkspaceId, isPrivateConversation, isReadOnlyConversation, NONE_WORKSPACE_ID, noneWorkspaceRowBackendId, noneWorkspaceRowId, workspaceDisplayName } from '../../session/helpers';
import type { TodeXSession } from '../../session/useTodeXSession';
import { ownerBackendId } from '../../session/backendRouting';
import { collectWorkspaceTags, groupWorkspaceEntries, groupWorkspaceEntriesByTag, moveWorkspaceEntry, newWorkspaceGroupId, type WorkspaceDragSource, type WorkspaceDropTarget, workspaceLayoutPatches, type WorkspaceRecord, type WorkspaceSidebarEntry, type WorkspaceTagSection } from '@todex/protocol/todex';
import { type ContextMenu, DOCS_DISMISSED_KEY, isNoneEntry, isNoneRowId, NO_ROWS, NONE_GROUP_ID, pageCount, pageSlice, sameDropTarget, sameTimelineInfo, scopedKey, tagSectionKey, tagSectionWorkspaces, type TimelineInfo, WORKSPACE_VIEW_KEY, workspaceDropTargetAt, type WorkspaceGroupEntry } from './sidebarPrimitives';
import { useSidebarGroupCollapse } from '../../session/useSidebarGroupCollapse';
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

export function useSidebarState(props: Props) {
  const {
  session,
  open,
  onOpenChange,
  mobile = false,
  onCloseMobile,
  className,
  onCreateWorkspace,
  onEditWorkspace,
  onCreateConversation,
  onOpenSettings,
  onOpenProfile,
  onOpenKanban,
  onOpenArrange,
  onOpenHome,
  homeActive,
  onOpenTerminal,
  terminalActive = false,
  kanbanActive = false,
  arrangeActive = false,
  profileActive = false,
  onSelectConversation,
} = props;

  const t = useT();
  const isOpen = mobile || open;
  const { pins, togglePin } = useSidebarPins();
  const features = useFeatureModes();
  const featuresMoreOpen = useFeaturesMoreOpen();
  const allKanbanTasks = useKanbanTasks();
  // A disabled task board leaves no trace in the conversation list either.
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
  // None is listed once per backend: its row id names the backend, and each
  // row holds only that backend's None conversations (an untagged draft
  // belongs to the None in view).
  const activeRowId = isNoneWorkspaceId(session.activeWorkspaceId) ? noneWorkspaceRowId(session.noWorkspaceBackendId) : session.activeWorkspaceId;
  // A standalone page (home, terminal, plan, profile) replaces the
  // conversation in the main area, so the list stops marking the workspace
  // and conversation behind it; picking one of them leaves the page.
  const standalonePageActive = Boolean(homeActive) || terminalActive || kanbanActive || arrangeActive || profileActive;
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
  // Containers get no None row unless they already hold None conversations.
  const containerProfileIds = platform.containers.useProfileIds();
  const noneBackendsInUse = useMemo(() => new Set(session.conversations
    .filter((conversation) => isNoneWorkspaceId(conversation.workspaceId) && !conversation.archived && isListedConversation(conversation))
    .map((conversation) => ownerBackendId(conversation, null, session.noWorkspaceBackendId))), [session.conversations, session.noWorkspaceBackendId]);
  // Workspaces of every configured backend are live and editable here; only
  // those left behind by a removed backend profile render read-only below.
  // None becomes one row per backend, in the order they were added; several
  // of them form the built-in None group, each row named by its backend.
  const ownWorkspaces = useMemo(() => {
    // A disabled profile's backend is listed under the profile serving it.
    const enabled = session.backendConnections.filter((profile) => !profile.disabled);
    // Row ids are collection keys: a workspace id listed twice (two
    // profiles of one daemon) keeps its first record rather than crash.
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
  // Display names shared by several workspaces; only those rows show the
  // backend dot so same-named workspaces on different backends stay apart.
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
  // Newest conversation update per workspace, for the row tooltip.
  const workspaceLastActivity = useMemo(() => {
    const latest = new Map<string, number>();
    for (const conversation of session.conversations) {
      const rowId = rowIdOf(conversation);
      if (conversation.updatedAt > (latest.get(rowId) ?? 0)) latest.set(rowId, conversation.updatedAt);
    }
    return latest;
  }, [session.conversations, rowIdOf]);
  const { collapsedGroups, toggleGroupCollapsed } = useSidebarGroupCollapse();
  const dragSourceRef = useRef<WorkspaceDragSource | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<WorkspaceDropTarget | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<{ id: string; name: string } | null>(null);
  const [editingTags, setEditingTags] = useState<{ kind: 'workspace' | 'group'; id: string; tags: string[] } | null>(null);
  const [renaming, setRenaming] = useState<{ kind: 'workspace' | 'conversation'; id: string; name: string } | null>(null);
  // Delete asks first; `local` marks a legacy record that is only archived.
  const [deleting, setDeleting] = useState<{ kind: 'workspace' | 'conversation'; id: string; local?: boolean; backendConnectionId?: string } | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  // Other configured backends that are not connected right now.
  const offlineBackends = session.backendConnections.filter((profile) => (
    profile.id !== session.activeBackendConnectionId && profile.serverUrl.trim()
    && session.backendLinkStatus[profile.id]?.state !== 'open'
  )).length;
  const healthColor: 'success' | 'warning' | 'danger' = session.connectionState !== 'open'
    ? 'danger'
    : offlineBackends === 0 && session.connectionHealth.latencyMs !== null && session.connectionHealth.latencyMs <= 100
      ? 'success'
      : 'warning';
  // "Backend online · 42 ms" while connected, the connection state otherwise;
  // other backends that are down are counted after it.
  const focusConnectionLabel = session.connectionState === 'open'
    ? healthLabelOf(session.connectionHealth)
    : session.backendStarting
      ? t('conn.backendStarting')
      : connectionStateLabel(session.connectionState);
  const connectionLabel = offlineBackends > 0
    ? `${focusConnectionLabel} · ${t('sidebar.backendsOffline', { n: offlineBackends })}`
    : focusConnectionLabel;
  const [contextMenu, setContextMenu] = useState<ContextMenu>(null);
  // The menu keeps rendering its last target while it animates out.
  const lastContextMenuRef = useRef<ContextMenu>(contextMenu);
  if (contextMenu) lastContextMenuRef.current = contextMenu;
  const menu = contextMenu ?? lastContextMenuRef.current;
  // Notification history (finished conversations, app notices) for the header panel.
  const feed = useNotificationFeed();
  const unreadNotifications = feed.filter((item) => !item.read).length;
  // Entries about a conversation come back from storage without their text:
  // they name the conversation and what happened.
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
  // The docs card stays closed once dismissed.
  const [docsDismissed, setDocsDismissed] = useState(() => {
    try { return window.localStorage.getItem(DOCS_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const dismissDocs = () => {
    setDocsDismissed(true);
    try { window.localStorage.setItem(DOCS_DISMISSED_KEY, '1'); } catch { /* the card returns next launch */ }
  };
  // Quick search: filters the workspace and conversation lists by name.
  const [searchQuery, setSearchQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const query = searchQuery.trim().toLocaleLowerCase();
  const asideRef = useRef<HTMLElement>(null);
  // Section collapse states
  const [workspacesCollapsed, setWorkspacesCollapsed] = useState(false);
  const [conversationsCollapsed, setConversationsCollapsed] = useState(false);
  // Lists are paged PAGE_SIZE rows at a time. A page past the end (the list
  // shrank) is clamped where it is read.
  const [workspacePage, setWorkspacePage] = useState(1);
  // Workspaces of disconnected backends stay out of the list until the user
  // asks for them; they then join the pages.
  const [showOfflineWorkspaces, setShowOfflineWorkspaces] = useState(false);
  const [conversationPageState, setConversationPage] = useState(1);
  // Switching workspaces starts their conversations at the first page.
  useEffect(() => {
    setConversationPage(1);
  }, [activeRowId]);
  // Two modes only: the full 260px panel or the 60px icon rail. The rail
  // never widens on hover, focus or an open menu; the app header's toggle
  // (or the rail's search button) switches modes.
  const rail = !isOpen;
  // Unified layout: the workspace tree unfolds each workspace into its own
  // conversations, paged like the split list. The icon rail and search
  // results keep the split sections.
  const unifiedLayout = useSidebarLayout() === 'unified';
  // Agent marks move while their agent works, unless set static.
  const animatedIcons = useSidebarIconMotion() === 'animated';
  const paging = useSidebarPaging();
  const nested = unifiedLayout && !rail && !query;
  const { expandedWorkspaces, toggleWorkspaceExpanded, expandWorkspace } = useSidebarWorkspaceExpansion();
  const [rowConversationPages, setRowConversationPages] = useState<Record<string, number>>({});
  // The workspace in use opens: on entering the layout, and when a
  // conversation elsewhere is picked. Folding it afterwards is left alone.
  useEffect(() => {
    if (unifiedLayout && activeRowId) expandWorkspace(activeRowId);
  }, [unifiedLayout, activeRowId, expandWorkspace]);
  // The rail has no room for the field: collapsing drops the search.
  useEffect(() => {
    if (!rail) return;
    setSearchActive(false);
    setSearchQuery('');
  }, [rail]);
  // Mod+L opens the quick search, expanding a collapsed sidebar for it. It
  // is left to text fields and the terminal, where Ctrl+L clears the screen.
  useAppShortcuts({
    quickSearch: () => {
      // A closed compact-layout drawer is inert; nothing in it can take focus.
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
  // macOS hidden-inset chrome: the traffic lights sit over the top of the
  // sidebar, so its top strip is a drag region with room for them.
  const chromeStrip = insetChrome ? <div aria-hidden="true" className="window-drag -mx-3 -mt-3 h-7 shrink-0" /> : null;
  // Per conversation: its latest row and reply time, and its first prompt
  // (title fallback). Taken from the session stores, and kept while what the
  // rows show does not change, so a streamed delta into an existing row does
  // not re-render the sidebar.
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
  // Message text only matters while searching.
  const searchTimeline = useTimelineSelector(session.stores, (timeline) => (query ? timeline : NO_ROWS), Object.is);
  // Rate-limit badges read each conversation's follow-up queue.
  const followUpsById = useRuntimeSelector(session.stores, (runtimes) => {
    const map: Record<string, ConversationRuntime['followUps']> = {};
    for (const [id, runtime] of Object.entries(runtimes)) if (runtime.followUps) map[id] = runtime.followUps;
    return map;
  }, sameRecordValues);
  // Conversations whose turn ended while the agent still waits on background
  // tasks or active child agent calls: they keep reading as working until
  // those finish and report back.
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
  // A workspace surfaces its most urgent conversation status: a running turn
  // beats an unread error, which beats a plain unread marker — the same
  // precedence getConversationStatus uses per row.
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
  // A group's folder carries its most urgent workspace status (same
  // precedence), drawn in that workspace's ring style.
  const groupStatusOf = (entry: WorkspaceGroupEntry) => {
    const rank = { working: 3, issue: 2, unread: 1 } as const;
    let best: { kind: keyof typeof rank; style?: string } | null = null;
    for (const workspace of entry.workspaces) {
      const kind = workspaceStatusMap[workspace.id];
      if (kind && (!best || rank[kind] > rank[best.kind])) best = { kind, style: workspace.ringStyle };
    }
    return best;
  };
  const statusLabel = (kind: 'working' | 'issue' | 'unread') => (kind === 'working' ? t('sidebar.statusWorking') : kind === 'issue' ? t('sidebar.statusIssue') : t('sidebar.statusUnread'));
  // Workspaces use an explicit manual order and never move when a conversation updates.
  // The built-in None workspace always leads the list.
  const sortedWorkspaces = useMemo(() => [...ownWorkspaces].sort((a, b) => Number(isNoneRowId(b.id)) - Number(isNoneRowId(a.id)) || Number(pins.workspace.includes(b.id)) - Number(pins.workspace.includes(a.id)) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.createdAt - b.createdAt) || a.id.localeCompare(b.id)), [ownWorkspaces, pins.workspace]);
  // Conversations order by the last finished/stopped turn, so a running
  // conversation no longer re-sorts while it streams. Items that have never
  // completed keep their creation order.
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
  // Side chats (conversations reading another one live) list under the
  // conversation they read, like its agent calls, instead of beside it.
  const transcriptLinks = useSyncExternalStore(session.liveTranscripts.subscribe, session.liveTranscripts.snapshot);
  // Unified layout: every workspace row's top-level conversations, in list
  // order, and the side chats under each of them.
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
  // Top-level rows: lone workspaces and groups. "Show more" pages by these,
  // so a group counts as one row.
  const workspaceEntries = useMemo(() => groupWorkspaceEntries(sortedWorkspaces), [sortedWorkspaces]);
  // Rows on a backend that is not connected right now (the open row stays).
  // They are hidden from the list, not from layout edits: drag and group
  // changes still work on `workspaceEntries`, so they keep their place.
  const offlineWorkspaceIds = useMemo(() => new Set(ownWorkspaces
    .filter((workspace) => workspace.id !== activeRowId
      && session.backendLinkStatus[workspace.backendConnectionId || session.activeBackendConnectionId]?.state !== 'open')
    .map((workspace) => workspace.id)), [ownWorkspaces, activeRowId, session.backendLinkStatus, session.activeBackendConnectionId]);
  // A search and the revealed state list everything in its original order.
  const hideOfflineWorkspaces = !query && !showOfflineWorkspaces && offlineWorkspaceIds.size > 0;
  const listedEntries = useMemo(() => (hideOfflineWorkspaces
    ? workspaceEntries.flatMap((entry): WorkspaceSidebarEntry[] => {
      if (entry.kind === 'workspace') return offlineWorkspaceIds.has(entry.workspace.id) ? [] : [entry];
      const workspaces = entry.workspaces.filter((workspace) => !offlineWorkspaceIds.has(workspace.id));
      return workspaces.length > 0 ? [{ ...entry, workspaces }] : [];
    })
    : workspaceEntries), [hideOfflineWorkspaces, workspaceEntries, offlineWorkspaceIds]);
  const newGroupFallbackName = t('sidebar.newGroupName');
  // A search keeps the rows whose name matches; a group whose own name matches
  // keeps all of its workspaces, otherwise just the matching ones.
  const matchEntries = useCallback((entries: WorkspaceSidebarEntry[]) => {
    if (!query) return entries;
    const hit = (text: string) => text.toLocaleLowerCase().includes(query);
    return entries.flatMap((entry): WorkspaceSidebarEntry[] => {
      if (entry.kind === 'workspace') return hit(workspaceDisplayName(entry.workspace)) ? [entry] : [];
      if (hit(entry.name || newGroupFallbackName)) return [entry];
      const workspaces = entry.workspaces.filter((workspace) => hit(workspaceDisplayName(workspace)));
      return workspaces.length > 0 ? [{ ...entry, workspaces }] : [];
    });
  }, [query, newGroupFallbackName]);
  const matchedEntries = useMemo(() => matchEntries(listedEntries), [matchEntries, listedEntries]);
  // Grouping by tag (a per-device choice): the None rows stay on top, the
  // rest regroup into one section per tag. A search keeps a section whose tag
  // matches whole, otherwise its matching rows.
  const [tagView, setTagView] = useState(() => {
    try { return window.localStorage.getItem(WORKSPACE_VIEW_KEY) === 'tags'; } catch { return false; }
  });
  const toggleTagView = () => {
    setTagView((current) => {
      try { window.localStorage.setItem(WORKSPACE_VIEW_KEY, current ? 'groups' : 'tags'); } catch { /* the view resets next launch */ }
      return !current;
    });
  };
  const tagNoneEntries = useMemo(() => matchedEntries.filter(isNoneEntry), [matchedEntries]);
  const tagSections = useMemo(() => {
    if (!tagView) return [];
    const untaggedLabel = t('sidebar.untagged').toLocaleLowerCase();
    return groupWorkspaceEntriesByTag(listedEntries.filter((entry) => !isNoneEntry(entry))).flatMap((section): WorkspaceTagSection[] => {
      if (!query || (section.tag ?? untaggedLabel).toLocaleLowerCase().includes(query)) return [section];
      const entries = matchEntries(section.entries);
      return entries.length > 0 ? [{ ...section, entries }] : [];
    });
  }, [tagView, listedEntries, matchEntries, query, t]);
  const knownTags = useMemo(() => collectWorkspaceTags(ownWorkspaces), [ownWorkspaces]);
  const matchedWorkspaceCount = useMemo(() => {
    if (!tagView) {
      return matchedEntries.reduce((count, entry) => count + (entry.kind === 'group' ? entry.workspaces.length : 1), 0);
    }
    // Distinct workspaces: a tagged one may be listed under several tags.
    const ids = new Set<string>();
    for (const entry of [...tagNoneEntries, ...tagSections.flatMap((section) => section.entries)]) {
      if (entry.kind === 'group') entry.workspaces.forEach((workspace) => ids.add(workspace.id));
      else ids.add(entry.workspace.id);
    }
    return ids.size;
  }, [tagView, matchedEntries, tagNoneEntries, tagSections]);
  // Search results are shown whole; paging applies to the full list (the tag
  // view lists its sections whole).
  const workspacePages = pageCount(matchedEntries.length);
  const currentWorkspacePage = Math.min(workspacePage, workspacePages);
  const displayedEntries = useMemo(
    () => (query ? matchedEntries : pageSlice(matchedEntries, currentWorkspacePage, paging)),
    [matchedEntries, query, currentWorkspacePage, paging],
  );
  const workspaceEntriesRef = useRef(workspaceEntries);
  workspaceEntriesRef.current = workspaceEntries;
  // Search results open folded groups.
  const isGroupFolded = useCallback(
    (groupId: string) => !query && collapsedGroups.includes(groupId),
    [query, collapsedGroups],
  );
  // Children of a folded group stay mounted (they fold away with the
  // grid-rows transition) but leave keyboard navigation.
  const foldedWorkspaceKeys = useMemo(() => {
    const folded = (tagView ? tagNoneEntries : displayedEntries).flatMap((entry) => (
      entry.kind === 'group' && isGroupFolded(entry.id) ? entry.workspaces.map((workspace) => workspace.id) : []
    ));
    if (!tagView) return folded;
    // The rail lists a tag section's workspaces flat under its header.
    return [...folded, ...tagSections.flatMap((section) => (isGroupFolded(tagSectionKey(section))
      ? tagSectionWorkspaces(section).map((workspace) => scopedKey(tagSectionKey(section), workspace.id))
      : []))];
  }, [tagView, tagNoneEntries, tagSections, displayedEntries, isGroupFolded]);
  // Persists a regrouped or reordered layout as per-workspace sortOrder/groupId/groupName.
  const applyWorkspaceLayout = useCallback((next: WorkspaceSidebarEntry[]) => {
    for (const { id, patch } of workspaceLayoutPatches(next)) {
      if (!isNoneRowId(id)) session.updateWorkspace(id, patch);
    }
  }, [session]);
  // A search covers the conversations of every workspace (except those whose
  // directory is missing on the backend); titles are only resolved for every
  // conversation while it runs. Besides titles it matches the preview and the
  // prompts and replies cached on this device, ranking title matches first.
  const workspaceById = useMemo(() => new Map(session.workspaces.map((workspace) => [workspace.id, workspace])), [session.workspaces]);
  // The split list nests side chats the same way; a search lists them flat.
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
  // Drag-and-drop uses native listeners delegated from the workspace section;
  // each draggable row carries data-workspace-drag="<kind>:<id>". The tree
  // renders its rows after this effect runs, so an observer keeps `draggable`
  // in step with the attribute instead of marking rows once.
  const [workspaceSection, setWorkspaceSection] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!workspaceSection) return;
    const finish = () => {
      dragSourceRef.current = null;
      setDraggingKey(null);
      setDropTarget(null);
    };
    const markDraggable = () => {
      workspaceSection.querySelectorAll<HTMLElement>('[role="row"]').forEach((row) => {
        const draggable = row.hasAttribute('data-workspace-drag');
        if (row.draggable !== draggable) row.draggable = draggable;
      });
    };
    markDraggable();
    const observer = new MutationObserver(markDraggable);
    observer.observe(workspaceSection, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-workspace-drag'] });
    const rowOf = (event: globalThis.DragEvent) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-workspace-drag]') : null;
      const key = row?.dataset.workspaceDrag || '';
      const separator = key.indexOf(':');
      const kind = key.slice(0, separator);
      const id = key.slice(separator + 1);
      if (!row || (kind !== 'workspace' && kind !== 'group') || !id) return null;
      return { row, key, kind: kind as WorkspaceDragSource['kind'], id };
    };
    const targetAt = (event: globalThis.DragEvent) => {
      const source = dragSourceRef.current;
      const hit = rowOf(event);
      if (!source || !hit) return null;
      const rect = hit.row.getBoundingClientRect();
      const inGroup = hit.row.dataset.workspaceInGroup === 'true';
      return workspaceDropTargetAt(source, hit.kind, hit.id, inGroup, (event.clientY - rect.top) / Math.max(rect.height, 1));
    };
    const start = (event: globalThis.DragEvent) => {
      const hit = rowOf(event);
      if (!hit) return;
      dragSourceRef.current = { kind: hit.kind, id: hit.id };
      setDraggingKey(hit.key);
      event.dataTransfer?.setData('text/plain', hit.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    };
    const over = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current || !rowOf(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const target = targetAt(event);
      setDropTarget((current) => (sameDropTarget(current, target) ? current : target));
    };
    const drop = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      event.preventDefault();
      const source = dragSourceRef.current;
      const target = targetAt(event);
      finish();
      if (!source || !target) return;
      const current = workspaceEntriesRef.current;
      const groupId = newWorkspaceGroupId();
      const next = moveWorkspaceEntry(current, source, target, { id: groupId, fallbackName: newGroupFallbackName });
      if (next === current) return;
      applyWorkspaceLayout(next);
      const created = next.find((entry): entry is WorkspaceGroupEntry => entry.kind === 'group' && entry.id === groupId);
      if (created) setRenamingGroup({ id: created.id, name: created.name });
    };
    workspaceSection.addEventListener('dragstart', start);
    workspaceSection.addEventListener('dragover', over);
    workspaceSection.addEventListener('drop', drop);
    workspaceSection.addEventListener('dragend', finish);
    return () => {
      observer.disconnect();
      workspaceSection.removeEventListener('dragstart', start);
      workspaceSection.removeEventListener('dragover', over);
      workspaceSection.removeEventListener('drop', drop);
      workspaceSection.removeEventListener('dragend', finish);
    };
  }, [workspaceSection, applyWorkspaceLayout, newGroupFallbackName]);
  // Losing window focus closes the menu; outside presses close it through
  // the popover itself.
  useEffect(() => {
    const close = () => setContextMenu(null);
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, []);
  const openContextMenu = (event: MouseEvent, kind: NonNullable<ContextMenu>['kind'], id: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind, id, x: event.clientX, y: event.clientY });
  };
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const contextGroup = menu?.kind === 'group'
    ? workspaceEntries.find((entry): entry is WorkspaceGroupEntry => entry.kind === 'group' && entry.id === menu.id)
    : undefined;
  const contextWorkspaceGroupId = menu?.kind === 'workspace'
    ? workspaceEntries.find((entry): entry is WorkspaceGroupEntry => entry.kind === 'group' && entry.workspaces.some((workspace) => workspace.id === menu.id))?.id
    : undefined;
  const contextMoveTargets = menu?.kind === 'workspace'
    ? workspaceEntries.filter((entry): entry is WorkspaceGroupEntry => entry.kind === 'group' && entry.id !== contextWorkspaceGroupId && entry.id !== NONE_GROUP_ID)
    : [];
  const runGroupLayout = (next: WorkspaceSidebarEntry[]) => {
    applyWorkspaceLayout(next);
    setContextMenu(null);
  };
  // The built-in None workspace keeps only pin and icon actions.
  const contextIsNone = menu?.kind === 'workspace' && isNoneRowId(menu.id);
  // Read-only history (legacy plaintext, retired local Codex): no rename or fork.
  const contextReadOnly = menu?.kind === 'conversation'
    && isReadOnlyConversation(session.conversations.find((item) => item.id === menu.id));
  // Private conversations cannot be forked, and are never pinned (pins are stored).
  const contextPrivate = menu?.kind === 'conversation'
    && isPrivateConversation(session.conversations.find((item) => item.id === menu.id));
  const runContextAction = (action: 'rename' | 'edit' | 'tags' | 'fork' | 'pin' | 'delete') => {
    if (!menu || menu.kind === 'group') return;
    if (action === 'pin') {
      togglePin(menu.kind, menu.id);
      setContextMenu(null);
      return;
    }
    if (menu.kind === 'workspace') {
      const workspace = session.workspaces.find((item) => item.id === menu.id);
      if (!workspace) return;
      if (action === 'rename') setRenaming({ kind: 'workspace', id: workspace.id, name: workspace.name });
      else if (action === 'edit') onEditWorkspace(workspace.id);
      else if (action === 'tags') setEditingTags({ kind: 'workspace', id: workspace.id, tags: workspace.tags ?? [] });
      // The row's own backend: another backend may list a workspace with
      // the same id (same path).
      else if (action === 'delete') setDeleting({ kind: 'workspace', id: workspace.id, backendConnectionId: workspace.backendConnectionId ?? undefined });
    } else {
      const conversation = session.conversations.find((item) => item.id === menu.id);
      if (!conversation) return;
      if (action === 'rename') setRenaming({ kind: 'conversation', id: conversation.id, name: conversationDisplayTitle(conversation, timelineInfoMap[conversation.id]?.firstPrompt ?? '') });
      else if (action === 'fork') session.forkConversation(conversation.id);
      else if (action === 'delete') setDeleting({ kind: 'conversation', id: conversation.id, local: !conversation.v2ConversationId });
    }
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
  // The agents a conversation called (Agent Calling), listed under its row.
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
    applyWorkspaceLayout,
    asideRef,
    backgroundWaits,
    chromeStrip,
    closeContextMenu,
    collapsedGroups,
    confirmDelete,
    connectionLabel,
    contextGroup,
    contextIsNone,
    contextMenu,
    contextMoveTargets,
    contextPrivate,
    contextReadOnly,
    contextWorkspaceGroupId,
    conversationPage,
    conversationPages,
    conversationTaskMetaMap,
    conversationsByRow,
    conversationsCollapsed,
    currentWorkspacePage,
    deletePending,
    deleting,
    dismissDocs,
    displayedConversations,
    displayedEntries,
    docsDismissed,
    draggingKey,
    dropTarget,
    duplicateWorkspaceNames,
    editingTags,
    expandedWorkspaces,
    features,
    featuresMoreOpen,
    feed,
    foldedWorkspaceKeys,
    followUpsById,
    groupStatusOf,
    healthColor,
    isGroupFolded,
    knownTags,
    listSideChats,
    matchedConversations,
    matchedWorkspaceCount,
    menu,
    nested,
    notificationItems,
    offlineWorkspaceIds,
    openAgentCall,
    openContextMenu,
    openWorkspaceRow,
    ownWorkspaces,
    paging,
    pins,
    query,
    rail,
    renaming,
    renamingGroup,
    rowById,
    rowConversationPages,
    rowIdOf,
    rowSideChats,
    runContextAction,
    runGroupLayout,
    searchActive,
    searchQuery,
    searchSnippets,
    selectedConversationId,
    selectedRowId,
    setContextMenu,
    setConversationPage,
    setConversationsCollapsed,
    setDeleting,
    setEditingTags,
    setRenaming,
    setRenamingGroup,
    setRowConversationPages,
    setSearchActive,
    setSearchQuery,
    setShowOfflineWorkspaces,
    setWorkspacePage,
    setWorkspaceSection,
    setWorkspacesCollapsed,
    shellClassName,
    showOfflineWorkspaces,
    splitNone,
    statusLabel,
    statusSession,
    t,
    tagNoneEntries,
    tagSections,
    tagView,
    timelineInfoMap,
    toggleGroupCollapsed,
    toggleTagView,
    toggleWorkspaceExpanded,
    unreadNotifications,
    workspaceById,
    workspaceConversations,
    workspaceEntries,
    workspaceEntriesRef,
    workspaceLastActivity,
    workspacePages,
    workspaceStatusMap,
    workspacesCollapsed,
  };
}

export type SidebarState = ReturnType<typeof useSidebarState>;
