import { type KeyboardEvent, type MouseEvent, type PointerEvent, type SyntheticEvent } from 'react';
import type { TodeXSession } from '../session/useTodeXSession';
import { DashboardSidebar } from '@/components/application/dashboard/dashboard-sidebar';
import { DashboardUserMenu } from '@/components/application/dashboard/dashboard-user-menu';
import { Chip } from '@/components/base/badges/chip';
import { NotificationCenter } from '@/components/application/notification-center/notification-center';
import { markAllNotificationsRead, markNotificationRead } from '../session/notificationFeed';
import { shortcutKeys } from '../lib/shortcuts';
import { Announcement } from '@/components/base/announcement/announcement';
import { IconAddLine, IconArrowDownSLine, IconBookOpenLine, IconDeleteBinLine, IconEdit2Line, IconFolder3Fill, IconFolderAddLine, IconFolderReduceLine, IconFoldersFill, IconFoldersLine, IconFolderTransferLine, IconGitBranchLine, IconPaletteLine, IconPencilLine, IconPriceTag3Line, IconPushpin2Fill } from '@/components/foundations/icons/icons';
import { DOCS_URL, DROP_CLASS, FOCUS_RING, PointMenu, QUIET_BUTTON, rowClassName, RowContent, SectionHeader, SidebarPagination, SUBMENU_CHEVRON, SwatchPicker, workspaceIdOfRow } from './sidebar/sidebarPrimitives';
import { DashboardTeamMenu } from '@/components/application/dashboard/dashboard-team-menu';
import { AppIcon } from './AppIcon';
import { cx } from '@/utils/cx';
import { IconAction } from '@/components/ui/icon-action';
import { WorkspaceHoverTooltip } from './WorkspaceHoverTooltip';
import { Dialog, GridList, GridListItem, SubmenuTrigger } from 'react-aria-components';
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view';
import { ShortcutHint } from './ShortcutHint';
import { Menu, MenuItem, MenuPopover, MenuSeparator } from '@/components/ui/menu';
import { collectWorkspaceIds, WORKSPACE_TREE_NAME_MAX } from '@todex/protocol/workspaceTree';
import { ringStyleKey, WORKSPACE_ICON_CHOICES, WORKSPACE_ICON_TINT, WORKSPACE_RING_STYLES } from './workspaceIcons';
import { WorkspaceStatusRing } from './WorkspaceIcon';
import { RenameDialog } from './RenameDialog';
import { ConfirmDialog } from '@/components/ui/modal';
import { CreateBigWorkspaceDialog } from './sidebar/CreateBigWorkspaceDialog';
import { useSidebarState } from './sidebar/useSidebarState';
import { buildSidebarTree } from './sidebar/buildSidebarTree';

export { DOCS_URL } from './sidebar/sidebarPrimitives';
export type Props = {
  session: TodeXSession;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  mobile?: boolean;
  onCloseMobile?: () => void;
  className?: string;
  onCreateWorkspace: () => void;
  onEditWorkspace: (workspaceId: string) => void;
  onCreateConversation: (workspaceId?: string, options?: { backendConnectionId?: string }) => void;
  onOpenSettings: () => void;
  onOpenProfile: () => void;
  onOpenKanban: () => void;
  onOpenArrange: () => void;
  onOpenHome: () => void;
  homeActive?: boolean;
  onOpenTerminal: () => void;
  terminalActive?: boolean;
  kanbanActive?: boolean;
  arrangeActive?: boolean;
  profileActive?: boolean;
  onSelectConversation?: () => void;
};

