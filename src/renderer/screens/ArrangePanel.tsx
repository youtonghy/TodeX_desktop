import { useCallback, useMemo, useState, type MouseEvent } from 'react';
import { IconFolder3Line, IconSparklingLine } from '@/components/foundations/icons/icons';
import { ScheduleWeek, type ScheduleWeekItem, type ScheduleWeekLabels } from '@/components/application/schedule-week/schedule-week';
import { Button } from '@/components/base/buttons/button';
import { Alert } from '@/components/ui/alert';
import { BackendSelect } from '@/components/ui/backend-select';
import { EmptyState } from '@/components/ui/empty-state';
import { ContextMenu, Menu, MenuItem } from '@/components/ui/menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast-store';
import { ArrangeDetailModal } from '../components/arrange/ArrangeDetailModal';
import { ArrangeList } from '../components/arrange/ArrangeList';
import { useNow } from '../components/useNow';
import {
  ARRANGE_DEFAULT_DURATION,
  ARRANGE_DURATIONS,
  arrangeAuto,
  arrangeDurationKey,
  arrangeEntries,
  arrangeInstant,
  arrangeMinutesOf,
  arrangeWeek,
  formatArrangeDuration,
  localTimeZone,
  setArrangeDuration,
  useArrangeDurations,
  type ArrangeEntry,
} from '../session/arrange';
import {
  formatResetInstant,
  isNoneWorkspaceId,
  isPrivateConversation,
  modelDisplayLabel,
  reasoningEffortLabel,
  workspaceDisplayName,
} from '../session/helpers';
import { cancelKanbanTaskSchedule, kanbanTimeZoneLabel, useKanbanTasks, useKanbanTimeZone } from '../session/kanbanTasks';
import { usePanelBackend } from '../session/panelBackend';
import type { ArrangePanelSession } from '../session/sessionTypes';
import { useLocale, useT } from '../i18n';

type Props = { session: ArrangePanelSession; onOpenConversation: () => void };

/** The Schedule page: Plan tasks placed on a calendar of the next seven days.
 * Dropping a task on a half hour schedules it (a fresh conversation sends the
 * task's draft then), next to whatever else starts at that time; moving a
 * card moves its schedule; Auto places the whole stack as a draft that Apply
 * schedules. Below the week, every scheduled send of the backend in view. */
