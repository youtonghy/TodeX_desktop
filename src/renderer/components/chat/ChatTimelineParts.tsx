import type { TodeXSession } from '../../session/useTodeXSession';
import type { WorkbenchReferenceType } from '@todex/protocol/referenceMenu';
import { type ComposerAttachmentDraft, isPrivateConversation, isReadOnlyConversation, STREAMING_REPLY_PLACEHOLDER, type TimelineEntry } from '../../session/helpers';
import { getLocale, type MessageKey, t, useT } from '../../i18n';
import { platform } from '../../platform';
import { describeToolCall, summarizeToolActions, type ToolAction, type ToolCallKind } from '@todex/protocol/toolPresentation';
import { agentCallForTool, agentCallForTurn, type AgentCallingTool, agentCallingToolFromName, agentCallingToolPreset, agentCallingToolSummary, type AgentCallSession, isActiveAgentCallStatus } from '@todex/protocol/agentCalling';
import { ToolCallCard, type ToolCallState } from './ToolCallCard';
import { EXIT_PLAN_MODE_TOOL } from '@todex/protocol/todex';
import { Chip } from '@/components/application/task-list/task-list';
import { type ComponentProps, type Dispatch, type KeyboardEvent, memo, type ReactNode, type SetStateAction, useEffect, useMemo, useRef, useState } from 'react';
import { type ChatRenderItem, foldSubagentSteps, isChatToolEntry } from '../conversationTimeline';
import { ToolElapsed } from './ToolRunStatus';
import type { BackgroundTask } from '@todex/protocol/conversationRuntime';
import { ProcessDisclosure, ProcessStep, ProcessSteps } from './ProcessDisclosure';
import { IconArrowGoBackLine, IconBarChartBoxLine, IconEditLine, IconGitBranchLine, IconGitMergeLine, IconListCheck3, IconRobot2Line, IconShieldCheckLine, IconShieldLine, IconSpeedUpLine, IconStopCircleLine, IconTimerLine, IconUploadCloud2Line } from '@/components/foundations/icons/icons';
import { type PermissionMode, providerDisplayName, type ProviderKind, type ProviderQuotaSnapshot, type SubagentRun } from '@todex/protocol/v2';
import { cx } from '@/utils/cx';
import { Dropdown, DropdownPopover, DropdownTrigger } from '@/components/base/dropdown/dropdown';
import { AgentLimitsCard } from '@/components/application/agent-limits/agent-limits-card';
import { ProviderIcon } from '../ProviderIcon';
import { isSmartWorkModeProvider, SMART_EXECUTE_PERMISSIONS } from '../../session/smartWorkMode';
import { quotaLimits, quotaMessage } from '../../session/quota';
import { toast } from '@/components/ui/toast-store';
import { CopyGlyph, FeedbackButton } from './MessageActions';
import { ConfirmDialog } from '@/components/ui/modal';
import { RollbackDialog } from './RollbackDialog';
import { ConversationPermissionActions, TurnUsageSummary } from '../ConversationRunStatus';
import { motion, useReducedMotion } from 'motion/react';
import { Markdown, type MarkdownComponents } from '@/components/ui/markdown';
import { AGENT_CALL_DOT_CLASS, AGENT_CALL_STATUS_LABELS } from '../../screens/agentCallStatus';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { presetAvatar } from '../../session/agentPresetAvatar';
import type { WaitingAgentCall } from '../../session/sidebarAgentCalls';
import { LinkButton } from '@/components/base/buttons/link-button';
import { IconAction } from '@/components/ui/icon-action';
import { isThinkingProgressEntry } from '@todex/protocol/mobileParity';
import { ShimmerText } from '@/components/application/agent-log/agent-log';
import { AgentThinkingIndicator } from '@/components/application/agent-thinking/agent-thinking';
import { Spinner } from '@/components/ui/spinner';
import { PlanReviewCard } from './PlanReviewCard';
import { SentAttachmentList } from './AttachmentTile';
import { ComposerMessageText } from '../ReferenceComposer';
import type { TokenSuggestion, TokenTrigger } from '@/components/base/token-input/token-input';

export type Props = {
  session: TodeXSession;
  /** The conversation to show; the main view's (the active one) when
   * omitted. A side chat in the workbench passes its own. */
  conversationId?: string;
  /** `side`: a narrow panel beside the main chat, with tighter padding. */
  variant?: 'main' | 'side';
  /** A side chat that is on screen: the main chat's selection can be
   * quoted into its composer. */
  focused?: boolean;
};

export const REFERENCE_TYPE_KEYS = {
  file: 'chat.referenceTypeFile',
  folder: 'chat.referenceTypeFolder',
  chat: 'chat.referenceTypeChat',
  terminal: 'chat.referenceTypeTerminal',
  skill: 'chat.referenceTypeSkill',
  mcp: 'chat.referenceTypeMcp',
  ssh: 'chat.referenceTypeSsh',
  app: 'chat.referenceTypeApp',
  agent: 'chat.referenceTypeAgent',
} as const satisfies Record<WorkbenchReferenceType, string>;

/** Why a turn without a user message began (`TimelineEntry.providerTrigger`). */
const PROVIDER_TURN_NOTICES = {
  background_task: 'chat.providerTurn.backgroundTask',
  wakeup: 'chat.providerTurn.wakeup',
  cron: 'chat.providerTurn.cron',
  goal: 'chat.providerTurn.goal',
  unknown: 'chat.providerTurn.backgroundTask',
} as const satisfies Record<NonNullable<TimelineEntry['providerTrigger']>, string>;

/** Provider notices shown as one quiet line (`TimelineEntry.providerNotice`). */
const PROVIDER_NOTICES = {
  auto_mode_unavailable: 'chat.providerNotice.autoModeUnavailable',
  auto_review: 'chat.providerNotice.autoReviewApproved',
  background_tasks_ended: 'chat.providerNotice.backgroundTasksEnded',
  bypass_mode_disabled: 'chat.providerNotice.bypassModeDisabledNoLayer',
  context_lost: 'chat.providerNotice.contextLost',
  plan_handoff: 'chat.providerNotice.planHandoff',
  plan_reentered: 'chat.providerNotice.planReentered',
  provider_warning: 'chat.providerNotice.warning',
} as const satisfies Record<NonNullable<TimelineEntry['providerNotice']>, MessageKey>;

/** Why background work was lost (`background_tasks_ended`'s `reason`, the
 * notice's subtitle); anything else reads as the process having ended. */
const BACKGROUND_ENDED_REASONS: Record<string, MessageKey> = {
  settings_changed: 'chat.backgroundEnded.settingsChanged',
  daemon_restarted: 'chat.backgroundEnded.daemonRestarted',
  stopped: 'chat.backgroundEnded.stopped',
  evicted: 'chat.backgroundEnded.evicted',
  expired: 'chat.backgroundEnded.expired',
  user_stopped: 'chat.backgroundEnded.userStopped',
};

/** Claude Code settings layers a permission notice can name
 * (`metadata.settingsSource`); an unknown layer is shown as reported. */
const SETTINGS_SOURCES: Record<string, MessageKey> = {
  userSettings: 'chat.settingsSource.userSettings',
  projectSettings: 'chat.settingsSource.projectSettings',
  localSettings: 'chat.settingsSource.localSettings',
  policySettings: 'chat.settingsSource.policySettings',
  flagSettings: 'chat.settingsSource.flagSettings',
};

/** An agent warning's lead-in, by `metadata.kind`. */
const PROVIDER_WARNINGS: Record<NonNullable<TimelineEntry['providerNoticeWarningKind']>, MessageKey> = {
  config: 'chat.providerNotice.configWarning',
  deprecation: 'chat.providerNotice.deprecationNotice',
  guardian: 'chat.providerNotice.guardianWarning',
  warning: 'chat.providerNotice.warning',
};

/** An auto-review notice, by its outcome. */
const AUTO_REVIEWS: Record<NonNullable<TimelineEntry['providerNoticeReviewStatus']>, MessageKey> = {
  approved: 'chat.providerNotice.autoReviewApproved',
  denied: 'chat.providerNotice.autoReviewDenied',
  timedOut: 'chat.providerNotice.autoReviewTimedOut',
  aborted: 'chat.providerNotice.autoReviewAborted',
  strictReviewRequired: 'chat.providerNotice.autoReviewNeedsPerson',
};

