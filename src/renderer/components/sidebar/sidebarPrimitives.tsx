import type { WorkspaceDragSource, WorkspaceDropTarget, WorkspaceRecord, WorkspaceSidebarEntry, WorkspaceTagSection } from '@todex/protocol/todex';
import { cx } from '@/utils/cx';
import { type GridListItemRenderProps, parseColor, Pressable, Radio, RadioGroup } from 'react-aria-components';
import type { ShortcutId } from '../../lib/shortcuts';
import { type KeyboardEvent, type ReactNode, type SyntheticEvent, useRef } from 'react';
import { IconAddLine, IconArrowDownSLine, IconArrowRightSLine, IconCheckLine } from '@/components/foundations/icons/icons';
import { IconAction } from '@/components/ui/icon-action';
import { ShortcutHint } from '../ShortcutHint';
import type { SidebarPaging } from '../../session/sidebarLayout';
import { useT } from '../../i18n';
import { Pagination } from '@/components/base/pagination/pagination';
import { BACKEND_LABEL_COLORS } from '../../session/backendColors';
import { MenuPopover, MenuTrigger } from '@/components/ui/menu';
import { NONE_WORKSPACE_ID, noneWorkspaceRowBackendId, type TimelineEntry } from '../../session/helpers';

export type ContextMenu = { kind: 'workspace' | 'conversation' | 'group'; id: string; x: number; y: number } | null;

export type WorkspaceGroupEntry = Extract<WorkspaceSidebarEntry, { kind: 'group' }>;

/** Status dots: running (emerald), needs attention (yellow), unread (accent). */
export const STATUS_DOT_CLASS = { working: 'bg-chart-7', issue: 'bg-chart-8', unread: 'bg-accent-500' } as const;

/** Backend health dot on the TodeX mark. */
export const HEALTH_DOT_CLASS = { success: 'bg-chart-7', warning: 'bg-chart-8', danger: 'bg-foreground-icon-error' } as const;

export const FOCUS_RING = 'outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring';

/** Small relative-time / status chip from the BoardUI AI chat sidebar. */
export const CHIP = 'inline-flex shrink-0 items-center justify-center rounded-sm bg-background-tertiary-default px-1 py-px text-caption-1-medium whitespace-nowrap text-text-secondary';

/** Quiet text action ("show more", "reset"): row hover fill, no border. */
export const QUIET_BUTTON = cx(
  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-caption-1-regular text-text-tertiary',
  'transition-colors duration-150 ease hover:bg-background-secondary-hover hover:text-text-primary',
  FOCUS_RING,
);

/** Drop indicators: a 3px accent bar on the edge being dropped at, or an
 * outlined accent tint when dropping onto the row (grouping). */
const DROP_EDGE = 'after:pointer-events-none after:absolute after:inset-x-2.5 after:z-3 after:h-[3px] after:rounded-full after:bg-accent-500';

