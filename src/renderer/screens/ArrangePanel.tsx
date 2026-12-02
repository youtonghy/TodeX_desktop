import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import { IconFolder3Line, IconSparklingLine } from '@/components/foundations/icons/icons';
import { ScheduledRuns, planWeek, type ScheduledPart, type ScheduledRunsLabels, type ScheduledTask } from '@/components/application/scheduled-runs/scheduled-runs';
import { Button } from '@/components/base/buttons/button';
import { Alert } from '@/components/ui/alert';
import { BackendSelect } from '@/components/ui/backend-select';
import { EmptyState } from '@/components/ui/empty-state';
import { ContextMenu, Menu, MenuItem } from '@/components/ui/menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast-store';
import { ArrangeList } from '../components/arrange/ArrangeList';
import { useNow } from '../components/useNow';
import {
  ARRANGE_DAYS,
  ARRANGE_DEFAULT_SIZE,
  ARRANGE_SESSION_HOURS,
  ARRANGE_SIZE_USAGE,
  ARRANGE_SIZES,
  arrangeEntries,
  arrangeRunTasks,
  arrangeSizeKey,
  arrangeSlotInstant,
  arrangeWeek,
  localTimeZone,
  setArrangeSize,
  useArrangeSizes,
  type ArrangeEntry,
  type ArrangeSize,
} from '../session/arrange';
import { formatResetInstant, isNoneWorkspaceId, isPrivateConversation, workspaceDisplayName } from '../session/helpers';
import { cancelKanbanTaskSchedule, kanbanTimeZoneLabel, useKanbanTasks, useKanbanTimeZone } from '../session/kanbanTasks';
import { usePanelBackend } from '../session/panelBackend';
import type { TodeXSession } from '../session/useTodeXSession';
import { useLocale, useT } from '../i18n';

type Props = { session: TodeXSession; onOpenConversation: () => void };

const SIZE_LABELS: Record<ArrangeSize, 'arrange.sizeSmall' | 'arrange.sizeMedium' | 'arrange.sizeLarge'> = {
  small: 'arrange.sizeSmall',
  medium: 'arrange.sizeMedium',
  large: 'arrange.sizeLarge',
};

/** The Schedule page: Plan tasks sorted into the next seven days' sessions.
 * Dropping a task into a session schedules it (a fresh conversation sends
 * the task's draft at the session's start); moving a card moves its
 * schedule; Auto places the whole stack as a draft that Apply schedules.
 * Below the week, every scheduled send of the backend in view. */