/** `agent` names the conversation's agent (Claude Code, Pi, …), `provider` is its id. */
function providerNoticeText(notice: NonNullable<TimelineEntry['providerNotice']>, entry: TimelineEntry, agent: string, provider: string | undefined, modelLabel: (id: string) => string): string {
  const source = entry.providerNoticeSettingsSource;
  const layer = source ? (SETTINGS_SOURCES[source] ? t(SETTINGS_SOURCES[source]) : source) : '';
  switch (notice) {
    case 'background_tasks_ended':
      return t(PROVIDER_NOTICES[notice], { agent, reason: t(BACKGROUND_ENDED_REASONS[entry.subtitle] ?? 'chat.backgroundEnded.processEnded', { agent }) });
    case 'auto_mode_unavailable':
      // Older backends send no cause; they keep the generic wording.
      if (entry.providerNoticeCause !== 'settings') return t(PROVIDER_NOTICES[notice]);
      return layer
        ? t('chat.providerNotice.autoModeDisabledBySettings', { agent, layer, ask: t('chat.permissionAsk') })
        : t('chat.providerNotice.autoModeDisabledBySettingsNoLayer', { agent, ask: t('chat.permissionAsk') });
    case 'bypass_mode_disabled':
      return layer ? t('chat.providerNotice.bypassModeDisabled', { agent, layer }) : t(PROVIDER_NOTICES[notice], { agent });
    case 'context_lost':
      return t(PROVIDER_NOTICES[notice], { agent });
    case 'plan_handoff': {
      if (!entry.providerNoticeModel) return t('chat.providerNotice.planHandoffNoModel');
      const model = modelLabel(entry.providerNoticeModel);
      if (isSmartWorkModeProvider(provider) && SMART_EXECUTE_PERMISSIONS[provider] === 'full-access') {
        return t(entry.providerNoticeApplied === 'next_turn'
          ? 'chat.providerNotice.planHandoffNextTurnFullAccess' : 'chat.providerNotice.planHandoffFullAccess', { model });
      }
      return entry.providerNoticeApplied === 'next_turn'
        ? t('chat.providerNotice.planHandoffNextTurn', { model })
        : t(PROVIDER_NOTICES[notice], { model });
    }
    case 'plan_reentered':
      return entry.providerNoticeModel
        ? t(PROVIDER_NOTICES[notice], { model: modelLabel(entry.providerNoticeModel) })
        : t('chat.providerNotice.planReenteredNoModel');
    case 'provider_warning':
    case 'auto_review': {
      // The agent's own text (the warning, or what was reviewed) follows.
      const lead = notice === 'provider_warning'
        ? t(PROVIDER_WARNINGS[entry.providerNoticeWarningKind ?? 'warning'], { agent })
        : t(AUTO_REVIEWS[entry.providerNoticeReviewStatus ?? 'approved'], { agent });
      return entry.subtitle ? t('chat.providerNotice.withSubject', { notice: lead, subject: entry.subtitle }) : lead;
    }
  }
}

/** Images up to this size keep an inline base64 copy (for legacy backends
 * without `/v2/uploads` and lossless/animated small previews); larger or other
 * images generate a downscaled local `previewUrl` instead. Every file is
 * uploaded regardless. */
export const MAX_COMPOSER_IMAGE_BYTES = 2_500_000;

const MAX_COMPOSER_PREVIEW_LENGTH = 512 * 1024;
const COMPOSER_PREVIEW_EDGES = [1600, 1200, 800, 480, 320] as const;
const IMAGE_PREVIEW_TIMEOUT_MS = 10_000;

/** Text files up to this size keep their text for the preview, and travel
 * inline when the backend predates uploads. */
export const MAX_COMPOSER_TEXT_BYTES = 512 * 1024;

const HYDRATE_DEBOUNCE_MS = 200;

const SUPPORTED_COMPOSER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** A row that mounts while a turn runs blurs in like a streaming line (BoardUI AI chat). */
const ENTRANCE_EASE = [0.25, 0.1, 0.25, 1] as const;

/** Rows already on screen when a conversation opens stay still; later rows animate. */
export const ENTRANCE_ARM_DELAY_MS = 600;

export const OPTION_ICON = 'size-5 shrink-0 text-foreground-icon-secondary';

export function isSupportedComposerImage(mimeType: string): boolean {
  return SUPPORTED_COMPOSER_IMAGE_MIME_TYPES.has(mimeType.trim().toLowerCase());
}

export function isTextFile(file: File): boolean {
  return file.type.startsWith('text/') || /\.(md|mdx|txt|json|ya?ml|toml|csv|tsv|tsx?|jsx?|css|html?|xml|svg|sh|py|rs|go|java|kt|swift)$/i.test(file.name);
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(t('chat.readImageFailed')));
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(file);
  });
}

/** Downscales an image blob to a bounded WebP/PNG data URL for local preview
 * and sent-message thumbnails, avoiding holding a full base64 copy of large
 * files in memory. */
export async function createComposerImagePreview(blob: Blob): Promise<string | undefined> {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function'
    || typeof Image === 'undefined' || typeof document === 'undefined') {
    return undefined;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    const loaded = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        image.onload = null;
        image.onerror = null;
        reject(new Error('Image decoding timed out'));
      }, IMAGE_PREVIEW_TIMEOUT_MS);
      image.onload = () => { clearTimeout(timeout); resolve(); };
      image.onerror = () => { clearTimeout(timeout); reject(new Error('Image could not be decoded')); };
    });
    image.src = objectUrl;
    await loaded;
    if (!image.naturalWidth || !image.naturalHeight) return undefined;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    for (const longestEdge of COMPOSER_PREVIEW_EDGES) {
      const scale = Math.min(1, longestEdge / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const preview = canvas.toDataURL('image/webp', 0.85);
      if (/^data:image\/(webp|png);base64,/.test(preview) && preview.length <= MAX_COMPOSER_PREVIEW_LENGTH) {
        return preview;
      }
    }
  } catch {
    // Undecodable or unsupported formats fall back cleanly to no preview.
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
  return undefined;
}

/** Dropped files, and how many dropped folders were left out. */
export function droppedFiles(data: DataTransfer): { files: File[]; folders: number } {
  const files: File[] = [];
  let folders = 0;
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      folders += 1;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files.length > 0 || folders > 0 ? { files, folders } : { files: Array.from(data.files), folders: 0 };
}

/** What a backend without `/v2/uploads` gets in the prompt instead of a path:
 * a small supported image or text file inline, as before uploads existed. */
export async function inlineAttachmentContent(attachment: ComposerAttachmentDraft, blob: Blob): Promise<Partial<ComposerAttachmentDraft> | null> {
  if (attachment.kind === 'image') {
    if (!isSupportedComposerImage(attachment.mimeType) || blob.size > MAX_COMPOSER_IMAGE_BYTES) return null;
    return { dataUrl: attachment.dataUrl || await readFileAsDataUrl(blob) };
  }
  if (blob.size > MAX_COMPOSER_TEXT_BYTES) return null;
  if (attachment.textContent !== undefined) return { textContent: attachment.textContent };
  return attachment.mimeType.startsWith('text/') ? { textContent: await blob.text() } : null;
}

/** Where `blob` lives on this machine's disk: only a dropped, pasted or
 * picked file has a path, and only the desktop client can tell it. */
export function diskPath(blob: Blob): string | undefined {
  if (!(blob instanceof File)) return undefined;
  try {
    return platform.files?.pathForFile?.(blob) ?? undefined;
  } catch {
    // Not a file the bridge recognizes: it has no path, so it is uploaded.
    return undefined;
  }
}

export function clipboardFiles(data: DataTransfer): File[] {
  const files = Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .flatMap((item) => {
      const file = item.getAsFile();
      return file ? [file] : [];
    });
  return files.length > 0 ? files : Array.from(data.files);
}

export function attachmentName(file: File, index: number, mimeType: string, source: 'clipboard' | 'file'): string {
  if (file.name.trim()) return file.name;
  const extension = mimeType === 'image/jpeg' ? 'jpg'
    : mimeType === 'image/gif' ? 'gif'
      : mimeType === 'image/webp' ? 'webp'
        : mimeType === 'image/png' ? 'png'
          : 'bin';
  return `${source === 'clipboard' ? 'pasted' : 'attachment'}-${index + 1}.${extension}`;
}

function toolKindLabel(kind: ToolCallKind): string {
  switch (kind) {
    case 'command': return t('chat.toolCommand');
    case 'fileChange': return t('chat.toolFileChange');
    case 'webSearch': return t('chat.toolWebSearch');
    default: return t('chat.toolCall');
  }
}

const AGENT_CALLING_TOOL_LABELS: Record<AgentCallingTool, MessageKey> = {
  agents_list: 'chat.agentToolList',
  agent_run: 'chat.agentToolRun',
  agent_turn: 'chat.agentToolTurn',
  agent_wait: 'chat.agentToolWait',
  agent_status: 'chat.agentToolStatus',
  agent_cancel: 'chat.agentToolCancel',
};

/** Tool rows name the tool and show its key argument (command, path, query)
 * without expanding; arguments, output and errors stay in the body. A call
 * that launched a background task the agent still waits on (`background`)
 * reads as running although the call itself returned at once. */
