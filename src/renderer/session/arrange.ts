import { useSyncExternalStore } from 'react';
import { backendWallClockToIso, type KanbanTimeZone } from '@todex/protocol/todex';
import { DAY_MINUTES, SCHEDULE_STEP } from '@/components/application/schedule-week/schedule-week-layout';
import type { ConversationRecord } from './helpers';
import { kanbanTaskConversationIds, type KanbanTask } from './kanbanTasks';

/** The Schedule page: Plan tasks placed on a calendar of the next seven days,
 * where each placed task becomes a scheduled conversation
 * (`conversation.schedule`). Times on the calendar are minutes since the
 * backend's midnight of day 0. Everything here is pure, apart from the
 * per-device durations. */

/** Days the calendar shows, from today. */
export const ARRANGE_DAYS = 7;
/** A start must be at least this far away to be offered. */
export const ARRANGE_LEAD_MS = 2 * 60_000;
/** Auto places tasks between this time of day and midnight. */
export const ARRANGE_AUTO_FROM = 7 * 60;

const MINUTE = 60_000;
const DAY = DAY_MINUTES * MINUTE;

export type ArrangeWeek = {
  zone: KanbanTimeZone;
  /** Backend wall-clock midnight of day 0, as a UTC-based millisecond value. */
  startWall: number;
  days: Array<{ name: string; date: number }>;
  now: number;
  /** The first half hour a task can still be placed at. */
  earliest: number;
};

/** This device's zone, until the backend has told its own. */
export function localTimeZone(now = Date.now()): KanbanTimeZone {
  return { offsetMinutes: -new Date(now).getTimezoneOffset() };
}

const wallOf = (instant: number, zone: KanbanTimeZone) => instant + zone.offsetMinutes * MINUTE;

/** The seven days from today in the backend's zone, with weekday names in `locale`. */
export function arrangeWeek(zone: KanbanTimeZone, locale: string, now = Date.now()): ArrangeWeek {
  const wallNow = wallOf(now, zone);
  const startWall = Math.floor(wallNow / DAY) * DAY;
  // The wall clock is kept as UTC, so it is formatted in UTC.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const days = Array.from({ length: ARRANGE_DAYS }, (_, day) => {
    const date = new Date(startWall + day * DAY);
    return { name: weekday.format(date), date: date.getUTCDate() };
  });
  return {
    zone,
    startWall,
    days,
    now: Math.floor((wallNow - startWall) / MINUTE),
    earliest: Math.ceil((wallNow + ARRANGE_LEAD_MS - startWall) / (SCHEDULE_STEP * MINUTE)) * SCHEDULE_STEP,
  };
}

/** Where an instant falls on the calendar, or null outside the week. */
export function arrangeMinutesOf(week: ArrangeWeek, iso: string): number | null {
  const minutes = Math.floor((wallOf(Date.parse(iso), week.zone) - week.startWall) / MINUTE);
  return minutes >= 0 && minutes < ARRANGE_DAYS * DAY_MINUTES ? minutes : null;
}

/** The instant of a place on the calendar. */
export function arrangeInstant(week: ArrangeWeek, minutes: number): string {
  return new Date(week.startWall + (minutes - week.zone.offsetMinutes) * MINUTE).toISOString();
}

/** Auto: each task at the first half hour from `earliest` on where nothing
 * else runs, in order and within the day's hours. Tasks without one are left
 * out. */
export function arrangeAuto(
  waiting: ReadonlyArray<{ id: string; duration: number }>,
  booked: ReadonlyArray<{ at: number; duration: number }>,
  earliest: number,
): Map<string, number> {
  const taken = booked.map(({ at, duration }) => ({ at, duration }));
  const placed = new Map<string, number>();
  for (const { id, duration } of waiting) {
    for (let at = earliest; at < ARRANGE_DAYS * DAY_MINUTES; at += SCHEDULE_STEP) {
      const time = at % DAY_MINUTES;
      if (time < ARRANGE_AUTO_FROM || time + duration > DAY_MINUTES) continue;
      if (taken.some((other) => at < other.at + other.duration && other.at < at + duration)) continue;
      taken.push({ at, duration });
      placed.set(id, at);
      break;
    }
  }
  return placed;
}

export type ArrangeEntry = {
  /** `task:<kanban id>`, `conv:<conversation id>` or `legacy:<kanban id>`. */
  id: string;
  kind: 'task' | 'conversation' | 'legacy';
  title: string;
  workspaceId: string;
  /** The Plan task behind it, if any. */
  task?: KanbanTask;
  conversation?: ConversationRecord;
  /** True when a waiting task already holds a local unscheduled draft conversation. */
  isDraft?: boolean;
  /** Provider id of the conversation that runs it (or the default for waiting tasks). */
  provider?: string;
  /** ISO instant it is sent at; absent while waiting. */
  at?: string;
  /** The backend restarted and lost what it held. */
  interrupted?: boolean;
};

export type ArrangeInput = {
  tasks: readonly KanbanTask[];
  conversations: readonly ConversationRecord[];
  /** Whether a task belongs to the backend in view. */
  taskInView: (task: KanbanTask) => boolean;
  /** Whether a conversation belongs to the backend in view (private ones never do). */
  conversationInView: (conversation: ConversationRecord) => boolean;
  zone: KanbanTimeZone;
  /** Default agent provider when dragging an unlinked waiting task. */
  defaultProvider?: string;
  /** Whether a conversation has sent/received messages or started a turn. */
  hasConversationHistory?: (conversationId: string) => boolean;
};

