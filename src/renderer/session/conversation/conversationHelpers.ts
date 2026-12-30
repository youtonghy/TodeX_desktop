import type {
  LocalAdapterState,
  ServerEvent,
  WorkspaceRecord,
} from '@todex/protocol/todex';
import {
  createRequestId,
  eventPayloadData,
  FAST_SERVICE_TIER,
  normalizeThreadId,
} from '@todex/protocol/todex';
import type { ConversationEvent, ConversationManifest, ConversationSchedule, PermissionMode, ProviderKind } from '@todex/protocol/v2';
import { parseConversationSchedule, providerDisplayName } from '@todex/protocol/v2';
import { hasUnseenEvents, readSequenceOf } from '@todex/protocol/readPositions';
import { buildWorkspaceById } from '../backendRouting';
import {
  cursorFromEvent as transportCursorFromEvent,
  sessionIdFromEvent as transportSessionIdFromEvent,
} from '@todex/protocol/transport';
import {
  buildConversationRenderItems as sharedBuildConversationRenderItems,
  executionGroupId as sharedExecutionGroupId,
  isCollapsibleProgressEntry as sharedIsCollapsibleProgressEntry,
  isStepProgressEntry as sharedIsStepProgressEntry,
  isThinkingProgressEntry as sharedIsThinkingProgressEntry,
  shouldAppendV2ConversationEvent as sharedShouldAppendV2ConversationEvent,
  type AutoReviewStatus,
  type ConversationBlockCategory,
  type ConversationBlockPhase,
  type ProviderNotice,
  type ProviderTurnTrigger,
  type ProviderWarningKind,
} from '@todex/protocol/mobileParity';
import { matchesMessage, t } from '../../i18n';
import { conversationAttention, usesSharedReadPosition } from '../conversationAttention';
import { isPermissionMode } from '../permissions';
import { MAX_CONVERSATION_TIMELINE_ITEMS, MAX_TIMELINE_ITEMS_LIVE } from '../persistence/storageHelpers';
import { createSessionId, isNoneWorkspaceId } from '../workspace/workspaceHelpers';

export type ResolvedSessionConfig = {
  model?: import('@todex/protocol/v2').ResolvedConfigValue<string>;
  reasoningEffort?: import('@todex/protocol/v2').ResolvedConfigValue<string | null>;
  approvalPolicy?: import('@todex/protocol/v2').ResolvedConfigValue<string>;
  sandboxMode?: import('@todex/protocol/v2').ResolvedConfigValue<string>;
};

export function buildConversationControlMessage(
  conversationId: string,
  action: import('@todex/protocol/v2').ConversationControlAction,
  payload: Record<string, unknown> = {},
): { id: string; type: string; payload: Record<string, unknown> } {
  return {
    id: createRequestId(`conversation-${action}`),
    type: action === 'cancel' ? 'conversation.cancel' : `conversation.${action}`,
    payload: { conversationId, ...payload },
  };
}

/** `conversation.cancel` for the turn the client saw running. Naming the turn
 * keeps a late click from stopping a newer turn the user has not seen; the
 * backend then answers `{ cancelled: false, activeTurnId }` instead. */
export function buildConversationCancelMessage(conversationId: string, turnId: string | undefined) {
  return buildConversationControlMessage(conversationId, 'cancel', turnId ? { turnId } : {});
}

/** True when the backend skipped a cancel because the named turn was no longer
 * running (`{ cancelled: false }`). That is a no-op, not an error. Results
 * without the field come from cancels sent without a turn id. */
export function isStaleCancelResult(result: Record<string, unknown>): boolean {
  return result.cancelled === false;
}

// Sentinel produced while an assistant reply is streaming. The shared
// protocol lib merges against this exact zh literal, so it stays untranslated;
// the UI maps it to t('chat.replying') at render time.
export const STREAMING_REPLY_PLACEHOLDER = '正在回复...';