function toolCardPresentation(entry: TimelineEntry, active: boolean, background = false) {
  const tool = describeToolCall(entry.subtitle);
  const state: ToolCallState = tool.status === 'failed' ? 'failed'
    : background ? 'running'
      : tool.status === 'completed' || entry.phase === 'completed' || !active ? 'completed'
        : 'running';
  // A failed call without its own error text surfaces its output as the error.
  const outputIsError = state === 'failed' && !tool.errorText;
  // Agent Calling tools (`mcp__todex_agents__*`) read as what they do.
  const agentTool = agentCallingToolFromName(tool.name);
  // `agent_run` with an Agent preset reads as calling that preset.
  const preset = agentTool === 'agent_run' ? agentCallingToolPreset(tool.argsText) : '';
  return {
    label: preset ? t('chat.agentToolRunPreset', { name: preset })
      : agentTool ? t(AGENT_CALLING_TOOL_LABELS[agentTool])
      : tool.name === EXIT_PLAN_MODE_TOOL ? t('chat.toolSubmitPlan')
        : tool.name || toolKindLabel(tool.kind),
    summary: agentTool ? agentCallingToolSummary(tool.argsText) || tool.summary : tool.summary,
    name: tool.name,
    argsText: tool.argsText,
    output: outputIsError ? undefined : tool.outputText,
    errorText: state === 'failed' ? (tool.errorText ?? tool.outputText) : undefined,
    state,
    action: tool.action,
    targets: tool.targets,
  };
}

type ToolCardPresentation = ReturnType<typeof toolCardPresentation>;

/** Step verbs for calls whose action reads well on its own ("Read", "Run"). */
const ACTION_STEP_KEYS: Partial<Record<ToolAction, MessageKey>> = {
  read: 'chat.actionStep.read',
  search: 'chat.actionStep.search',
  edit: 'chat.actionStep.edit',
  command: 'chat.actionStep.command',
  web: 'chat.actionStep.web',
};

const ACTION_RUNNING_KEYS: Record<ToolAction, MessageKey> = {
  read: 'chat.actionRunning.read',
  search: 'chat.actionRunning.search',
  edit: 'chat.actionRunning.edit',
  command: 'chat.actionRunning.command',
  web: 'chat.actionRunning.web',
  agent: 'chat.actionRunning.agent',
  other: 'chat.actionRunning.other',
};

/** The running phrase before a call's arguments arrive ("Running a command"). */
const ACTION_RUNNING_ANY_KEYS: Partial<Record<ToolAction, MessageKey>> = {
  read: 'chat.actionRunningAny.read',
  search: 'chat.actionRunningAny.search',
  edit: 'chat.actionRunningAny.edit',
  command: 'chat.actionRunningAny.command',
  web: 'chat.actionRunningAny.web',
};

const ACTION_DONE_KEYS: Record<ToolAction, MessageKey> = {
  read: 'chat.actionDone.read',
  search: 'chat.actionDone.search',
  edit: 'chat.actionDone.edit',
  command: 'chat.actionDone.command',
  web: 'chat.actionDone.web',
  agent: 'chat.actionDone.agent',
  other: 'chat.actionDone.other',
};

/** File chips shown on one step before the rest fold into "+N". */
const MAX_STEP_CHIPS = 3;

/** Actions named in a finished run's title before the rest fold into "N more steps". */
const MAX_SUMMARY_ACTIONS = 3;

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

/** The files a read or edit touches, as BoardUI task-list chips with the
 * full path on hover. */
function ToolTargetChips({ targets }: { targets: readonly string[] }) {
  const shown = targets.slice(0, MAX_STEP_CHIPS);
  return (
    <>
      {shown.map((path) => (
        <span key={path} title={path} className="inline-flex min-w-0">
          <Chip chip={{ label: fileName(path) }} />
        </span>
      ))}
      {targets.length > shown.length ? (
        <span className="ms-1 shrink-0 text-caption-1-regular text-text-tertiary">+{targets.length - shown.length}</span>
      ) : null}
    </>
  );
}

/** A step names what the call does: "Read [page.tsx]", "Run pnpm test".
 * Calls the client cannot phrase keep "Tool · key argument". */
function toolStepTitle(tool: ToolCardPresentation): { title: string; chips?: ReactNode } {
  const verb = ACTION_STEP_KEYS[tool.action];
  if (verb && (tool.action === 'read' || tool.action === 'edit')) {
    if (tool.targets.length) return { title: t(verb), chips: <ToolTargetChips targets={tool.targets} /> };
  } else if (verb && tool.summary) {
    return { title: `${t(verb)} ${tool.summary}` };
  }
  return { title: tool.summary ? `${tool.label} · ${tool.summary}` : tool.label };
}

/** The running call, phrased for a folded group's header ("Reading page.tsx",
 * or "Reading files" before its arguments stream in); undefined when there is
 * nothing specific to say. */
function runningActionLabel(tool: ToolCardPresentation): string | undefined {
  if (tool.action === 'agent') return t(ACTION_RUNNING_KEYS.agent);
  const target = tool.targets[0] ? fileName(tool.targets[0])
    : tool.action === 'other' ? tool.label : tool.summary;
  if (target) return t(ACTION_RUNNING_KEYS[tool.action], { target });
  const generic = ACTION_RUNNING_ANY_KEYS[tool.action];
  return generic ? t(generic) : undefined;
}

/** A finished run, tallied by what it did ("Edited 2 files · Ran 3 commands").
 * Subagents' own steps count once per subagent, as agents run, not as the
 * main agent's work. Runs still holding unloaded summary stubs keep the
 * generic title. */
function finishedGroupLabel(entries: readonly TimelineEntry[]): string {
  const calls: ToolCardPresentation[] = [];
  const subagents = new Set<string>();
  for (const entry of entries) {
    if (entry.subagentId) {
      subagents.add(entry.subagentId);
      continue;
    }
    if (!isChatToolEntry(entry)) continue;
    if (entry.detailStub) return t('chat.workProcess');
    calls.push(toolCardPresentation(entry, false));
  }
  const actions = summarizeToolActions(calls);
  // The calls that started the subagents usually count them already.
  const agents = actions.find(({ action }) => action === 'agent');
  if (subagents.size > (agents?.count ?? 0)) {
    if (agents) {
      agents.count = subagents.size;
    } else {
      const other = actions.findIndex(({ action }) => action === 'other');
      actions.splice(other === -1 ? actions.length : other, 0, { action: 'agent', count: subagents.size });
    }
  }
  if (!actions.length) return t('chat.workProcess');
  const parts = actions.slice(0, MAX_SUMMARY_ACTIONS).map(({ action, count }) => t(ACTION_DONE_KEYS[action], { count }));
  const rest = actions.slice(MAX_SUMMARY_ACTIONS).reduce((sum, { count }) => sum + count, 0);
  if (rest) parts.push(t('chat.actionDoneMore', { count: rest }));
  return parts.join(' · ');
}

/** Elapsed time in the header of a tool row or the folded group holding it. */
function toolElapsed(entry: TimelineEntry, running: boolean) {
  return <ToolElapsed startedAt={entry.firstAt} endedAt={entry.at} running={running} />;
}

/** Whether `entry` is the tool call that launched one of the awaited
 * background tasks (`ids` holds their `toolUseId`s, a call's block id). */
function launchesBackgroundTask(entry: TimelineEntry, ids: ReadonlySet<string>): boolean {
  if (!ids.size) return false;
  if (entry.blockId && ids.has(entry.blockId)) return true;
  for (const id of ids) if (entry.id.endsWith(`-${id}`)) return true;
  return false;
}

export const NO_BACKGROUND_TOOLS: ReadonlySet<string> = new Set();

function backgroundTaskKind(taskType: string | undefined): string {
  if (taskType === 'local_bash') return t('chat.backgroundTaskShell');
  if (taskType?.includes('remote')) return t('chat.backgroundTaskRemoteAgent');
  if (taskType?.includes('agent')) return t('chat.backgroundTaskAgent');
  return '';
}

/** The trailing "waiting for background tasks" line, expandable into the
 * tasks the provider still runs and, when loaded, the tool call that
 * launched each (`toolUseId` is that call's block id). */