function compareTasks(a: KanbanTask, b: KanbanTask): number {
  return (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
    || a.createdAt - b.createdAt
    || a.id.localeCompare(b.id);
}

/** Waiting: planned tasks without subtasks that can start a conversation or
 * currently hold only a local unstarted, unscheduled draft conversation.
 * Scheduled: every scheduled conversation in view (with its task's title when
 * one holds it), and legacy kanban schedules still pending. */
export function arrangeEntries({
  tasks,
  conversations,
  taskInView,
  conversationInView,
  zone,
  defaultProvider,
  hasConversationHistory,
}: ArrangeInput) {
  const live = tasks.filter((task) => !task.deletedAt);
  const taskOfConversation = new Map<string, KanbanTask>();
  for (const task of live) for (const id of kanbanTaskConversationIds(task)) taskOfConversation.set(id, task);

  const conversationById = new Map<string, ConversationRecord>();
  for (const conversation of conversations) {
    conversationById.set(conversation.id, conversation);
    if (conversation.v2ConversationId) conversationById.set(conversation.v2ConversationId, conversation);
  }
  const parents = new Set(live.map((task) => task.parentId).filter((id): id is string => Boolean(id)));

  const waiting: ArrangeEntry[] = [];
  for (const task of live.filter((item) => item.status === 'planned' && taskInView(item) && item.schedule?.status !== 'pending' && !parents.has(item.id)).sort(compareTasks)) {
    const linkedIds = kanbanTaskConversationIds(task);
    if (linkedIds.length === 0) {
      waiting.push({
        id: `task:${task.id}`,
        kind: 'task',
        title: task.title,
        workspaceId: task.workspaceId,
        task,
        ...(defaultProvider ? { provider: defaultProvider } : {}),
      });
      continue;
    }
    if (linkedIds.length === 1) {
      const draft = conversationById.get(linkedIds[0]);
      if (
        draft
        && !draft.v2ConversationId
        && !draft.schedule
        && !draft.archived
        && !draft.ephemeral
        && !draft.preview?.trim()
        && conversationInView(draft)
        && !(hasConversationHistory?.(draft.id))
      ) {
        waiting.push({
          id: `task:${task.id}`,
          kind: 'task',
          title: task.title,
          workspaceId: task.workspaceId,
          task,
          conversation: draft,
          isDraft: true,
          ...(draft.provider ? { provider: draft.provider } : defaultProvider ? { provider: defaultProvider } : {}),
        });
      }
    }
  }

  const scheduled: ArrangeEntry[] = [];
  for (const conversation of conversations) {
    if (!conversation.schedule || conversation.archived || !conversationInView(conversation)) continue;
    const task = taskOfConversation.get(conversation.id)
      ?? (conversation.v2ConversationId ? taskOfConversation.get(conversation.v2ConversationId) : undefined);
    scheduled.push({
      id: `conv:${conversation.id}`,
      kind: 'conversation',
      title: task?.title || conversation.title,
      workspaceId: conversation.workspaceId,
      task,
      conversation,
      provider: conversation.provider,
      at: conversation.schedule.at,
      ...(conversation.schedule.interrupted ? { interrupted: true } : {}),
    });
  }
  for (const task of live) {
    if (task.schedule?.status !== 'pending' || !taskInView(task)) continue;
    const at = backendWallClockToIso(task.schedule.at, zone);
    if (!at) continue;
    scheduled.push({
      id: `legacy:${task.id}`,
      kind: 'legacy',
      title: task.title,
      workspaceId: task.workspaceId,
      task,
      provider: task.schedule.provider,
      at,
    });
  }
  scheduled.sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? '') || a.id.localeCompare(b.id));
  return { waiting, scheduled };
}

// How long each task is expected to take, per device. It only sizes the card
// and keeps Auto from overlapping tasks; nothing stops a run at its end.

/** Minutes a task can be set to take. */
export const ARRANGE_DURATIONS: readonly number[] = [15, 30, 60, 120];
export const ARRANGE_DEFAULT_DURATION = 15;

/** The duration key of an entry: its Plan task when it has one, so a task
 * keeps its duration once scheduled; else its conversation. */
export function arrangeDurationKey(entry: ArrangeEntry): string {
  return entry.task ? `task:${entry.task.id}` : entry.id;
}

export function formatArrangeDuration(minutes: number, locale: string): string {
  const hours = minutes >= 60;
  return new Intl.NumberFormat(locale, { style: 'unit', unit: hours ? 'hour' : 'minute', unitDisplay: 'short' }).format(hours ? minutes / 60 : minutes);
}

const DURATIONS_KEY = 'todex.arrangeDurations.v1';

function readDurations(): Record<string, number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(DURATIONS_KEY) || '{}');
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(Object.entries(saved).filter((pair): pair is [string, number] => ARRANGE_DURATIONS.includes(pair[1] as number)));
  } catch {
    return {};
  }
}

// One shared snapshot, so every window agrees.
let durations = readDurations();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another window (or tab, on the web) changed a duration.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== DURATIONS_KEY) return;
    durations = readDurations();
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useArrangeDurations(): Record<string, number> {
  return useSyncExternalStore(subscribe, () => durations);
}

export function setArrangeDuration(key: string, minutes: number) {
  if ((durations[key] ?? ARRANGE_DEFAULT_DURATION) === minutes) return;
  const next = { ...durations };
  if (minutes === ARRANGE_DEFAULT_DURATION) delete next[key];
  else next[key] = minutes;
  durations = next;
  try { localStorage.setItem(DURATIONS_KEY, JSON.stringify(durations)); } catch { /* Storage may be disabled. */ }
  listeners.forEach((listener) => listener());
}
