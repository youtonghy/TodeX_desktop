import { useSyncExternalStore } from 'react';
import { backendWallClockToIso, type KanbanTimeZone } from '@todex/protocol/todex';
import type { ScheduledTask } from '@/components/application/scheduled-runs/scheduled-runs';
import type { ConversationRecord } from './helpers';
import { kanbanTaskCanStartConversation, kanbanTaskConversationIds, type KanbanTask } from './kanbanTasks';

/** The Schedule page: Plan tasks sorted into a week of sessions, where each
 * placed task becomes a scheduled conversation (`conversation.schedule`).
 * Everything here is pure, apart from the per-device session sizes. */

/** Days the week grid shows, from today. */
export const ARRANGE_DAYS = 7;
/** When each session starts, in the backend's wall-clock hours. A time
 * between two starts belongs to the earlier one; before the first, to the
 * first. */
export const ARRANGE_SESSION_HOURS = [7, 12, 17, 22] as const;
/** A drop into the running session sends this long from now at the earliest. */
export const ARRANGE_LEAD_MS = 2 * 60_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type ArrangeSlot = { day: number; session: number };

export type ArrangeWeek = {
  zone: KanbanTimeZone;
  /** Backend wall-clock midnight of day 0, as a UTC-based millisecond value. */
  startWall: number;
  days: Array<{ name: string; date: number }>;
  sessions: string[];
  /** The running session; the ones before it are over. */
  now: ArrangeSlot;
};

/** This device's zone, until the backend has told its own. */
export function localTimeZone(now = Date.now()): KanbanTimeZone {
  return { offsetMinutes: -new Date(now).getTimezoneOffset() };
}

const wallOf = (instant: number, zone: KanbanTimeZone) => instant + zone.offsetMinutes * 60_000;

function slotOfOffset(offset: number): ArrangeSlot | null {
  if (!Number.isFinite(offset) || offset < 0) return null;
  const day = Math.floor(offset / DAY);
  if (day >= ARRANGE_DAYS) return null;
  const hour = (offset % DAY) / HOUR;
  let session = 0;
  ARRANGE_SESSION_HOURS.forEach((start, index) => { if (hour >= start) session = index; });
  return { day, session };
}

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
    sessions: ARRANGE_SESSION_HOURS.map((hour) => `${String(hour).padStart(2, '0')}:00`),
    now: slotOfOffset(wallNow - startWall) ?? { day: 0, session: 0 },
  };
}

/** The session an instant falls in, or null outside the week. */
export function arrangeSlotOf(week: ArrangeWeek, iso: string): ArrangeSlot | null {
  return slotOfOffset(wallOf(Date.parse(iso), week.zone) - week.startWall);
}

/** When a task dropped into `slot` is sent: the session's start, or shortly
 * from now when that start has passed (the running session). */
export function arrangeSlotInstant(week: ArrangeWeek, slot: ArrangeSlot, now = Date.now()): string {
  const wall = week.startWall + slot.day * DAY + ARRANGE_SESSION_HOURS[slot.session] * HOUR;
  const instant = wall - week.zone.offsetMinutes * 60_000;
  return new Date(Math.max(instant, now + ARRANGE_LEAD_MS)).toISOString();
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
  /** Provider id of the conversation that runs it. */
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
};

function compareTasks(a: KanbanTask, b: KanbanTask): number {
  return (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
    || a.createdAt - b.createdAt
    || a.id.localeCompare(b.id);
}

/** Waiting: planned tasks that can start a conversation and have no
 * schedule. Scheduled: every scheduled conversation in view (with its task's
 * title when one holds it), and legacy kanban schedules still pending. */
export function arrangeEntries({ tasks, conversations, taskInView, conversationInView, zone }: ArrangeInput) {
  const live = tasks.filter((task) => !task.deletedAt);
  const taskOfConversation = new Map<string, KanbanTask>();
  for (const task of live) for (const id of kanbanTaskConversationIds(task)) taskOfConversation.set(id, task);

  const waiting: ArrangeEntry[] = live
    .filter((task) => task.status === 'planned' && taskInView(task)
      && task.schedule?.status !== 'pending'
      && kanbanTaskCanStartConversation(task, live))
    .sort(compareTasks)
    .map((task) => ({ id: `task:${task.id}`, kind: 'task', title: task.title, workspaceId: task.workspaceId, task }));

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

/** What the week grid shows: scheduled entries in it (interrupted ones hold
 * nothing, so they are left out), then the waiting stack. */
export function arrangeRunTasks(
  entries: { waiting: readonly ArrangeEntry[]; scheduled: readonly ArrangeEntry[] },
  week: ArrangeWeek,
  usageOf: (entry: ArrangeEntry) => number,
  labelOf: (entry: ArrangeEntry) => { agent?: string; detail?: string },
): ScheduledTask[] {
  const booked: ScheduledTask[] = [];
  for (const entry of entries.scheduled) {
    if (entry.interrupted || !entry.at) continue;
    const at = arrangeSlotOf(week, entry.at);
    if (!at) continue;
    booked.push({ id: entry.id, title: entry.title, usage: usageOf(entry), ...labelOf(entry), at, ...(entry.kind === 'legacy' ? { locked: true } : {}) });
  }
  const waiting = entries.waiting.map((entry): ScheduledTask => ({ id: entry.id, title: entry.title, usage: usageOf(entry), ...labelOf(entry) }));
  return [...booked, ...waiting];
}

// How much of a session each task takes, per device.

export type ArrangeSize = 'small' | 'medium' | 'large';
export const ARRANGE_SIZES: readonly ArrangeSize[] = ['small', 'medium', 'large'];
export const ARRANGE_SIZE_USAGE: Record<ArrangeSize, number> = { small: 25, medium: 50, large: 100 };
export const ARRANGE_DEFAULT_SIZE: ArrangeSize = 'medium';

/** The size key of an entry: its Plan task when it has one, so a task keeps
 * its size once scheduled; else its conversation. */
export function arrangeSizeKey(entry: ArrangeEntry): string {
  return entry.task ? `task:${entry.task.id}` : entry.id;
}

const SIZES_KEY = 'todex.arrangeSizes.v1';
const isSize = (value: unknown): value is ArrangeSize => ARRANGE_SIZES.includes(value as ArrangeSize);

function readSizes(): Record<string, ArrangeSize> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SIZES_KEY) || '{}');
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(Object.entries(saved).filter((pair): pair is [string, ArrangeSize] => isSize(pair[1])));
  } catch {
    return {};
  }
}

// One shared snapshot, so every window agrees.
let sizes = readSizes();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another window (or tab, on the web) changed a size.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SIZES_KEY) return;
    sizes = readSizes();
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useArrangeSizes(): Record<string, ArrangeSize> {
  return useSyncExternalStore(subscribe, () => sizes);
}

export function setArrangeSize(key: string, size: ArrangeSize) {
  if ((sizes[key] ?? ARRANGE_DEFAULT_SIZE) === size) return;
  const next = { ...sizes };
  if (size === ARRANGE_DEFAULT_SIZE) delete next[key];
  else next[key] = size;
  sizes = next;
  try { localStorage.setItem(SIZES_KEY, JSON.stringify(sizes)); } catch { /* Storage may be disabled. */ }
  listeners.forEach((listener) => listener());
}
