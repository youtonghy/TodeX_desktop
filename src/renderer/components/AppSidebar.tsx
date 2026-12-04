import { IconPushpin2Fill, IconLockLine, IconSpyLine, IconAddLine, IconArrowRightSLine, IconCheckLine, IconFolderReduceLine, IconFoldersLine, IconFolderTransferLine, IconPencilLine, IconEdit2Line, IconErrorWarningLine, IconGitBranchLine, IconDeleteBinLine, IconArrowDownSLine, IconBookOpenLine, IconAddCircleFill, IconCalendarTodoFill, IconFolder3Fill, IconFolderOpenFill, IconFoldersFill, IconHome5Fill, IconSettings3Fill, IconTerminalBoxFill, IconMoreFill, IconPaletteLine, IconPriceTag3Line, IconTimeFill, IconTimeLine } from '@/components/foundations/icons/icons';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react';
import {
  Button as AriaButton,
  Dialog,
  Focusable,
  GridList,
  GridListItem,
  Pressable,
  Radio,
  RadioGroup,
  SubmenuTrigger,
  parseColor,
  type GridListItemRenderProps,
  type Key,
} from 'react-aria-components';
import { DashboardSidebar, type DashboardNavItem } from '@/components/application/dashboard/dashboard-sidebar';
import { Announcement } from '@/components/base/announcement/announcement';
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view';
import { NotificationCenter, type NotificationCenterItem } from '@/components/application/notification-center/notification-center';
import { markAllNotificationsRead, markNotificationRead, useNotificationFeed } from '../session/notificationFeed';
import { relativeTime } from '../lib/relativeTime';
import { DashboardTeamMenu } from '@/components/application/dashboard/dashboard-team-menu';
import {
  DashboardUserMenu,
  DashboardUserMenuActions,
  DashboardUserMenuDivider,
  DashboardUserMenuRow,
  DashboardUserMenuSection,
} from '@/components/application/dashboard/dashboard-user-menu';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { Pagination } from '@/components/base/pagination/pagination';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { IconAction } from '@/components/ui/icon-action';
import { Menu, MenuItem, MenuPopover, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { ConfirmDialog } from '@/components/ui/modal';
import { toast } from '@/components/ui/toast-store';
import { providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import { AGENT_CALL_DOT_CLASS, AGENT_CALL_STATUS_LABELS } from '../screens/agentCallStatus';
import { sidebarAgentCalls, type SidebarAgentCall } from '../session/sidebarAgentCalls';
import { nestSideChats, visibleSideChats } from '../session/sidebarSideChats';
import { presetAvatar } from '../session/agentPresetAvatar';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { cx } from '@/utils/cx';
import { useSidebarPins } from '../session/useSidebarPins';
import { searchConversations } from '../session/conversationSearch';
import { useSidebarGroupCollapse } from '../session/useSidebarGroupCollapse';
import { useSidebarIconMotion, useSidebarLayout, useSidebarPaging, useSidebarWorkspaceExpansion, type SidebarPaging } from '../session/sidebarLayout';
import { platform } from '../platform';
import { sameRecordValues, useRuntimeSelector, useTimelineSelector } from '../session/conversationStore';
import { awaitedBackgroundTasks, type ConversationRuntime } from '@todex/protocol/conversationRuntime';
import { useKanbanTasks } from '../session/kanbanTasks';
import { featureModeOf, setFeaturesMoreOpen, useFeatureModes, useFeaturesMoreOpen, type FeatureId } from '../session/featureToggles';
import { BACKEND_LABEL_COLORS, backendLabelColor } from '../session/backendColors';
import { WORKSPACE_GROUP_FIELD_MAX, collectWorkspaceTags, groupWorkspaceEntries, groupWorkspaceEntriesByTag, moveWorkspaceEntry, moveWorkspaceToGroup, newWorkspaceGroupId, normalizeWorkspaceTags, removeWorkspaceFromGroup, renameWorkspaceGroup, setWorkspaceGroupTags, ungroupWorkspaceGroup, workspaceLayoutPatches } from '@todex/protocol/todex';
import type { WorkspaceDragSource, WorkspaceDropTarget, WorkspaceRecord, WorkspaceSidebarEntry, WorkspaceTagSection } from '@todex/protocol/todex';
import { ProviderIcon } from './ProviderIcon';
import { ConversationScheduleIcon } from './ConversationSchedule';
import { RenameDialog } from './RenameDialog';
import { WorkspaceTagsDialog } from './WorkspaceTagsDialog';
import { WorkspaceHoverTooltip } from './WorkspaceHoverTooltip';
import { AppIcon } from './AppIcon';
import { WorkspaceStatusRing } from './WorkspaceIcon';
import { WORKSPACE_GROUP_TINT, WORKSPACE_ICON_CHOICES, WORKSPACE_ICON_TINT, WORKSPACE_RING_STYLES, ringStyleKey, workspaceIconComponent } from './workspaceIcons';
import type { TodeXSession } from '../session/useTodeXSession';
import { connectionStateLabel, conversationDisplayTitle, isReadOnlyConversation, isPrivateConversation, formatResetInstant, getConversationStatus, healthLabelOf, isConversationHighlighted, isListedConversation, isNoneWorkspaceId, NONE_WORKSPACE_ID, noneWorkspaceRowBackendId, noneWorkspaceRowId, workspaceDisplayName, type TimelineEntry } from '../session/helpers';
import { ownerBackendId } from '../session/backendRouting';
import { ShortcutHint } from './ShortcutHint';
import { shortcutKeys, useAppShortcuts, type ShortcutId } from '../lib/shortcuts';
import { useT } from '../i18n';

type Props = {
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

type ContextMenu = { kind: 'workspace' | 'conversation' | 'group'; id: string; x: number; y: number } | null;

type WorkspaceGroupEntry = Extract<WorkspaceSidebarEntry, { kind: 'group' }>;

/** Status dots: running (emerald), needs attention (yellow), unread (accent). */
const STATUS_DOT_CLASS = { working: 'bg-chart-7', issue: 'bg-chart-8', unread: 'bg-accent-500' } as const;

/** Backend health dot on the TodeX mark. */
const HEALTH_DOT_CLASS = { success: 'bg-chart-7', warning: 'bg-chart-8', danger: 'bg-foreground-icon-error' } as const;

const FOCUS_RING = 'outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring';

/** Small relative-time / status chip from the BoardUI AI chat sidebar. */
const CHIP = 'inline-flex shrink-0 items-center justify-center rounded-sm bg-background-tertiary-default px-1 py-px text-caption-1-medium whitespace-nowrap text-text-secondary';

/** Quiet text action ("show more", "reset"): row hover fill, no border. */
const QUIET_BUTTON = cx(
  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-caption-1-regular text-text-tertiary',
  'transition-colors duration-150 ease hover:bg-background-secondary-hover hover:text-text-primary',
  FOCUS_RING,
);

/** Drop indicators: a 3px accent bar on the edge being dropped at, or an
 * outlined accent tint when dropping onto the row (grouping). */
const DROP_EDGE = 'after:pointer-events-none after:absolute after:inset-x-2.5 after:z-3 after:h-[3px] after:rounded-full after:bg-accent-500';
const DROP_CLASS: Record<WorkspaceDropTarget['position'], string> = {
  before: cx(DROP_EDGE, 'after:-top-[3px]'),
  after: cx(DROP_EDGE, 'after:-bottom-[3px]'),
  merge: 'bg-badge-new-background ring-[1.5px] ring-inset ring-accent-500',
  into: 'bg-badge-new-background ring-[1.5px] ring-inset ring-accent-500',
};

/** Normalized swatch value: the same `#RRGGBB` form the HeroUI color picker
 * stored, so saved colors keep matching their swatch. */
function swatchKey(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return parseColor(value).toString('hex');
  } catch {
    return null;
  }
}

/** Maps the pointer's vertical position within a row (0..1) to a drop: row
 * edges reorder, the middle of a workspace groups, a group header absorbs.
 * Groups never nest, so a dragged group only reorders among top-level rows. */
function workspaceDropTargetAt(
  source: WorkspaceDragSource,
  kind: 'workspace' | 'group',
  id: string,
  inGroup: boolean,
  fraction: number,
): WorkspaceDropTarget | null {
  if (source.kind === kind && source.id === id) return null;
  if (kind === 'group') {
    if (source.kind === 'group') return { kind, id, position: fraction < 0.5 ? 'before' : 'after' };
    return { kind, id, position: fraction < 0.3 ? 'before' : 'into' };
  }
  if (source.kind === 'group') return inGroup ? null : { kind, id, position: fraction < 0.5 ? 'before' : 'after' };
  return { kind, id, position: fraction < 0.25 ? 'before' : fraction > 0.75 ? 'after' : 'merge' };
}

function sameDropTarget(left: WorkspaceDropTarget | null, right: WorkspaceDropTarget | null): boolean {
  return left?.kind === right?.kind && left?.id === right?.id && left?.position === right?.position;
}

/** Section header: a collapse toggle (chevron, label, count) beside its add action. */
function SectionHeader({ label, count, collapsed, expandLabel, collapseLabel, onToggle, addLabel, addDisabled, onAdd, hint, actions }: {
  label: string;
  count: number;
  collapsed: boolean;
  expandLabel: string;
  collapseLabel: string;
  onToggle: () => void;
  addLabel: string;
  addDisabled?: boolean;
  onAdd: () => void;
  hint: ShortcutId;
  /** Extra header actions before the add button. */
  actions?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={collapsed ? expandLabel : collapseLabel}
        className={cx(
          'flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-2lg px-2 py-1',
          'transition-colors duration-150 ease hover:bg-background-secondary-hover',
          FOCUS_RING,
        )}
      >
        <IconArrowDownSLine
          aria-hidden
          className={cx('size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200 ease', collapsed && '-rotate-90 rtl:rotate-90')}
        />
        <span className="truncate text-body-medium text-text-secondary">{label}</span>
        <span className="text-caption-1-regular text-text-tertiary">({count})</span>
      </button>
      {actions}
      <span className="relative inline-flex shrink-0">
        <IconAction size="xs" icon={IconAddLine} aria-label={addLabel} disabled={addDisabled} onClick={onAdd} />
        <ShortcutHint id={hint} className="absolute -top-1.5 -end-1.5 z-10" />
      </span>
    </div>
  );
}

/** Rows per page of a sidebar list (workspaces, conversations). */
const PAGE_SIZE = 5;
const pageCount = (length: number) => Math.max(1, Math.ceil(length / PAGE_SIZE));
/** The rows shown at `page`: that page alone, or (Show more) every page up
 * to it. */
const pageSlice = <T,>(items: T[], page: number, paging: SidebarPaging) => items.slice(paging === 'more' ? 0 : (page - 1) * PAGE_SIZE, page * PAGE_SIZE);

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
const stopActivationKeys = (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

/** Paging under a sidebar list, hidden while one page holds it all: BoardUI
 * pagination, or (the `more` setting) "Show more" / "Show less", which pages
 * through the same page numbers. Inside a tree row, the wrapper keeps its
 * button presses from also pressing (and so activating) the row around it. */
function SidebarPagination({ paging, page, totalPages, onChange, className }: { paging: SidebarPaging; page: number; totalPages: number; onChange: (page: number) => void; className?: string }) {
  const t = useT();
  if (totalPages <= 1) return null;
  return (
    <div
      className={cx('flex min-w-0 flex-1 px-1 pt-1', className)}
      onPointerDown={stopPropagation}
      onPointerUp={stopPropagation}
      onMouseDown={stopPropagation}
      onMouseUp={stopPropagation}
      onClick={stopPropagation}
      onKeyDown={stopActivationKeys}
      onKeyUp={stopActivationKeys}
    >
      {paging === 'more' ? (
        <span className="flex min-w-0 flex-1 items-center justify-between">
          {page < totalPages ? <button type="button" className={QUIET_BUTTON} onClick={() => onChange(page + 1)}>{t('sidebar.showMore')}</button> : <span />}
          {page > 1 ? <button type="button" className={QUIET_BUTTON} onClick={() => onChange(1)}>{t('sidebar.collapse')}</button> : null}
        </span>
      ) : (
      <Pagination
        page={page}
        totalPages={totalPages}
        onChange={onChange}
        siblingCount={0}
        aria-label={t('sidebar.pagination')}
        previousLabel={t('sidebar.previousPage')}
        nextLabel={t('sidebar.nextPage')}
        pageLabel={(n) => t('sidebar.goToPage', { n })}
        pageOfLabel={(n, total) => t('sidebar.pageOf', { n, total })}
      />
      )}
    </div>
  );
}

/** Round color swatches (workspace icon color, conversation label). */
function SwatchPicker({ label, value, onChange }: { label: string; value: string | null | undefined; onChange: (hex: string) => void }) {
  return (
    <RadioGroup aria-label={label} orientation="horizontal" value={swatchKey(value)} onChange={onChange} className="flex flex-wrap gap-1.5 p-0.5">
      {BACKEND_LABEL_COLORS.map(({ value: color, label: colorLabel }) => (
        <Radio
          key={color}
          value={swatchKey(color) ?? color}
          aria-label={colorLabel}
          style={{ backgroundColor: color }}
          className={({ isSelected, isFocusVisible, isHovered }) => cx(
            'flex size-6 cursor-pointer items-center justify-center rounded-full outline-none',
            'ring-offset-2 ring-offset-background-primary-default transition-shadow duration-150 ease',
            isSelected || isFocusVisible ? 'ring-2 ring-border-focus-ring' : isHovered && 'ring-2 ring-border-button-hover',
          )}
        >
          {({ isSelected }) => (isSelected ? <IconCheckLine aria-hidden className="size-3.5 text-text-white" /> : null)}
        </Radio>
      ))}
    </RadioGroup>
  );
}

/** A right-click menu opened at the pointer. Built on a MenuTrigger (not the
 * kit's ContextMenu) so its submenus get the root menu state they need. */
function PointMenu({ position, onClose, children }: { position: { x: number; y: number } | null; onClose: () => void; children: ReactNode }) {
  const last = useRef(position);
  if (position) last.current = position;
  const point = position ?? last.current;
  return (
    <MenuTrigger isOpen={Boolean(position)} onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* An anchor only: the menu opens from the pointer, never by pressing it. */}
      <Pressable isDisabled>
        <span
          role="button"
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none fixed size-0"
          style={{ left: point?.x ?? 0, top: point?.y ?? 0 }}
        />
      </Pressable>
      <MenuPopover placement="bottom start" offset={2}>{children}</MenuPopover>
    </MenuTrigger>
  );
}

const SUBMENU_CHEVRON = <IconArrowRightSLine aria-hidden className="size-4 rtl:-scale-x-100" />;

/** Grid row recipe shared by the workspace, group and conversation lists. The
 * row carries the fill, focus ring and drop bar; `hidden` folds it away with
 * the grid-rows 0fr→1fr transition (children of a folded group). */
function rowClassName({ selected, rail, hidden, drop, dragging, dim, extra }: {
  selected?: boolean;
  rail: boolean;
  hidden?: boolean;
  drop?: WorkspaceDropTarget['position'] | null;
  dragging?: boolean;
  dim?: boolean;
  extra?: string;
}) {
  return ({ isFocusVisible, isHovered, isPressed }: GridListItemRenderProps) => cx(
    'relative grid w-full cursor-pointer rounded-2lg outline-none',
    // Folding eases over 300ms; hover fills keep the 150ms color timing.
    '[transition:grid-template-rows_300ms_ease-in-out,opacity_300ms_ease-in-out,margin_300ms_ease-in-out,background-color_150ms_ease] motion-reduce:transition-none',
    hidden ? 'mt-0 grid-rows-[0fr] opacity-0' : 'mt-0.5 grid-rows-[1fr] first:mt-0',
    selected ? 'bg-background-secondary-hover' : isPressed ? 'bg-background-tertiary-default' : isHovered && 'bg-background-secondary-hover',
    isFocusVisible && 'ring-2 ring-inset ring-border-focus-ring',
    dim && 'opacity-60',
    dragging && 'opacity-40',
    drop && DROP_CLASS[drop],
    rail && 'w-9',
    extra,
  );
}

/** Inner padding box of a grid row; the wrapper clips it while folding. */
function RowContent({ rail, indent, title, children }: { rail: boolean; indent?: boolean; title?: string; children: ReactNode }) {
  return (
    <div className="min-h-0 overflow-hidden" title={title}>
      <div className={cx('flex min-w-0 items-center gap-2', rail ? 'justify-center px-0 py-2' : 'px-2 py-1.5', !rail && indent && 'ps-7')}>
        {children}
      </div>
    </div>
  );
}

/** A quick-search content excerpt with the matched text (`query`, already
 * lowercased) brought forward. */
function SearchSnippet({ snippet, query }: { snippet: string; query: string }) {
  const at = snippet.toLocaleLowerCase().indexOf(query);
  return (
    <span className="truncate text-caption-1-regular text-text-tertiary">
      {at < 0 ? snippet : (
        <>
          {snippet.slice(0, at)}
          <span className="text-text-primary">{snippet.slice(at, at + query.length)}</span>
          {snippet.slice(at + query.length)}
        </>
      )}
    </span>
  );
}

export const DOCS_URL = 'https://todex.dev/docs';

const DOCS_DISMISSED_KEY = 'todex.sidebar.docsDismissed';

/** Whether a sidebar workspace row is one of the per-backend None rows. */
function isNoneRowId(rowId: string): boolean {
  return noneWorkspaceRowBackendId(rowId) !== null;
}

/** Several None rows form this built-in group, which cannot be renamed,
 * ungrouped, dragged or joined. */
const NONE_GROUP_ID = NONE_WORKSPACE_ID;

/** Tag-view row keys: a workspace or group can sit under several tags, so its
 * key is prefixed by the tag section's key. */
const SCOPE_SEPARATOR = '\u0001';
function scopedKey(scope: string | undefined, key: string): string {
  return scope ? `${scope}${SCOPE_SEPARATOR}${key}` : key;
}
/** The workspace id or `group:<id>` behind a (possibly scoped) row key. */
function unscopedKey(key: string): string {
  return key.slice(key.lastIndexOf(SCOPE_SEPARATOR) + 1);
}
/** Fold-state id and tree key of a tag section header. */
function tagSectionKey(section: WorkspaceTagSection): string {
  return `tag:${section.key}`;
}
function isTagSectionKey(key: string): boolean {
  return key.startsWith('tag:') && !key.includes(SCOPE_SEPARATOR);
}
const WORKSPACE_VIEW_KEY = 'todex.sidebar.workspaceView';

/** The None rows (alone or as their built-in group) stay out of tag sections. */
function isNoneEntry(entry: WorkspaceSidebarEntry): boolean {
  return entry.kind === 'group' ? entry.id === NONE_GROUP_ID : isNoneRowId(entry.workspace.id);
}

/** A tag section's distinct workspaces in order, groups flattened (the rail). */
function tagSectionWorkspaces(section: WorkspaceTagSection): WorkspaceRecord[] {
  const seen = new Set<string>();
  return section.entries
    .flatMap((entry) => (entry.kind === 'group' ? entry.workspaces : [entry.workspace]))
    .filter((workspace) => !seen.has(workspace.id) && Boolean(seen.add(workspace.id)));
}

/** The workspace record behind a sidebar row (None rows share one). */
function workspaceIdOfRow(rowId: string): string {
  return isNoneRowId(rowId) ? NONE_WORKSPACE_ID : rowId;
}

type TimelineInfo = { latestAt: number; latestEntry?: TimelineEntry; latestIncomingAt: number; firstPrompt: string; firstPromptAt: number };
const NO_ROWS: TimelineEntry[] = [];

/** Equal when every conversation's status inputs and title fallback are.
 * The status reads a row time only against the conversation's read mark, so
 * two times on the same side of it are equal: a streamed delta moving its
 * row's time does not re-render the sidebar. */
function sameTimelineInfo(readAtById: Record<string, number>) {
  return (left: Record<string, TimelineInfo>, right: Record<string, TimelineInfo>): boolean => {
    const ids = Object.keys(left);
    if (ids.length !== Object.keys(right).length) return false;
    return ids.every((id) => {
      const a = left[id];
      const b = right[id];
      if (!b) return false;
      const readAt = readAtById[id] ?? 0;
      const sameSide = (x: number, y: number) => (x > readAt) === (y > readAt);
      return sameSide(a.latestAt, b.latestAt) && sameSide(a.latestIncomingAt, b.latestIncomingAt)
        && sameSide(a.latestEntry?.at ?? 0, b.latestEntry?.at ?? 0)
        && a.firstPrompt === b.firstPrompt && a.latestEntry?.id === b.latestEntry?.id && a.latestEntry?.kind === b.latestEntry?.kind
        && a.latestEntry?.marker === b.latestEntry?.marker && a.latestEntry?.title === b.latestEntry?.title;
    });
  };
}

export function AppSidebar({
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
}: Props) {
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
  const healthColor = session.connectionState !== 'open'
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
  const timelineInfoMap = useTimelineSelector(session.stores, (timeline) => {
    const map: Record<string, TimelineInfo> = {};
    for (let i = 0; i < timeline.length; i++) {
      const entry = timeline[i];
      if (!entry?.conversationId || !entry?.at) continue;
      const existing = map[entry.conversationId] ??= { latestAt: 0, latestIncomingAt: 0, firstPrompt: '', firstPromptAt: Infinity };
      if (entry.at > existing.latestAt) {
        existing.latestAt = entry.at;
        existing.latestEntry = entry;
      }
      if (entry.kind === 'incoming' && entry.at > existing.latestIncomingAt) {
        existing.latestIncomingAt = entry.at;
      }
      if (entry.kind === 'outgoing' && entry.at < existing.firstPromptAt && entry.subtitle.trim()) {
        existing.firstPrompt = entry.subtitle;
        existing.firstPromptAt = entry.at;
      }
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
  // tasks: they keep reading as working until it reports back.
  const backgroundWaits = useRuntimeSelector(session.stores, (runtimes) => {
    const map: Record<string, boolean> = {};
    for (const [id, runtime] of Object.entries(runtimes)) if (awaitedBackgroundTasks(runtime.backgroundTasks).length > 0) map[id] = true;
    return map;
  }, sameRecordValues);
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