export type ConversationRecord = {
  id: string;
  workspaceId: string;
  /** Folder the backend created for a conversation in the None workspace
   * (manifest `scratchWorkspace`); it replaces the workspace path. */
  workspacePath?: string;
  backendConnectionId?: string | null;
  title: string;
  preview?: string;
  nativeStatus?: string;
  archived?: boolean;
  /** Stored before history became end-to-end encrypted: read-only (the
   * backend rejects writes with HISTORY_READ_ONLY). */
  legacyPlaintext?: boolean;
  /** History of the removed local Codex path (no agent, no backend journal):
   * kept to read, archive and delete; it can no longer send. */
  legacyCodex?: boolean;
  /** Scheduled conversation (manifest `schedule`): the backend holds what is
   * sent to it until `at`. */
  schedule?: ConversationSchedule;
  /** Private conversation (manifest `ephemeral`): it lives only in its
   * daemon's memory, so this client never persists anything of it. */
  ephemeral?: boolean;
  sessionId: string;
  threadId: string;
  localAdapterState?: LocalAdapterState;
  /** `smart`: the agent plans, then implements once the plan is approved
   * (session/smartWorkMode.ts); `smartPhase` says which comes next. */
  mode?: 'plan' | 'implement' | 'smart';
  smartPhase?: 'plan' | 'execute';
  /** Journal sequence at which `smartPhase` was last set: a replayed
   * `plan_handoff` at or below it never overrides a later manual choice. */
  smartPhaseSequence?: number;
  permissionMode?: PermissionMode;
  goalStatus?: string;
  goalObjective?: string;
  provider?: ProviderKind | string;
  providerProfile?: string;
  model?: string;
  reasoningEffort?: string | null;
  v2ConversationId?: string;
  /** Child conversation an agent started through Agent Calling (manifest
   * `parentConversationId`): the parent's backend id. Children are left out
   * of the backend's conversation list and of the sidebar; a child record
   * exists only once opened from the parent's Agent calls tab, and lives as
   * long as its parent is listed. */
  parentConversationId?: string;
  /** Newest journal sequence known here: the manifest's `lastSequence` or
   * what this client applied, whichever is later. */
  lastSequence?: number;
  lastCompletedAt?: number;
  /** Last time the conversation was visible in a focused window. */
  lastReadAt?: number;
  /** Newest sequence any of the owner's devices has seen (manifest
   * `readSequence`, the `conversation.read` event, or this device's own
   * report): shared across devices on a backend with `readSync`. Only moves
   * forward; absent when the conversation predates read sync. */
  readSequence?: number;
  /** User-picked tag color (hex); persists independently of read state. */
  labelColor?: string;
  createdAt: number;
  updatedAt: number;
};

export type ConversationContext = {
  workspace: WorkspaceRecord;
  conversation: ConversationRecord;
};

export type TimelineTarget = {
  workspaceId: string;
  conversationId: string;
};

export function isConversationHighlighted(conversation: ConversationRecord, _activeConversationId: string, activeTurns: Record<string, string>): boolean {
  return Boolean(activeTurns[conversation.id]);
}

export type ConversationStatus = {
  kind: 'working' | 'issue' | 'unread';
  color: string;
  border: string;
  label: string;
};

/** `backgroundWaits` marks conversations whose turn ended while the agent
 * still waits on background tasks to report back: they read as working too.
 * `readSyncBackends` names the backends whose `/v2/version` reports
 * `readSync`. */
export function getConversationStatus(
  session: { activeConversationId: string; turnIds: Record<string, string>; backgroundWaits?: Record<string, boolean>; readSyncBackends?: Readonly<Record<string, boolean>> },
  conversation: ConversationRecord,
  latestEntry?: TimelineEntry,
  latestIncomingAt?: number,
): ConversationStatus | null {
  if (isConversationHighlighted(conversation, session.activeConversationId, session.turnIds) || session.backgroundWaits?.[conversation.id]) {
    return { kind: 'working', color: 'bg-chart-7', border: 'border-chart-7', label: t('sidebar.statusWorking') };
  }
  // Shared read position (TodeX_backend docs/API.md "已读位置"): a reply or
  // failure seen on any of the owner's devices is seen here too. A
  // conversation without a position predates read sync and counts as read.
  // Private conversations keep only this device's local lastReadAt.
  const sharedRead = usesSharedReadPosition(conversation, session.readSyncBackends);
  const attention = conversationAttention(conversation, latestEntry, latestIncomingAt,
    sharedRead ? hasUnseenEvents(conversation.lastSequence, conversation.readSequence) : undefined);
  if (attention === 'issue') {
    return { kind: 'issue', color: 'bg-chart-8', border: 'border-chart-8', label: t('sidebar.statusIssue') };
  }
  if (attention === 'unread') {
    return { kind: 'unread', color: 'bg-accent-500', border: 'border-accent-500', label: t('sidebar.statusUnread') };
  }
  return null;
}

