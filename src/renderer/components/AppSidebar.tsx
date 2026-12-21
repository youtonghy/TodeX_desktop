import type { TodeXSession } from '../session/useTodeXSession';
import { DashboardSidebar } from '@/components/application/dashboard/dashboard-sidebar';
import { DashboardUserMenu } from '@/components/application/dashboard/dashboard-user-menu';
import { Chip } from '@/components/base/badges/chip';
import { NotificationCenter } from '@/components/application/notification-center/notification-center';
import { markAllNotificationsRead, markNotificationRead } from '../session/notificationFeed';
import { shortcutKeys } from '../lib/shortcuts';
import { Announcement } from '@/components/base/announcement/announcement';
import { IconArrowDownSLine, IconBookOpenLine, IconDeleteBinLine, IconEdit2Line, IconFolder3Fill, IconFolderReduceLine, IconFoldersLine, IconFolderTransferLine, IconGitBranchLine, IconPaletteLine, IconPencilLine, IconPriceTag3Line, IconPushpin2Fill } from '@/components/foundations/icons/icons';
import { DOCS_URL, FOCUS_RING, NONE_GROUP_ID, PointMenu, QUIET_BUTTON, rowClassName, RowContent, SectionHeader, SidebarPagination, SUBMENU_CHEVRON, SwatchPicker, workspaceIdOfRow } from './sidebar/sidebarPrimitives';
import { DashboardTeamMenu } from '@/components/application/dashboard/dashboard-team-menu';
import { AppIcon } from './AppIcon';
import { cx } from '@/utils/cx';
import { IconAction } from '@/components/ui/icon-action';
import { WorkspaceHoverTooltip } from './WorkspaceHoverTooltip';
import { Dialog, GridList, GridListItem, SubmenuTrigger } from 'react-aria-components';
import { TreeView } from '@/components/base/tree-view/tree-view';
import { Menu, MenuItem, MenuPopover, MenuSeparator } from '@/components/ui/menu';
import { moveWorkspaceToGroup, normalizeWorkspaceTags, removeWorkspaceFromGroup, renameWorkspaceGroup, setWorkspaceGroupTags, ungroupWorkspaceGroup, WORKSPACE_GROUP_FIELD_MAX } from '@todex/protocol/todex';
import { ringStyleKey, WORKSPACE_ICON_CHOICES, WORKSPACE_ICON_TINT, WORKSPACE_RING_STYLES } from './workspaceIcons';
import { WorkspaceStatusRing } from './WorkspaceIcon';
import { RenameDialog } from './RenameDialog';
import { WorkspaceTagsDialog } from './WorkspaceTagsDialog';
import { ConfirmDialog } from '@/components/ui/modal';
import { useSidebarState } from './sidebar/useSidebarState';
import { buildSidebarTree } from './sidebar/buildSidebarTree';

export { DOCS_URL } from './sidebar/sidebarPrimitives';
export type Props = {
  session: TodeXSession;
  /** Desktop: the full 260px panel (true) or the collapsed icon rail (false). */
  open: boolean;
  /** Pins the desktop sidebar open or collapses it to the rail (its collapse button). */
  onOpenChange?: (open: boolean) => void;
  /** Rendered in the compact-layout drawer: always expanded, flat on the page ground. */
  mobile?: boolean;
  /** Closes the compact-layout drawer. */
  onCloseMobile?: () => void;
  className?: string;
  onCreateWorkspace: () => void;
  onEditWorkspace: (workspaceId: string) => void;
  /** Creates a conversation in the active workspace, or in `workspaceId`
   * (on `backendConnectionId`, for a None row) when given. */
  onCreateConversation: (workspaceId?: string, options?: { backendConnectionId?: string }) => void;
  /** Creates a conversation in the workspace that sends at `at` (ISO), on
   * the picked agent (the default one when absent). */
  /** Opens the private (RAM-only) conversation dialog for the active workspace. */
  onOpenSettings: () => void;
  onOpenProfile: () => void;
  onOpenKanban: () => void;
  /** Opens the Schedule page. */
  onOpenArrange: () => void;
  onOpenHome: () => void;
  homeActive?: boolean;
  /** Toggles the SSH view (hosts, keys, SSH terminals, remote files). */
  onOpenTerminal: () => void;
  terminalActive?: boolean;
  /** The task board is showing in the main area. */
  kanbanActive?: boolean;
  /** The Schedule page is showing in the main area. */
  arrangeActive?: boolean;
  profileActive?: boolean;
  /** Called after the user picks a conversation, e.g. to leave the SSH view. */
  onSelectConversation?: () => void;
};