export const DROP_CLASS: Record<WorkspaceDropTarget['position'], string> = {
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
export function workspaceDropTargetAt(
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

export function sameDropTarget(left: WorkspaceDropTarget | null, right: WorkspaceDropTarget | null): boolean {
  return left?.kind === right?.kind && left?.id === right?.id && left?.position === right?.position;
}

/** Section header: a collapse toggle (chevron, label, count) beside its add action. */
export function SectionHeader({ label, count, collapsed, expandLabel, collapseLabel, onToggle, addLabel, addDisabled, onAdd, hint, actions }: {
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

export const pageCount = (length: number) => Math.max(1, Math.ceil(length / PAGE_SIZE));

/** The rows shown at `page`: that page alone, or (Show more) every page up
 * to it. */
export const pageSlice = <T,>(items: T[], page: number, paging: SidebarPaging) => items.slice(paging === 'more' ? 0 : (page - 1) * PAGE_SIZE, page * PAGE_SIZE);

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();

const stopActivationKeys = (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

/** Paging under a sidebar list, hidden while one page holds it all: BoardUI
 * pagination, or (the `more` setting) "Show more" / "Show less", which pages
 * through the same page numbers. Inside a tree row, the wrapper keeps its
 * button presses from also pressing (and so activating) the row around it. */
export function SidebarPagination({ paging, page, totalPages, onChange, className }: { paging: SidebarPaging; page: number; totalPages: number; onChange: (page: number) => void; className?: string }) {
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
export function SwatchPicker({ label, value, onChange }: { label: string; value: string | null | undefined; onChange: (hex: string) => void }) {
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
export function PointMenu({ position, onClose, children }: { position: { x: number; y: number } | null; onClose: () => void; children: ReactNode }) {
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

export const SUBMENU_CHEVRON = <IconArrowRightSLine aria-hidden className="size-4 rtl:-scale-x-100" />;

/** Grid row recipe shared by the workspace, group and conversation lists. The
 * row carries the fill, focus ring and drop bar; `hidden` folds it away with
 * the grid-rows 0fr→1fr transition (children of a folded group). */
export function rowClassName({ selected, rail, hidden, drop, dragging, dim, extra }: {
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
export function RowContent({ rail, indent, title, children }: { rail: boolean; indent?: boolean; title?: string; children: ReactNode }) {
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
export function SearchSnippet({ snippet, query }: { snippet: string; query: string }) {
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

export const DOCS_DISMISSED_KEY = 'todex.sidebar.docsDismissed';

/** Whether a sidebar workspace row is one of the per-backend None rows. */
export function isNoneRowId(rowId: string): boolean {
  return noneWorkspaceRowBackendId(rowId) !== null;
}

/** Several None rows form this built-in group, which cannot be renamed,
 * ungrouped, dragged or joined. */
export const NONE_GROUP_ID = NONE_WORKSPACE_ID;

/** Tag-view row keys: a workspace or group can sit under several tags, so its
 * key is prefixed by the tag section's key. */
const SCOPE_SEPARATOR = '\u0001';

export function scopedKey(scope: string | undefined, key: string): string {
  return scope ? `${scope}${SCOPE_SEPARATOR}${key}` : key;
}

/** The workspace id or `group:<id>` behind a (possibly scoped) row key. */
export function unscopedKey(key: string): string {
  return key.slice(key.lastIndexOf(SCOPE_SEPARATOR) + 1);
}

/** Fold-state id and tree key of a tag section header. */
export function tagSectionKey(section: WorkspaceTagSection): string {
  return `tag:${section.key}`;
}

export function isTagSectionKey(key: string): boolean {
  return key.startsWith('tag:') && !key.includes(SCOPE_SEPARATOR);
}

export const WORKSPACE_VIEW_KEY = 'todex.sidebar.workspaceView';

/** The None rows (alone or as their built-in group) stay out of tag sections. */
export function isNoneEntry(entry: WorkspaceSidebarEntry): boolean {
  return entry.kind === 'group' ? entry.id === NONE_GROUP_ID : isNoneRowId(entry.workspace.id);
}

/** A tag section's distinct workspaces in order, groups flattened (the rail). */
export function tagSectionWorkspaces(section: WorkspaceTagSection): WorkspaceRecord[] {
  const seen = new Set<string>();
  return section.entries
    .flatMap((entry) => (entry.kind === 'group' ? entry.workspaces : [entry.workspace]))
    .filter((workspace) => !seen.has(workspace.id) && Boolean(seen.add(workspace.id)));
}

/** The workspace record behind a sidebar row (None rows share one). */
export function workspaceIdOfRow(rowId: string): string {
  return isNoneRowId(rowId) ? NONE_WORKSPACE_ID : rowId;
}

export type TimelineInfo = { latestAt: number; latestEntry?: TimelineEntry; latestIncomingAt: number; firstPrompt: string; firstPromptAt: number };

export const NO_ROWS: TimelineEntry[] = [];

/** Equal when every conversation's status inputs and title fallback are.
 * The status reads a row time only against the conversation's read mark, so
 * two times on the same side of it are equal: a streamed delta moving its
 * row's time does not re-render the sidebar. */
export function sameTimelineInfo(readAtById: Record<string, number>) {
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