export function AppSidebar(props: Props) {
  const { session, onOpenChange, mobile = false, onCloseMobile, onCreateWorkspace, onCreateConversation, onOpenProfile, profileActive = false, onSelectConversation } = props;
  const state = useSidebarState(props);
  const {
    activeRowId,
    agentCallsOf,
    asideRef,
    bigWorkspaces,
    chromeStrip,
    closeContextMenu,
    collapsedGroups,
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
    feed,
    handleCreateBigWorkspace,
    handleCreateFolder,
    handleDeleteFolder,
    handleDissolveBigWorkspace,
    handleMoveNodeToBigWorkspace,
    handleMoveNodeToFolder,
    handlePromoteToBigWorkspace,
    handleToggleWorkspaceAsFolder,
    isBigWorkspaceCollapsed,
    matchedConversations,
    matchedWorkspaceCount,
    menu,
    nested,
    notificationItems,
    offlineWorkspaceIds,
    openAgentCall,
    openBigWsContextMenu,
    openConversationContextMenu,
    ownWorkspaces,
    paging,
    pins,
    pointerGestureRef,
    query,
    rail,
    renameBigWorkspace,
    renameFolder,
    renaming,
    renamingBigWorkspace,
    renamingFolder,
    runConversationContextAction,
    runWorkspaceContextAction,
    searchActive,
    searchQuery,
    setContextMenu,
    setConversationPage,
    setConversationsCollapsed,
    setCreatingBigWorkspace,
    setCreatingFolder,
    setDeleting,
    setRenaming,
    setRenamingBigWorkspace,
    setRenamingFolder,
    setSearchActive,
    setSearchQuery,
    setShowOfflineWorkspaces,
    setWorkspaceArea,
    shellClassName,
    showOfflineWorkspaces,
    t,
    toggleBigWorkspaceCollapsed,
    toggleGroupCollapsed,
    unreadNotifications,
    visibleBigWorkspaces,
    workspaceConversations,
  } = state;

  const {
    activateTreeKey,
    agentCallPieces,
    collectTreeBranches,
    conversationRow,
    createConversationIn,
    identityMark,
    isToggleTreeKey,
    nothingMatches,
    primaryItems,
    renderRailItems,
    renderTreeNode,
    secondaryItems,
    selectedKeysForBigWorkspace,
    sideChatPieces,
    sideChatsOf,
    syncing,
    workspaceTooltipContent,
  } = buildSidebarTree(props, state);

  const multiBigWorkspaces = bigWorkspaces.length > 1;
  const draggingWsNode = Boolean(draggingKey?.startsWith('node:'));
  const stopRowAction = (event: SyntheticEvent) => event.stopPropagation();
  const stopRowActionKeys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };
  const DRAG_THRESHOLD_PX = 4;
  // React Aria Tree fires onSelectionChange on pointerdown, which would toggle a
  // collapsed folder the instant the user starts dragging it. Defer pointer toggles
  // to click and suppress toggles/expansions once the pointer moves or drags.
  const onTreePointerDownCapture = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      pointerGestureRef.current = null;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const key = target?.closest<HTMLElement>('[data-key]')?.dataset.key ?? '';
    if (!target || !key) {
      pointerGestureRef.current = null;
      return;
    }
    const isInteractive = Boolean(target.closest('button, a, [slot="chevron"]'));
    pointerGestureRef.current = {
      key,
      toggleKey: !isInteractive && isToggleTreeKey(key) ? key : null,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      dragged: false,
    };
  };
  const onTreePointerMoveCapture = (event: PointerEvent<HTMLElement>) => {
    const gesture = pointerGestureRef.current;
    if (!gesture) return;
    if ((event.buttons & 1) === 0 && !dragSourceRef.current) {
      pointerGestureRef.current = null;
      return;
    }
    if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= DRAG_THRESHOLD_PX) {
      gesture.moved = true;
    }
  };
  const onTreeKeyDownCapture = () => {
    pointerGestureRef.current = null;
  };
  const onTreeClick = (event: MouseEvent<HTMLElement>) => {
    const gesture = pointerGestureRef.current;
    pointerGestureRef.current = null;
    const moved = Boolean(
      gesture && (
        gesture.dragged
        || gesture.moved
        || (event.detail !== 0 && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= DRAG_THRESHOLD_PX)
      ),
    );
    if ((event.detail !== 0 && moved) || dragSourceRef.current || draggingKey) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const pendingKey = gesture?.toggleKey ?? null;
    if (!pendingKey || event.detail === 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('button, a, [slot="chevron"]')) return;
    const key = target.closest<HTMLElement>('[data-key]')?.dataset.key ?? '';
    if (key === pendingKey) activateTreeKey(key);
  };
  const onTreeSelectionChange = (keys: 'all' | Iterable<unknown>) => {
    const key = keys === 'all' ? '' : String([...keys][0] ?? '');
    if (!key || dragSourceRef.current) return;
    const gesture = pointerGestureRef.current;
    if (isToggleTreeKey(key) && gesture && (gesture.key === key || gesture.dragged || gesture.moved)) return;
    activateTreeKey(key);
  };
  const handleTreeExpandedChange = (
    branches: ReadonlyArray<{ key: string; foldId: string; toggle: () => void }>,
    expandedKeys: ReadonlySet<string>,
    keys: ReadonlySet<unknown>,
  ) => {
    const gesture = pointerGestureRef.current;
    if (dragSourceRef.current || gesture?.dragged || gesture?.moved) return;
    const toggled = new Set<string>();
    for (const branch of branches) {
      if (keys.has(branch.key) === expandedKeys.has(branch.key) || toggled.has(branch.foldId)) continue;
      toggled.add(branch.foldId);
      branch.toggle();
    }
  };

  return (
    <DashboardSidebar
      ref={asideRef}
      data-state={rail ? 'collapsed' : 'expanded'}
      data-tour="sidebar"
      className={shellClassName}
      mobile={mobile}
      flat={mobile}
      onClose={onCloseMobile}
      closeLabel={t('sidebar.closeSidebar')}
      collapsed={rail}
      onCollapsedChange={(collapsed) => onOpenChange?.(!collapsed)}
      collapseButton={false}
      chrome={chromeStrip}
      header={({ collapsed, suppressHover, onHoverSuppressionEnd }) => (
        <DashboardUserMenu
          collapsed={collapsed}
          suppressHover={suppressHover}
          onHoverSuppressionEnd={onHoverSuppressionEnd}
          avatar={identityMark}
          name="TodeX"
          badge={(
            <span className="flex items-center gap-1.5">
              <Chip variant="caption" color="neutral" className="py-0.5">V2</Chip>
              {unreadNotifications ? <span aria-label={t('notify.unreadCount', { count: unreadNotifications })} className="size-2 rounded-full bg-accent-500" /> : null}
            </span>
          )}
          aria-label={`TodeX · ${connectionLabel}`}
          menuLabel={t('notify.center')}
          panelClassName="w-[400px] p-0 rounded-3xl border-0 bg-transparent shadow-none"
        >
          {(close) => (
            <NotificationCenter
              className="max-w-none"
              title={t('notify.center')}
              emptyMessage={t('notify.empty')}
              notifications={notificationItems}
              labels={{
                tabs: { all: t('notify.tabAll'), mentions: t('notify.tabConversations'), system: t('notify.tabSystem') },
                unread: (count) => t('notify.unreadCount', { count }),
                noUnread: t('notify.noUnread'),
                markAllRead: t('notify.markAllRead'),
                emptyHint: t('notify.emptyHint'),
                unreadDot: t('notify.unread'),
                category: t('notify.category'),
              }}
              onMarkAllRead={markAllNotificationsRead}
              onItemRead={markNotificationRead}
              onAction={(id) => {
                const item = feed.find((entry) => entry.id === id);
                if (!item?.workspaceId || !item.conversationId) return;
                close();
                if (mobile) onCloseMobile?.();
                session.selectConversation(item.workspaceId, item.conversationId);
                onSelectConversation?.();
              }}
            />
          )}
        </DashboardUserMenu>
      )}
      items={primaryItems}
      search={{
        value: searchQuery,
        onChange: setSearchQuery,
        label: t('sidebar.quickSearch'),
        placeholder: t('sidebar.searchPlaceholder'),
        'aria-label': t('sidebar.searchAria'),
        clearLabel: t('sidebar.clearSearch'),
        shortcut: shortcutKeys('quickSearch'),
        active: searchActive,
        onActiveChange: setSearchActive,
      }}
      secondaryItems={secondaryItems}
      announcement={docsDismissed ? null : (
        <Announcement
          icon={IconBookOpenLine}
          title={t('sidebar.docsTitle')}
          description={t('sidebar.docsDescription')}
          actionLabel={t('sidebar.docsAction')}
          onAction={() => window.open(DOCS_URL, '_blank', 'noopener')}
          dismissible
          closeLabel={t('common.dismiss')}
          onClose={dismissDocs}
        />
      )}
      footer={({ collapsed, flat }) => (
        <DashboardTeamMenu
          collapsed={collapsed}
          className={flat ? '!bg-background-secondary-default' : undefined}
          avatar={<AppIcon />}
          title="TodeX"
          subtitle={connectionLabel}
          aria-label={t('app.profile')}
          onPress={() => {
            if (mobile) onCloseMobile?.();
            onOpenProfile();
          }}
          isSelected={profileActive}
        />
      )}
    >
      {() => (
        <>
          {syncing ? (
            rail ? null : <p className="px-2 py-1 text-body-regular text-text-secondary">{t('sidebar.syncing')}</p>
          ) : (
            <div className={cx('flex flex-col gap-4', !rail && 'px-0.5')}>
              {nothingMatches ? <p className="px-2 py-3 text-body-regular text-text-tertiary">{t('sidebar.noResults')}</p> : null}

              {/* Multiple independent Big Workspaces */}
              {query && matchedWorkspaceCount === 0 ? null : (
                <div
                  ref={setWorkspaceArea}
                  className={cx('flex flex-col', multiBigWorkspaces ? 'gap-1' : 'gap-2.5')}
                  onPointerDownCapture={onTreePointerDownCapture}
                  onPointerMoveCapture={onTreePointerMoveCapture}
                  onKeyDownCapture={onTreeKeyDownCapture}
                  onClickCapture={onTreeClick}
                >
                  <WorkspaceHoverTooltip disabled={Boolean(draggingKey) || Boolean(contextMenu)} renderContent={workspaceTooltipContent}>
                    {rail ? (
                      ownWorkspaces.length > 0 ? (
                        <GridList
                          aria-label={t('sidebar.workspaces')}
                          className="flex flex-col outline-none"
                          onAction={(key) => activateTreeKey(String(key))}
                        >
                          {renderRailItems(visibleBigWorkspaces)}
                        </GridList>
                      ) : null
                    ) : (
                      visibleBigWorkspaces.map((bw, index) => {
                        const collapsed = isBigWorkspaceCollapsed(bw.id);
                        const bwWorkspaceCount = collectWorkspaceIds(bw.items).length;
                        const childBranches = collectTreeBranches(bw.items);
                        const branches = multiBigWorkspaces
                          ? [
                              {
                                key: `bigws:${bw.id}`,
                                foldId: `bigws:${bw.id}`,
                                open: !collapsed,
                                toggle: () => toggleBigWorkspaceCollapsed(bw.id),
                              },
                              ...childBranches,
                            ]
                          : childBranches;
                        const expandedKeys = new Set(branches.filter((branch) => branch.open).map((branch) => branch.key));
                        const selectedKeys = selectedKeysForBigWorkspace(bw);
                        const sectionDrop = dropTarget?.kind === 'bigws' && dropTarget.bigWorkspaceId === bw.id
                          ? DROP_CLASS[dropTarget.position]
                          : dropTarget?.kind === 'bigws-root' && dropTarget.bigWorkspaceId === bw.id
                            ? DROP_CLASS.into
                            : undefined;

                        if (multiBigWorkspaces) {
                          const childItems = bw.items.length === 0
                            ? [(
                                <TreeViewItem
                                  key={`empty-bigws:${bw.id}`}
                                  id={`empty-bigws:${bw.id}`}
                                  label={ownWorkspaces.length === 0 ? t('sidebar.noWorkspaces') : t('sidebar.emptyBigWorkspace')}
                                  icon={null}
                                  className="cursor-default bg-transparent text-caption-1-regular text-text-tertiary"
                                />
                              )]
                            : bw.items.map((node) => renderTreeNode(bw.id, node));

                          return (
                            <section
                              key={bw.id}
                              data-bigws-section={bw.id}
                              className={cx(
                                'relative flex flex-col rounded-xl transition-colors duration-150',
                                draggingKey === `bigws:${bw.id}` && 'opacity-40',
                                sectionDrop,
                              )}
                            >
                              <TreeView
                                key={`bw_${bw.id}_multi_${showOfflineWorkspaces}`}
                                aria-label={bw.name}
                                className="rounded-none border-0 bg-transparent p-0"
                                selectionMode="single"
                                selectionBehavior="replace"
                                selectedKeys={selectedKeys}
                                expandedKeys={expandedKeys}
                                onExpandedChange={(keys) => handleTreeExpandedChange(branches, expandedKeys, keys)}
                                onSelectionChange={onTreeSelectionChange}
                              >
                                <TreeViewItem
                                  key={`bigws:${bw.id}`}
                                  id={`bigws:${bw.id}`}
                                  label={bw.name}
                                  leading={<IconFoldersFill aria-hidden className="size-3.5 shrink-0 text-accent-500" />}
                                  labelContent={(
                                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                                      <span className="truncate text-body-medium text-text-secondary"><bdi>{bw.name}</bdi></span>
                                      <span className="shrink-0 text-caption-1-regular text-text-tertiary">({bwWorkspaceCount})</span>
                                    </span>
                                  )}
                                  trailingContent={(
                                    <span
                                      className="flex shrink-0 items-center gap-0.5"
                                      onPointerDown={stopRowAction}
                                      onPointerUp={stopRowAction}
                                      onMouseDown={stopRowAction}
                                      onMouseUp={stopRowAction}
                                      onClick={stopRowAction}
                                      onKeyDown={stopRowActionKeys}
                                      onKeyUp={stopRowActionKeys}
                                    >
                                      <IconAction
                                        size="xs"
                                        icon={IconFolderAddLine}
                                        aria-label={t('sidebar.newWorkspaceFolder')}
                                        tooltip
                                        onClick={() => setCreatingFolder({ bigWorkspaceId: bw.id, parentNodeId: null })}
                                      />
                                      {index === 0 ? (
                                        <IconAction
                                          size="xs"
                                          icon={IconFoldersLine}
                                          aria-label={t('sidebar.newBigWorkspace')}
                                          tooltip
                                          onClick={() => setCreatingBigWorkspace(true)}
                                        />
                                      ) : null}
                                      <span className="relative inline-flex shrink-0">
                                        <IconAction
                                          size="xs"
                                          icon={IconAddLine}
                                          aria-label={t('sidebar.newWorkspace')}
                                          onClick={() => onCreateWorkspace()}
                                        />
                                        {index === 0 ? <ShortcutHint id="newWorkspace" className="absolute -top-1.5 -end-1.5 z-10" /> : null}
                                      </span>
                                    </span>
                                  )}
                                  className={({ isHovered, isPressed }) => cx(
                                    isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
                                    'text-body-medium text-text-secondary',
                                  )}
                                  data-tree-drag={`bigws:${bw.id}`}
                                  onContextMenu={(event) => openBigWsContextMenu(event, bw.id)}
                                >
                                  {childItems}
                                </TreeViewItem>
                              </TreeView>
                            </section>
                          );
                        }

                        return (
                          <section
                            key={bw.id}
                            data-bigws-section={bw.id}
                            className={cx(
                              'relative flex flex-col gap-1 rounded-2xl transition-colors duration-150',
                              draggingKey === `bigws:${bw.id}` && 'opacity-40',
                              sectionDrop,
                            )}
                          >
                            <SectionHeader
                              label={bw.name}
                              count={bwWorkspaceCount}
                              collapsed={collapsed}
                              expandLabel={t('sidebar.expandWorkspaces')}
                              collapseLabel={t('sidebar.collapseWorkspaces')}
                              onToggle={() => toggleBigWorkspaceCollapsed(bw.id)}
                              addLabel={t('sidebar.newWorkspace')}
                              onAdd={() => onCreateWorkspace()}
                              hint={index === 0 ? 'newWorkspace' : undefined}
                              onContextMenu={(event) => openBigWsContextMenu(event, bw.id)}
                              actions={(
                                <>
                                  <IconAction
                                    size="xs"
                                    icon={IconFolderAddLine}
                                    aria-label={t('sidebar.newWorkspaceFolder')}
                                    tooltip
                                    onClick={() => setCreatingFolder({ bigWorkspaceId: bw.id, parentNodeId: null })}
                                  />
                                  {index === 0 ? (
                                    <IconAction
                                      size="xs"
                                      icon={IconFoldersLine}
                                      aria-label={t('sidebar.newBigWorkspace')}
                                      tooltip
                                      onClick={() => setCreatingBigWorkspace(true)}
                                    />
                                  ) : null}
                                </>
                              )}
                            />

                            {!collapsed && (
                              bw.items.length === 0 ? (
                                <p className="px-2 py-1 text-caption-1-regular text-text-tertiary">
                                  {ownWorkspaces.length === 0 ? t('sidebar.noWorkspaces') : t('sidebar.emptyBigWorkspace')}
                                </p>
                              ) : (
                                <TreeView
                                  key={`bw_${bw.id}_single_${showOfflineWorkspaces}`}
                                  aria-label={bw.name}
                                  className="rounded-none border-0 bg-transparent p-0"
                                  selectionMode="single"
                                  selectionBehavior="replace"
                                  selectedKeys={selectedKeys}
                                  expandedKeys={expandedKeys}
                                  onExpandedChange={(keys) => handleTreeExpandedChange(branches, expandedKeys, keys)}
                                  onSelectionChange={onTreeSelectionChange}
                                >
                                  {bw.items.map((node) => renderTreeNode(bw.id, node))}
                                </TreeView>
                              )
                            )}
                          </section>
                        );
                      })
                    )}
                  </WorkspaceHoverTooltip>

                  {/* Dropzone / quick creator for promoting a workspace or folder into a brand-new Big Workspace */}
                  {!rail && !query && (multiBigWorkspaces || draggingWsNode) ? (
                    <button
                      type="button"
                      data-new-bigws-drop="true"
                      onClick={() => setCreatingBigWorkspace(true)}
                      className={cx(
                        'mt-1 flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed px-2 text-caption-1-medium transition-colors duration-150',
                        dropTarget?.kind === 'new-bigws'
                          ? 'border-accent-500 bg-badge-new-background text-badge-new-text'
                          : 'border-border-button-default text-text-tertiary hover:border-border-button-hover hover:bg-background-secondary-hover hover:text-text-primary',
                        FOCUS_RING,
                      )}
                    >
                      <IconAddLine aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate">
                        {draggingWsNode ? t('sidebar.dropToNewBigWorkspace') : t('sidebar.newBigWorkspace')}
                      </span>
                    </button>
                  ) : null}

                  {!query && !rail && offlineWorkspaceIds.size > 0 && (
                    <div className="flex px-1 pt-0.5">
                      <button type="button" className={QUIET_BUTTON} onClick={() => setShowOfflineWorkspaces((shown) => !shown)}>
                        {showOfflineWorkspaces
                          ? t('sidebar.hideOfflineWorkspaces', { n: offlineWorkspaceIds.size })
                          : t('sidebar.showOfflineWorkspaces', { n: offlineWorkspaceIds.size })}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Conversation section (split layout only; unified layout nests conversations inside each workspace) */}
              {nested || (query && matchedConversations.length === 0) ? null : (
                <section className="flex flex-col gap-1">
                  {rail ? null : (
                    <SectionHeader
                      label={t('sidebar.conversations')}
                      count={query ? matchedConversations.length : workspaceConversations.length}
                      collapsed={!query && conversationsCollapsed}
                      expandLabel={t('sidebar.expandConversations')}
                      collapseLabel={t('sidebar.collapseConversations')}
                      onToggle={() => setConversationsCollapsed((prev) => !prev)}
                      addLabel={t('sidebar.newConversationAria')}
                      addDisabled={!session.activeWorkspaceId}
                      onAdd={() => onCreateConversation()}
                      hint="newConversation"
                    />
                  )}

                  {(query || !conversationsCollapsed) && (
                    !query && workspaceConversations.length === 0 ? (
                      rail ? null : (
                        <p className="px-2 py-1 text-caption-1-regular text-text-tertiary">
                          {session.activeWorkspaceId ? t('sidebar.noConversations') : t('sidebar.selectWorkspace')}
                        </p>
                      )
                    ) : (
                      <>
                        <GridList
                          key={query ? `search_${query}` : `${activeRowId || 'no-workspace'}_${conversationPage}`}
                          aria-label={t('sidebar.conversations')}
                          className="flex flex-col outline-none"
                          onAction={(key) => {
                            const id = String(key);
                            if (id.startsWith('call:')) {
                              const [parentId, childId] = id.slice('call:'.length).split(':');
                              if (parentId && childId) openAgentCall(parentId, childId);
                              return;
                            }
                            const conversationId = id.startsWith('calls-more:') || id.startsWith('side-more:') ? id.slice(id.indexOf(':') + 1) : id;
                            const conversation = session.conversations.find((item) => item.id === conversationId);
                            if (conversation) {
                              session.selectConversation(conversation.workspaceId, conversation.id);
                              onSelectConversation?.();
                            }
                          }}
                        >
                          {displayedConversations.flatMap((conversation) => {
                            const row = conversationRow(conversation);
                            const calls = rail || query ? { items: [], hidden: 0 } : agentCallsOf(conversation);
                            const sideChats = sideChatsOf(conversation);
                            return [(
                              <GridListItem
                                key={conversation.id}
                                id={conversation.id}
                                textValue={row.title}
                                className={rowClassName({ selected: row.isSelected, rail, dim: row.tasksDone })}
                                onContextMenu={(event) => openConversationContextMenu(event, conversation.id)}
                              >
                                <RowContent rail={rail} title={rail ? row.title : undefined}>
                                  {row.glyph}
                                  {row.label}
                                  {rail ? null : row.badges}
                                  {row.running ? <span className="sr-only">{t('sidebar.running')}</span> : null}
                                </RowContent>
                              </GridListItem>
                            ), ...sideChats.items.map((child) => {
                              const pieces = sideChatPieces(child);
                              return (
                                <GridListItem
                                  key={child.id}
                                  id={child.id}
                                  textValue={pieces.row.title}
                                  className={rowClassName({ selected: pieces.row.isSelected, rail })}
                                  onContextMenu={(event) => openConversationContextMenu(event, child.id)}
                                >
                                  <RowContent rail={rail} indent>
                                    {pieces.glyph}
                                    {pieces.label}
                                    {pieces.badge}
                                    {pieces.row.running ? <span className="sr-only">{t('sidebar.running')}</span> : null}
                                  </RowContent>
                                </GridListItem>
                              );
                            }), ...(sideChats.hidden ? [(
                              <GridListItem
                                key={`side-more:${conversation.id}`}
                                id={`side-more:${conversation.id}`}
                                textValue={t('sidebar.sideChatsMore', { count: sideChats.hidden })}
                                className={rowClassName({ selected: false, rail })}
                              >
                                <RowContent rail={rail} indent>
                                  <span className="ps-7 text-caption-1-regular text-text-tertiary">{t('sidebar.sideChatsMore', { count: sideChats.hidden })}</span>
                                </RowContent>
                              </GridListItem>
                            )] : []), ...calls.items.map((call) => {
                              const pieces = agentCallPieces(call);
                              return (
                                <GridListItem
                                  key={`call:${conversation.id}:${call.childConversationId}`}
                                  id={`call:${conversation.id}:${call.childConversationId}`}
                                  textValue={t('sidebar.agentCallRow', { name: pieces.name, status: pieces.statusLabel })}
                                  className={rowClassName({ selected: false, rail })}
                                >
                                  <RowContent rail={rail} indent>
                                    {pieces.glyph}
                                    {pieces.label}
                                    {pieces.badge}
                                  </RowContent>
                                </GridListItem>
                              );
                            }), ...(calls.hidden ? [(
                              <GridListItem
                                key={`calls-more:${conversation.id}`}
                                id={`calls-more:${conversation.id}`}
                                textValue={t('sidebar.agentCallsMore', { count: calls.hidden })}
                                className={rowClassName({ selected: false, rail })}
                              >
                                <RowContent rail={rail} indent>
                                  <span className="ps-7 text-caption-1-regular text-text-tertiary">{t('sidebar.agentCallsMore', { count: calls.hidden })}</span>
                                </RowContent>
                              </GridListItem>
                            )] : [])];
                          })}
                        </GridList>

                        {!query && !rail && (
                          <SidebarPagination paging={paging} page={conversationPage} totalPages={conversationPages} onChange={setConversationPage} />
                        )}
                      </>
                    )
                  )}
                </section>
              )}
            </div>
          )}

          {/* Context Menus */}
          <PointMenu position={contextMenu} onClose={closeContextMenu}>
            {menu?.kind === 'bigws' && contextBigWorkspace ? (
              <Menu key={`bigws:${contextBigWorkspace.id}`} aria-label={t('sidebar.bigWorkspaceMenu')} autoFocus="first">
                <MenuItem id="new-folder" icon={IconFolderAddLine} textValue={t('sidebar.newWorkspaceFolder')} onAction={() => { setCreatingFolder({ bigWorkspaceId: contextBigWorkspace.id, parentNodeId: null }); setContextMenu(null); }}>{t('sidebar.newWorkspaceFolder')}</MenuItem>
                <MenuItem id="new-ws" icon={IconAddLine} textValue={t('sidebar.newWorkspace')} onAction={() => { onCreateWorkspace(); setContextMenu(null); }}>{t('sidebar.newWorkspace')}</MenuItem>
                <MenuItem id="new-bigws" icon={IconFoldersLine} textValue={t('sidebar.newBigWorkspace')} onAction={() => { setCreatingBigWorkspace(true); setContextMenu(null); }}>{t('sidebar.newBigWorkspace')}</MenuItem>
                <MenuSeparator />
                <MenuItem id="toggle-bigws" icon={IconArrowDownSLine} textValue={isBigWorkspaceCollapsed(contextBigWorkspace.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')} onAction={() => { toggleBigWorkspaceCollapsed(contextBigWorkspace.id); setContextMenu(null); }}>{isBigWorkspaceCollapsed(contextBigWorkspace.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')}</MenuItem>
                <MenuItem id="rename-bigws" icon={IconPencilLine} textValue={t('sidebar.renameBigWorkspace')} onAction={() => { setRenamingBigWorkspace({ id: contextBigWorkspace.id, name: contextBigWorkspace.name }); setContextMenu(null); }}>{t('sidebar.renameBigWorkspace')}</MenuItem>
                {bigWorkspaces.length > 1 ? (
                  <>
                    <MenuSeparator />
                    <MenuItem id="dissolve-bigws" icon={IconFoldersLine} tone="danger" textValue={t('sidebar.dissolveBigWorkspace')} onAction={() => handleDissolveBigWorkspace(contextBigWorkspace.id)}>{t('sidebar.dissolveBigWorkspace')}</MenuItem>
                  </>
                ) : null}
              </Menu>
            ) : menu?.kind === 'ws-node' && contextNode && contextNodeLocation ? (
              <Menu
                key={`ws-node:${contextNode.id}:${contextNode.kind}:${Boolean(contextWorkspace)}`}
                aria-label={t('sidebar.workspaceMenu')}
                autoFocus="first"
              >
                {contextWorkspace ? (
                  <MenuItem id="new-conv" icon={IconAddLine} textValue={t('sidebar.newConversationAria')} onAction={() => { createConversationIn(contextWorkspace.id); setContextMenu(null); }}>{t('sidebar.newConversationAria')}</MenuItem>
                ) : null}
                {contextNode.kind === 'folder' && !contextIsNone ? (
                  <MenuItem id="new-subfolder" icon={IconFolderAddLine} textValue={t('sidebar.newSubfolder')} onAction={() => { setCreatingFolder({ bigWorkspaceId: contextNodeLocation.bigWorkspace.id, parentNodeId: contextNode.id }); setContextMenu(null); }}>{t('sidebar.newSubfolder')}</MenuItem>
                ) : null}
                {contextWorkspace && !contextIsNone ? (
                  <MenuItem
                    id="toggle-ws-folder"
                    icon={contextNode.kind === 'folder' ? IconFolderReduceLine : IconFolderAddLine}
                    textValue={contextNode.kind === 'folder' ? t('sidebar.revertWorkspaceFolder') : t('sidebar.setAsWorkspaceFolder')}
                    onAction={() => handleToggleWorkspaceAsFolder(contextNode.id)}
                  >
                    {contextNode.kind === 'folder' ? t('sidebar.revertWorkspaceFolder') : t('sidebar.setAsWorkspaceFolder')}
                  </MenuItem>
                ) : null}
                {!contextIsNone ? (
                  <MenuItem id="promote-bigws" icon={IconFoldersLine} textValue={t('sidebar.promoteToBigWorkspace')} onAction={() => handlePromoteToBigWorkspace(contextNode.id)}>{t('sidebar.promoteToBigWorkspace')}</MenuItem>
                ) : null}
                {contextNode.kind === 'folder' ? (
                  <MenuItem id="toggle-folder" icon={IconArrowDownSLine} textValue={collapsedGroups.includes(contextNode.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')} onAction={() => { toggleGroupCollapsed(contextNode.id); setContextMenu(null); }}>{collapsedGroups.includes(contextNode.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')}</MenuItem>
                ) : null}
                {!contextIsNone ? <MenuSeparator /> : null}
                {contextWorkspace && !contextIsNone ? (
                  <MenuItem key="rename" id="rename" icon={IconPencilLine} textValue={t('sidebar.rename')} onAction={() => runWorkspaceContextAction('rename')}>{t('sidebar.rename')}</MenuItem>
                ) : !contextIsNone ? (
                  <MenuItem key="rename-folder" id="rename-folder" icon={IconPencilLine} textValue={t('sidebar.renameFolder')} onAction={() => { setRenamingFolder({ id: contextNode.id, name: contextNode.name }); setContextMenu(null); }}>{t('sidebar.renameFolder')}</MenuItem>
                ) : null}
                {contextWorkspace && !contextIsNone ? (
                  <MenuItem id="edit" icon={IconEdit2Line} textValue={t('sidebar.edit')} onAction={() => runWorkspaceContextAction('edit')}>{t('sidebar.edit')}</MenuItem>
                ) : null}
                {contextWorkspace ? (
                  <MenuItem id="pin" icon={IconPushpin2Fill} textValue={pins.workspace.includes(contextWorkspace.id) ? t('sidebar.unpin') : t('sidebar.pin')} onAction={() => runWorkspaceContextAction('pin')}>{pins.workspace.includes(contextWorkspace.id) ? t('sidebar.unpin') : t('sidebar.pin')}</MenuItem>
                ) : null}
                {contextWorkspace ? (
                  <SubmenuTrigger>
                    <MenuItem id="workspace-icon" icon={IconPaletteLine} textValue={t('sidebar.workspaceIcon')} trailing={SUBMENU_CHEVRON}>{t('sidebar.workspaceIcon')}</MenuItem>
                    <MenuPopover placement="end top" className="min-w-0">
                      <Dialog aria-label={t('sidebar.workspaceIcon')} className="flex w-52 flex-col gap-2 p-1 outline-none">
                        <div className="grid grid-cols-5 gap-1">
                          {WORKSPACE_ICON_CHOICES.map(({ key, FilledIcon }) => (
                            <IconAction
                              key={key}
                              size="sm"
                              icon={FilledIcon}
                              aria-label={key}
                              active={(contextWorkspace.icon ?? 'folder') === key}
                              onClick={() => {
                                session.updateWorkspace(workspaceIdOfRow(contextWorkspace.id), { icon: key === 'folder' ? undefined : key });
                                setContextMenu(null);
                              }}
                            />
                          ))}
                        </div>
                        <SwatchPicker
                          label={t('sidebar.iconColor')}
                          value={contextWorkspace.iconColor}
                          onChange={(color) => {
                            session.updateWorkspace(workspaceIdOfRow(contextWorkspace.id), { iconColor: color });
                            setContextMenu(null);
                          }}
                        />
                        <div className="flex items-center gap-2 px-1">
                          <span className="text-caption-2-medium uppercase text-text-tertiary">{t('sidebar.ringStyle')}</span>
                          <span className="h-px flex-1 bg-separator-border" />
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {WORKSPACE_RING_STYLES.map(({ key, labelKey }) => {
                            const active = ringStyleKey(contextWorkspace.ringStyle) === key;
                            return (
                              <button
                                key={key}
                                type="button"
                                aria-label={t(labelKey)}
                                aria-pressed={active}
                                className={cx(
                                  'inline-flex size-7 cursor-pointer items-center justify-center rounded-lg',
                                  'transition-colors duration-150 ease hover:bg-background-secondary-hover active:bg-background-tertiary-default',
                                  FOCUS_RING,
                                  active && 'bg-background-secondary-hover',
                                )}
                                onClick={() => {
                                  session.updateWorkspace(workspaceIdOfRow(contextWorkspace.id), { ringStyle: key === 'orbit' ? undefined : key });
                                  setContextMenu(null);
                                }}
                              >
                                <span className="relative flex size-5 items-center justify-center">
                                  <WorkspaceStatusRing kind="working" style={key} label={t(labelKey)} />
                                  <IconFolder3Fill aria-hidden className={cx('size-3.5', WORKSPACE_ICON_TINT)} />
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          className={cx(QUIET_BUTTON, 'justify-start text-body-medium text-text-secondary')}
                          onClick={() => {
                            session.updateWorkspace(workspaceIdOfRow(contextWorkspace.id), { icon: undefined, iconColor: undefined, ringStyle: undefined });
                            setContextMenu(null);
                          }}
                        >
                          {t('sidebar.iconReset')}
                        </button>
                      </Dialog>
                    </MenuPopover>
                  </SubmenuTrigger>
                ) : null}
                {contextMoveFolders.length > 0 && !contextIsNone ? (
                  <SubmenuTrigger>
                    <MenuItem id="move-to-folder" icon={IconFolderTransferLine} textValue={t('sidebar.moveToFolder')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToFolder')}</MenuItem>
                    <MenuPopover placement="end top">
                      <Menu aria-label={t('sidebar.moveToFolder')}>
                        {contextMoveFolders.map((target) => (
                          <MenuItem
                            key={target.folderId}
                            id={target.folderId}
                            icon={IconFolder3Fill}
                            textValue={target.folderName}
                            onAction={() => handleMoveNodeToFolder(contextNode.id, target.bigWorkspaceId, target.folderId)}
                          >
                            {multiBigWorkspaces ? `${target.folderName} (${target.bigWorkspaceName})` : target.folderName}
                          </MenuItem>
                        ))}
                      </Menu>
                    </MenuPopover>
                  </SubmenuTrigger>
                ) : null}
                {contextOtherBigWorkspaces.length > 0 && !contextIsNone ? (
                  <SubmenuTrigger>
                    <MenuItem id="move-to-bigws" icon={IconFoldersLine} textValue={t('sidebar.moveToBigWorkspace')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToBigWorkspace')}</MenuItem>
                    <MenuPopover placement="end top">
                      <Menu aria-label={t('sidebar.moveToBigWorkspace')}>
                        {contextOtherBigWorkspaces.map((bw) => (
                          <MenuItem
                            key={bw.id}
                            id={bw.id}
                            icon={IconFoldersFill}
                            textValue={bw.name}
                            onAction={() => handleMoveNodeToBigWorkspace(contextNode.id, bw.id)}
                          >
                            {bw.name}
                          </MenuItem>
                        ))}
                      </Menu>
                    </MenuPopover>
                  </SubmenuTrigger>
                ) : null}
                {contextNodeLocation.parent && !contextIsNone ? (
                  <MenuItem
                    id="move-to-root"
                    icon={IconFolderReduceLine}
                    textValue={t('sidebar.moveToTopLevel')}
                    onAction={() => handleMoveNodeToBigWorkspace(contextNode.id, contextNodeLocation.bigWorkspace.id)}
                  >
                    {t('sidebar.moveToTopLevel')}
                  </MenuItem>
                ) : null}
                {!contextIsNone ? (
                  <>
                    <MenuSeparator />
                    {contextWorkspace ? (
                      <MenuItem key="delete" id="delete" icon={IconDeleteBinLine} tone="danger" textValue={t('common.delete')} onAction={() => runWorkspaceContextAction('delete')}>{t('common.delete')}</MenuItem>
                    ) : (
                      <MenuItem key="delete-folder" id="delete-folder" icon={IconDeleteBinLine} tone="danger" textValue={t('sidebar.deleteFolder')} onAction={() => handleDeleteFolder(contextNode.id)}>{t('sidebar.deleteFolder')}</MenuItem>
                    )}
                  </>
                ) : null}
              </Menu>
            ) : menu?.kind === 'conversation' ? (
              <Menu key={`conversation:${menu.id}`} aria-label={t('sidebar.conversationMenu')} autoFocus="first">
                {!contextReadOnly && !contextPrivate ? <MenuItem id="fork" icon={IconGitBranchLine} textValue="Fork" onAction={() => runConversationContextAction('fork')}>Fork</MenuItem> : null}
                {!contextReadOnly ? <MenuItem id="rename" icon={IconPencilLine} textValue={t('sidebar.rename')} onAction={() => runConversationContextAction('rename')}>{t('sidebar.rename')}</MenuItem> : null}
                {!contextPrivate ? <MenuItem id="pin" icon={IconPushpin2Fill} textValue={pins.conversation.includes(menu.id) ? t('sidebar.unpin') : t('sidebar.pin')} onAction={() => runConversationContextAction('pin')}>{pins.conversation.includes(menu.id) ? t('sidebar.unpin') : t('sidebar.pin')}</MenuItem> : null}
                <SubmenuTrigger>
                  <MenuItem id="label-color" icon={IconPriceTag3Line} textValue={t('sidebar.labelColor')} trailing={SUBMENU_CHEVRON}>{t('sidebar.labelColor')}</MenuItem>
                  <MenuPopover placement="end top" className="min-w-0">
                    <Dialog aria-label={t('sidebar.labelColor')} className="flex flex-col gap-1 p-1 outline-none">
                      <SwatchPicker
                        label={t('sidebar.labelColor')}
                        value={session.conversations.find((item) => item.id === menu.id)?.labelColor}
                        onChange={(color) => {
                          session.setConversationLabelColor(menu.id, color);
                          setContextMenu(null);
                        }}
                      />
                      <button
                        type="button"
                        className={cx(QUIET_BUTTON, 'justify-start text-body-medium text-text-secondary')}
                        onClick={() => {
                          session.setConversationLabelColor(menu.id, undefined);
                          setContextMenu(null);
                        }}
                      >
                        {t('sidebar.labelClear')}
                      </button>
                    </Dialog>
                  </MenuPopover>
                </SubmenuTrigger>
                <MenuSeparator />
                <MenuItem id="delete" icon={IconDeleteBinLine} tone="danger" textValue={t('common.delete')} onAction={() => runConversationContextAction('delete')}>{t('common.delete')}</MenuItem>
              </Menu>
            ) : <Menu key="empty" aria-label={t('sidebar.conversationMenu')}>{[]}</Menu>}
          </PointMenu>

          {creatingFolder ? (
            <RenameDialog
              title={creatingFolder.parentNodeId ? t('sidebar.newSubfolder') : t('sidebar.newWorkspaceFolder')}
              label={t('sidebar.folderNameLabel')}
              maxLength={WORKSPACE_TREE_NAME_MAX}
              initialName=""
              onSubmit={(name) => handleCreateFolder(creatingFolder.bigWorkspaceId, name, creatingFolder.parentNodeId)}
              onClose={() => setCreatingFolder(null)}
            />
          ) : null}
          {creatingBigWorkspace ? (
            <CreateBigWorkspaceDialog
              bigWorkspaces={bigWorkspaces}
              onSubmit={handleCreateBigWorkspace}
              onClose={() => setCreatingBigWorkspace(false)}
            />
          ) : null}
          {renamingFolder ? (
            <RenameDialog
              title={t('sidebar.renameFolder')}
              label={t('sidebar.folderNameLabel')}
              maxLength={WORKSPACE_TREE_NAME_MAX}
              initialName={renamingFolder.name}
              onSubmit={(name) => renameFolder(renamingFolder.id, name)}
              onClose={() => setRenamingFolder(null)}
            />
          ) : null}
          {renamingBigWorkspace ? (
            <RenameDialog
              title={t('sidebar.renameBigWorkspace')}
              label={t('sidebar.bigWorkspaceNameLabel')}
              maxLength={WORKSPACE_TREE_NAME_MAX}
              initialName={renamingBigWorkspace.name}
              onSubmit={(name) => renameBigWorkspace(renamingBigWorkspace.id, name)}
              onClose={() => setRenamingBigWorkspace(null)}
            />
          ) : null}
          <ConfirmDialog
            isOpen={deleting !== null}
            onOpenChange={(open) => { if (!open && !deletePending) setDeleting(null); }}
            title={deleting?.kind === 'workspace' ? t('sidebar.deleteWorkspaceTitle') : t('sidebar.deleteConversationTitle')}
            description={deleting?.kind === 'workspace'
              ? t('sidebar.deleteWorkspaceBody')
              : deleting?.local ? t('sidebar.deleteLocalConversationBody') : t('sidebar.deleteConversationBody')}
            confirmLabel={t('common.delete')}
            cancelLabel={t('common.cancel')}
            tone="danger"
            isPending={deletePending}
            onConfirm={() => { void confirmDelete(); }}
          />
          {renaming ? (
            <RenameDialog
              key={`${renaming.kind}:${renaming.id}`}
              title={renaming.kind === 'workspace' ? t('sidebar.renameWorkspace') : t('sidebar.renameConversation')}
              label={renaming.kind === 'workspace' ? t('sidebar.renameWorkspacePrompt') : t('sidebar.renameConversationPrompt')}
              initialName={renaming.name}
              onSubmit={(name) => {
                if (renaming.kind === 'workspace') session.renameWorkspace(renaming.id, name);
                else session.renameConversation(renaming.id, name);
              }}
              onClose={() => setRenaming(null)}
            />
          ) : null}
        </>
      )}
    </DashboardSidebar>
  );
}