export function ArrangePanel({ session, onOpenConversation }: Props) {
  const t = useT();
  const locale = useLocale();
  const { backendId, setBackendId, providers } = usePanelBackend(session);
  const allTasks = useKanbanTasks();
  const durations = useArrangeDurations();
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
  const defaultConfig = useMemo(
    () => session.resolveDefaultScheduleConfig(backendId),
    [
      session,
      backendId,
      session.v2ProvidersByBackend,
      session.conversations,
      session.activeConversation,
      session.providerModelsByBackend,
    ],
  );
  const defaultSummary = useMemo(() => {
    if (!defaultConfig) return '';
    const agent = agentName(defaultConfig.provider) ?? defaultConfig.provider;
    const models = session.providerModelsByBackend[backendId]?.[defaultConfig.provider]
      ?? providers.find((item) => item.id === defaultConfig.provider)?.models
      ?? [];
    const modelLabel = defaultConfig.model
      ? models.find((item) => item.id === defaultConfig.model)?.displayName || modelDisplayLabel(defaultConfig.model, session.modelCatalog)
      : '';
    const effortLabel = defaultConfig.reasoningEffort ? reasoningEffortLabel(defaultConfig.reasoningEffort) : '';
    return [agent, modelLabel, effortLabel].filter(Boolean).join(' · ');
  }, [agentName, backendId, defaultConfig, providers, session.modelCatalog, session.providerModelsByBackend]);

  const entries = useMemo(() => arrangeEntries({
    tasks: allTasks,
    conversations: session.conversations,
    taskInView: (task) => workspaceById.has(task.workspaceId) && !isNoneWorkspaceId(task.workspaceId)
      && backendOfWorkspace(task.workspaceId) === backendId
      && (!task.backendConnectionId || task.backendConnectionId === backendId),
    conversationInView: (conversation) => !isPrivateConversation(conversation)
      && (conversation.backendConnectionId ?? backendOfWorkspace(conversation.workspaceId)) === backendId,
    zone,
    defaultProvider: defaultConfig?.provider,
    hasConversationHistory: session.hasConversationHistory,
  }), [allTasks, session.conversations, session.hasConversationHistory, workspaceById, backendOfWorkspace, backendId, zone, defaultConfig?.provider]);
  const entryById = useMemo(() => new Map([...entries.waiting, ...entries.scheduled].map((entry) => [entry.id, entry])), [entries]);

  const week = useMemo(() => arrangeWeek(zone, locale, now), [zone, locale, now]);
  const durationOf = useCallback((entry: ArrangeEntry) => durations[arrangeDurationKey(entry)] ?? ARRANGE_DEFAULT_DURATION, [durations]);

  // Where Auto would place each waiting task (entry id to instant); null in Manual.
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [applying, setApplying] = useState(false);
  // Entries on their way to the backend already show at their new time.
  const [pending, setPending] = useState<Record<string, { entry: ArrangeEntry; at: string }>>({});
  const [durationMenu, setDurationMenu] = useState<{ x: number; y: number; entry: ArrangeEntry } | null>(null);
  const [detail, setDetail] = useState<{ id: string; revision: number } | null>(null);
  const detailEntry = detail ? entryById.get(detail.id) ?? null : null;
  const openDetail = (id: string) => setDetail((current) => ({ id, revision: (current?.revision ?? 0) + 1 }));
  const drafted = entries.waiting.filter((entry) => draft?.[entry.id] && !pending[entry.id]);

  const items = useMemo(() => {
    const itemOf = (entry: ArrangeEntry, at: string | undefined): ScheduleWeekItem | null => {
      const minutes = at === undefined ? undefined : arrangeMinutesOf(week, at);
      if (minutes === null) return null;
      return {
        id: entry.id,
        title: entry.title,
        agent: agentName(entry.provider),
        detail: workspaceName(entry.workspaceId) || undefined,
        duration: durationOf(entry),
        at: minutes,
      };
    };
    const list: Array<ScheduleWeekItem | null> = [];
    for (const entry of entries.scheduled) {
      const moving = pending[entry.id];
      // Interrupted schedules hold nothing.
      if (entry.interrupted && !moving) continue;
      const item = itemOf(entry, moving?.at ?? entry.at);
      list.push(item && (moving || entry.kind === 'legacy') ? { ...item, locked: true } : item);
    }
    // A placed task stays on the calendar until its conversation takes over.
    const scheduledTasks = new Set(entries.scheduled.map((entry) => entry.task?.id));
    for (const { entry, at } of Object.values(pending)) {
      if (entry.kind !== 'task' || scheduledTasks.has(entry.task?.id)) continue;
      const item = itemOf(entry, at);
      list.push(item && { ...item, locked: true });
    }
    for (const entry of entries.waiting) {
      if (pending[entry.id]) continue;
      const at = draft?.[entry.id];
      const item = itemOf(entry, at);
      list.push(item && at ? { ...item, draft: true } : item);
    }
    return list.filter((item) => item !== null);
  }, [entries, pending, draft, week, durationOf, agentName, workspaceName]);

  /** Sends `entry` at `at`, showing it there meanwhile. */
  const schedule = async (entry: ArrangeEntry, at: string): Promise<boolean> => {
    setPending((current) => ({ ...current, [entry.id]: { entry, at } }));
    try {
      if (entry.kind === 'task' && entry.task) {
        return await session.scheduleTaskAt(entry.task, at, { conversationId: entry.conversation?.id });
      }
      if (entry.kind === 'conversation' && entry.conversation) return await session.scheduleConversation(entry.conversation.id, at);
      return false;
    } finally {
      setPending(({ [entry.id]: _done, ...rest }) => rest);
    }
  };

  const place = async (id: string, minutes: number) => {
    const entry = entryById.get(id);
    if (!entry || applying) return;
    const at = arrangeInstant(week, minutes);
    // A card Auto placed is still a draft: it moves within the draft.
    if (draft && entry.kind === 'task') {
      setDraft({ ...draft, [id]: at });
      return;
    }
    if (await schedule(entry, at)) toast.success(t('arrange.scheduled', { title: entry.title, at: formatResetInstant(Date.parse(at)) }));
  };

  const changeMode = (mode: 'auto' | 'manual') => {
    if (applying) return;
    if (mode === 'manual') {
      setDraft(null);
      return;
    }
    const booked = items.flatMap((item) => item.at === undefined ? [] : [{ at: item.at, duration: item.duration }]);
    const waiting = entries.waiting.filter((entry) => !pending[entry.id]).map((entry) => ({ id: entry.id, duration: durationOf(entry) }));
    const placed = arrangeAuto(waiting, booked, week.earliest);
    setDraft(Object.fromEntries([...placed].map(([id, minutes]) => [id, arrangeInstant(week, minutes)])));
    if (placed.size < waiting.length) toast.info(t('arrange.noRoom', { count: waiting.length - placed.size }));
  };

  const applyDraft = async () => {
    if (!draft || applying) return;
    setApplying(true);
    let done = 0;
    let failed = 0;
    // One after another: each creates a conversation on the backend.
    for (const entry of drafted) {
      // A draft left open past its time goes at the next half hour.
      const current = arrangeWeek(zone, locale);
      const earliest = arrangeInstant(current, current.earliest);
      const at = Date.parse(draft[entry.id]) < Date.parse(earliest) ? earliest : draft[entry.id];
      if (await schedule(entry, at)) done += 1;
      else failed += 1;
    }
    setApplying(false);
    setDraft(null);
    if (done) toast.success(t('arrange.applied', { count: done }));
    if (failed) toast.danger(t('arrange.applyFailed', { count: failed }));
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

  // Right-click a card for how long it takes.
  const openDurationMenu = (id: string, event: MouseEvent<HTMLElement>) => {
    const entry = entryById.get(id);
    if (!entry) return;
    event.preventDefault();
    setDurationMenu({ x: event.clientX, y: event.clientY, entry });
  };

  const labels = useMemo<ScheduleWeekLabels>(() => ({
    auto: t('arrange.board.auto'),
    manual: t('arrange.board.manual'),
    modes: t('arrange.board.modes'),
    showAgent: t('arrange.board.showAgent'),
    tasks: (count) => t('arrange.board.tasks', { count }),
    toSchedule: t('arrange.board.toSchedule'),
    allScheduled: t('arrange.board.allScheduled'),
    agent: t('arrange.board.agent'),
    time: t('arrange.board.time'),
    duration: t('arrange.duration'),
    formatDuration: (minutes) => formatArrangeDuration(minutes, locale),
    notScheduled: t('arrange.board.notScheduled'),
    hintMove: t('arrange.board.hintMove'),
    hintLocked: t('arrange.board.hintLocked'),
    hintPlace: t('arrange.board.hintPlace'),
    past: t('arrange.board.past'),
    more: (count) => t('arrange.board.more', { count }),
    help: t('arrange.board.help'),
    helpLocked: t('arrange.board.helpLocked'),
    pickedUp: (title, at) => t('arrange.board.pickedUp', { title, place: at }),
    movedTo: (at) => t('arrange.board.movedTo', { place: at }),
    cancelled: t('arrange.board.cancelled'),
  }), [t, locale]);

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
              {t('arrange.summary', { waiting: entries.waiting.length, scheduled: entries.scheduled.length })}
              {defaultSummary ? ` · ${t('arrange.defaultConfig', { config: defaultSummary })}` : ''}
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

        {drafted.length ? (
          <Alert
            status="info"
            icon={IconSparklingLine}
            title={t('arrange.draft', { count: drafted.length })}
            actions={(
              <>
                <Button size="xs" variant="ghost" onClick={() => setDraft(null)} disabled={applying}>{t('arrange.discard')}</Button>
                <Button size="xs" onClick={() => { void applyDraft(); }} disabled={applying}>{t('arrange.apply')}</Button>
              </>
            )}
          />
        ) : null}

        {supported ? (
          <ScheduleWeek
            key={backendId}
            items={items}
            days={week.days}
            now={week.now}
            earliest={week.earliest}
            mode={draft ? 'auto' : 'manual'}
            onModeChange={changeMode}
            onPlace={(id, minutes) => { void place(id, minutes); }}
            onItemClick={openDetail}
            onItemContextMenu={openDurationMenu}
            title={t('arrange.title')}
            note={backendZone ? t('arrange.zone', { zone: kanbanTimeZoneLabel(backendZone) }) : t('arrange.zoneLocal')}
            labels={labels}
          />
        ) : null}

        <ArrangeList
          entries={entries.scheduled}
          workspaceName={workspaceName}
          agentName={agentName}
          onSelect={(entry) => openDetail(entry.id)}
          onSendNow={(entry) => { if (entry.conversation) void session.sendScheduledNow(entry.conversation.id); }}
          onCancel={(entry) => { void cancel(entry); }}
          onOpen={openConversation}
        />
      </div>

      <ArrangeDetailModal
        isOpen={Boolean(detailEntry)}
        entry={detailEntry}
        revision={detail?.revision ?? 0}
        backendId={backendId}
        zone={zone}
        hasZone={Boolean(backendZone)}
        providers={providers}
        workspaceName={detailEntry ? workspaceName(detailEntry.workspaceId) : ''}
        defaultConfig={defaultConfig}
        duration={detailEntry ? durationOf(detailEntry) : ARRANGE_DEFAULT_DURATION}
        onChangeDuration={(minutes) => {
          if (detailEntry) setArrangeDuration(arrangeDurationKey(detailEntry), minutes);
        }}
        session={session}
        onOpenConversation={(workspaceId, conversationId) => {
          session.selectConversation(workspaceId, conversationId);
          onOpenConversation();
        }}
        onCancelSchedule={cancel}
        onClose={() => setDetail(null)}
      />

      <ContextMenu position={durationMenu} onClose={() => setDurationMenu(null)}>
        <Menu
          aria-label={t('arrange.duration')}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={durationMenu ? [String(durationOf(durationMenu.entry))] : []}
          onSelectionChange={(keys) => {
            const [key] = keys === 'all' ? [] : [...keys];
            if (durationMenu && ARRANGE_DURATIONS.includes(Number(key))) setArrangeDuration(arrangeDurationKey(durationMenu.entry), Number(key));
            setDurationMenu(null);
          }}
        >
          {ARRANGE_DURATIONS.map((minutes) => {
            const label = formatArrangeDuration(minutes, locale);
            return <MenuItem key={minutes} id={String(minutes)} textValue={label}>{label}</MenuItem>;
          })}
        </Menu>
      </ContextMenu>
    </ScrollArea>
  );
}