export function BackgroundTasksStatus({ tasks, items }: { tasks: readonly BackgroundTask[]; items: readonly ChatRenderItem[] }) {
  const launchers = useMemo(() => {
    const wanted = tasks.flatMap(task => task.toolUseId ? [task.toolUseId] : []);
    const found = new Map<string, TimelineEntry>();
    if (!wanted.length) return found;
    for (const item of items) {
      for (const entry of item.type === 'entry' ? [item.entry] : item.entries) {
        if (!isChatToolEntry(entry) || entry.detailStub) continue;
        const id = wanted.find(toolUseId => entry.blockId === toolUseId || entry.id.endsWith(`-${toolUseId}`));
        if (id) found.set(id, entry);
      }
    }
    return found;
  }, [tasks, items]);
  const allSubagents = tasks.length > 0 && tasks.every((task) => task.taskType?.includes('agent'));
  return (
    <ProcessDisclosure
      running
      icon={allSubagents ? AgentThinkingIndicator : IconTimerLine}
      title={t(allSubagents ? 'chat.waitingBackgroundSubagents' : 'chat.waitingBackground', { count: tasks.length })}
    >
      <ProcessSteps>
        {tasks.map((task, index) => {
          const launcher = task.toolUseId ? launchers.get(task.toolUseId) : undefined;
          const tool = launcher ? toolCardPresentation(launcher, true, true) : undefined;
          const startedAt = task.startedAt ? new Date(task.startedAt) : null;
          const meta = [
            backgroundTaskKind(task.taskType),
            startedAt && !Number.isNaN(startedAt.getTime())
              ? t('chat.backgroundTaskStartedAt', { time: startedAt.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' }) })
              : '',
          ].filter(Boolean).join(' · ');
          return (
            <ProcessStep key={task.taskId} last={index === tasks.length - 1}>
              <div className="flex min-w-0 flex-col gap-0.5 py-1">
                <p className="text-body-regular text-text-secondary wrap-anywhere">{task.description || tool?.summary || task.taskId}</p>
                {meta ? <p className="text-caption-1-regular text-text-tertiary">{meta}</p> : null}
                {tool ? (
                  <ToolCallCard
                    state={tool.state}
                    {...toolStepTitle(tool)}
                    argsText={tool.argsText}
                    output={tool.output}
                    errorText={tool.errorText}
                  />
                ) : null}
              </div>
            </ProcessStep>
          );
        })}
      </ProcessSteps>
    </ProcessDisclosure>
  );
}

function waitingAgentCallName(
  call: Pick<WaitingAgentCall, 'presetName' | 'agent' | 'title'>,
  providers: TodeXSession['v2Providers'],
): string {
  if (call.presetName) return call.presetName;
  if (call.agent) {
    const descriptor = providers.find((item) => item.id === call.agent);
    return descriptor?.displayName || providerDisplayName(call.agent as ProviderKind, call.agent);
  }
  return call.title || t('agentCalls.unknownAgent');
}

function WaitingAgentCallStopButton({ session, conversationId, call }: {
  session: TodeXSession;
  conversationId: string;
  call: WaitingAgentCall;
}) {
  const t = useT();
  const [stopping, setStopping] = useState(false);
  return (
    <IconAction
      icon={IconStopCircleLine}
      size="xs"
      aria-label={t('agentCalls.stop')}
      tooltip
      tooltipPlacement="top"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        session.stopAgentCall(conversationId, call.childConversationId, call.childTurnId).catch((error: unknown) => {
          setStopping(false);
          toast.danger(t('agentCalls.stopFailed'), { description: error instanceof Error ? error.message : undefined });
        });
      }}
    />
  );
}

/** Trailing working status while the parent conversation waits on one or more
 * active child agent calls after its own turn handed off to them. */