export type TimelineEntry = {
  sentAttachments?: import('../sentAttachments').SentAttachment[];
  id: string;
  /** The subagent run this step belongs to; unset for the main agent's own. */
  subagentId?: string;
  kind: 'incoming' | 'outgoing' | 'system';
  title: string;
  subtitle: string;
  raw: string;
  at: number;
  /** Sequence of the newest journal event merged into this row. */
  sequence?: number;
  /** Sequence of the event that created this row; with `sequence` it bounds
   * the journal range a folded row was built from. */
  firstSequence?: number;
  /** Time of the event that created this row (`at` is the newest one). */
  firstAt?: number;
  workspaceId?: string;
  conversationId?: string;
  requestId?: string;
  marker?: string;
  category?: ConversationBlockCategory;
  phase?: ConversationBlockPhase;
  turnId?: string;
  blockId?: string;
  contentIndex?: number;
  /** Placeholder for a `detail=summary` replay event: content loads on expand. */
  detailStub?: boolean;
  /** Encrypted history this device holds no key for (one notice per turn). */
  detailLocked?: boolean;
  /** With `detailLocked`: the content failed its integrity check. */
  detailCorrupt?: boolean;
  /** TodeX's notice that a background agent call ended; it opens the turn
   * it woke instead of a user message. `subtitle` holds the notice. */
  agentCallNotice?: { childTurnId: string };
  /** Opens a turn the provider started on its own; `subtitle` holds its
   * summary, if any. */
  providerTrigger?: ProviderTurnTrigger;
  /** A provider notice (e.g. auto mode unavailable); `subtitle` holds the
   * provider's reason, if any. */
  providerNotice?: ProviderNotice;
  /** Permission notices: `settings` when a Claude Code settings layer turned
   * the requested mode off (absent from older backends). */
  providerNoticeCause?: 'settings' | 'unavailable';
  /** The settings layer behind the notice (`metadata.settingsSource`). */
  providerNoticeSettingsSource?: string;
  /** `plan_handoff`: the model implementation continues with. */
  providerNoticeModel?: string;
  /** `plan_handoff`: `next_turn` when the switch applies from the next message. */
  providerNoticeApplied?: 'now' | 'next_turn';
  /** `provider_warning`: what kind of warning it is (`metadata.kind`). */
  providerNoticeWarningKind?: ProviderWarningKind;
  /** `auto_review`: the review's outcome (`metadata.status`). */
  providerNoticeReviewStatus?: AutoReviewStatus;
  /** A warning's details or config file, an auto-review's rationale. */
  providerNoticeDetail?: string;
  /** `checkpoint.restored`: the files were rolled back here (protocol
   * `CheckpointRestoreNotice`). */
  checkpointRestore?: { mode: 'filesOnly' | 'fork'; changedFiles: number; inFork: boolean };
  /** A plan review's plan text (`@todex/protocol/mobileParity`): the row
   * renders as the plan instead of folding into the work steps. */
  plan?: string;
};

// Default conversation titles are produced localized; match them across all
// locales so records created under another language still read as generic.
export function isDefaultConversationTitle(title: string): boolean {
  return matchesMessage('chat.newConversation', title) || matchesMessage('chat.defaultConversation', title);
}

/** The oldest non-empty prompt sent in a conversation (title fallback). */
export function firstPromptText(timeline: readonly TimelineEntry[], conversationId: string): string {
  let firstPrompt: TimelineEntry | undefined;
  for (const entry of timeline) {
    if (entry.conversationId !== conversationId || entry.kind !== 'outgoing' || (firstPrompt && entry.at >= firstPrompt.at)) continue;
    if (entry.subtitle.trim()) firstPrompt = entry;
  }
  return firstPrompt?.subtitle ?? '';
}