export function ArrangePanel({ session, onOpenConversation }: Props) {
  const t = useT();
  const locale = useLocale();
  const { backendId, setBackendId, providers } = usePanelBackend(session);
  const allTasks = useKanbanTasks();
  const sizes = useArrangeSizes();
  const backendZone = useKanbanTimeZone(backendId);
  const now = useNow(true);
  const zone = useMemo(() => backendZone ?? localTimeZone(), [backendZone]);

  const workspaceById = useMemo(() => new Map(session.workspaces.map((workspace) => [workspace.id, workspace])), [session.workspaces]);
  const backendOfWorkspace = useCallback((workspaceId: string) => {
    const workspace = workspaceById.get(workspaceId);
    return workspace?.backendConnectionId ?? session.activeBackendConnectionId;
  }, [workspaceById, session.activeBackendConnectionId]);
  const hasWorkspaces = session.workspaces.some((workspace) => !isNoneWorkspaceId(workspace.id));
  const workspaceName = useCallback((workspaceId: string) => {
    const workspace = workspaceById.get(workspaceId);
    return workspace ? workspaceDisplayName(workspace) : '';
  }, [workspaceById]);
  const agentName = useCallback((provider: string | undefined) => (
    provider ? providers.find((item) => item.id === provider)?.displayName || provider : undefined
  ), [providers]);
  // Providers are listed once the backend answers; until then nothing is refused.
  const supported = providers.length === 0 || providers.some((provider) => provider.capabilities.scheduledConversations === true);

  const entries = useMemo(() => arrangeEntries({
    tasks: allTasks,
    conversations: session.conversations,
    taskInView: (task) => workspaceById.has(task.workspaceId) && !isNoneWorkspaceId(task.workspaceId)
      && backendOfWorkspace(task.workspaceId) === backendId
      && (!task.backendConnectionId || task.backendConnectionId === backendId),
    conversationInView: (conversation) => !isPrivateConversation(conversation)
      && (conversation.backendConnectionId ?? backendOfWorkspace(conversation.workspaceId)) === backendId,
    zone,
  }), [allTasks, session.conversations, workspaceById, backendOfWorkspace, backendId, zone]);
  const entryById = useMemo(() => new Map([...entries.waiting, ...entries.scheduled].map((entry) => [entry.id, entry])), [entries]);

  const week = useMemo(() => arrangeWeek(zone, locale, now), [zone, locale, now]);
  const sizeOf = useCallback((entry: ArrangeEntry) => sizes[arrangeSizeKey(entry)] ?? ARRANGE_DEFAULT_SIZE, [sizes]);
  // The board starts over whenever its tasks change identity, so they only
  // change when what it shows does (not on every conversation-list refresh).
  const signature = JSON.stringify(arrangeRunTasks(
    entries,
    week,
    (entry) => ARRANGE_SIZE_USAGE[sizeOf(entry)],
    (entry) => ({ agent: agentName(entry.provider), detail: workspaceName(entry.workspaceId) || undefined }),
  ));
  const runTasks = useMemo(() => JSON.parse(signature) as ScheduledTask[], [signature]);
  const summary = useMemo(() => {
    const plan = planWeek(runTasks, ARRANGE_DAYS, ARRANGE_SESSION_HOURS.length, week.now);
    return { waiting: entries.waiting.length, fits: plan.placed.length, left: plan.unplaced.length };
  }, [runTasks, week.now, entries.waiting.length]);

  // A new key remounts the board: back to Manual with only what is scheduled.
  const [boardKey, setBoardKey] = useState(0);
  const resetBoard = () => setBoardKey((key) => key + 1);
  const [draft, setDraft] = useState<ScheduledPart[] | null>(null);
  const [applying, setApplying] = useState(false);
  const [sizeMenu, setSizeMenu] = useState<{ x: number; y: number; entry: ArrangeEntry } | null>(null);

  const scheduledToast = (title: string, at: string) => toast.success(t('arrange.scheduled', { title, at: formatResetInstant(Date.parse(at)) }));

  const place = async (task: ScheduledTask, parts: ScheduledPart[]) => {
    const entry = entryById.get(task.id);
    const slot = parts[0];
    if (!entry?.task || entry.kind !== 'task' || !slot) return resetBoard();
    const at = arrangeSlotInstant(week, slot);
    if (await session.scheduleTaskAt(entry.task, at)) scheduledToast(entry.title, at);
    else resetBoard();
  };

  const move = async (part: ScheduledPart, to: { day: number; session: number }) => {
    const entry = entryById.get(part.task.id);
    // A card Auto placed is still a draft: it moves within the draft.
    if (draft && entry?.kind === 'task') {
      setDraft((current) => current?.map((item) => item.task.id === part.task.id ? { ...item, ...to } : item) ?? null);
      return;
    }
    if (entry?.kind !== 'conversation' || !entry.conversation) return resetBoard();
    const at = arrangeSlotInstant(week, to);
    if (await session.scheduleConversation(entry.conversation.id, at)) scheduledToast(entry.title, at);
    else resetBoard();
  };

  const applyDraft = async () => {
    if (!draft || applying) return;
    setApplying(true);
    let done = 0;
    let failed = 0;
    // One after another: each creates a conversation on the backend.
    for (const part of draft) {
      const entry = entryById.get(part.task.id);
      if (entry?.kind === 'task' && entry.task && await session.scheduleTaskAt(entry.task, arrangeSlotInstant(week, part))) done += 1;
      else failed += 1;
    }
    setApplying(false);
    setDraft(null);
    resetBoard();
    if (done) toast.success(t('arrange.applied', { count: done }));
    if (failed) toast.danger(t('arrange.applyFailed', { count: failed }));
  };

  const discardDraft = () => {
    setDraft(null);
    resetBoard();
  };

  const cancel = async (entry: ArrangeEntry) => {
    if (entry.kind === 'legacy' && entry.task) {
      cancelKanbanTaskSchedule(entry.task.id);
      return;
    }
    if (entry.conversation && await session.scheduleConversation(entry.conversation.id, null) && !entry.interrupted) {
      toast.info(t('arrange.cancelled'));
    }
  };

  const openConversation = (entry: ArrangeEntry) => {
    if (!entry.conversation) return;
    session.selectConversation(entry.conversation.workspaceId, entry.conversation.id);
    onOpenConversation();
  };

  // Right-click a card for how much of a session it takes.
  const openSizeMenu = (event: MouseEvent<HTMLDivElement>) => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-card], [data-task]');
    const entry = entryById.get(card?.dataset.card ?? card?.dataset.task ?? '');
    if (!entry) return;
    event.preventDefault();
    setSizeMenu({ x: event.clientX, y: event.clientY, entry });
  };

  const labels = useMemo<Partial<ScheduledRunsLabels>>(() => ({
    auto: t('arrange.srn.auto'),
    manual: t('arrange.srn.manual'),
    modes: t('arrange.srn.modes'),
    showAgent: t('arrange.srn.showAgent'),
    tasks: (count) => t('arrange.srn.tasks', { count }),
    toSchedule: t('arrange.srn.toSchedule'),
    allScheduled: t('arrange.srn.allScheduled'),
    noRoom: t('arrange.srn.noRoom'),
    noUsage: t('arrange.srn.noUsage'),
    agent: t('arrange.srn.agent'),
    session: t('arrange.srn.session'),
    needs: t('arrange.srn.needs'),
    notScheduled: t('arrange.srn.notScheduled'),
    partOfSession: (part, parts, share) => t('arrange.srn.partOfSession', { part, parts, share }),
    ofSession: (share) => t('arrange.srn.ofSession', { share }),
    splitOver: (share, count) => t('arrange.srn.splitOver', { share, count }),
    hintPast: t('arrange.srn.hintPast'),
    hintMove: t('arrange.srn.hintMove'),
    hintLocked: t('arrange.srn.hintLocked'),
    hintNoRoom: t('arrange.srn.hintNoRoom'),
    hintPlace: t('arrange.srn.hintPlace'),
    over: t('arrange.srn.over'),
    full: t('arrange.srn.full'),
    onlyLeft: (share) => t('arrange.srn.onlyLeft', { share }),
    booked: (share) => t('arrange.srn.booked', { share }),
    part: (part, parts) => t('arrange.srn.part', { part, parts }),
    more: (count) => t('arrange.srn.more', { count }),
    help: t('arrange.srn.help'),
    helpPast: t('arrange.srn.helpPast'),
    autoDone: t('arrange.srn.autoDone'),
    pickedUp: (title, place) => t('arrange.srn.pickedUp', { title, place }),
    roomToDrop: t('arrange.srn.roomToDrop'),
    cantDrop: (why) => t('arrange.srn.cantDrop', { why }),
    movedTo: (place) => t('arrange.srn.movedTo', { place }),
    cantDropHere: (why) => t('arrange.srn.cantDropHere', { why }),
    cancelled: t('arrange.srn.cancelled'),
    whyHere: t('arrange.srn.whyHere'),
    whyOver: t('arrange.srn.whyOver'),
    whyFull: t('arrange.srn.whyFull'),
    whyLimit: t('arrange.srn.whyLimit'),
    theTask: t('arrange.srn.theTask'),
  }), [t]);

  if (!hasWorkspaces) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-4 px-5">
        <EmptyState icon={IconFolder3Line} title={t('kanban.noWorkspaces')} description={t('kanban.noWorkspacesHint')}>
          <Button size="small" variant="secondary" onClick={onOpenConversation}>{t('kanban.backToChat')}</Button>
        </EmptyState>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full" contentClassName="px-5 pb-6" surface="full">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pt-1">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-body-regular text-text-secondary">{t('arrange.hint')}</p>
            <p className="text-caption-1-regular text-text-tertiary">
              {t('arrange.summary', summary)}
            </p>
          </div>
          <BackendSelect
            profiles={session.backendConnections}
            linkStates={session.backendLinkStatus}
            selectedId={backendId}
            onChange={(id) => { setDraft(null); setBackendId(id); }}
          />
        </div>

        {!supported ? <Alert status="warning" title={t('sess.scheduleNeedsUpgrade')} /> : null}

        {draft ? (
          <Alert
            status="info"
            icon={IconSparklingLine}
            title={t('arrange.draft', { count: draft.length })}
            actions={(
              <>
                <Button size="xs" variant="ghost" onClick={discardDraft} disabled={applying}>{t('arrange.discard')}</Button>
                <Button size="xs" onClick={() => { void applyDraft(); }} disabled={applying}>{t('arrange.apply')}</Button>
              </>
            )}
          />
        ) : null}

        {supported ? (
          <div onContextMenu={openSizeMenu}>
            <ScheduledRuns
              key={`${backendId}:${boardKey}`}
              tasks={runTasks}
              days={week.days}
              sessions={week.sessions}
              now={week.now}
              defaultMode="manual"
              title={t('arrange.title')}
              note={backendZone ? t('arrange.zone', { zone: kanbanTimeZoneLabel(backendZone) }) : t('arrange.zoneLocal')}
              labels={labels}
              locale={locale}
              onPlace={(task, parts) => { void place(task, parts); }}
              onMove={(part, to) => { void move(part, to); }}
              onScheduled={(parts) => {
                const placed = parts.filter((part) => !part.task.at);
                setDraft(placed.length ? placed : null);
              }}
              onModeChange={(mode) => { if (mode === 'manual') setDraft(null); }}
            />
          </div>
        ) : null}

        <ArrangeList
          entries={entries.scheduled}
          workspaceName={workspaceName}
          agentName={agentName}
          onSendNow={(entry) => { if (entry.conversation) void session.sendScheduledNow(entry.conversation.id); }}
          onCancel={(entry) => { void cancel(entry); }}
          onOpen={openConversation}
        />
      </div>

      <ContextMenu position={sizeMenu} onClose={() => setSizeMenu(null)}>
        <Menu
          aria-label={t('arrange.size')}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={sizeMenu ? [sizeOf(sizeMenu.entry)] : []}
          onSelectionChange={(keys) => {
            const [key] = keys === 'all' ? [] : [...keys];
            if (sizeMenu && ARRANGE_SIZES.includes(key as ArrangeSize)) setArrangeSize(arrangeSizeKey(sizeMenu.entry), key as ArrangeSize);
            setSizeMenu(null);
          }}
        >
          {ARRANGE_SIZES.map((size) => (
            <MenuItem key={size} id={size} textValue={t(SIZE_LABELS[size])}>{t(SIZE_LABELS[size])}</MenuItem>
          ))}
        </Menu>
      </ContextMenu>
    </ScrollArea>
  );
}