export function WaitingAgentCallsStatus({ calls, conversationId, session }: {
  calls: readonly WaitingAgentCall[];
  conversationId: string;
  session: TodeXSession;
}) {
  const t = useT();
  const conversation = session.conversations.find((item) => item.id === conversationId);
  const providers = session.v2ProvidersByBackend[conversation?.backendConnectionId ?? session.activeBackendConnectionId] ?? session.v2Providers;
  const single = calls.length === 1 ? calls[0] : undefined;
  const singleName = single ? waitingAgentCallName(single, providers) : '';
  const singleStartedMs = single?.startedAt ? Date.parse(single.startedAt) : NaN;
  const title = single
    ? t(single.status === 'waiting_permission' ? 'chat.waitingSubagentApproval' : 'chat.waitingSubagent', { name: singleName })
    : t('chat.waitingSubagents', { count: calls.length });
  const open = (call: WaitingAgentCall) => {
    session.openAgentCallConversation(conversationId, call.childConversationId, call.title)
      .catch((error: unknown) => toast.danger(t('agentCalls.openFailed'), { description: error instanceof Error ? error.message : undefined }));
  };
  return (
    <ProcessDisclosure
      running
      icon={AgentThinkingIndicator}
      title={title}
      meta={Number.isFinite(singleStartedMs) ? <ToolElapsed startedAt={singleStartedMs} endedAt={undefined} running /> : undefined}
    >
      <ProcessSteps>
        {calls.map((call, index) => {
          const name = waitingAgentCallName(call, providers);
          const preset = call.presetId ? session.agentPresetsById[call.presetId] : undefined;
          const startedAt = call.startedAt ? new Date(call.startedAt) : null;
          const startedLabel = startedAt && !Number.isNaN(startedAt.getTime())
            ? t('chat.backgroundTaskStartedAt', { time: startedAt.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' }) })
            : '';
          const dot = AGENT_CALL_DOT_CLASS[call.status];
          return (
            <ProcessStep key={call.childConversationId} last={index === calls.length - 1}>
              <div className="flex min-w-0 items-start gap-2 py-1">
                <span className="relative mt-0.5 flex size-5 shrink-0 items-center justify-center">
                  {preset ? (
                    <AgentAvatar config={presetAvatar(preset)} size={20} paused={false} label={name} />
                  ) : call.agent ? (
                    <ProviderIcon provider={call.agent} className="size-4 text-foreground-icon-secondary" colored />
                  ) : (
                    <IconRobot2Line aria-hidden className="size-4 text-foreground-icon-secondary" />
                  )}
                  {dot ? <span className={cx('absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full', dot)} /> : null}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="truncate text-body-medium text-text-primary">{name}</span>
                    <span className={cx('shrink-0 text-caption-1-regular', call.status === 'waiting_permission' ? 'text-status-yellow-text' : 'text-text-tertiary')}>
                      {t(AGENT_CALL_STATUS_LABELS[call.status])}
                    </span>
                    {startedLabel ? <span className="shrink-0 text-caption-1-regular text-text-tertiary">{startedLabel}</span> : null}
                  </div>
                  {call.task ? (
                    <p className="line-clamp-2 text-caption-1-regular text-text-tertiary wrap-anywhere">{call.task}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <LinkButton size="xs" variant="secondary" onClick={() => open(call)}>
                    {t('chat.openSubagentConversation')}
                  </LinkButton>
                  <WaitingAgentCallStopButton session={session} conversationId={conversationId} call={call} />
                </div>
              </div>
            </ProcessStep>
          );
        })}
      </ProcessSteps>
    </ProcessDisclosure>
  );
}

export function permissionModeLabel(mode: PermissionMode): string {
  switch (mode) {
    case 'ask': return t('chat.permissionAsk');
    case 'accept-edits': return t('chat.permissionAcceptEdits');
    case 'auto': return t('chat.permissionAuto');
    case 'full-access': return t('chat.permissionFullAccess');
    // A mode a newer backend reports that this client cannot label: show it
    // as is rather than as some other, possibly broader, mode.
    default: return String(mode);
  }
}

export function permissionModeIcon(mode: PermissionMode): ReactNode {
  switch (mode) {
    case 'ask': return <IconGitMergeLine aria-hidden className={cx(OPTION_ICON, '-scale-y-100')} />;
    case 'accept-edits': return <IconEditLine aria-hidden className={OPTION_ICON} />;
    case 'auto': return <IconSpeedUpLine aria-hidden className={OPTION_ICON} />;
    case 'full-access': return <IconShieldCheckLine aria-hidden className={OPTION_ICON} />;
    default: return <IconShieldLine aria-hidden className={OPTION_ICON} />;
  }
}

function runningToolGroupLabel(entry: TimelineEntry, agentCalls: readonly AgentCallSession[]): string | undefined {
  if (entry.subagentId || !isChatToolEntry(entry)) return undefined;
  if (entry.detailStub) return entry.phase === 'completed' ? undefined : t('chat.executing');
  const tool = toolCardPresentation(entry, true);
  const match = tool.action === 'agent' ? agentCallForTool(tool.name, tool.argsText, agentCalls) : null;
  const activeAgentCall = Boolean(match && isActiveAgentCallStatus(match.turn.status));
  if (tool.state !== 'running' && !activeAgentCall) return undefined;
  if (tool.action === 'agent') {
    const targetName = match
      ? match.call.presetName
        || (match.call.agent ? providerDisplayName(match.call.agent as ProviderKind, match.call.agent) : '')
        || match.call.title
        || ''
      : agentCallingToolPreset(tool.argsText);
    if (targetName) {
      return t(match?.turn.status === 'waiting_permission' ? 'chat.waitingSubagentApproval' : 'chat.waitingSubagent', { name: targetName });
    }
  }
  return runningActionLabel(tool) ?? t('chat.executing');
}

// Localized progressGroupLabel from @todex/protocol/mobileParity, naming the
// running call and, once done, what the run did.
export function progressGroupLabel(
  entries: readonly TimelineEntry[],
  active: boolean,
  pendingCount = 0,
  agentCalls: readonly AgentCallSession[] = NO_AGENT_CALLS,
): string {
  if (pendingCount > 0) return t('chat.pendingApproval');
  if (!active) return finishedGroupLabel(entries);
  const latest = entries[entries.length - 1];
  // A subagent's step is not what the main agent is doing.
  if (latest?.subagentId) return t(ACTION_RUNNING_KEYS.agent);
  if (latest?.category === 'reasoning') return t('chat.thinking');
  // Show the newest step that is still running (including a tool that started
  // an active child agent call); once every tool in the group has settled,
  // fall back to generic working instead of labeling a finished command as running.
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const running = runningToolGroupLabel(entries[index], agentCalls);
    if (running) return running;
  }
  if (latest?.category === 'approval') return t('chat.executing');
  return t('chat.working');
}

function formatTokenCount(value: number): string {
  return new Intl.NumberFormat(getLocale(), { notation: value >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value);
}

export function isImeCompositionKey(event: KeyboardEvent): boolean {
  // WebKit may expose an active IME key as 229 even when isComposing is false.
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

export function isChatReminderEntry(entry: { subtitle: string; title: string }): boolean {
  return entry.subtitle.includes('本地会话启动超时')
    || entry.title === '本地会话启动超时'
    || entry.subtitle.trim() === 'codex.local.start';
}

/** Context meter in the composer-panel recipe: a 16px ring that opens the
 * BoardUI agent-limits card with the conversation's context window and the
 * current agent's plan limits. */
export function ContextUsageIndicator({
  session,
  conversationId,
  provider,
  usedTokens,
  contextWindow,
  inputTokens,
  outputTokens,
  cachedInputTokens,
  cacheWriteTokens,
}: {
  session: TodeXSession;
  conversationId: string;
  provider?: string;
  usedTokens: number;
  contextWindow?: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [quota, setQuota] = useState<ProviderQuotaSnapshot | null | undefined>(undefined);
  const percent = contextWindow ? Math.min(100, Math.max(0, usedTokens / contextWindow * 100)) : null;
  // Split the window into its buckets when they add up to the used total:
  // Anthropic counts cache beside input, while other providers fold cached
  // input into it. Otherwise the counters are listed without a share.
  const cached = cachedInputTokens + cacheWriteTokens;
  const freshInput = inputTokens + outputTokens + cached === usedTokens ? inputTokens
    : inputTokens >= cached && inputTokens + outputTokens === usedTokens ? inputTokens - cached : null;
  const segments = freshInput === null ? [
    { label: t('usage.quotaContextUsed'), tokens: usedTokens },
    { label: t('usage.inputLabel'), tokens: inputTokens, deferred: true },
    { label: t('usage.outputLabel'), tokens: outputTokens, deferred: true },
    { label: t('usage.cacheReadLabel'), tokens: cachedInputTokens, deferred: true },
    { label: t('usage.cacheWriteLabel'), tokens: cacheWriteTokens, deferred: true },
  ] : [
    { label: t('usage.cacheReadLabel'), tokens: cachedInputTokens },
    { label: t('usage.cacheWriteLabel'), tokens: cacheWriteTokens },
    { label: t('usage.inputLabel'), tokens: freshInput },
    { label: t('usage.outputLabel'), tokens: outputTokens },
  ];
  const progress = percent ?? 0;
  const circumference = 2 * Math.PI * 6;

  const { getConversationProviderQuota, reportClaudeQuotaError } = session;
  useEffect(() => {
    if (!open || !provider) return;
    let cancelled = false;
    setQuota(undefined);
    getConversationProviderQuota(conversationId, provider).then(snapshot => {
      if (!cancelled) setQuota(snapshot);
    }).catch((error: unknown) => {
      if (cancelled) return;
      setQuota(null);
      if (reportClaudeQuotaError(error)) setOpen(false);
    });
    return () => { cancelled = true; };
  }, [open, provider, conversationId, getConversationProviderQuota, reportClaudeQuotaError]);

  const descriptor = session.v2Providers.find((item) => item.id === provider);
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger
        aria-label={percent === null ? t('chat.contextPending') : t('chat.contextUsed', { percent: percent.toFixed(1) })}
        className="flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-150 ease hover:bg-background-primary-hover"
      >
        <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" className="-rotate-90">
          <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-border-button-default" />
          {progress > 0 ? (
            <circle
              cx="8"
              cy="8"
              r="6"
              fill="none"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={`${(progress / 100) * circumference} ${circumference}`}
              className="stroke-foreground-icon-secondary"
            />
          ) : null}
        </svg>
      </DropdownTrigger>
      <DropdownPopover aria-label={t('chat.contextTitle')} placement="top end" offset={8} className="w-[360px] p-1.5">
        <AgentLimitsCard
          title={(
            <>
              {provider ? <ProviderIcon provider={provider} className="size-4" /> : null}
              <span className="truncate text-body-medium text-text-primary">{descriptor?.displayName ?? (provider ? providerDisplayName(provider) : t('chat.contextTitle'))}</span>
              {percent === null ? <span className="ms-auto shrink-0 text-caption-1-regular text-text-tertiary">{t('chat.contextWaiting')}</span> : null}
            </>
          )}
          context={contextWindow ? { max: contextWindow, segments } : undefined}
          defaultExpanded
          plan={quota?.planType ?? undefined}
          limits={quota ? quotaLimits(quota) : []}
          emptyMessage={quota === undefined ? t('usage.quotaLoading') : quota ? quotaMessage(quota) : t('usage.quotaUnsupported')}
          labels={{ context: t('chat.contextTitle'), limits: t('usage.quotaPlanLimits'), free: t('usage.quotaContextFree') }}
        />
      </DropdownPopover>
    </Dropdown>
  );
}

const COPY_CONFIRM_MS = 1600;

function AgentMessageActions({
  conversationId,
  entry,
  latest,
  checkpointed,
  session,
}: {
  conversationId: string;
  entry: { id: string; subtitle: string; at: number; turnId?: string };
  /** The conversation's latest reply: a fork keeps all of the history. */
  latest: boolean;
  /** The reply's turn has a workspace checkpoint. */
  checkpointed: boolean;
  session: TodeXSession;
}) {
  const t = useT();
  const conversation = session.conversations.find(item => item.id === conversationId);
  const provider = session.v2Providers.find(item => item.id === conversation?.provider);
  // Under an earlier reply the fork keeps the history through that reply,
  // which needs the agent to fork its own session at the same point.
  const canFork = provider?.capabilities.controlActions?.includes(latest ? 'fork' : 'forkAt') === true
    && (latest || Boolean(entry.turnId));
  const [confirmFork, setConfirmFork] = useState(false);
  // Legacy plaintext history is read-only and can never be forked.
  const readOnly = isReadOnlyConversation(conversation);
  // A reply whose turn has a workspace checkpoint can be rolled back to:
  // through a fork where the agent can fork there, else files only.
  const rollbackMode = !latest && provider?.capabilities.controlActions?.includes('forkAt') === true ? 'fork' : 'filesOnly';
  const [confirmRollback, setConfirmRollback] = useState(false);
  const records = entry.turnId ? session.usageRecords.filter(record =>
    (record.conversationId === conversationId || record.conversationId === conversation?.v2ConversationId)
    && record.turnId === entry.turnId) : [];
  // The copy tooltip is held open to confirm, then dismissed even if the
  // pointer never left the button.
  const [copied, setCopied] = useState(false);
  const [copyTooltipOpen, setCopyTooltipOpen] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);
  const copy = () => {
    void navigator.clipboard.writeText(entry.subtitle)
      .then(() => {
        if (copyTimer.current) clearTimeout(copyTimer.current);
        setCopied(true);
        setCopyTooltipOpen(true);
        copyTimer.current = setTimeout(() => {
          setCopied(false);
          setCopyTooltipOpen(false);
        }, COPY_CONFIRM_MS);
      })
      .catch(() => toast.danger(t('chat.copyFailed')));
  };

  return (
    <div className="flex items-center gap-1.5 pt-0.5">
      <FeedbackButton
        label={t('chat.copyReply')}
        tooltip={copied ? t('chat.replyCopied') : undefined}
        isTooltipOpen={copyTooltipOpen}
        onTooltipOpenChange={setCopyTooltipOpen}
        onPress={copy}
      >
        <CopyGlyph copied={copied} />
      </FeedbackButton>
      {/* Private conversations cannot be forked (the backend refuses). */}
      {readOnly || isPrivateConversation(conversation) ? null : (
        <FeedbackButton
          icon={IconGitBranchLine}
          label={latest ? t('chat.forkConversation') : t('chat.forkThrough')}
          tooltip={canFork ? undefined : latest ? t('chat.forkUnsupported') : t('chat.forkThroughUnsupported')}
          disabled={!canFork}
          onPress={() => (latest ? session.forkConversation(conversationId) : setConfirmFork(true))}
        />
      )}
      <ConfirmDialog
        isOpen={confirmFork}
        onOpenChange={setConfirmFork}
        title={t('chat.forkConfirmTitle')}
        description={t('chat.forkConfirmBody')}
        confirmLabel={t('chat.forkConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setConfirmFork(false);
          session.forkConversation(conversationId, entry.turnId);
        }}
      />
      {checkpointed && !readOnly && !isPrivateConversation(conversation) ? (
        <>
          <FeedbackButton icon={IconArrowGoBackLine} label={t('chat.rollbackHere')} onPress={() => setConfirmRollback(true)} />
          <RollbackDialog
            isOpen={confirmRollback}
            onOpenChange={setConfirmRollback}
            mode={rollbackMode}
            latest={latest}
            load={() => session.previewCheckpoint(conversationId, entry.turnId!)}
            onConfirm={() => session.rollbackConversation(conversationId, entry.turnId!, rollbackMode)}
          />
        </>
      ) : null}
      <FeedbackButton icon={IconBarChartBoxLine} label={t('chat.replyStats')} tooltip={<TurnUsageSummary records={records} />} />
    </div>
  );
}

/** Wraps a timeline row; a row that mounts during a live turn blurs in. */
function RowEntrance({ enter, className, children, ...props }: { enter: boolean; className?: string; children: ReactNode } & Omit<ComponentProps<'div'>, 'children' | 'className' | 'ref'>) {
  const reduce = useReducedMotion() ?? false;
  const [animate] = useState(enter && !reduce);
  return (
    <motion.div
      {...(props as ComponentProps<typeof motion.div>)}
      initial={animate ? { opacity: 0, y: 6, filter: 'blur(4px)' } : false}
      animate={animate ? { opacity: 1, y: 0, filter: 'blur(0px)', transitionEnd: { filter: 'none' } } : undefined}
      transition={{ duration: 0.45, ease: ENTRANCE_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

type ChatTimelineItemProps = {
  item: ChatRenderItem;
  conversationId: string;
  /** The row's turn has a workspace checkpoint it can be rolled back to. */
  checkpointed: boolean;
  /** The conversation's agent, as notices about its own work name it. */
  agentName: string;
  /** That agent's id. */
  provider: string | undefined;
  thinking: boolean;
  isStreamingGroup: boolean;
  /** `toolUseId`s of the background tasks the agent still waits on. */
  backgroundToolIds: ReadonlySet<string>;
  groupExpanded: boolean;
  groupLoadState: 'loading' | 'error' | undefined;
  groupPendingCount: number;
  request: TodeXSession['pendingRequests'][number] | undefined;
  isActionable: boolean;
  /** The row is the conversation's latest reply. */
  isLatestReply: boolean;
  isPendingReply: boolean;
  /** Hides finished-reply actions while the parent waits on background subagents. */
  hideReplyActions?: boolean;
  markdownComponents: MarkdownComponents;
  onHydrateGroup: TodeXSession['hydrateProcessGroup'];
  onApprove: TodeXSession['sendApprovalResponse'];
  setExpandedProcessIds: Dispatch<SetStateAction<Set<string>>>;
  setProcessGroupLoad: Dispatch<SetStateAction<Record<string, 'loading' | 'error'>>>;
  // Excluded from the memo comparison: only read when the row mounts.
  animateEntrance: boolean;
  /** The conversation's agent calls, for rows with Agent Calling tools
   * (others get an empty list, so call updates leave them alone). */
  agentCalls: readonly AgentCallSession[];
  /** The conversation's subagent runs, for rows folding subagent steps
   * (others get an empty list). */
  subagentRuns: readonly SubagentRun[];
  // Excluded from the memo comparison: its members are stable useCallbacks,
  // and the stats AgentMessageActions reads self-correct on the next entry
  // update.
  session: TodeXSession;
};

export const NO_AGENT_CALLS: readonly AgentCallSession[] = [];

export const NO_SUBAGENT_RUNS: readonly SubagentRun[] = [];

/** Whether a row folds subagent steps, so it needs the conversation's
 * subagent runs to name them. */
export function rowHasSubagentSteps(item: ChatRenderItem): boolean {
  return item.type === 'executionGroup' && item.entries.some((entry) => entry.subagentId);
}

/** The status of a folded subagent row: its run's when the runtime knows
 * it, otherwise whether one of its calls still runs. */
function subagentStepState(run: SubagentRun | undefined, entries: readonly TimelineEntry[], streaming: boolean): ToolCallState {
  if (run?.status === 'failed') return 'failed';
  if (run?.status === 'running') return 'running';
  if (run && run.status !== 'queued') return 'completed';
  return entries.some((entry) => isChatToolEntry(entry) && !entry.detailStub && toolCardPresentation(entry, streaming).state === 'running')
    ? 'running' : 'completed';
}

/** The run's name; the runtime falls back to "Subagent" when it has none. */
function subagentRunName(run: SubagentRun | undefined): string {
  const title = run?.title?.trim();
  if (title && title !== 'Subagent') return title;
  return run?.agentKind?.trim() || '';
}

/** Whether a row shows an Agent Calling tool call, so it needs the
 * conversation's agent calls to render. */
export function rowHasAgentCallTool(item: ChatRenderItem): boolean {
  const entries = item.type === 'executionGroup' ? item.entries : [item.entry];
  return entries.some((entry) => entry.agentCallNotice !== undefined
    || (isChatToolEntry(entry) && agentCallingToolFromName(describeToolCall(entry.subtitle).name) !== null));
}

/** TodeX's notice that a background agent call ended and woke the agent:
 * one quiet line saying how the call ended, whose name opens the called
 * conversation. The notice text itself is for the agent. */
function AgentCallNoticeRow({ entry, agentCalls, conversationId, session }: {
  entry: TimelineEntry;
  agentCalls: readonly AgentCallSession[];
  conversationId: string;
  session: TodeXSession;
}) {
  const t = useT();
  const match = agentCallForTurn(entry.agentCallNotice?.childTurnId ?? '', agentCalls);
  const call = match?.call;
  const name = call ? call.title || call.presetName || providerDisplayName(call.agent as ProviderKind, call.agent || t('agentCalls.unknownAgent')) : '';
  const open = () => {
    if (!call || !conversationId) return;
    session.openAgentCallConversation(conversationId, call.childConversationId, call.title)
      .catch((error: unknown) => toast.danger(t('agentCalls.openFailed'), { description: error instanceof Error ? error.message : undefined }));
  };
  return (
    <p data-message-id={entry.id} role="note" className="flex flex-wrap items-center justify-center gap-x-1 py-1 text-center text-caption-1-regular text-text-tertiary">
      <span>{match ? t('chat.agentCallNotice', { status: t(AGENT_CALL_STATUS_LABELS[match.turn.status]) }) : t('chat.agentCallNoticeUnknown')}</span>
      {call ? <LinkButton size="xs" variant="secondary" onClick={open}>{name}</LinkButton> : null}
    </p>
  );
}

/** Stops one running agent call from its tool row, leaving the calling
 * agent's own turn alone. */
function AgentCallStopAction({ session, conversationId, call, turnId }: {
  session: TodeXSession;
  conversationId: string;
  call: AgentCallSession;
  turnId: string;
}) {
  const t = useT();
  const [stopping, setStopping] = useState(false);
  return (
    <IconAction
      icon={IconStopCircleLine}
      size="xs"
      aria-label={t('agentCalls.stop')}
      tooltip
      tooltipPlacement="top"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        // Stays disabled once sent: the row settles when the call ends.
        session.stopAgentCall(conversationId, call.childConversationId, turnId).catch((error: unknown) => {
          setStopping(false);
          toast.danger(t('agentCalls.stopFailed'), { description: error instanceof Error ? error.message : undefined });
        });
      }}
    />
  );
}

/** The agent-call parts of a tool row: a stop button while its call runs,
 * a "stopped by you" note once the user stopped it. */
function agentCallRowParts(
  tool: ToolCardPresentation,
  agentCalls: readonly AgentCallSession[],
  conversationId: string,
  session: TodeXSession,
  stoppedLabel: string,
): { action?: ReactNode; note?: ReactNode } {
  if (!agentCalls.length) return {};
  const match = agentCallForTool(tool.name, tool.argsText, agentCalls);
  if (!match) return {};
  // Also on a call's earlier row that returned while it kept running.
  if (isActiveAgentCallStatus(match.turn.status)) {
    return { action: <AgentCallStopAction session={session} conversationId={conversationId} call={match.call} turnId={match.turn.childTurnId} /> };
  }
  if (match.turn.status === 'cancelled' && match.turn.stoppedBy === 'user') {
    return { note: <span className="shrink-0 text-caption-1-regular text-text-tertiary">{stoppedLabel}</span> };
  }
  return {};
}

export function chatRenderItemKey(item: ChatRenderItem): string {
  return item.type === 'executionGroup' ? item.id : item.entry.id;
}

// Timeline entries keep object identity while unchanged, so an element-wise
// comparison of a group's entries is enough to detect real updates.
function chatRowItemEqual(prev: ChatRenderItem, next: ChatRenderItem): boolean {
  if (prev.type !== next.type) return false;
  if (prev.type === 'executionGroup' && next.type === 'executionGroup') {
    return prev.id === next.id
      && prev.entries.length === next.entries.length
      && prev.entries.every((entry, index) => entry === next.entries[index]);
  }
  if (prev.type === 'entry' && next.type === 'entry') return prev.entry === next.entry;
  return false;
}

// Memo boundary per timeline row: during live streaming only the rows the
// event touched re-render, instead of re-parsing every markdown body in the
// conversation on each socket batch.
export const ChatTimelineItem = memo(function ChatTimelineItem({
  item,
  conversationId,
  checkpointed,
  agentName,
  provider,
  thinking,
  isStreamingGroup,
  backgroundToolIds,
  groupExpanded,
  groupLoadState,
  groupPendingCount,
  request,
  isActionable,
  isLatestReply,
  isPendingReply,
  hideReplyActions = false,
  markdownComponents,
  onHydrateGroup,
  onApprove,
  setExpandedProcessIds,
  setProcessGroupLoad,
  animateEntrance,
  agentCalls,
  subagentRuns,
  session,
}: ChatTimelineItemProps) {
  const t = useT();
  // Folded-group detail fetches are debounced and single-flight per group:
  // rapid toggles coalesce into one request, and a started request keeps
  // running after the group folds again so the content is already merged
  // back when the user expands it next.
  const detailFetchRef = useRef<{ timer?: ReturnType<typeof setTimeout>; inflight?: boolean }>({});
  const itemRef = useRef(item);
  itemRef.current = item;
  useEffect(() => () => {
    const control = detailFetchRef.current;
    if (control.timer) clearTimeout(control.timer);
  }, []);
  if (item.type === 'executionGroup') {
    const hasStubs = item.entries.some((entry) => entry.detailStub);
    /** Folded groups fetched as summary stubs load their full events on expand;
     * a failed load keeps a retryable error state per group. */
    const requestDetails = () => {
      const control = detailFetchRef.current;
      if (control.inflight || control.timer) return;
      control.timer = setTimeout(() => {
        control.timer = undefined;
        const latest = itemRef.current;
        if (latest.type !== 'executionGroup') return;
        // A folded row merges several stubs; fetch everything it was built from.
        const ranges = latest.entries
          .filter((entry) => entry.detailStub && (entry.sequence ?? 0) > 0)
          .map((entry): [number, number] => [entry.firstSequence ?? entry.sequence!, entry.sequence!]);
        if (!ranges.length) return;
        control.inflight = true;
        setProcessGroupLoad((current) => ({ ...current, [item.id]: 'loading' }));
        void onHydrateGroup(conversationId, ranges)
          .then((hydrated) => setProcessGroupLoad((current) => {
            const next = { ...current };
            if (hydrated) delete next[item.id];
            else next[item.id] = 'error';
            return next;
          }))
          .catch(() => setProcessGroupLoad((current) => ({ ...current, [item.id]: 'error' })))
          .finally(() => { control.inflight = false; });
      }, HYDRATE_DEBOUNCE_MS);
    };
    const lastIndex = item.entries.length - 1;
    // A folded group hides its steps; its header carries the running tool's
    // elapsed time instead.
    const lastEntry = item.entries[lastIndex];
    const foldedElapsed = !groupExpanded && lastEntry && isChatToolEntry(lastEntry)
      && toolCardPresentation(lastEntry, isStreamingGroup, launchesBackgroundTask(lastEntry, backgroundToolIds)).state === 'running'
      ? toolElapsed(lastEntry, true) : undefined;
    /** One step's content, on the group's guide or inside a subagent's row. */
    const renderStepBody = (entry: TimelineEntry): ReactNode => {
      if (entry.providerNotice === 'auto_review'
        || (entry.providerNotice === 'provider_warning' && entry.providerNoticeWarningKind === 'guardian')) {
        const label = entry.providerNotice === 'auto_review'
          ? t(AUTO_REVIEWS[entry.providerNoticeReviewStatus ?? 'approved'], { agent: agentName })
          : t(PROVIDER_WARNINGS.guardian, { agent: agentName });
        const body = entry.subtitle || entry.providerNoticeDetail;
        return (
          <div className="flex min-w-0 flex-col gap-0.5 py-1" title={entry.providerNoticeDetail || undefined}>
            <span className="text-body-regular text-text-secondary">{label}</span>
            {body ? <p className="max-w-full overflow-x-auto whitespace-pre-wrap wrap-anywhere text-caption-1-regular text-text-tertiary">{body}</p> : null}
          </div>
        );
      }
      if (!isChatToolEntry(entry)) {
        // The protocol titles every reasoning row "思考中", even after
        // the turn ends; only the step still streaming is thinking.
        const streaming = isStreamingGroup && entry === lastEntry;
        const label = isThinkingProgressEntry(entry)
          ? t(streaming ? 'progress.thinking' : 'progress.thought')
          : entry.title;
        return (
          <div className="flex min-w-0 flex-col gap-0.5 py-1">
            <span className="text-body-regular text-text-secondary">{streaming ? <ShimmerText>{label}</ShimmerText> : label}</span>
            <p className="max-w-full overflow-x-auto whitespace-pre-wrap wrap-anywhere text-caption-1-regular text-text-tertiary">{entry.subtitle || entry.title}</p>
          </div>
        );
      }
      const baseTool = toolCardPresentation(entry, isStreamingGroup, launchesBackgroundTask(entry, backgroundToolIds));
      const callMatch = agentCalls.length ? agentCallForTool(baseTool.name, baseTool.argsText, agentCalls) : null;
      const tool = callMatch && isActiveAgentCallStatus(callMatch.turn.status) && baseTool.state !== 'failed'
        ? { ...baseTool, state: 'running' as const }
        : baseTool;
      const step = toolStepTitle(tool);
      const callParts = agentCallRowParts(tool, agentCalls, conversationId, session, t('agentCalls.stoppedByUser'));
      return (
        <ToolCallCard
          state={tool.state}
          meta={<>{callParts.note}{toolElapsed(entry, tool.state === 'running')}</>}
          action={callParts.action}
          title={step.title}
          chips={step.chips}
          argsText={tool.argsText}
          output={tool.output}
          errorText={tool.errorText}
        />
      );
    };
    return (
      <RowEntrance enter={animateEntrance}>
        <ProcessDisclosure
          // The agent at work animates the header; a finished run, or one
          // waiting on the user's approval, rests on the list glyph.
          icon={isStreamingGroup && groupPendingCount === 0 ? AgentThinkingIndicator : IconListCheck3}
          title={progressGroupLabel(item.entries, isStreamingGroup, groupPendingCount, agentCalls)}
          running={isStreamingGroup}
          meta={foldedElapsed}
          expanded={groupExpanded}
          onExpandedChange={(nextExpanded) => {
            if (nextExpanded && hasStubs) requestDetails();
            setExpandedProcessIds((current) => {
              const next = new Set(current);
              if (nextExpanded) next.add(item.id);
              else next.delete(item.id);
              return next;
            });
          }}
        >
          {!groupExpanded ? null : hasStubs ? (
            groupLoadState === 'error' ? (
              <button
                type="button"
                className="cursor-pointer rounded-md px-1 py-0.5 text-caption-1-regular text-text-error-primary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                onClick={requestDetails}
              >
                {t('chat.processLoadFailed')}
              </button>
            ) : (
              <p className="flex items-center gap-1.5 px-1 py-0.5 text-caption-1-regular text-text-tertiary">
                <Spinner size="xs" />
                {t('chat.processLoading')}
              </p>
            )
          ) : (
            <ProcessSteps>
              {foldSubagentSteps(item.entries).map((step, index, steps) => {
                const last = index === steps.length - 1;
                if (step.type === 'step') {
                  return <ProcessStep key={step.entry.id} last={last}>{renderStepBody(step.entry)}</ProcessStep>;
                }
                const run = subagentRuns.find((candidate) => candidate.id === step.subagentId);
                const name = subagentRunName(run);
                const count = step.entries.filter(isChatToolEntry).length;
                const state = subagentStepState(run, step.entries, isStreamingGroup);
                return (
                  <ProcessStep key={`subagent-${step.subagentId}`} last={last}>
                    <ToolCallCard
                      state={state}
                      leading={<IconRobot2Line aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />}
                      title={name ? t('chat.subagentStep.named', { name, count }) : t('chat.subagentStep.unnamed', { count })}
                      // From the subagent's first step to its latest.
                      meta={<ToolElapsed startedAt={step.entries[0].firstAt ?? step.entries[0].at} endedAt={step.entries[step.entries.length - 1].at} running={state === 'running'} />}
                      isExpandable
                    >
                      <ProcessSteps className="ms-0">
                        {step.entries.map((entry, entryIndex) => (
                          <ProcessStep key={entry.id} last={entryIndex === step.entries.length - 1}>{renderStepBody(entry)}</ProcessStep>
                        ))}
                      </ProcessSteps>
                    </ToolCallCard>
                  </ProcessStep>
                );
              })}
            </ProcessSteps>
          )}
        </ProcessDisclosure>
      </RowEntrance>
    );
  }
  const entry = item.entry;
  // End-to-end encrypted history this device holds no key for: one quiet
  // line per turn (docs/history-encryption.md §5.3). Content that failed
  // its integrity check says so instead.
  if (entry.detailLocked) {
    return <p data-message-id={entry.id} role="note" className="py-1 text-center text-caption-1-regular text-text-tertiary">{t(entry.detailCorrupt ? 'chat.historyCorrupt' : 'chat.historyLocked')}</p>;
  }
  // A turn the agent started on its own (a background task finished, a
  // wakeup fired) has no user message: one quiet line says why it began.
  if (entry.providerTrigger) {
    return (
      <p data-message-id={entry.id} role="note" title={entry.subtitle || undefined} className="py-1 text-center text-caption-1-regular text-text-tertiary">
        {t(PROVIDER_TURN_NOTICES[entry.providerTrigger], { agent: agentName })}
      </p>
    );
  }
  if (entry.agentCallNotice) {
    return <AgentCallNoticeRow entry={entry} agentCalls={agentCalls} conversationId={conversationId} session={session} />;
  }
  if (entry.checkpointRestore) {
    const { mode, changedFiles, inFork } = entry.checkpointRestore;
    return (
      <p data-message-id={entry.id} role="note" className="py-1 text-center text-caption-1-regular text-text-tertiary">
        {t(inFork ? 'chat.rollbackNotice.inFork' : mode === 'fork' ? 'chat.rollbackNotice.fork' : 'chat.rollbackNotice.filesOnly', { count: changedFiles })}
      </p>
    );
  }
  if (entry.providerNotice) {
    return (
      <p data-message-id={entry.id} role="note" title={entry.providerNoticeDetail || entry.subtitle || undefined} className="py-1 text-center text-caption-1-regular text-text-tertiary">
        {providerNoticeText(entry.providerNotice, entry, agentName, provider, (id) => (
          session.providerModels[provider as ProviderKind]?.find((item) => item.id === id)?.displayName || id
        ))}
      </p>
    );
  }
  if (entry.plan !== undefined) {
    return (
      <RowEntrance enter={animateEntrance} data-message-id={entry.id} className="py-1">
        <PlanReviewCard id={entry.id} plan={entry.plan} components={markdownComponents} />
      </RowEntrance>
    );
  }
  if (isChatToolEntry(entry)) {
    const baseTool = toolCardPresentation(entry, thinking, launchesBackgroundTask(entry, backgroundToolIds));
    const callMatch = agentCalls.length ? agentCallForTool(baseTool.name, baseTool.argsText, agentCalls) : null;
    const tool = callMatch && isActiveAgentCallStatus(callMatch.turn.status) && baseTool.state !== 'failed'
      ? { ...baseTool, state: 'running' as const }
      : baseTool;
    const step = toolStepTitle(tool);
    const callParts = agentCallRowParts(tool, agentCalls, conversationId, session, t('agentCalls.stoppedByUser'));
    return (
      <RowEntrance enter={animateEntrance}>
        <ToolCallCard
          state={tool.state}
          meta={<>{callParts.note}{toolElapsed(entry, tool.state === 'running')}</>}
          action={callParts.action}
          prefix={(thinking ? t('chat.toolCalling') : t('chat.toolCalled')).trim()}
          title={step.title}
          chips={step.chips}
          argsText={tool.argsText}
          output={tool.output}
          errorText={tool.errorText}
        />
      </RowEntrance>
    );
  }
  // Progress narration renders like a normal message; empty detail stubs hide.
  if (entry.category === 'assistant_progress' && !entry.subtitle.trim()) return null;
  const isUser = entry.kind === 'outgoing';
  const placeholder = entry.subtitle === STREAMING_REPLY_PLACEHOLDER;
  return (
    <RowEntrance
      enter={animateEntrance}
      data-message-id={entry.id}
      className={cx('flex min-w-0 flex-col gap-2 py-1', isUser ? 'items-end' : 'items-start')}
    >
      {entry.category === 'extension' ? <p className="text-caption-1-medium text-text-tertiary">{t('chat.piExtensionEntry', { title: entry.title })}</p> : null}
      {isUser ? (
        <>
          {entry.sentAttachments?.length ? <SentAttachmentList attachments={entry.sentAttachments} /> : null}
          {entry.subtitle ? (
            <div className="w-fit max-w-[85%] rounded-2xl bg-background-primary-default px-3 py-[11px] text-start text-body-regular text-text-primary shadow-card">
              {placeholder
                ? <p className="whitespace-pre-wrap wrap-anywhere">{t('chat.replying')}</p>
                : <ComposerMessageText text={entry.subtitle} className="whitespace-pre-wrap wrap-anywhere" />}
            </div>
          ) : null}
        </>
      ) : placeholder ? (
        <p className="text-body-regular text-text-secondary"><ShimmerText>{t('chat.replying')}</ShimmerText></p>
      ) : (
        <Markdown id={entry.id} components={markdownComponents} streaming={isPendingReply} className="w-full min-w-0 text-body-regular text-text-primary">
          {entry.subtitle}
        </Markdown>
      )}
      {entry.kind === 'incoming' && isActionable && !isPendingReply && !hideReplyActions
        ? <AgentMessageActions conversationId={conversationId} entry={entry} latest={isLatestReply} checkpointed={checkpointed} session={session} />
        : null}
      {request ? (
        <div className="flex flex-wrap items-center gap-2">
          <ConversationPermissionActions request={request} deviceSecret={session.settings.deviceSecret} onSelect={(option, data) => { onApprove(option, request, data); }} />
        </div>
      ) : null}
    </RowEntrance>
  );
}, (prev, next) =>
  chatRowItemEqual(prev.item, next.item)
  && prev.conversationId === next.conversationId
  && prev.checkpointed === next.checkpointed
  && prev.agentName === next.agentName
  && prev.provider === next.provider
  && prev.thinking === next.thinking
  && prev.isStreamingGroup === next.isStreamingGroup
  && prev.backgroundToolIds === next.backgroundToolIds
  && prev.groupExpanded === next.groupExpanded
  && prev.groupLoadState === next.groupLoadState
  && prev.groupPendingCount === next.groupPendingCount
  && prev.request === next.request
  && prev.isActionable === next.isActionable
  && prev.isLatestReply === next.isLatestReply
  && prev.isPendingReply === next.isPendingReply
  && prev.hideReplyActions === next.hideReplyActions
  && prev.markdownComponents === next.markdownComponents
  && prev.onHydrateGroup === next.onHydrateGroup
  && prev.onApprove === next.onApprove
  && prev.agentCalls === next.agentCalls
  && prev.subagentRuns === next.subagentRuns);

/** One row that failed to render; the rest of the conversation stays usable. */
/** The scheduled time on the send-mode chip: the time today, else month and day too. */
export function formatScheduleChip(at: string): string {
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString(getLocale(), { month: 'numeric', day: 'numeric' })} ${time}`;
}

export function RowRenderError() {
  const t = useT();
  return <p className="px-1 py-0.5 text-caption-1-regular text-text-tertiary">{t('chat.rowRenderFailed')}</p>;
}

/** A composer menu row and what picking it puts in place of the trigger text. */
export type ComposerSuggestion = TokenSuggestion & { pick: () => ReturnType<NonNullable<TokenTrigger['onChoose']>> };

/** The composer's lists arrive narrowed to the query already. */
export const matchesAlready = () => true;

export function isHttpUrl(href: string | undefined): boolean {
  try {
    const { protocol } = new URL(href?.trim() ?? '');
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Shown over the whole conversation while files are dragged onto it. Pointer
 * input passes through to the panel underneath, which takes the drop.
 * Mounted only during the drag: a backdrop filter, even a transparent one,
 * composites the panel and costs its text subpixel antialiasing. */
export function AttachmentDropOverlay() {
  return (
    <div
      aria-hidden
      className={cx(
        'pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-3.5 rounded-3xl',
        'border-2 border-dashed border-border-button-active bg-background-secondary-default/85 backdrop-blur-[2px]',
        'motion-safe:animate-[row-fade-in_150ms_ease-out]',
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-file-upload-icon-background p-2.5">
        <IconUploadCloud2Line aria-hidden className="size-6 shrink-0 text-file-upload-icon-foreground" />
      </span>
      <div className="flex flex-col items-center gap-1 px-6 text-center">
        <p className="text-body-medium text-text-primary">{t('chat.dropFilesTitle')}</p>
        <p className="text-body-2-regular text-text-tertiary">
          {t(platform.files?.pathForFile ? 'chat.dropFilesHint' : 'chat.dropFilesUploadHint')}
        </p>
      </div>
    </div>
  );
}