/** `firstPrompt`: the conversation's rows, or its first prompt already taken
 * from them (`firstPromptText`). */
export function conversationDisplayTitle(
  conversation: Pick<ConversationRecord, 'id' | 'title' | 'preview' | 'provider'>,
  firstPrompt: readonly TimelineEntry[] | string,
): string {
  const title = conversation.title.trim();
  const genericTitles = new Set([
    '',
    'codex',
    'codex cli',
    'pi',
    'claude',
    'claude code',
    'devin',
    'opencode',
    'antigravity',
    'omp',
    'oh-my-pi',
    'deepseek harness',
    conversation.provider ? providerDisplayName(conversation.provider).toLowerCase() : '',
  ]);
  if (!genericTitles.has(title.toLowerCase()) && !isDefaultConversationTitle(title)) {
    return title;
  }

  const summarize = (value: string) => {
    const compact = value.replace(/\s+/g, ' ').trim();
    return compact.length > 32 ? `${compact.slice(0, 32)}…` : compact;
  };
  const preview = summarize(conversation.preview || '');
  if (preview && preview !== '暂无预览' && preview !== '还没有消息') {
    return preview;
  }
  const prompt = typeof firstPrompt === 'string' ? firstPrompt : firstPromptText(firstPrompt, conversation.id);
  return summarize(prompt) || title || t('chat.untitledConversation');
}

export type ConversationContextUsage = {
  usedTokens: number;
  contextWindow?: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  model?: string;
  updatedAt: number;
};

export type ConversationRenderItem =
  | { type: 'entry'; entry: TimelineEntry }
  | { type: 'executionGroup'; id: string; entries: TimelineEntry[] };

export function textFromContent(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (!Array.isArray(value)) {
    return '';
  }

  return value
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (part && typeof part === 'object') {
        const record = part as Record<string, unknown>;
        if (typeof record.text === 'string') {
          return record.text;
        }
      }
      return '';
    })
    .filter(Boolean)
    .join('');
}

export function textFromItem(item: Record<string, unknown>): string {
  const directText = item.text ?? item.message;
  if (typeof directText === 'string') {
    return directText;
  }
  return textFromContent(item.content);
}

export const CHAT_BOTTOM_FOLLOW_THRESHOLD = 72;

/** History that can only be read (legacy plaintext or retired local Codex). */
export function isReadOnlyConversation(conversation: Pick<ConversationRecord, 'legacyPlaintext' | 'legacyCodex'> | null | undefined): boolean {
  return conversation?.legacyPlaintext === true || conversation?.legacyCodex === true;
}

export function isV2Conversation(conversation: ConversationRecord | null | undefined): boolean {
  return Boolean(conversation?.v2ConversationId || (conversation?.provider && conversation.provider !== ''));
}

export function canSwitchConversationAgent(
  conversation: ConversationRecord | null | undefined,
  options: {
    timeline?: TimelineEntry[];
    thinking?: boolean;
  } = {},
): boolean {
  if (!conversation) {
    return false;
  }
  if (options.thinking) {
    return false;
  }
  if (conversation.v2ConversationId || normalizeThreadId(conversation.threadId)) {
    return false;
  }
  // lastSequence also advances for subscribe/metadata events, so it cannot
  // mean "the user has started this chat". Lock only after a real message.
  return !(options.timeline ?? []).some(
    (entry) =>
      entry.conversationId === conversation.id
      && (entry.kind === 'outgoing' || entry.kind === 'incoming'),
  );
}