export function AppSidebar(props: Props) {
  const { session, onOpenChange, mobile = false, onCloseMobile, onCreateWorkspace, onCreateConversation, onOpenProfile, profileActive = false, onSelectConversation } = props;
  const state = useSidebarState(props);
  const {
    activeRowId,
    agentCallsOf,
    applyWorkspaceLayout,
    asideRef,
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
    conversationsCollapsed,
    currentWorkspacePage,
    deletePending,
    deleting,
    dismissDocs,
    displayedConversations,
    displayedEntries,
    docsDismissed,
    draggingKey,
    editingTags,
    feed,
    foldedWorkspaceKeys,
    knownTags,
    matchedConversations,
    matchedWorkspaceCount,
    menu,
    nested,
    notificationItems,
    offlineWorkspaceIds,
    openAgentCall,
    openContextMenu,
    ownWorkspaces,
    paging,
    pins,
    query,
    rail,
    renaming,
    renamingGroup,
    runContextAction,
    runGroupLayout,
    searchActive,
    searchQuery,
    setContextMenu,
    setConversationPage,
    setConversationsCollapsed,
    setDeleting,
    setEditingTags,
    setRenaming,
    setRenamingGroup,
    setSearchActive,
    setSearchQuery,
    setShowOfflineWorkspaces,
    setWorkspacePage,
    setWorkspaceSection,
    setWorkspacesCollapsed,
    shellClassName,
    showOfflineWorkspaces,
    t,
    tagNoneEntries,
    tagSections,
    tagView,
    toggleGroupCollapsed,
    toggleTagView,
    unreadNotifications,
    workspaceConversations,
    workspaceEntries,
    workspaceEntriesRef,
    workspacePages,
    workspacesCollapsed,
  } = state;

  const {
    activateWorkspaceKey,
    agentCallPieces,
    conversationRow,
    entryTreeItem,
    expandedGroupKeys,
    identityMark,
    menuWorkspace,
    nothingMatches,
    primaryItems,
    renderGroupItems,
    renderTagItems,
    renderWorkspaceItem,
    secondaryItems,
    selectedTreeKeys,
    sideChatPieces,
    sideChatsOf,
    syncing,
    tagTreeItem,
    treeBranches,
    workspaceTooltipContent,
  } = buildSidebarTree(props, state);

  return (
    <DashboardSidebar
      ref={asideRef}
      data-state={rail ? 'collapsed' : 'expanded'}
      // The first-run tour finds its sidebar targets inside this element.
      data-tour="sidebar"
      className={shellClassName}
      mobile={mobile}
      flat={mobile}
      onClose={onCloseMobile}
      closeLabel={t('sidebar.closeSidebar')}
      collapsed={rail}
      onCollapsedChange={(collapsed) => onOpenChange?.(!collapsed)}
      // The app header's sidebar toggle is the only collapse control.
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
          // The card opens the profile page; Settings (with About, CLI
          // management and cleanup) sits right above it as its own row.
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

        {/* Workspace section */}
        {query && matchedWorkspaceCount === 0 ? null : (
        <section ref={setWorkspaceSection} className="flex flex-col gap-1">
          {rail ? null : (
            <SectionHeader
              label={t('sidebar.workspaces')}
              count={query ? matchedWorkspaceCount : ownWorkspaces.length}
              collapsed={!query && workspacesCollapsed}
              expandLabel={t('sidebar.expandWorkspaces')}
              collapseLabel={t('sidebar.collapseWorkspaces')}
              onToggle={() => setWorkspacesCollapsed((prev) => !prev)}
              addLabel={t('sidebar.newWorkspace')}
              onAdd={() => onCreateWorkspace()}
              hint="newWorkspace"
              actions={(
                <IconAction
                  size="xs"
                  icon={IconPriceTag3Line}
                  aria-label={t('sidebar.groupByTags')}
                  tooltip
                  active={tagView}
                  onClick={toggleTagView}
                />
              )}
            />
          )}

          {(query || !workspacesCollapsed) && (
            <>
              {ownWorkspaces.length === 0 ? (
                rail || query ? null : <p className="px-2 py-1 text-caption-1-regular text-text-tertiary">{t('sidebar.noWorkspaces')}</p>
              ) : (tagView ? tagNoneEntries.length + tagSections.length : displayedEntries.length) === 0 ? null : (
                <>
                  <WorkspaceHoverTooltip disabled={Boolean(draggingKey) || Boolean(contextMenu)} renderContent={workspaceTooltipContent}>
                  {rail ? (
                    <GridList
                      key={`workspaces_${currentWorkspacePage}_${showOfflineWorkspaces}`}
                      aria-label={t('sidebar.workspaces')}
                      className="flex flex-col outline-none"
                      disabledKeys={foldedWorkspaceKeys}
                      disabledBehavior="all"
                      onAction={(key) => activateWorkspaceKey(String(key))}
                    >
                      {[
                        ...(tagView ? tagNoneEntries : displayedEntries).flatMap((entry) => (entry.kind === 'group'
                          ? renderGroupItems(entry)
                          : [renderWorkspaceItem(entry.workspace, null)])),
                        ...tagSections.flatMap(renderTagItems),
                      ]}
                    </GridList>
                  ) : (
                    <TreeView
                      key={`workspaces_${currentWorkspacePage}_${showOfflineWorkspaces}`}
                      aria-label={t('sidebar.workspaces')}
                      className="rounded-none border-0 bg-transparent p-0"
                      selectionMode="single"
                      selectionBehavior="replace"
                      selectedKeys={selectedTreeKeys}
                      expandedKeys={expandedGroupKeys}
                      onExpandedChange={(keys) => {
                        const toggled = new Set<string>();
                        for (const branch of treeBranches) {
                          if (keys.has(branch.key) === expandedGroupKeys.has(branch.key) || toggled.has(branch.foldId)) continue;
                          toggled.add(branch.foldId);
                          branch.toggle();
                        }
                      }}
                      onSelectionChange={(keys) => {
                        // Tag and group rows (and, unified, workspace rows)
                        // fold or unfold; they are never selected.
                        const key = keys === 'all' ? '' : String([...keys][0] ?? '');
                        if (key) activateWorkspaceKey(key);
                      }}
                    >
                      {[
                        ...(tagView ? tagNoneEntries : displayedEntries).map((entry) => entryTreeItem(entry)),
                        ...tagSections.map(tagTreeItem),
                      ]}
                    </TreeView>
                  )}
                  </WorkspaceHoverTooltip>
                </>
              )}
              {!query && !rail && !tagView && (
                <SidebarPagination paging={paging} page={currentWorkspacePage} totalPages={workspacePages} onChange={setWorkspacePage} />
              )}
              {!query && !rail && offlineWorkspaceIds.size > 0 && (
                <div className="flex px-1 pt-1">
                  <button type="button" className={QUIET_BUTTON} onClick={() => setShowOfflineWorkspaces((shown) => !shown)}>
                    {showOfflineWorkspaces
                      ? t('sidebar.hideOfflineWorkspaces', { n: offlineWorkspaceIds.size })
                      : t('sidebar.showOfflineWorkspaces', { n: offlineWorkspaceIds.size })}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        )}

        {/* Conversation section (the unified layout nests it in the tree) */}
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
                    // Side chat rows carry their own id; "more" rows select the parent.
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
                        onContextMenu={(event) => openContextMenu(event, 'conversation', conversation.id)}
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
                          onContextMenu={(event) => openContextMenu(event, 'conversation', child.id)}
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

      <PointMenu position={contextMenu} onClose={closeContextMenu}>
        {menu?.kind === 'group' ? (
          <Menu aria-label={t('sidebar.groupMenu')} autoFocus="first">
            {menu.id === NONE_GROUP_ID ? null : <MenuItem id="rename-group" icon={IconPencilLine} textValue={t('sidebar.renameGroup')} onAction={() => { if (contextGroup) setRenamingGroup({ id: contextGroup.id, name: contextGroup.name }); setContextMenu(null); }}>{t('sidebar.renameGroup')}</MenuItem>}
            {menu.id === NONE_GROUP_ID ? null : <MenuItem id="group-tags" icon={IconPriceTag3Line} textValue={t('sidebar.editGroupTags')} onAction={() => { if (contextGroup) setEditingTags({ kind: 'group', id: contextGroup.id, tags: contextGroup.tags }); setContextMenu(null); }}>{t('sidebar.editGroupTags')}</MenuItem>}
            <MenuItem id="toggle-group" icon={IconArrowDownSLine} textValue={collapsedGroups.includes(menu.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')} onAction={() => { toggleGroupCollapsed(menu.id); setContextMenu(null); }}>{collapsedGroups.includes(menu.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')}</MenuItem>
            {menu.id === NONE_GROUP_ID ? null : <MenuSeparator />}
            {menu.id === NONE_GROUP_ID ? null : <MenuItem id="ungroup" icon={IconFoldersLine} tone="danger" textValue={t('sidebar.ungroup')} onAction={() => runGroupLayout(ungroupWorkspaceGroup(workspaceEntries, menu.id))}>{t('sidebar.ungroup')}</MenuItem>}
          </Menu>
        ) : menu ? (
          <Menu aria-label={menu.kind === 'workspace' ? t('sidebar.workspaceMenu') : t('sidebar.conversationMenu')} autoFocus="first">
            {menu.kind === 'conversation' && !contextReadOnly && !contextPrivate ? <MenuItem id="fork" icon={IconGitBranchLine} textValue="Fork" onAction={() => runContextAction('fork')}>Fork</MenuItem> : null}
            {contextReadOnly || contextIsNone ? null : <MenuItem id="rename" icon={IconPencilLine} textValue={t('sidebar.rename')} onAction={() => runContextAction('rename')}>{t('sidebar.rename')}</MenuItem>}
            {menu.kind === 'workspace' && !contextIsNone ? <MenuItem id="edit" icon={IconEdit2Line} textValue={t('sidebar.edit')} onAction={() => runContextAction('edit')}>{t('sidebar.edit')}</MenuItem> : null}
            {menu.kind === 'workspace' && !contextIsNone ? <MenuItem id="tags" icon={IconPriceTag3Line} textValue={t('sidebar.editTags')} onAction={() => runContextAction('tags')}>{t('sidebar.editTags')}</MenuItem> : null}
            {contextPrivate ? null : <MenuItem id="pin" icon={IconPushpin2Fill} textValue={pins[menu.kind].includes(menu.id) ? t('sidebar.unpin') : t('sidebar.pin')} onAction={() => runContextAction('pin')}>{pins[menu.kind].includes(menu.id) ? t('sidebar.unpin') : t('sidebar.pin')}</MenuItem>}
            {menu.kind === 'workspace' ? (
              <SubmenuTrigger>
                <MenuItem id="workspace-icon" icon={IconPaletteLine} textValue={t('sidebar.workspaceIcon')} trailing={SUBMENU_CHEVRON}>{t('sidebar.workspaceIcon')}</MenuItem>
                <MenuPopover placement="end top" className="min-w-0">
                  <Dialog aria-label={t('sidebar.workspaceIcon')} className="flex w-52 flex-col gap-2 p-1 outline-none">
                    {menuWorkspace ? (
                      <>
                        <div className="grid grid-cols-5 gap-1">
                          {WORKSPACE_ICON_CHOICES.map(({ key, FilledIcon }) => (
                            <IconAction
                              key={key}
                              size="sm"
                              icon={FilledIcon}
                              aria-label={key}
                              active={(menuWorkspace.icon ?? 'folder') === key}
                              onClick={() => {
                                session.updateWorkspace(workspaceIdOfRow(menu.id), { icon: key === 'folder' ? undefined : key });
                                setContextMenu(null);
                              }}
                            />
                          ))}
                        </div>
                        <SwatchPicker
                          label={t('sidebar.iconColor')}
                          value={menuWorkspace.iconColor}
                          onChange={(color) => {
                            session.updateWorkspace(workspaceIdOfRow(menu.id), { iconColor: color });
                            setContextMenu(null);
                          }}
                        />
                        <div className="flex items-center gap-2 px-1">
                          <span className="text-caption-2-medium uppercase text-text-tertiary">{t('sidebar.ringStyle')}</span>
                          <span className="h-px flex-1 bg-separator-border" />
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                          {WORKSPACE_RING_STYLES.map(({ key, labelKey }) => {
                            const active = ringStyleKey(menuWorkspace.ringStyle) === key;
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
                                  session.updateWorkspace(workspaceIdOfRow(menu.id), { ringStyle: key === 'orbit' ? undefined : key });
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
                            session.updateWorkspace(workspaceIdOfRow(menu.id), { icon: undefined, iconColor: undefined, ringStyle: undefined });
                            setContextMenu(null);
                          }}
                        >
                          {t('sidebar.iconReset')}
                        </button>
                      </>
                    ) : null}
                  </Dialog>
                </MenuPopover>
              </SubmenuTrigger>
            ) : null}
            {contextMoveTargets.length > 0 && !contextIsNone ? (
              <SubmenuTrigger>
                <MenuItem id="move-to-group" icon={IconFolderTransferLine} textValue={t('sidebar.moveToGroup')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToGroup')}</MenuItem>
                <MenuPopover placement="end top">
                  <Menu aria-label={t('sidebar.moveToGroup')}>
                    {contextMoveTargets.map((group) => (
                      <MenuItem
                        key={group.id}
                        id={group.id}
                        icon={IconFoldersLine}
                        textValue={group.name || t('sidebar.newGroupName')}
                        onAction={() => runGroupLayout(moveWorkspaceToGroup(workspaceEntries, menu.id, group.id))}
                      >
                        {group.name || t('sidebar.newGroupName')}
                      </MenuItem>
                    ))}
                  </Menu>
                </MenuPopover>
              </SubmenuTrigger>
            ) : null}
            {contextWorkspaceGroupId && !contextIsNone ? <MenuItem id="remove-from-group" icon={IconFolderReduceLine} textValue={t('sidebar.removeFromGroup')} onAction={() => runGroupLayout(removeWorkspaceFromGroup(workspaceEntries, menu.id))}>{t('sidebar.removeFromGroup')}</MenuItem> : null}
            {menu.kind === 'conversation' ? (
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
            ) : null}
            {contextIsNone ? null : (
              <>
                <MenuSeparator />
                <MenuItem id="delete" icon={IconDeleteBinLine} tone="danger" textValue={t('common.delete')} onAction={() => runContextAction('delete')}>{t('common.delete')}</MenuItem>
              </>
            )}
          </Menu>
        ) : <Menu aria-label={t('sidebar.conversationMenu')}>{[]}</Menu>}
      </PointMenu>

      {renamingGroup ? (
        <RenameDialog
          title={t('sidebar.renameGroup')}
          label={t('sidebar.groupNameLabel')}
          maxLength={WORKSPACE_GROUP_FIELD_MAX}
          initialName={renamingGroup.name}
          onSubmit={(name) => applyWorkspaceLayout(renameWorkspaceGroup(workspaceEntriesRef.current, renamingGroup.id, name))}
          onClose={() => setRenamingGroup(null)}
        />
      ) : null}
      {editingTags ? (
        <WorkspaceTagsDialog
          key={`${editingTags.kind}:${editingTags.id}`}
          title={editingTags.kind === 'group' ? t('sidebar.editGroupTags') : t('sidebar.editTags')}
          initialTags={editingTags.tags}
          knownTags={knownTags}
          onSubmit={(tags) => {
            if (editingTags.kind === 'group') applyWorkspaceLayout(setWorkspaceGroupTags(workspaceEntriesRef.current, editingTags.id, tags));
            else session.updateWorkspace(editingTags.id, { tags: normalizeWorkspaceTags(tags) });
          }}
          onClose={() => setEditingTags(null)}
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
