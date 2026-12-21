import type { SidebarAgentCall } from '../../session/sidebarAgentCalls';
import { providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import { AGENT_CALL_DOT_CLASS, AGENT_CALL_STATUS_LABELS } from '../../screens/agentCallStatus';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { presetAvatar } from '../../session/agentPresetAvatar';
import { ProviderIcon } from '../ProviderIcon';
import { cx } from '@/utils/cx';
import type { TodeXSession } from '../../session/useTodeXSession';
import { conversationDisplayTitle, formatResetInstant, getConversationStatus, isConversationHighlighted, isPrivateConversation, isReadOnlyConversation, noneWorkspaceRowBackendId, workspaceDisplayName } from '../../session/helpers';
import { CHIP, DROP_CLASS, FOCUS_RING, HEALTH_DOT_CLASS, isNoneRowId, isTagSectionKey, NONE_GROUP_ID, pageCount, pageSlice, rowClassName, RowContent, scopedKey, SearchSnippet, SidebarPagination, STATUS_DOT_CLASS, tagSectionKey, tagSectionWorkspaces, unscopedKey, type WorkspaceGroupEntry, workspaceIdOfRow } from './sidebarPrimitives';
import { IconAddCircleFill, IconAddLine, IconArrowDownSLine, IconCalendarTodoFill, IconErrorWarningLine, IconFolder3Fill, IconFolderOpenFill, IconFoldersFill, IconHome5Fill, IconLockLine, IconMoreFill, IconPriceTag3Line, IconPushpin2Fill, IconSettings3Fill, IconSpyLine, IconTerminalBoxFill, IconTimeFill, IconTimeLine } from '@/components/foundations/icons/icons';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { Button as AriaButton, Focusable, GridListItem, type Key } from 'react-aria-components';
import { ConversationScheduleIcon } from '../ConversationSchedule';
import { visibleSideChats } from '../../session/sidebarSideChats';
import { normalizeWorkspaceTags, type WorkspaceRecord, type WorkspaceSidebarEntry, type WorkspaceTagSection } from '@todex/protocol/todex';
import { WORKSPACE_GROUP_TINT, WORKSPACE_ICON_TINT, workspaceIconComponent } from '../workspaceIcons';
import { WorkspaceStatusRing } from '../WorkspaceIcon';
import { backendLabelColor } from '../../session/backendColors';
import type { ReactNode } from 'react';
import { relativeTime } from '../../lib/relativeTime';
import { TreeViewItem } from '@/components/base/tree-view/tree-view';
import type { DashboardNavItem } from '@/components/application/dashboard/dashboard-sidebar';
import { ShortcutHint } from '../ShortcutHint';
import { type FeatureId, featureModeOf, setFeaturesMoreOpen } from '../../session/featureToggles';
import { AppIcon } from '../AppIcon';
import type { Props } from '../AppSidebar';
import type { SidebarState } from './useSidebarState';

export function buildSidebarTree(props: Props, state: SidebarState) {
  const { session, mobile = false, onCloseMobile, onCreateConversation, onOpenSettings, onOpenKanban, onOpenArrange, onOpenHome, homeActive, onOpenTerminal, terminalActive = false, kanbanActive = false, arrangeActive = false, onSelectConversation } = props;
  const {
    agentCallsOf,
    animatedIcons,
    backgroundWaits,
    conversationTaskMetaMap,
    conversationsByRow,
    displayedEntries,
    draggingKey,
    dropTarget,
    duplicateWorkspaceNames,
    expandedWorkspaces,
    features,
    featuresMoreOpen,
    followUpsById,
    groupStatusOf,
    healthColor,
    isGroupFolded,
    listSideChats,
    matchedConversations,
    matchedWorkspaceCount,
    menu,
    nested,
    openAgentCall,
    openContextMenu,
    openWorkspaceRow,
    paging,
    pins,
    query,
    rail,
    rowById,
    rowConversationPages,
    rowIdOf,
    rowSideChats,
    searchSnippets,
    selectedConversationId,
    selectedRowId,
    setRowConversationPages,
    splitNone,
    statusLabel,
    statusSession,
    t,
    tagNoneEntries,
    tagSections,
    tagView,
    timelineInfoMap,
    toggleGroupCollapsed,
    toggleWorkspaceExpanded,
    workspaceById,
    workspaceEntries,
    workspaceLastActivity,
    workspaceStatusMap,
  } = state;

  const agentCallPieces = (call: SidebarAgentCall) => {
    const name = call.presetName || providerDisplayName(call.agent as ProviderKind, call.agent || t('sidebar.agentCallUnknown'));
    const statusLabel = t(AGENT_CALL_STATUS_LABELS[call.status]);
    const preset = call.presetId ? session.agentPresetsById[call.presetId] : undefined;
    return {
      name,
      statusLabel,
      glyph: (
        <span className="relative flex size-5 shrink-0 items-center justify-center">
          {preset ? (
            // The preset's avatar; it moves only while the agent works.
            <AgentAvatar config={presetAvatar(preset)} size={20} paused={!call.active} label={name} />
          ) : call.agent ? <ProviderIcon className="size-3.5 text-foreground-icon-tertiary" provider={call.agent as ProviderKind} colored animate={animatedIcons && call.active} /> : null}
          {AGENT_CALL_DOT_CLASS[call.status] ? <span className={cx('absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full', AGENT_CALL_DOT_CLASS[call.status])} /> : null}
        </span>
      ),
      label: (
        <span className={cx('flex min-w-0 flex-1 items-center gap-1 text-body-2-regular', call.active ? 'text-text-secondary' : 'text-text-tertiary')}>
          <span className="truncate">{name}</span>
        </span>
      ),
      badge: call.active || call.status !== 'completed'
        ? <span className={cx('shrink-0 text-caption-1-regular', call.status === 'failed' ? 'text-text-error-primary' : 'text-text-tertiary')}>{statusLabel}</span>
        : null,
    };
  };
  const conversationRunning = (conversation: TodeXSession['conversations'][number]) => (
    isConversationHighlighted(conversation, session.activeConversationId, session.turnIds) || Boolean(backgroundWaits[conversation.id])
  );
  // One conversation row's pieces, shared by the split list (grid rows) and
  // the unified workspace tree (tree leaves).
  const conversationRow = (conversation: TodeXSession['conversations'][number]) => {
    const isSelected = conversation.id === selectedConversationId;
    const status = getConversationStatus(statusSession, conversation, timelineInfoMap[conversation.id]?.latestEntry, timelineInfoMap[conversation.id]?.latestIncomingAt);
    const taskMeta = conversationTaskMetaMap[conversation.id];
    // A daemon-paused follow-up queue waiting out a provider rate
    // limit gets a clock badge; it reports its own resumeAt.
    const followUps = followUpsById[conversation.id];
    const backendWait = followUps?.paused && followUps.pauseReason === 'rate_limited' && followUps.items.length > 0
      ? Date.parse(followUps.resumeAt) : NaN;
    const resetAt = Number.isFinite(backendWait) && backendWait > Date.now() ? backendWait : undefined;
    const tasksDone = Boolean(taskMeta && taskMeta.pending === 0);
    const title = conversationDisplayTitle(conversation, timelineInfoMap[conversation.id]?.firstPrompt ?? '');
    const running = conversationRunning(conversation);
    // Search results come from every workspace, so each names its own.
    const resultWorkspace = query ? rowById.get(rowIdOf(conversation)) ?? workspaceById.get(conversation.workspaceId) : undefined;
    const resultSnippet = query ? searchSnippets.get(conversation.id) : undefined;
    const glyph = (
      <span className="relative flex size-5 shrink-0 items-center justify-center">
        <ProviderIcon className={cx('size-4', isSelected ? 'text-foreground-icon-primary' : 'text-foreground-icon-secondary')} provider={conversation.provider} colored animate={animatedIcons && running} />
        <span
          className={cx(
            'absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2',
            isSelected ? 'ring-background-secondary-hover' : mobile ? 'ring-background-full' : 'ring-background-secondary-default',
            status ? STATUS_DOT_CLASS[status.kind] : 'hidden',
          )}
          aria-label={status?.label}
        />
      </span>
    );
    const label = (
      <span className={cx('flex min-w-0 flex-1 flex-col', rail && 'hidden')}>
        <span className={cx('flex min-w-0 items-center gap-1 text-body-medium', isSelected ? 'text-text-primary' : tasksDone ? 'text-text-tertiary' : 'text-text-secondary')}>
          {isReadOnlyConversation(conversation) ? <span className="inline-flex shrink-0 text-foreground-icon-tertiary" role="img" title={t('history.readOnlyBadge')} aria-label={t('history.readOnlyBadge')}><IconLockLine className="size-3" aria-hidden="true" /></span> : null}
          {isPrivateConversation(conversation) ? (
            <TooltipTrigger delay={300}>
              <Focusable>
                <span role="img" tabIndex={-1} aria-label={t('private.badge')} className={cx('inline-flex shrink-0 rounded-sm text-foreground-icon-tertiary', FOCUS_RING)}>
                  <IconSpyLine className="size-3.5" aria-hidden="true" />
                </span>
              </Focusable>
              <Tooltip placement="top">{t('private.badge')}</Tooltip>
            </TooltipTrigger>
          ) : null}
          <span className="truncate">{title}</span>
          {pins.conversation.includes(conversation.id) ? <IconPushpin2Fill className="size-3 shrink-0 text-foreground-icon-tertiary" aria-label={t('sidebar.pinned')} /> : null}
          {taskMeta ? (
            <span
              aria-label={t('sidebar.taskCount', { count: taskMeta.count })}
              className={cx(CHIP, !tasksDone && 'bg-badge-new-background text-badge-new-text')}
            >
              {tasksDone ? t('sidebar.tasksDone') : t('sidebar.tasksPlanning')}
            </span>
          ) : null}
        </span>
        {resultSnippet ? <SearchSnippet snippet={resultSnippet} query={query} /> : null}
        {resultWorkspace ? (
          <span className="truncate text-caption-1-regular text-text-tertiary">{workspaceDisplayName(resultWorkspace)}</span>
        ) : null}
      </span>
    );
    const badges = (
      <span className="flex shrink-0 items-center gap-1">
        {resetAt ? (
          <TooltipTrigger delay={300}>
            <Focusable>
              <span
                role="img"
                tabIndex={-1}
                aria-label={t('controls.waitingReset', { time: formatResetInstant(resetAt) })}
                className={cx('inline-flex rounded-sm', FOCUS_RING)}
              >
                <IconTimeLine className="size-3.5 text-status-yellow-text" aria-hidden="true" />
              </span>
            </Focusable>
            <Tooltip placement="top" className="max-w-xs">
              {t('controls.waitingReset', { time: formatResetInstant(resetAt) })}
            </Tooltip>
          </TooltipTrigger>
        ) : null}
        {conversation.schedule ? <ConversationScheduleIcon schedule={conversation.schedule} /> : null}
        {conversation.labelColor ? (
          <span
            aria-label={t('sidebar.labelColor')}
            className="inline-block size-2 rounded-full"
            style={{ backgroundColor: conversation.labelColor }}
          />
        ) : null}
        {running ? <span className={CHIP}>{t('sidebar.running')}</span> : null}
      </span>
    );
    return { isSelected, title, tasksDone, running, status, glyph, label, badges };
  };
  // The side chats shown under `parent` (none in a search or the rail).
  const sideChatsOf = (parent: TodeXSession['conversations'][number]) => {
    const children = rail || query ? undefined : (nested ? rowSideChats : listSideChats.childrenOf).get(parent.id);
    if (!children) return { items: [], hidden: 0 };
    return visibleSideChats({
      children,
      parentSelected: parent.id === selectedConversationId,
      selectedId: selectedConversationId ?? undefined,
      isActive: conversationRunning,
    });
  };
  // A side chat row's pieces, drawn like an agent call row.
  const sideChatPieces = (conversation: TodeXSession['conversations'][number]) => {
    const row = conversationRow(conversation);
    return {
      row,
      glyph: (
        <span className="relative flex size-5 shrink-0 items-center justify-center">
          <ProviderIcon className="size-3.5 text-foreground-icon-tertiary" provider={conversation.provider} colored animate={animatedIcons && row.running} />
          {row.status ? <span className={cx('absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full', STATUS_DOT_CLASS[row.status.kind])} aria-label={row.status.label} /> : null}
        </span>
      ),
      label: (
        <span className={cx('flex min-w-0 flex-1 items-center gap-1 text-body-2-regular', row.isSelected ? 'text-text-primary' : row.running ? 'text-text-secondary' : 'text-text-tertiary')}>
          <span className="truncate">{row.title}</span>
        </span>
      ),
      badge: row.running ? <span className="shrink-0 text-caption-1-regular text-text-tertiary">{t('sidebar.running')}</span> : null,
    };
  };
  // `scope` places a tag-view row under its tag section (no dragging there).
  const renderWorkspaceItem = (workspace: WorkspaceRecord, group: { entry: WorkspaceGroupEntry; last: boolean; folded: boolean } | null, scope?: { key: string; folded: boolean }) => {
    const isSelected = workspace.id === selectedRowId;
    // A group-after drop on an expanded group marks the group's last row.
    const drop = dropTarget?.kind === 'workspace' && dropTarget.id === workspace.id
      ? dropTarget.position
      : group?.last && !group.folded && dropTarget?.kind === 'group' && dropTarget.id === group.entry.id && dropTarget.position === 'after'
        ? 'after' as const
        : null;
    const isMissing = Boolean(workspace.pathMissing);
    const backend = session.backendConnections.find((profile) => profile.id === (workspace.backendConnectionId || session.activeBackendConnectionId));
    const backendLabel = backend ? t('sidebar.backendLabel', { name: backend.name, url: backend.serverUrl }) : t('sidebar.backendRemoved');
    const showBackend = duplicateWorkspaceNames.has(workspaceDisplayName(workspace)) || (splitNone && isNoneRowId(workspace.id));
    const workspaceStatus = workspaceStatusMap[workspace.id];
    const workspaceStatusLabel = workspaceStatus === 'working'
      ? t('sidebar.statusWorking')
      : workspaceStatus === 'issue'
        ? t('sidebar.statusIssue')
        : t('sidebar.statusUnread');
    const WorkspaceGlyph = workspaceIconComponent(workspace.icon, true);
    return (
      <GridListItem
        key={scopedKey(scope?.key, workspace.id)}
        id={scopedKey(scope?.key, workspace.id)}
        textValue={workspaceDisplayName(workspace)}
        className={rowClassName({
          selected: isSelected,
          rail,
          hidden: group?.folded || scope?.folded,
          drop,
          dragging: draggingKey === `workspace:${workspace.id}`,
          extra: isMissing ? 'cursor-not-allowed opacity-50' : undefined,
        })}
        inert={group?.folded || scope?.folded || undefined}
        data-workspace-id={workspace.id}
        data-workspace-drag={isNoneRowId(workspace.id) || scope ? undefined : `workspace:${workspace.id}`}
        data-workspace-in-group={group ? 'true' : undefined}
        onContextMenu={(event) => openContextMenu(event, 'workspace', workspace.id)}
      >
        <RowContent rail={rail} indent={Boolean(group)}>
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            {workspaceStatus ? (
              <WorkspaceStatusRing kind={workspaceStatus} style={workspace.ringStyle} label={workspaceStatusLabel} />
            ) : null}
            <WorkspaceGlyph
              className={cx('size-4', !workspace.iconColor && WORKSPACE_ICON_TINT)}
              color={workspace.iconColor}
            />
          </span>
          <span className={cx('flex min-w-0 flex-1 flex-col', rail && 'hidden')}>
            <span className={cx('flex min-w-0 items-center gap-1 text-body-medium', isSelected ? 'text-text-primary' : isMissing ? 'text-text-tertiary' : 'text-text-secondary')}>
              <span className="truncate">{workspaceDisplayName(workspace)}</span>
              {pins.workspace.includes(workspace.id) ? <IconPushpin2Fill className="size-3 shrink-0 text-foreground-icon-tertiary" aria-label={t('sidebar.pinned')} /> : null}
              {isMissing ? <IconErrorWarningLine className="size-3 shrink-0 text-status-yellow-text" aria-label={t('sidebar.workspaceMissingPath')} /> : null}
            </span>
          </span>
          {rail || !showBackend ? null : (
            <span role="img" aria-label={backendLabel} className="ms-auto flex size-6 shrink-0 items-center justify-center">
              <span aria-hidden="true" className="size-2.5 rounded-full ring-1 ring-separator-border" style={{ backgroundColor: backendLabelColor(backend) }} />
            </span>
          )}
        </RowContent>
      </GridListItem>
    );
  };
  const workspaceTooltipContent = (workspaceId: string): ReactNode => {
    const workspace = rowById.get(workspaceId) ?? session.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return null;
    const backend = session.backendConnections.find((profile) => profile.id === (workspace.backendConnectionId || session.activeBackendConnectionId));
    const lastActivity = workspaceLastActivity.get(workspace.id) ?? workspace.updatedAt;
    // Own tags first, then those it takes from its group.
    const groupTags = workspaceEntries.find((entry): entry is WorkspaceGroupEntry => entry.kind === 'group' && entry.workspaces.some((item) => item.id === workspace.id))?.tags ?? [];
    const tags = normalizeWorkspaceTags([...(workspace.tags ?? []), ...groupTags]) ?? [];
    return (
      <span className="flex flex-col gap-1">
        <bdi className="text-caption-1-semibold">{workspaceDisplayName(workspace)}</bdi>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
          <dt className="text-text-tertiary">{t('sidebar.workspaceTipBackend')}</dt>
          <dd className="break-words">{backend ? backend.name : t('sidebar.backendRemoved')}</dd>
          <dt className="text-text-tertiary">{t('sidebar.workspaceTipPath')}</dt>
          <dd className="break-all"><span dir="ltr">{(isNoneRowId(workspace.id) ? session.backendLinkStatus[workspace.backendConnectionId ?? '']?.serverVersion?.scratch_workspace_root : workspace.path) || '—'}</span></dd>
          <dt className="text-text-tertiary">{t('sidebar.workspaceTipActivity')}</dt>
          <dd>{lastActivity ? relativeTime(lastActivity) : '—'}</dd>
          {tags.length > 0 ? (
            <>
              <dt className="text-text-tertiary">{t('sidebar.workspaceTipTags')}</dt>
              <dd className="break-words">{tags.map((tag, index) => <span key={tag}>{index > 0 ? ', ' : null}<bdi>{tag}</bdi></span>)}</dd>
            </>
          ) : null}
        </dl>
        {workspace.pathMissing ? <span className="text-status-yellow-text">{t('sidebar.workspaceMissingPath')}</span> : null}
      </span>
    );
  };
  const renderGroupItems = (entry: WorkspaceGroupEntry) => {
    const folded = isGroupFolded(entry.id);
    const name = entry.name || t('sidebar.newGroupName');
    const containsSelected = entry.workspaces.some((workspace) => workspace.id === selectedRowId);
    const statuses = entry.workspaces
      .map((workspace) => workspaceStatusMap[workspace.id])
      .filter((status): status is NonNullable<typeof status> => Boolean(status))
      .slice(0, 3);
    const groupStatus = groupStatusOf(entry);
    const drop = dropTarget?.kind === 'group' && dropTarget.id === entry.id
      ? dropTarget.position === 'after' && !folded ? null : dropTarget.position
      : null;
    const header = (
      <GridListItem
        key={`group:${entry.id}`}
        id={`group:${entry.id}`}
        textValue={name}
        aria-label={folded ? t('sidebar.expandGroup', { name }) : t('sidebar.collapseGroup', { name })}
        className={rowClassName({ rail, drop, dragging: draggingKey === `group:${entry.id}` })}
        data-workspace-drag={entry.id === NONE_GROUP_ID ? undefined : `group:${entry.id}`}
        onContextMenu={(event) => openContextMenu(event, 'group', entry.id)}
      >
        <RowContent rail={rail} title={rail ? name : undefined}>
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            {rail ? (
              <>
                {groupStatus ? <WorkspaceStatusRing kind={groupStatus.kind} style={groupStatus.style} label={statusLabel(groupStatus.kind)} /> : null}
                <IconFoldersFill aria-hidden className={cx('size-4', WORKSPACE_GROUP_TINT)} />
              </>
            ) : (
              <IconArrowDownSLine aria-hidden className={cx('size-4 text-foreground-icon-tertiary transition-transform duration-200 ease', folded && '-rotate-90 rtl:rotate-90')} />
            )}
          </span>
          <span className={cx('flex min-w-0 flex-1 items-center gap-1', rail && 'hidden')}>
            <span className={cx('truncate text-body-semibold', folded && containsSelected ? 'text-text-primary' : 'text-text-secondary')}>{name}</span>
            <span className="text-caption-2-regular text-text-tertiary">{entry.workspaces.length}</span>
          </span>
          {folded && statuses.length > 0 && !rail ? (
            <span className="ms-auto flex shrink-0 items-center gap-1 pe-1" aria-hidden="true">
              {statuses.map((status, index) => <span key={index} className={cx('size-1.5 rounded-full', STATUS_DOT_CLASS[status])} />)}
            </span>
          ) : null}
        </RowContent>
      </GridListItem>
    );
    return [header, ...entry.workspaces.map((workspace, index) => renderWorkspaceItem(workspace, { entry, last: index === entry.workspaces.length - 1, folded }))];
  };
  // Rail tag view: a tag header followed by the section's workspaces.
  const renderTagItems = (section: WorkspaceTagSection) => {
    const key = tagSectionKey(section);
    const folded = isGroupFolded(key);
    const name = section.tag ?? t('sidebar.untagged');
    const workspaces = tagSectionWorkspaces(section);
    const containsSelected = workspaces.some((workspace) => workspace.id === selectedRowId);
    const header = (
      <GridListItem
        key={key}
        id={key}
        textValue={name}
        aria-label={folded ? t('sidebar.expandGroup', { name }) : t('sidebar.collapseGroup', { name })}
        className={rowClassName({ rail })}
      >
        <RowContent rail={rail} title={name}>
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            <IconPriceTag3Line aria-hidden className={cx('size-4', containsSelected ? 'text-foreground-icon-primary' : 'text-foreground-icon-secondary')} />
          </span>
        </RowContent>
      </GridListItem>
    );
    return [header, ...workspaces.map((workspace) => renderWorkspaceItem(workspace, null, { key, folded }))];
  };
  // A new conversation in the workspace behind a row (None rows open first,
  // so the draft lands on their own backend).
  const createConversationIn = (rowId: string) => {
    const noneBackendId = noneWorkspaceRowBackendId(rowId);
    if (noneBackendId !== null) openWorkspaceRow(rowId);
    onCreateConversation(workspaceIdOfRow(rowId), noneBackendId ? { backendConnectionId: noneBackendId } : undefined);
    if (mobile) onCloseMobile?.();
  };
  // Unified layout: a workspace branch's leaves — its conversations, paged
  // like the split list, then the paging row. A folded branch keeps a single
  // placeholder leaf (never shown) so it still carries its chevron without
  // building every conversation row.
  const workspaceConversationItems = (rowId: string, conversations: TodeXSession['conversations'], unfolded: boolean, scope?: string): ReactNode[] => {
    if (!unfolded || conversations.length === 0) {
      return [(
        <TreeViewItem
          key={scopedKey(scope, `empty:${rowId}`)}
          id={scopedKey(scope, `empty:${rowId}`)}
          label={t('sidebar.noConversations')}
          icon={null}
          className="cursor-default bg-transparent text-caption-1-regular text-text-tertiary"
        />
      )];
    }
    const totalPages = pageCount(conversations.length);
    const page = Math.min(rowConversationPages[rowId] ?? 1, totalPages);
    const items: ReactNode[] = pageSlice(conversations, page, paging).flatMap((conversation) => {
      const row = conversationRow(conversation);
      const calls = agentCallsOf(conversation);
      const sideChats = sideChatsOf(conversation);
      return [(
        <TreeViewItem
          key={scopedKey(scope, `conversation:${conversation.id}`)}
          id={scopedKey(scope, `conversation:${conversation.id}`)}
          label={row.title}
          leading={row.glyph}
          labelContent={(
            <>
              {row.label}
              {row.running ? <span className="sr-only">{t('sidebar.running')}</span> : null}
            </>
          )}
          trailingContent={row.badges}
          className={({ isHovered, isPressed }) => cx(
            row.isSelected ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
            row.tasksDone && 'opacity-60',
          )}
          onContextMenu={(event) => openContextMenu(event, 'conversation', conversation.id)}
        />
      ), ...sideChats.items.map((child) => {
        const pieces = sideChatPieces(child);
        return (
          <TreeViewItem
            key={scopedKey(scope, `conversation:${child.id}`)}
            id={scopedKey(scope, `conversation:${child.id}`)}
            label={pieces.row.title}
            leading={<span className="ms-5 flex">{pieces.glyph}</span>}
            labelContent={(
              <>
                {pieces.label}
                {pieces.row.running ? <span className="sr-only">{t('sidebar.running')}</span> : null}
              </>
            )}
            trailingContent={pieces.badge}
            className={({ isHovered, isPressed }) => (pieces.row.isSelected ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent')}
            onContextMenu={(event) => openContextMenu(event, 'conversation', child.id)}
          />
        );
      }), ...(sideChats.hidden ? [(
        <TreeViewItem
          key={scopedKey(scope, `side-more:${conversation.id}`)}
          id={scopedKey(scope, `side-more:${conversation.id}`)}
          label={t('sidebar.sideChatsMore', { count: sideChats.hidden })}
          icon={null}
          className="bg-transparent ps-12 text-caption-1-regular text-text-tertiary"
        />
      )] : []), ...calls.items.map((call) => {
        const pieces = agentCallPieces(call);
        const key = scopedKey(scope, `call:${conversation.id}:${call.childConversationId}`);
        return (
          <TreeViewItem
            key={key}
            id={key}
            label={t('sidebar.agentCallRow', { name: pieces.name, status: pieces.statusLabel })}
            leading={<span className="ms-5 flex">{pieces.glyph}</span>}
            labelContent={pieces.label}
            trailingContent={pieces.badge}
            className={({ isHovered, isPressed }) => (isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent')}
          />
        );
      }), ...(calls.hidden ? [(
        <TreeViewItem
          key={scopedKey(scope, `calls-more:${conversation.id}`)}
          id={scopedKey(scope, `calls-more:${conversation.id}`)}
          label={t('sidebar.agentCallsMore', { count: calls.hidden })}
          icon={null}
          className="bg-transparent ps-12 text-caption-1-regular text-text-tertiary"
        />
      )] : [])];
    });
    if (totalPages > 1) {
      items.push(
        <TreeViewItem
          key={scopedKey(scope, `more:${rowId}`)}
          id={scopedKey(scope, `more:${rowId}`)}
          label={paging === 'more' ? (page < totalPages ? t('sidebar.showMore') : t('sidebar.collapse')) : t('sidebar.pageOf', { n: page, total: totalPages })}
          icon={null}
          className="cursor-default bg-transparent"
          labelContent={(
            <SidebarPagination
              paging={paging}
              className="px-0 pt-0"
              page={page}
              totalPages={totalPages}
              onChange={(next) => setRowConversationPages((current) => ({ ...current, [rowId]: next }))}
            />
          )}
        />,
      );
    }
    return items;
  };
  // Expanded sidebar: the workspace list is a BoardUI tree. Groups are
  // branches (folder, chevron, guides) holding their workspaces; lone
  // workspaces are root leaves. The icon rail keeps the flat grid list.
  const workspaceTreeItem = (workspace: WorkspaceRecord, group: { entry: WorkspaceGroupEntry; last: boolean } | null, scope?: string): ReactNode => {
    const isSelected = workspace.id === selectedRowId;
    const drop = dropTarget?.kind === 'workspace' && dropTarget.id === workspace.id
      ? dropTarget.position
      : group?.last && dropTarget?.kind === 'group' && dropTarget.id === group.entry.id && dropTarget.position === 'after'
        ? 'after' as const
        : null;
    const isMissing = Boolean(workspace.pathMissing);
    const backend = session.backendConnections.find((profile) => profile.id === (workspace.backendConnectionId || session.activeBackendConnectionId));
    const backendLabel = backend ? t('sidebar.backendLabel', { name: backend.name, url: backend.serverUrl }) : t('sidebar.backendRemoved');
    const showBackend = duplicateWorkspaceNames.has(workspaceDisplayName(workspace)) || (splitNone && isNoneRowId(workspace.id));
    const workspaceStatus = workspaceStatusMap[workspace.id];
    const WorkspaceGlyph = workspaceIconComponent(workspace.icon, true);
    const conversations = nested ? conversationsByRow.get(workspace.id) ?? [] : [];
    const unfolded = nested && expandedWorkspaces.includes(workspace.id);
    return (
      <TreeViewItem
        key={scopedKey(scope, workspace.id)}
        id={scopedKey(scope, workspace.id)}
        label={workspaceDisplayName(workspace)}
        className={({ isHovered, isPressed }) => cx(
          'group/workspace-row',
          // The sidebar's row fills: the tree's menu fill matches this surface.
          // An unfolded workspace leaves the fill to its selected conversation.
          isSelected && !unfolded ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          isSelected ? 'text-text-primary' : isMissing ? 'cursor-not-allowed text-text-tertiary opacity-50' : 'text-text-secondary',
          'text-body-medium',
          drop && DROP_CLASS[drop],
          draggingKey === `workspace:${workspace.id}` && 'opacity-40',
        )}
        data-workspace-id={workspace.id}
        data-workspace-drag={isNoneRowId(workspace.id) || scope ? undefined : `workspace:${workspace.id}`}
        data-workspace-in-group={group ? 'true' : undefined}
        onContextMenu={(event) => openContextMenu(event, 'workspace', workspace.id)}
        leading={(
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            {workspaceStatus ? (
              <WorkspaceStatusRing
                kind={workspaceStatus}
                style={workspace.ringStyle}
                label={workspaceStatus === 'working' ? t('sidebar.statusWorking') : workspaceStatus === 'issue' ? t('sidebar.statusIssue') : t('sidebar.statusUnread')}
              />
            ) : null}
            <WorkspaceGlyph
              className={cx('size-4', !workspace.iconColor && WORKSPACE_ICON_TINT)}
              color={workspace.iconColor}
            />
          </span>
        )}
        trailingContent={(
          <span className="flex items-center gap-1">
            {pins.workspace.includes(workspace.id) ? <IconPushpin2Fill className="size-3 shrink-0 text-foreground-icon-tertiary" aria-label={t('sidebar.pinned')} /> : null}
            {isMissing ? <IconErrorWarningLine className="size-3 shrink-0 text-status-yellow-text" aria-label={t('sidebar.workspaceMissingPath')} /> : null}
            {showBackend ? (
              <span role="img" aria-label={backendLabel} className="flex size-6 shrink-0 items-center justify-center">
                <span aria-hidden="true" className="size-2.5 rounded-full ring-1 ring-separator-border" style={{ backgroundColor: backendLabelColor(backend) }} />
              </span>
            ) : null}
            {nested ? (
              <>
                {isMissing ? null : (
                  <AriaButton
                    aria-label={t('sidebar.newConversationIn', { name: workspaceDisplayName(workspace) })}
                    onPress={() => createConversationIn(workspace.id)}
                    className={cx(
                      'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary',
                      'transition-[color,background-color,opacity] duration-150 ease hover:bg-background-tertiary-default hover:text-foreground-icon-primary',
                      // Shown while the row is hovered or focused.
                      'opacity-0 group-data-[hovered]/workspace-row:opacity-100 group-data-[focus-visible]/workspace-row:opacity-100 data-[focus-visible]:opacity-100',
                      FOCUS_RING,
                    )}
                  >
                    <IconAddLine aria-hidden className="size-3.5" />
                  </AriaButton>
                )}
                <span className="min-w-4 text-center tabular-nums">{conversations.length}</span>
              </>
            ) : null}
          </span>
        )}
      >
        {nested ? workspaceConversationItems(workspace.id, conversations, unfolded, scope) : null}
      </TreeViewItem>
    );
  };
  const groupTreeItem = (entry: WorkspaceGroupEntry, scope?: string): ReactNode => {
    const folded = isGroupFolded(entry.id);
    const name = entry.name || t('sidebar.newGroupName');
    const containsSelected = entry.workspaces.some((workspace) => workspace.id === selectedRowId);
    const statuses = entry.workspaces
      .map((workspace) => workspaceStatusMap[workspace.id])
      .filter((status): status is NonNullable<typeof status> => Boolean(status))
      .slice(0, 3);
    const groupStatus = groupStatusOf(entry);
    const drop = dropTarget?.kind === 'group' && dropTarget.id === entry.id
      ? dropTarget.position === 'after' && !folded ? null : dropTarget.position
      : null;
    const ClosedFolder = IconFolder3Fill;
    const OpenFolder = IconFolderOpenFill;
    const FolderGlyph = folded ? ClosedFolder : OpenFolder;
    return (
      <TreeViewItem
        key={scopedKey(scope, `group:${entry.id}`)}
        id={scopedKey(scope, `group:${entry.id}`)}
        label={name}
        icon={ClosedFolder}
        expandedIcon={OpenFolder}
        iconClassName={cx('opacity-100', WORKSPACE_GROUP_TINT)}
        // The ring overhangs the 16px folder so the row keeps its layout.
        leading={groupStatus ? (
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <span className="absolute -inset-0.5"><WorkspaceStatusRing kind={groupStatus.kind} style={groupStatus.style} label={statusLabel(groupStatus.kind)} /></span>
            <FolderGlyph aria-hidden className={cx('size-4 shrink-0', WORKSPACE_GROUP_TINT)} />
          </span>
        ) : undefined}
        className={({ isHovered, isPressed }) => cx(
          isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          'text-body-semibold',
          folded && containsSelected ? 'text-text-primary' : 'text-text-secondary',
          drop && DROP_CLASS[drop],
          draggingKey === `group:${entry.id}` && 'opacity-40',
        )}
        data-workspace-drag={entry.id === NONE_GROUP_ID || scope ? undefined : `group:${entry.id}`}
        onContextMenu={(event) => openContextMenu(event, 'group', entry.id)}
        trailingContent={(
          <span className="flex items-center gap-1.5 pe-1">
            {folded && statuses.length > 0 ? (
              <span className="flex items-center gap-1" aria-hidden="true">
                {statuses.map((status, index) => <span key={index} className={cx('size-1.5 rounded-full', STATUS_DOT_CLASS[status])} />)}
              </span>
            ) : null}
            <span className="tabular-nums">{entry.workspaces.length}</span>
          </span>
        )}
      >
        {entry.workspaces.map((workspace, index) => workspaceTreeItem(workspace, { entry, last: index === entry.workspaces.length - 1 }, scope))}
      </TreeViewItem>
    );
  };
  const entryTreeItem = (entry: WorkspaceSidebarEntry, scope?: string): ReactNode => (entry.kind === 'group'
    ? groupTreeItem(entry, scope)
    : workspaceTreeItem(entry.workspace, null, scope));
  const tagTreeItem = (section: WorkspaceTagSection): ReactNode => {
    const key = tagSectionKey(section);
    const folded = isGroupFolded(key);
    const name = section.tag ?? t('sidebar.untagged');
    const workspaces = tagSectionWorkspaces(section);
    const containsSelected = workspaces.some((workspace) => workspace.id === selectedRowId);
    const statuses = workspaces
      .map((workspace) => workspaceStatusMap[workspace.id])
      .filter((status): status is NonNullable<typeof status> => Boolean(status))
      .slice(0, 3);
    return (
      <TreeViewItem
        key={key}
        id={key}
        label={name}
        icon={IconPriceTag3Line}
        className={({ isHovered, isPressed }) => cx(
          isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          'text-body-semibold',
          folded && containsSelected ? 'text-text-primary' : section.tag === null ? 'text-text-tertiary' : 'text-text-secondary',
        )}
        trailingContent={(
          <span className="flex items-center gap-1.5 pe-1">
            {folded && statuses.length > 0 ? (
              <span className="flex items-center gap-1" aria-hidden="true">
                {statuses.map((status, index) => <span key={index} className={cx('size-1.5 rounded-full', STATUS_DOT_CLASS[status])} />)}
              </span>
            ) : null}
            <span className="tabular-nums">{workspaces.length}</span>
          </span>
        )}
      >
        {section.entries.map((entry) => entryTreeItem(entry, key))}
      </TreeViewItem>
    );
  };
  // Branches of the current view: their tree keys, fold-state ids, whether
  // they are open and how they toggle. A group listed under several tags
  // shares one fold state, and so does a workspace (unified layout).
  type TreeBranch = { key: string; foldId: string; open: boolean; toggle: () => void };
  const groupBranch = (key: string, foldId: string): TreeBranch => ({ key, foldId, open: !isGroupFolded(foldId), toggle: () => toggleGroupCollapsed(foldId) });
  const entryBranches = (entry: WorkspaceSidebarEntry, scope?: string): TreeBranch[] => [
    ...(entry.kind === 'group' ? [groupBranch(scopedKey(scope, `group:${entry.id}`), entry.id)] : []),
    ...(nested ? (entry.kind === 'group' ? entry.workspaces : [entry.workspace]).map((workspace): TreeBranch => ({
      key: scopedKey(scope, workspace.id),
      foldId: `workspace:${workspace.id}`,
      open: expandedWorkspaces.includes(workspace.id),
      toggle: () => toggleWorkspaceExpanded(workspace.id),
    })) : []),
  ];
  const treeBranches = tagView
    ? [
      ...tagNoneEntries.flatMap((entry) => entryBranches(entry)),
      ...tagSections.flatMap((section) => [
        groupBranch(tagSectionKey(section), tagSectionKey(section)),
        ...section.entries.flatMap((entry) => entryBranches(entry, tagSectionKey(section))),
      ]),
    ]
    : displayedEntries.flatMap((entry) => entryBranches(entry));
  const expandedGroupKeys = new Set<Key>(treeBranches.filter((branch) => branch.open).map((branch) => branch.key));
  // Every row key of the active workspace (several in the tag view).
  const selectedWorkspaceKeys = !selectedRowId ? [] : !tagView ? [selectedRowId] : [
    ...(tagNoneEntries.some((entry) => (entry.kind === 'group' ? entry.workspaces.some((workspace) => workspace.id === selectedRowId) : entry.workspace.id === selectedRowId)) ? [selectedRowId] : []),
    ...tagSections.flatMap((section) => section.entries
      .filter((entry) => (entry.kind === 'group' ? entry.workspaces.some((workspace) => workspace.id === selectedRowId) : entry.workspace.id === selectedRowId))
      .map(() => scopedKey(tagSectionKey(section), selectedRowId))),
  ];
  // Unified layout: the tree selects the active conversation under each of
  // those rows; the workspace row only fills while folded.
  const selectedTreeKeys = !nested ? selectedWorkspaceKeys : !selectedConversationId ? [] : selectedWorkspaceKeys.map((key) => (
    `${key.slice(0, key.length - selectedRowId.length)}conversation:${selectedConversationId}`
  ));
  // A row key picked in the list: tag and group headers fold, workspaces open.
  const activateWorkspaceKey = (rawKey: string) => {
    if (isTagSectionKey(rawKey)) {
      toggleGroupCollapsed(rawKey);
      return;
    }
    const key = unscopedKey(rawKey);
    if (key.startsWith('group:')) {
      toggleGroupCollapsed(key.slice('group:'.length));
      return;
    }
    if (nested) {
      if (key.startsWith('call:')) {
        const [parentId, childId] = key.slice('call:'.length).split(':');
        if (parentId && childId) openAgentCall(parentId, childId);
        return;
      }
      if (key.startsWith('calls-more:') || key.startsWith('side-more:')) {
        const parent = session.conversations.find((item) => item.id === key.slice(key.indexOf(':') + 1));
        if (parent) {
          session.selectConversation(parent.workspaceId, parent.id);
          onSelectConversation?.();
        }
        return;
      }
      if (key.startsWith('conversation:')) {
        const conversation = session.conversations.find((item) => item.id === key.slice('conversation:'.length));
        if (!conversation) return;
        session.selectConversation(conversation.workspaceId, conversation.id);
        onSelectConversation?.();
        return;
      }
      // The paging row's own buttons page; picking the row (from the
      // keyboard) turns to the next page (Show more), from the last back to
      // the first (Show less).
      if (key.startsWith('more:')) {
        const rowId = key.slice('more:'.length);
        const totalPages = pageCount(conversationsByRow.get(rowId)?.length ?? 0);
        const page = Math.min(rowConversationPages[rowId] ?? 1, totalPages);
        setRowConversationPages((current) => ({ ...current, [rowId]: page < totalPages ? page + 1 : 1 }));
        return;
      }
      if (key.startsWith('empty:')) return;
      // A workspace row folds or unfolds its conversations; it does not
      // switch away from the conversation in view.
      if (session.workspaces.find((item) => item.id === workspaceIdOfRow(key))?.pathMissing) return;
      toggleWorkspaceExpanded(key);
      return;
    }
    if (session.workspaces.find((item) => item.id === key)?.pathMissing) return;
    openWorkspaceRow(key);
    onSelectConversation?.();
  };
  // Cached data renders immediately; the directory sync only blocks an
  // entirely empty sidebar (first run or cleared storage).
  const syncing = session.directorySyncStatus === 'loading' && session.workspaces.length === 0;
  const newConversationItems: DashboardNavItem[] = [
    {
      key: 'new-conversation',
      label: t('sidebar.newConversation'),
      icon: IconAddCircleFill,
      iconClassName: 'text-chart-7-active',
      disabled: !session.activeWorkspaceId,
      onClick: () => onCreateConversation(),
      hint: <ShortcutHint id="newConversation" />,
    },
  ];
  // Optional features: shown in the nav, folded under "More", or off.
  const featureItems: Array<DashboardNavItem & { feature: FeatureId }> = [
    {
      feature: 'terminal',
      key: 'terminal',
      label: t('sidebar.terminal'),
      icon: IconTerminalBoxFill,
      iconClassName: 'text-chart-5-active',
      isSelected: terminalActive,
      toggle: true,
      onClick: () => {
        if (mobile) onCloseMobile?.();
        onOpenTerminal();
      },
      hint: <ShortcutHint id="sshTerminal" />,
    },
    {
      feature: 'kanban',
      key: 'kanban',
      label: t('sidebar.kanban'),
      icon: IconCalendarTodoFill,
      iconClassName: 'text-chart-3-active',
      isSelected: kanbanActive,
      toggle: true,
      onClick: () => {
        if (mobile) onCloseMobile?.();
        onOpenKanban();
      },
      hint: <ShortcutHint id="kanban" />,
    },
    {
      feature: 'arrange',
      key: 'arrange',
      label: t('sidebar.arrange'),
      icon: IconTimeFill,
      iconClassName: 'text-chart-4-active',
      isSelected: arrangeActive,
      toggle: true,
      onClick: () => {
        if (mobile) onCloseMobile?.();
        onOpenArrange();
      },
    },
  ];
  const foldedItems = featureItems.filter((item) => featureModeOf(features, item.feature) === 'folded');
  const moreStandsIn = !featuresMoreOpen && foldedItems.some((item) => item.isSelected);
  const primaryItems: DashboardNavItem[] = [
    {
      key: 'home',
      label: t('sidebar.home'),
      icon: IconHome5Fill,
      iconClassName: 'text-chart-6-active',
      isSelected: Boolean(homeActive),
      onClick: () => {
        if (mobile) onCloseMobile?.();
        onOpenHome();
      },
    },
    ...newConversationItems,
    ...featureItems.filter((item) => featureModeOf(features, item.feature) === 'shown'),
    ...(foldedItems.length > 0 ? [
      {
        key: 'more-features',
        label: t('sidebar.moreFeatures'),
        icon: IconMoreFill,
        // A collapsed "More" stands in for the open folded feature it hides.
        isSelected: moreStandsIn,
        expanded: featuresMoreOpen,
        onClick: () => setFeaturesMoreOpen(!featuresMoreOpen),
        hint: <IconArrowDownSLine aria-hidden className={cx('size-4 transition-transform duration-200 ease', moreStandsIn ? 'text-text-white' : 'text-foreground-icon-tertiary', !featuresMoreOpen && '-rotate-90 rtl:rotate-90')} />,
      },
      ...(featuresMoreOpen ? foldedItems : []),
    ] : []),
  ];
  const secondaryItems: DashboardNavItem[] = [
    { key: 'settings', label: t('app.settings'), icon: IconSettings3Fill, iconClassName: 'text-chart-9-active', isSelected: false, onClick: onOpenSettings },
  ];
  // TodeX mark with the backend health dot; its ring matches the surface.
  const identityMark = (
    <span className="relative flex shrink-0">
      <AppIcon />
      <span
        role="img"
        aria-label={session.connectionState === 'open' ? t('sidebar.backendConnected') : t('sidebar.backendDisconnected')}
        className={cx('absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full ring-2', mobile ? 'ring-background-full' : 'ring-background-secondary-default', HEALTH_DOT_CLASS[healthColor])}
      />
    </span>
  );
  const menuWorkspace = menu?.kind === 'workspace' ? session.workspaces.find((item) => item.id === workspaceIdOfRow(menu.id)) : undefined;
  const nothingMatches = Boolean(query)
    && matchedWorkspaceCount === 0
    && matchedConversations.length === 0;

  return {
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
  };
}