export function conversationFromManifest(
  manifest: ConversationManifest,
  workspaceId: string,
): ConversationRecord {
  const createdAt = Date.parse(manifest.createdAt) || Date.now();
  const updatedAt = Date.parse(manifest.updatedAt) || createdAt;
  return {
    id: manifest.id,
    workspaceId,
    ...(manifest.scratchWorkspace ? { workspacePath: manifest.workspace } : {}),
    title: manifest.title || providerDisplayName(manifest.provider),
    preview: '',
    nativeStatus: manifest.status,
    archived: Boolean(manifest.archivedAt),
    ...(manifest.legacyPlaintext ? { legacyPlaintext: true } : {}),
    ...(parseConversationSchedule(manifest.schedule) ? { schedule: parseConversationSchedule(manifest.schedule) } : {}),
    ...(manifest.ephemeral === true ? { ephemeral: true } : {}),
    sessionId: `v2_${manifest.id}`,
    threadId: '',
    localAdapterState: 'idle',
    mode: 'implement',
    goalStatus: '',
    goalObjective: '',
    provider: manifest.provider,
    providerProfile: manifest.providerProfile,
    v2ConversationId: manifest.id,
    ...(manifest.parentConversationId ? { parentConversationId: manifest.parentConversationId } : {}),
    lastSequence: manifest.lastSequence,
    ...(readSequenceOf(manifest.readSequence) !== undefined ? { readSequence: manifest.readSequence } : {}),
    createdAt,
    updatedAt,
  };
}

/** A private (RAM-only) conversation: only what its manifest echoed counts. */
export function isPrivateConversation(conversation: Pick<ConversationRecord, 'ephemeral'> | null | undefined): boolean {
  return conversation?.ephemeral === true;
}

/** Conversations the sidebar and pickers list: everything but Agent Calling children. */
export function isListedConversation(conversation: Pick<ConversationRecord, 'parentConversationId'>): boolean {
  return !conversation.parentConversationId;
}

export function sameConversationSchedule(left?: ConversationSchedule, right?: ConversationSchedule): boolean {
  return left?.at === right?.at && Boolean(left?.interrupted) === Boolean(right?.interrupted);
}

/** A schedule still holding what is sent (not interrupted by a restart). */
export function activeConversationSchedule(conversation: Pick<ConversationRecord, 'schedule'> | null | undefined): ConversationSchedule | undefined {
  const schedule = conversation?.schedule;
  return schedule && !schedule.interrupted ? schedule : undefined;
}

/** The later of two read positions: a shared read position never moves back. */
export function laterReadSequence(current: number | undefined, next: number | undefined): number | undefined {
  if (next === undefined) return current;
  return current === undefined || next > current ? next : current;
}

