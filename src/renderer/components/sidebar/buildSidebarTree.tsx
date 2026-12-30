import type { SidebarAgentCall } from '../../session/sidebarAgentCalls';
import { providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import { AGENT_CALL_DOT_CLASS, AGENT_CALL_STATUS_LABELS } from '../../screens/agentCallStatus';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { presetAvatar } from '../../session/agentPresetAvatar';
import { ProviderIcon } from '../ProviderIcon';
import { cx } from '@/utils/cx';
import type { TodeXSession } from '../../session/useTodeXSession';
import { conversationDisplayTitle, formatResetInstant, getConversationStatus, isConversationHighlighted, isPrivateConversation, isReadOnlyConversation, noneWorkspaceRowBackendId, workspaceDisplayName } from '../../session/helpers';
import { CHIP, DROP_CLASS, FOCUS_RING, HEALTH_DOT_CLASS, isNoneRowId, NONE_GROUP_ID, pageCount, pageSlice, rowClassName, RowContent, SearchSnippet, SidebarPagination, STATUS_DOT_CLASS, workspaceIdOfRow } from './sidebarPrimitives';
import { IconAddCircleFill, IconAddLine, IconArrowDownSLine, IconCalendarTodoFill, IconErrorWarningLine, IconFolder3Fill, IconFolderOpenFill, IconHome5Fill, IconLockLine, IconMoreFill, IconPushpin2Fill, IconSettings3Fill, IconSpyLine, IconTerminalBoxFill, IconTimeFill, IconTimeLine } from '@/components/foundations/icons/icons';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { Button as AriaButton, Focusable, GridListItem, type Key } from 'react-aria-components';
import { ConversationScheduleIcon } from '../ConversationSchedule';
import { visibleSideChats } from '../../session/sidebarSideChats';
import { collectWorkspaceIds, findWorkspaceTreeNode, type BigWorkspace, type WorkspaceTreeNode } from '@todex/protocol/workspaceTree';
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

type TreeBranch = { key: string; foldId: string; open: boolean; toggle: () => void };

export function buildSidebarTree(props: Props, state: SidebarState) {
  const { session, mobile = false, onCloseMobile, onCreateConversation, onOpenSettings, onOpenKanban, onOpenArrange, onOpenHome, homeActive, onOpenTerminal, terminalActive = false, kanbanActive = false, arrangeActive = false, onSelectConversation } = props;
  const {
    agentCallsOf,
    animatedIcons,
    backgroundWaits,
    bigWorkspaces,
    conversationTaskMetaMap,
    conversationsByRow,
    draggingKey,
    dropTarget,
    duplicateWorkspaceNames,
    expandedWorkspaces,
    features,
    featuresMoreOpen,
    folderStatusOf,
    followUpsById,
    healthColor,
    isFolderFolded,
    listSideChats,
    matchedConversations,
    matchedWorkspaceCount,
    nested,
    openAgentCall,
    openConversationContextMenu,
    openWorkspaceRow,
    openWsNodeContextMenu,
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
    timelineInfoMap,
    toggleBigWorkspaceCollapsed,
    toggleGroupCollapsed,
    toggleWorkspaceExpanded,
    workspaceById,
    workspaceLastActivity,
    workspaceStatusMap,
  } = state;

  const agentCallPieces = (call: SidebarAgentCall) => {
    const name = call.presetName || providerDisplayName(call.agent as ProviderKind, call.agent || t('sidebar.agentCallUnknown'));
    const callStatusLabel = t(AGENT_CALL_STATUS_LABELS[call.status]);
    const preset = call.presetId ? session.agentPresetsById[call.presetId] : undefined;
    return {
      name,
      statusLabel: callStatusLabel,
      glyph: (
        <span className="relative flex size-5 shrink-0 items-center justify-center">
          {preset ? (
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
        ? <span className={cx('shrink-0 text-caption-1-regular', call.status === 'failed' ? 'text-text-error-primary' : 'text-text-tertiary')}>{callStatusLabel}</span>
        : null,
    };
  };

  const conversationRunning = (conversation: TodeXSession['conversations'][number]) => (
    isConversationHighlighted(conversation, session.activeConversationId, session.turnIds) || Boolean(backgroundWaits[conversation.id])
  );

  const conversationRow = (conversation: TodeXSession['conversations'][number]) => {
    const isSelected = conversation.id === selectedConversationId;
    const status = getConversationStatus(statusSession, conversation, timelineInfoMap[conversation.id]?.latestEntry, timelineInfoMap[conversation.id]?.latestIncomingAt);
    const taskMeta = conversationTaskMetaMap[conversation.id];
    const followUps = followUpsById[conversation.id];
    const backendWait = followUps?.paused && followUps.pauseReason === 'rate_limited' && followUps.items.length > 0
      ? Date.parse(followUps.resumeAt) : NaN;
    const resetAt = Number.isFinite(backendWait) && backendWait > Date.now() ? backendWait : undefined;
    const tasksDone = Boolean(taskMeta && taskMeta.pending === 0);
    const title = conversationDisplayTitle(conversation, timelineInfoMap[conversation.id]?.firstPrompt ?? '');
    const running = conversationRunning(conversation);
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

  const createConversationIn = (rowId: string) => {
    const noneBackendId = noneWorkspaceRowBackendId(rowId);
    if (noneBackendId !== null) openWorkspaceRow(rowId);
    onCreateConversation(workspaceIdOfRow(rowId), noneBackendId ? { backendConnectionId: noneBackendId } : undefined);
    if (mobile) onCloseMobile?.();
  };

  const workspaceTooltipContent = (workspaceId: string): ReactNode => {
    const workspace = rowById.get(workspaceId) ?? session.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return null;
    const backend = session.backendConnections.find((profile) => profile.id === (workspace.backendConnectionId || session.activeBackendConnectionId));
    const lastActivity = workspaceLastActivity.get(workspace.id) ?? workspace.updatedAt;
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
        </dl>
        {workspace.pathMissing ? <span className="text-status-yellow-text">{t('sidebar.workspaceMissingPath')}</span> : null}
      </span>
    );
  };

  const workspaceConversationItems = (rowId: string, conversations: TodeXSession['conversations'], unfolded: boolean): ReactNode[] => {
    if (!unfolded || conversations.length === 0) {
      return [(
        <TreeViewItem
          key={`empty:${rowId}`}
          id={`empty:${rowId}`}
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
          key={`conversation:${conversation.id}`}
          id={`conversation:${conversation.id}`}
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
          onContextMenu={(event) => openConversationContextMenu(event, conversation.id)}
        />
      ), ...sideChats.items.map((child) => {
        const pieces = sideChatPieces(child);
        return (
          <TreeViewItem
            key={`conversation:${child.id}`}
            id={`conversation:${child.id}`}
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
            onContextMenu={(event) => openConversationContextMenu(event, child.id)}
          />
        );
      }), ...(sideChats.hidden ? [(
        <TreeViewItem
          key={`side-more:${conversation.id}`}
          id={`side-more:${conversation.id}`}
          label={t('sidebar.sideChatsMore', { count: sideChats.hidden })}
          icon={null}
          className="bg-transparent ps-12 text-caption-1-regular text-text-tertiary"
        />
      )] : []), ...calls.items.map((call) => {
        const pieces = agentCallPieces(call);
        const key = `call:${conversation.id}:${call.childConversationId}`;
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
          key={`calls-more:${conversation.id}`}
          id={`calls-more:${conversation.id}`}
          label={t('sidebar.agentCallsMore', { count: calls.hidden })}
          icon={null}
          className="bg-transparent ps-12 text-caption-1-regular text-text-tertiary"
        />
      )] : [])];
    });
    if (totalPages > 1) {
      items.push(
        <TreeViewItem
          key={`more:${rowId}`}
          id={`more:${rowId}`}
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

  /** Recursive BoardUI TreeViewItem renderer for workspaces, workspace-backed folders, and nested virtual folders. */
  const renderTreeNode = (bigWorkspaceId: string, node: WorkspaceTreeNode): ReactNode => {
    const dragKey = `node:${bigWorkspaceId}:${node.id}`;
    const drop = dropTarget?.kind === 'node' && dropTarget.bigWorkspaceId === bigWorkspaceId && dropTarget.nodeId === node.id
      ? dropTarget.position
      : null;

    if (node.kind === 'workspace' && node.workspaceId) {
      const workspace = rowById.get(node.workspaceId);
      if (!workspace) return null;
      const isSelected = workspace.id === selectedRowId;
      const isMissing = Boolean(workspace.pathMissing);
      const isNone = isNoneRowId(workspace.id);
      const backend = session.backendConnections.find((profile) => profile.id === (workspace.backendConnectionId || session.activeBackendConnectionId));
      const backendLabel = backend ? t('sidebar.backendLabel', { name: backend.name, url: backend.serverUrl }) : t('sidebar.backendRemoved');
      const showBackend = duplicateWorkspaceNames.has(workspaceDisplayName(workspace)) || (splitNone && isNone);
      const workspaceStatus = workspaceStatusMap[workspace.id];
      const WorkspaceGlyph = workspaceIconComponent(workspace.icon, true);
      const conversations = nested ? conversationsByRow.get(workspace.id) ?? [] : [];
      const unfolded = nested && expandedWorkspaces.includes(workspace.id);

      return (
        <TreeViewItem
          key={node.id}
          id={node.id}
          label={workspaceDisplayName(workspace)}
          className={({ isHovered, isPressed }) => cx(
            'group/workspace-row',
            isSelected && !unfolded ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
            isSelected ? 'text-text-primary' : isMissing ? 'cursor-not-allowed text-text-tertiary opacity-50' : 'text-text-secondary',
            'text-body-medium',
            drop && DROP_CLASS[drop],
            draggingKey === dragKey && 'opacity-40',
          )}
          data-workspace-id={workspace.id}
          data-tree-drag={isNone ? undefined : dragKey}
          data-node-kind="workspace"
          data-node-none={isNone ? 'true' : undefined}
          onContextMenu={(event) => openWsNodeContextMenu(event, bigWorkspaceId, node.id)}
          leading={(
            <span className="relative flex size-5 shrink-0 items-center justify-center">
              {workspaceStatus ? (
                <WorkspaceStatusRing kind={workspaceStatus} style={workspace.ringStyle} label={statusLabel(workspaceStatus)} />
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
          {nested ? workspaceConversationItems(workspace.id, conversations, unfolded) : null}
        </TreeViewItem>
      );
    }

    // Folder node (virtual folder OR workspace set as a workspace folder)
    const folded = isFolderFolded(node.id);
    const boundWorkspace = node.workspaceId ? rowById.get(node.workspaceId) : undefined;
    const isNoneGroup = node.id === `wf_${NONE_GROUP_ID}`;
    const name = boundWorkspace ? workspaceDisplayName(boundWorkspace) : (node.name || t('sidebar.newFolderName'));
    const containedIds = collectWorkspaceIds([node]);
    const containsSelected = containedIds.includes(selectedRowId);
    const isDirectSelected = Boolean(boundWorkspace && boundWorkspace.id === selectedRowId);
    const statuses = containedIds
      .map((wsId) => workspaceStatusMap[wsId])
      .filter((status): status is NonNullable<typeof status> => Boolean(status))
      .slice(0, 3);
    const folderStatus = folderStatusOf(node);
    const FolderGlyph = folded ? IconFolder3Fill : IconFolderOpenFill;
    const conversations = nested && boundWorkspace ? conversationsByRow.get(boundWorkspace.id) ?? [] : [];
    const childNodes = (node.children ?? []).map((child) => renderTreeNode(bigWorkspaceId, child)).filter(Boolean);
    const ownConvNodes = nested && boundWorkspace && !folded && conversations.length > 0
      ? workspaceConversationItems(boundWorkspace.id, conversations, true)
      : [];
    const renderedChildren: ReactNode[] = [...ownConvNodes, ...childNodes];
    if (renderedChildren.length === 0) {
      renderedChildren.push(
        <TreeViewItem
          key={`empty-folder:${node.id}`}
          id={`empty-folder:${node.id}`}
          label={t('sidebar.emptyFolder')}
          icon={null}
          className="cursor-default bg-transparent text-caption-1-regular text-text-tertiary"
        />,
      );
    }

    return (
      <TreeViewItem
        key={node.id}
        id={node.id}
        label={name}
        icon={IconFolder3Fill}
        expandedIcon={IconFolderOpenFill}
        iconClassName={cx('opacity-100', WORKSPACE_GROUP_TINT)}
        leading={folderStatus ? (
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <span className="absolute -inset-0.5"><WorkspaceStatusRing kind={folderStatus.kind} style={folderStatus.style} label={statusLabel(folderStatus.kind)} /></span>
            <FolderGlyph aria-hidden className={cx('size-4 shrink-0', WORKSPACE_GROUP_TINT)} />
          </span>
        ) : undefined}
        labelContent={boundWorkspace ? (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="truncate"><bdi>{name}</bdi></span>
            <span className="shrink-0 rounded-sm bg-background-tertiary-default px-1 py-px text-caption-2-medium text-text-tertiary">
              {t('sidebar.workspaceFolderBadge')}
            </span>
          </span>
        ) : undefined}
        className={({ isHovered, isPressed }) => cx(
          'group/workspace-row',
          isDirectSelected ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          'text-body-semibold',
          (isDirectSelected || (folded && containsSelected)) ? 'text-text-primary' : 'text-text-secondary',
          drop && DROP_CLASS[drop],
          draggingKey === dragKey && 'opacity-40',
        )}
        data-workspace-id={boundWorkspace?.id}
        data-tree-drag={isNoneGroup ? undefined : dragKey}
        data-node-kind="folder"
        onContextMenu={(event) => openWsNodeContextMenu(event, bigWorkspaceId, node.id)}
        trailingContent={(
          <span className="flex items-center gap-1.5 pe-1">
            {boundWorkspace && nested && !boundWorkspace.pathMissing ? (
              <AriaButton
                aria-label={t('sidebar.newConversationIn', { name })}
                onPress={() => createConversationIn(boundWorkspace.id)}
                className={cx(
                  'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-secondary',
                  'transition-[color,background-color,opacity] duration-150 ease hover:bg-background-tertiary-default hover:text-foreground-icon-primary',
                  'opacity-0 group-data-[hovered]/workspace-row:opacity-100 group-data-[focus-visible]/workspace-row:opacity-100 data-[focus-visible]:opacity-100',
                  FOCUS_RING,
                )}
              >
                <IconAddLine aria-hidden className="size-3.5" />
              </AriaButton>
            ) : null}
            {folded && statuses.length > 0 ? (
              <span className="flex items-center gap-1" aria-hidden="true">
                {statuses.map((status, index) => <span key={index} className={cx('size-1.5 rounded-full', STATUS_DOT_CLASS[status])} />)}
              </span>
            ) : null}
            <span className="tabular-nums">{containedIds.length}</span>
          </span>
        )}
      >
        {renderedChildren}
      </TreeViewItem>
    );
  };

  /** Collects expandable branch descriptors for one BigWorkspace's TreeView. */
  const collectTreeBranches = (nodes: readonly WorkspaceTreeNode[]): TreeBranch[] => {
    const branches: TreeBranch[] = [];
    const visit = (list: readonly WorkspaceTreeNode[]) => {
      for (const node of list) {
        if (node.kind === 'folder') {
          branches.push({
            key: node.id,
            foldId: node.id,
            open: !isFolderFolded(node.id),
            toggle: () => toggleGroupCollapsed(node.id),
          });
          if (node.children) visit(node.children);
        } else if (nested && node.workspaceId) {
          branches.push({
            key: node.id,
            foldId: `workspace:${node.workspaceId}`,
            open: expandedWorkspaces.includes(node.workspaceId),
            toggle: () => toggleWorkspaceExpanded(node.workspaceId!),
          });
        }
      }
    };
    visit(nodes);
    return branches;
  };

  /** Selected TreeView keys for a given BigWorkspace. */
  const selectedKeysForBigWorkspace = (bw: BigWorkspace): Key[] => {
    if (nested) {
      if (!selectedConversationId) return [];
      const conv = session.conversations.find((item) => item.id === selectedConversationId);
      if (!conv) return [];
      const convRowId = rowIdOf(conv);
      return collectWorkspaceIds(bw.items).includes(convRowId) ? [`conversation:${selectedConversationId}`] : [];
    }
    if (!selectedRowId) return [];
    const findSelectedNodeId = (nodes: readonly WorkspaceTreeNode[]): string | null => {
      for (const node of nodes) {
        if (node.workspaceId === selectedRowId) return node.id;
        if (node.children) {
          const hit = findSelectedNodeId(node.children);
          if (hit) return hit;
        }
      }
      return null;
    };
    const hit = findSelectedNodeId(bw.items);
    return hit ? [hit] : [];
  };

  /** Flat rail items across all BigWorkspaces (for 60px collapsed icon rail). */
  const renderRailItems = (bwList: readonly BigWorkspace[]): ReactNode[] => {
    const items: ReactNode[] = [];
    const seen = new Set<string>();
    for (const bw of bwList) {
      for (const wsId of collectWorkspaceIds(bw.items)) {
        if (seen.has(wsId)) continue;
        seen.add(wsId);
        const workspace = rowById.get(wsId);
        if (!workspace) continue;
        const isSelected = workspace.id === selectedRowId;
        const workspaceStatus = workspaceStatusMap[workspace.id];
        const WorkspaceGlyph = workspaceIconComponent(workspace.icon, true);
        items.push(
          <GridListItem
            key={workspace.id}
            id={workspace.id}
            textValue={workspaceDisplayName(workspace)}
            className={rowClassName({ selected: isSelected, rail: true, extra: workspace.pathMissing ? 'cursor-not-allowed opacity-50' : undefined })}
            data-workspace-id={workspace.id}
          >
            <RowContent rail title={workspaceDisplayName(workspace)}>
              <span className="relative flex size-5 shrink-0 items-center justify-center">
                {workspaceStatus ? <WorkspaceStatusRing kind={workspaceStatus} style={workspace.ringStyle} label={statusLabel(workspaceStatus)} /> : null}
                <WorkspaceGlyph className={cx('size-4', !workspace.iconColor && WORKSPACE_ICON_TINT)} color={workspace.iconColor} />
              </span>
            </RowContent>
          </GridListItem>,
        );
      }
    }
    return items;
  };

  /** Whether pressing a tree row toggles its expand/collapse state rather than selecting it. */
  const isToggleTreeKey = (key: string): boolean => {
    if (key.startsWith('bigws:')) return true;
    const loc = findWorkspaceTreeNode(bigWorkspaces, key);
    if (!loc) return false;
    const { node } = loc;
    if (node.kind === 'folder') return nested || !node.workspaceId;
    return nested && Boolean(node.workspaceId);
  };

  /** Activates a picked row in a TreeView (or GridList in rail mode). */
  const activateTreeKey = (key: string) => {
    if (key.startsWith('empty:') || key.startsWith('empty-folder:') || key.startsWith('empty-bigws:') || key.startsWith('bw-more:')) return;
    if (key.startsWith('bigws:')) {
      toggleBigWorkspaceCollapsed(key.slice('bigws:'.length));
      return;
    }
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
    if (key.startsWith('more:')) {
      const rowId = key.slice('more:'.length);
      const totalPages = pageCount(conversationsByRow.get(rowId)?.length ?? 0);
      const page = Math.min(rowConversationPages[rowId] ?? 1, totalPages);
      setRowConversationPages((current) => ({ ...current, [rowId]: page < totalPages ? page + 1 : 1 }));
      return;
    }

    // Rail mode passes raw workspace rowId directly
    if (rail) {
      if (session.workspaces.find((item) => item.id === workspaceIdOfRow(key))?.pathMissing) return;
      openWorkspaceRow(key);
      onSelectConversation?.();
      return;
    }

    const loc = findWorkspaceTreeNode(bigWorkspaces, key);
    if (!loc) return;
    const { node } = loc;
    if (node.kind === 'folder') {
      if (!nested && node.workspaceId) {
        if (session.workspaces.find((item) => item.id === workspaceIdOfRow(node.workspaceId!))?.pathMissing) return;
        openWorkspaceRow(node.workspaceId);
        onSelectConversation?.();
        return;
      }
      toggleGroupCollapsed(node.id);
      return;
    }
    if (!node.workspaceId) return;
    if (session.workspaces.find((item) => item.id === workspaceIdOfRow(node.workspaceId!))?.pathMissing) return;
    if (nested) {
      toggleWorkspaceExpanded(node.workspaceId);
      return;
    }
    openWorkspaceRow(node.workspaceId);
    onSelectConversation?.();
  };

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

  const nothingMatches = Boolean(query)
    && matchedWorkspaceCount === 0
    && matchedConversations.length === 0;

  return {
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
  };
}