export function mergeManifestConversations(
  current: ConversationRecord[],
  manifests: ConversationManifest[],
  workspaces: WorkspaceRecord[],
  backendConnectionId: string,
  /** Run modes for a record first seen here (created elsewhere, or rebuilt
   * after its local record was lost), so it does not fall back to whatever
   * the backend declares as its provider default. */
  initialRunModes?: (record: ConversationRecord, workspace: WorkspaceRecord) => Partial<Pick<ConversationRecord, 'permissionMode'>>,
): ConversationRecord[] {
  // The backend is authoritative after materialization. Provider-backed local
  // drafts have no v2ConversationId yet and must survive manifest refreshes.
  // Merge field-by-field and keep the previous array/object identity when
  // nothing actually changed so the sidebar does not re-render or re-sort on
  // every poll.
  // Manifests only describe the backend they were listed from: conversations
  // and workspaces owned by another backend are out of scope. Untagged
  // records predate backend profiles and belong to the active backend.
  const inScope = (id: string | null | undefined) => !id || id === backendConnectionId;
  const workspaceById = buildWorkspaceById(workspaces);
  const scopedWorkspaceById = new Map<string, WorkspaceRecord>();
  const scopedWorkspaceByPath = new Map<string, WorkspaceRecord>();
  let noneWorkspace: WorkspaceRecord | undefined;
  for (let i = 0; i < workspaces.length; i++) {
    const workspace = workspaces[i];
    if (!inScope(workspace.backendConnectionId)) continue;
    if (!noneWorkspace && isNoneWorkspaceId(workspace.id)) noneWorkspace = workspace;
    if (!scopedWorkspaceById.has(workspace.id)) scopedWorkspaceById.set(workspace.id, workspace);
    if (!scopedWorkspaceByPath.has(workspace.path)) scopedWorkspaceByPath.set(workspace.path, workspace);
  }
  const conversationInScope = (item: ConversationRecord) => inScope(
    item.backendConnectionId ?? workspaceById.get(item.workspaceId)?.backendConnectionId,
  );
  const manifestIds = new Set(manifests.map((manifest) => manifest.id));
  let changed = false;
  // Child conversations (Agent Calling) are not listed; they stay while
  // their parent is.
  const next = current.filter((item) => (
    !isV2Conversation(item)
    || !item.v2ConversationId
    || manifestIds.has(item.v2ConversationId)
    || (item.parentConversationId !== undefined && manifestIds.has(item.parentConversationId))
    || !conversationInScope(item)
  ));
  if (next.length !== current.length) {
    changed = true;
  }
  // Preserves first-match semantics of `next.findIndex(item => item.v2ConversationId === id || item.id === id)`.
  const indexById = new Map<string, number>();
  for (let i = 0; i < next.length; i++) {
    const item = next[i];
    if (item.v2ConversationId && !indexById.has(item.v2ConversationId)) indexById.set(item.v2ConversationId, i);
    if (!indexById.has(item.id)) indexById.set(item.id, i);
  }
  for (const manifest of manifests) {
    const workspace = manifest.scratchWorkspace
      ? noneWorkspace
      : (manifest.workspaceId ? scopedWorkspaceById.get(manifest.workspaceId) : undefined)
        ?? scopedWorkspaceByPath.get(manifest.workspace);
    if (!workspace) {
      continue;
    }
    const existingIndex = indexById.get(manifest.id) ?? -1;
    if (existingIndex >= 0) {
      const existing = next[existingIndex];
      // Another backend's conversation (it listed the same id first) is
      // not this listing's to change.
      if (existing.backendConnectionId && existing.backendConnectionId !== backendConnectionId) {
        continue;
      }
      // Local timestamps stay put unless the backend reports a newer one;
      // a manifest without parseable times must not re-stamp the record.
      const manifestUpdatedAt = Date.parse(manifest.updatedAt) || 0;
      const updatedAt = Math.max(existing.updatedAt, manifestUpdatedAt);
      const lastSequence = Math.max(existing.lastSequence ?? 0, manifest.lastSequence ?? 0);
      const readSequence = laterReadSequence(existing.readSequence, readSequenceOf(manifest.readSequence));
      // An encrypted title this device has not read yet keeps the local one
      // (e.g. a rename just made here) instead of the provider name.
      const title = manifest.title || (manifest.titleEnc && existing.title ? existing.title : providerDisplayName(manifest.provider));
      const archived = Boolean(manifest.archivedAt);
      const legacyPlaintext = manifest.legacyPlaintext === true;
      const schedule = parseConversationSchedule(manifest.schedule);
      const ephemeral = manifest.ephemeral === true;
      const same = existing.title === title
        && isPrivateConversation(existing) === ephemeral
        && sameConversationSchedule(existing.schedule, schedule)
        && existing.archived === archived
        && Boolean(existing.legacyPlaintext) === legacyPlaintext
        && existing.nativeStatus === manifest.status
        && existing.provider === manifest.provider
        && existing.providerProfile === manifest.providerProfile
        && existing.v2ConversationId === manifest.id
        && existing.workspaceId === workspace.id
        && (!manifest.scratchWorkspace || existing.workspacePath === manifest.workspace)
        && existing.lastSequence === lastSequence
        && existing.readSequence === readSequence
        && existing.updatedAt === updatedAt
        && existing.backendConnectionId === backendConnectionId;
      if (!same) {
        changed = true;
        const previousV2Id = existing.v2ConversationId;
        next[existingIndex] = {
          ...existing,
          title,
          archived,
          legacyPlaintext: legacyPlaintext || undefined,
          ephemeral: ephemeral || undefined,
          schedule,
          nativeStatus: manifest.status,
          provider: manifest.provider,
          providerProfile: manifest.providerProfile,
          v2ConversationId: manifest.id,
          workspaceId: workspace.id,
          ...(manifest.scratchWorkspace ? { workspacePath: manifest.workspace } : {}),
          lastSequence,
          ...(readSequence !== undefined ? { readSequence } : {}),
          updatedAt,
          backendConnectionId,
        };
        if (previousV2Id && previousV2Id !== manifest.id && indexById.get(previousV2Id) === existingIndex && existing.id !== previousV2Id) {
          indexById.delete(previousV2Id);
          for (let i = existingIndex + 1; i < next.length; i++) {
            if (next[i].v2ConversationId === previousV2Id || next[i].id === previousV2Id) {
              indexById.set(previousV2Id, i);
              break;
            }
          }
        }
        const currentManifestIdx = indexById.get(manifest.id);
        if (currentManifestIdx === undefined || existingIndex < currentManifestIdx) {
          indexById.set(manifest.id, existingIndex);
        }
      }
    } else {
      const base = conversationFromManifest(manifest, workspace.id);
      const record = { ...base, ...initialRunModes?.(base, workspace) };
      // Every listed conversation carries its backend: the None workspace
      // spans backends, and two backends' workspaces at the same path share
      // an id, so the workspace alone cannot tell whose it is.
      const inserted = { ...record, backendConnectionId };
      const insertedIndex = next.push(inserted) - 1;
      if (inserted.v2ConversationId && !indexById.has(inserted.v2ConversationId)) {
        indexById.set(inserted.v2ConversationId, insertedIndex);
      }
      if (!indexById.has(inserted.id)) indexById.set(inserted.id, insertedIndex);
      changed = true;
    }
  }
  if (!changed) {
    return current;
  }
  return next.sort((left, right) => (right.updatedAt - left.updatedAt) || (left.id < right.id ? -1 : 1));
}

export function shouldAppendV2ConversationEvent(event: ConversationEvent): boolean {
  return sharedShouldAppendV2ConversationEvent(event);
}

export function stringFromUnknown(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

export function progressTextFromData(data: Record<string, unknown>, item: Record<string, unknown> | null): string {
  const direct = [
    data.delta,
    data.text,
    data.message,
    data.summary,
    data.status,
    data.reason,
    data.operation,
    data.command,
    data.question,
  ].map(stringFromUnknown).find(Boolean);
  if (direct) {
    return direct;
  }

  const questions = data.questions;
  if (Array.isArray(questions)) {
    const questionText = questions
      .map((question) => question && typeof question === 'object' && !Array.isArray(question)
        ? stringFromUnknown((question as Record<string, unknown>).question)
        : '')
      .find(Boolean);
    if (questionText) {
      return questionText;
    }
  }

  if (item) {
    const text = textFromItem(item);
    if (text) {
      return text;
    }
    const command = item.command ?? item.name ?? item.toolName ?? item.tool_name;
    if (typeof command === 'string' && command) {
      return command;
    }
  }

  const result = data.result;
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const resultText = progressTextFromData(result as Record<string, unknown>, null);
    if (resultText) {
      return resultText;
    }
  }

  return '';
}

export function sessionIdFromEvent(event: ServerEvent, data = eventPayloadData(event)): string {
  const direct = transportSessionIdFromEvent(event);
  if (direct) {
    return direct;
  }
  const candidates = [
    data.codexSessionId,
    data.codex_session_id,
    data.sessionId,
    data.session_id,
  ];
  const value = candidates.find((candidate) => typeof candidate === 'string' && candidate.trim());
  return typeof value === 'string' ? value : '';
}

export function cursorFromEvent(event: ServerEvent): number | null {
  return transportCursorFromEvent(event);
}

/** Per-conversation state of paging older history into the chat. */
export type EarlierHistoryStatus = {
  hasMore: boolean;
  loading: boolean;
  /** The last page failed; only an explicit retry fetches again. */
  failed?: boolean;
  /** The conversation holds MAX_CONVERSATION_TIMELINE_ITEMS rows; older
   * history is not paged in. */
  capped?: boolean;
};

/** Scrolling may fetch older history on its own only while more exists, no
 * page is in flight, the conversation is under its row cap and the last page
 * did not fail — a failing backend would otherwise be asked again on every
 * layout pass. */
export function canAutoLoadEarlierHistory(status: EarlierHistoryStatus | undefined): boolean {
  return Boolean(status?.hasMore && !status.loading && !status.failed && !status.capped);
}

/** Keep the newest `limit` rows of each conversation (timelines are
 * newest-first); rows outside any conversation share MAX_TIMELINE_ITEMS_LIVE.
 * Order is preserved and the input is returned when nothing is dropped. */
export function capTimelinePerConversation<T extends { conversationId?: string }>(
  entries: T[],
  limit = MAX_CONVERSATION_TIMELINE_ITEMS,
): T[] {
  if (entries.length <= Math.min(limit, MAX_TIMELINE_ITEMS_LIVE)) return entries;
  const counts = new Map<string | undefined, number>();
  const kept = entries.filter((entry) => {
    const key = entry.conversationId || undefined;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= (key === undefined ? MAX_TIMELINE_ITEMS_LIVE : limit);
  });
  return kept.length === entries.length ? entries : kept;
}

/** Sort inclusive journal sequence ranges and merge the overlapping or
 * adjacent ones, so each event is fetched once. Invalid ranges are dropped. */
export function mergeSequenceRanges(ranges: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const valid = ranges
    .filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && from > 0 && to >= from)
    .map(([from, to]): [number, number] => [from, to])
    .sort((left, right) => left[0] - right[0]);
  const merged: Array<[number, number]> = [];
  for (const range of valid) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

export function makeSystemEntry(title: string, subtitle = '', workspaceId = '', conversationId = ''): TimelineEntry {
  return {
    id: createRequestId('sys'),
    kind: 'system',
    title,
    subtitle,
    raw: '',
    at: Date.now(),
    workspaceId,
    conversationId,
  };
}

export function isStepProgressEntry(entry: TimelineEntry): boolean {
  return sharedIsStepProgressEntry(entry);
}

export function isThinkingProgressEntry(entry: TimelineEntry): boolean {
  return sharedIsThinkingProgressEntry(entry);
}

export function isCollapsibleProgressEntry(entry: TimelineEntry): boolean {
  return sharedIsCollapsibleProgressEntry(entry);
}

export function executionGroupId(entries: TimelineEntry[]): string {
  return sharedExecutionGroupId(entries);
}

export function buildConversationRenderItems(entries: TimelineEntry[]): ConversationRenderItem[] {
  return sharedBuildConversationRenderItems(entries) as ConversationRenderItem[];
}

export function createDefaultConversation(workspace: WorkspaceRecord): ConversationRecord {
  const createdAt = workspace.createdAt || Date.now();
  return {
    id: createRequestId('conversation'),
    workspaceId: workspace.id,
    title: t('chat.defaultConversation'),
    preview: '',
    nativeStatus: '',
    archived: false,
    sessionId: createSessionId(`${workspace.name}_conversation`),
    threadId: '',
    localAdapterState: 'idle',
    mode: 'implement',
    goalStatus: '',
    goalObjective: '',
    createdAt,
    updatedAt: workspace.updatedAt || createdAt,
  };
}

/** The conversations of `workspaces`, newest first; a workspace without any
 * gets a draft (only those in `draftsFor` when given). Returns
 * `conversations` itself when that is already the result, so a periodic sync
 * does not re-render. */
export function conversationsForWorkspaceSnapshot(
  workspaces: WorkspaceRecord[],
  conversations: ConversationRecord[],
  draftsFor?: ReadonlySet<string>,
): ConversationRecord[] {
  const workspaceIds = new Set(workspaces.map((workspace) => workspace.id));
  const next = conversations.filter((conversation) => workspaceIds.has(conversation.workspaceId));
  const existingWorkspaceIds = new Set(next.map((conversation) => conversation.workspaceId));
  for (const workspace of workspaces) {
    if (!existingWorkspaceIds.has(workspace.id) && (!draftsFor || draftsFor.has(workspace.id))) {
      next.push(createDefaultConversation(workspace));
    }
  }
  next.sort((left, right) => right.updatedAt - left.updatedAt);
  return next.length === conversations.length && next.every((conversation, index) => conversation === conversations[index])
    ? conversations
    : next;
}

export function forkConversationRecord(conversation: ConversationRecord, title?: string): ConversationRecord {
  return {
    ...conversation,
    id: createRequestId('conversation'),
    title: title?.trim() || t('chat.forkTitle', { title: conversation.title || t('chat.newConversation') }),
    preview: '',
    nativeStatus: '',
    archived: false,
    sessionId: createSessionId(`${conversation.title || 'conversation'}_fork`),
    threadId: '',
    localAdapterState: 'idle',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
