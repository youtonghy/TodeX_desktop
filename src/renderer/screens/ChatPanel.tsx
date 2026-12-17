import { ConversationControls } from '../components/ConversationControls';
import { PiExtensionPanel } from '../components/PiExtensionPanel';
import { piCommandCompatibility, piTodexCommands } from '../session/providerCommands';
import { ComputerLiveView } from '../components/ComputerLiveView';
import { AgentBrowserLiveView } from '../components/AgentBrowserLiveView';
import { useAgentDesktopPreferences } from '../session/agentDesktopPreferences';
import { ConversationGoalBar } from '../components/ConversationGoal';
import { ConversationPlanBar } from '../components/ConversationPlan';
import { ConversationScheduleBar } from '../components/ConversationSchedule';
import { ScheduleConversationDialog } from '../components/ScheduleConversationDialog';
import { CustomAgentDialog } from '../components/CustomAgentDialog';
import { RadialMenu, useRadialMenuTrigger, type RadialMenuItem } from '@/components/ui/radial-menu';
import { useFeatureModes } from '../session/featureToggles';
import { NoticeToast } from '../components/NoticeToast';
import { IconArrowDownDoubleLine, IconArrowGoBackLine, IconArrowUpLine, IconAttachment2, IconBarChartBoxLine, IconBrainLine, IconChat3Line, IconCloseLine, IconCodeSSlashLine, IconEditLine, IconGitBranchLine, IconGitMergeLine, IconListCheck2, IconListCheck3, IconRobot2Line, IconRouteLine, IconShieldCheckLine, IconShieldLine, IconSparkling2Line, IconSpeedUpLine, IconSpyLine, IconStopCircleLine, IconStopFill, IconTimerLine, IconUploadCloud2Line } from '@/components/foundations/icons/icons';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { ComponentProps, Dispatch, KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, SetStateAction } from 'react';
import { Focusable } from 'react-aria-components';
import { motion, useReducedMotion } from 'motion/react';
import { ShimmerText } from '@/components/application/agent-log/agent-log';
import { AgentThinking, AgentThinkingIndicator } from '@/components/application/agent-thinking/agent-thinking';
import { Chip } from '@/components/application/task-list/task-list';
import { ComposerLoader } from '@/components/application/composer-loader/composer-loader';
import { AgentLimitsCard } from '@/components/application/agent-limits/agent-limits-card';
import { Button } from '@/components/base/buttons/button';
import { Dropdown, DropdownPopover, DropdownTrigger } from '@/components/base/dropdown/dropdown';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { externalHref, Markdown, type MarkdownComponents } from '@/components/ui/markdown';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { ConfirmDialog } from '@/components/ui/modal';
import { toast } from '@/components/ui/toast-store';
import { IconAction } from '@/components/ui/icon-action';
import { cx } from '@/utils/cx';
import { baseMarkdownComponents } from '../components/markdownComponents';
import { providerDisplayName, type AgentPreset, type ProviderKind, type SubagentRun, type ProviderQuotaSnapshot, type PermissionMode, type SkillCatalogDescriptor } from '@todex/protocol/v2';
import { ConversationPermissionActions, ConversationPromptInput, ConversationRunStatus, PermissionRequestCard, TurnUsageSummary } from '../components/ConversationRunStatus';
import { CameraLiveView, CameraRequestCard, cameraRequestDetails } from '../components/AgentCamera';
import { AgentModelNameContext, ComposerMessageText, ReferenceComposer, type ComposerMatch, type ComposerTokenState, type ReferenceComposerHandle } from '../components/ReferenceComposer';
import type { Token, TokenSuggestion, TokenTrigger } from '@/components/base/token-input/token-input';
import { capabilityChip, commandChip, referenceChip } from '../session/composerTokens';
import { PROMPT_UPLOAD_MAX_BYTES, isPromptUploadUnsupported, pastedTextDisposition } from '@todex/protocol/promptUploads';
import { ComposerAttachmentPreview } from '../components/ComposerAttachmentPreview';
import { SentAttachmentList } from '../components/chat/AttachmentTile';
import {
  COMPOSER_CONTROL,
  COMPOSER_CONTROL_ICON,
  ComposerPopover,
  ComposerRoundButton,
  ComposerSelect,
  ComposerSendButton,
} from '../components/chat/ComposerControls';
import { VoiceInputButton } from '../components/chat/VoiceInputButton';
import { transcriptSeparator, useVoiceInput, useVoiceServiceOn, voiceInputSupported } from '../session/voiceInput';
import { CopyGlyph, FeedbackButton } from '../components/chat/MessageActions';
import { RollbackDialog } from '../components/chat/RollbackDialog';
import { ProcessDisclosure, ProcessStep, ProcessSteps } from '../components/chat/ProcessDisclosure';
import { ToolCallCard, type ToolCallState } from '../components/chat/ToolCallCard';
import { PlanReviewCard } from '../components/chat/PlanReviewCard';
import { ToolElapsed } from '../components/chat/ToolRunStatus';
import { TurnNavigator, type ChatTurn } from '../components/chat/TurnNavigator';
import { activeChatProcessId, buildChatRenderItems, foldSubagentSteps, isChatTimelineEntry, isChatToolEntry, latestIncomingEntryIds, sortChatEntries } from '../components/conversationTimeline';
import type { ChatRenderItem } from '../components/conversationTimeline';
import { awaitedBackgroundTasks, type BackgroundTask } from '@todex/protocol/conversationRuntime';
import { outlineTurns } from '@todex/protocol/turnOutline';
import { ModelReasoningCard } from '../components/ModelReasoningCard';
import { EFFORT_TEXT } from '../components/modelReasoning';
import { ProviderIcon } from '../components/ProviderIcon';
import { resolveSmartStage, smartWorkModeAvailable, SMART_EXECUTE_PERMISSION } from '../session/smartWorkMode';
import type { TodeXSession } from '../session/useTodeXSession';
import {
  conversationPermissionCapabilities,
  PERMISSION_MODES,
  attachmentId,
  backendApi,
  canSwitchConversationAgent,
  inferMimeType,
  isImageMimeType,
  isStepProgressEntry,
  isReadOnlyConversation,
  isPrivateConversation,
  isV2Conversation,
  liveComposerAttachments,
  MAX_COMPOSER_ATTACHMENTS,
  SLASH_COMMANDS,
  attachmentToken,
  composerTokenPattern,
  tokenSafeName,
  canonicalSlashCommand,
  modelDisplayLabel,
  reasoningEffortLabel,
  referencePreview,
  referenceToken,
  uniqueAttachmentName,
  workspaceLinkTarget,
  workspaceForConversation,
  STREAMING_REPLY_PLACEHOLDER,
  canAutoLoadEarlierHistory,
  isListedConversation,
  activeConversationSchedule,
  formatResetInstant,
  providerSupportsScheduledConversations,
  type ComposerAttachmentDraft,
  type TimelineEntry,
} from '../session/helpers';
import { selectionInside } from '../lib/selection';
import { quotaLimits, quotaMessage } from '../session/quota';
import { EXIT_PLAN_MODE_TOOL, normalizeReasoningEffort } from '@todex/protocol/todex';
import { buildCapabilitySuggestions, capabilityCatalogsPending, type CapabilitySuggestion } from '@todex/protocol/capabilityCatalog';
import {
  buildAgentReferenceSuggestions,
  buildCapabilityReferenceSuggestions,
  buildAppReferenceSuggestions,
  buildChatReferenceSuggestions,
  buildEntryReferenceSuggestions,
  buildReferenceTypeSuggestions,
  buildSshReferenceSuggestions,
  formatCustomAgentMention,
  referenceMenuState,
  TYPED_ENTRY_FETCH_LIMIT,
  type CustomAgentMention,
  type ReferenceSuggestion,
  type ReferenceType,
} from '@todex/protocol/referenceMenu';
import type { SshHost } from '@todex/protocol/ssh';
import type { HostApp } from '@todex/protocol/agentDesktop';
import { ConnectionError } from '@todex/protocol/connectionError';
import { describeToolCall, summarizeToolActions, type ToolAction, type ToolCallKind } from '@todex/protocol/toolPresentation';
import { agentCallForTool, agentCallForTurn, agentCallingToolFromName, agentCallingToolPreset, agentCallingToolSummary, isActiveAgentCallStatus, type AgentCallingTool, type AgentCallSession } from '@todex/protocol/agentCalling';
import { LinkButton } from '@/components/base/buttons/link-button';
import { AGENT_CALL_STATUS_LABELS } from './agentCallStatus';
import { isThinkingProgressEntry } from '@todex/protocol/mobileParity';
import { getLocale, t, useT, type MessageKey } from '../i18n';
import { useConversationDraft, useConversationRuntime, useConversationTimeline } from '../session/conversationStore';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { platform } from '../platform';
import { focusSideChat, useFocusedSideChat, type ChatQuote } from './focusedSideChat';

type Props = {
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

const REFERENCE_TYPE_KEYS = {
  file: 'chat.referenceTypeFile',
  folder: 'chat.referenceTypeFolder',
  chat: 'chat.referenceTypeChat',
  skill: 'chat.referenceTypeSkill',
  mcp: 'chat.referenceTypeMcp',
  ssh: 'chat.referenceTypeSsh',
  app: 'chat.referenceTypeApp',
  agent: 'chat.referenceTypeAgent',
} as const satisfies Record<ReferenceType, string>;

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

/** `agent` names the conversation's agent (Claude Code, Pi, …). */
function providerNoticeText(notice: NonNullable<TimelineEntry['providerNotice']>, entry: TimelineEntry, agent: string, modelLabel: (id: string) => string): string {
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

/** Images up to this size also keep a local copy for the preview and the
 * sent-message thumbnail; every file is uploaded regardless. */
const MAX_COMPOSER_IMAGE_BYTES = 2_500_000;
/** Text files up to this size keep their text for the preview, and travel
 * inline when the backend predates uploads. */
const MAX_COMPOSER_TEXT_BYTES = 512 * 1024;
const HYDRATE_DEBOUNCE_MS = 200;
const SUPPORTED_COMPOSER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** A row that mounts while a turn runs blurs in like a streaming line (BoardUI AI chat). */
const ENTRANCE_EASE = [0.25, 0.1, 0.25, 1] as const;
/** Rows already on screen when a conversation opens stay still; later rows animate. */
const ENTRANCE_ARM_DELAY_MS = 600;

const OPTION_ICON = 'size-5 shrink-0 text-foreground-icon-secondary';

function isSupportedComposerImage(mimeType: string): boolean {
  return SUPPORTED_COMPOSER_IMAGE_MIME_TYPES.has(mimeType.trim().toLowerCase());
}

function isTextFile(file: File): boolean {
  return file.type.startsWith('text/') || /\.(md|mdx|txt|json|ya?ml|toml|csv|tsv|tsx?|jsx?|css|html?|xml|svg|sh|py|rs|go|java|kt|swift)$/i.test(file.name);
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error(t('chat.readImageFailed')));
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(file);
  });
}

/** Dropped files, and how many dropped folders were left out. */
function droppedFiles(data: DataTransfer): { files: File[]; folders: number } {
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
async function inlineAttachmentContent(attachment: ComposerAttachmentDraft, blob: Blob): Promise<Partial<ComposerAttachmentDraft> | null> {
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
function diskPath(blob: Blob): string | undefined {
  if (!(blob instanceof File)) return undefined;
  try {
    return platform.files?.pathForFile?.(blob) ?? undefined;
  } catch {
    // Not a file the bridge recognizes: it has no path, so it is uploaded.
    return undefined;
  }
}

function clipboardFiles(data: DataTransfer): File[] {
  const files = Array.from(data.items)
    .filter((item) => item.kind === 'file')
    .flatMap((item) => {
      const file = item.getAsFile();
      return file ? [file] : [];
    });
  return files.length > 0 ? files : Array.from(data.files);
}

function attachmentName(file: File, index: number, mimeType: string, source: 'clipboard' | 'file'): string {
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
const NO_BACKGROUND_TOOLS: ReadonlySet<string> = new Set();

function backgroundTaskKind(taskType: string | undefined): string {
  if (taskType === 'local_bash') return t('chat.backgroundTaskShell');
  if (taskType?.includes('remote')) return t('chat.backgroundTaskRemoteAgent');
  if (taskType?.includes('agent')) return t('chat.backgroundTaskAgent');
  return '';
}

/** The trailing "waiting for background tasks" line, expandable into the
 * tasks the provider still runs and, when loaded, the tool call that
 * launched each (`toolUseId` is that call's block id). */
function BackgroundTasksStatus({ tasks, items }: { tasks: readonly BackgroundTask[]; items: readonly ChatRenderItem[] }) {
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
  return (
    <ProcessDisclosure running icon={IconTimerLine} title={t('chat.waitingBackground', { count: tasks.length })}>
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

function permissionModeLabel(mode: PermissionMode): string {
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

function permissionModeIcon(mode: PermissionMode): ReactNode {
  switch (mode) {
    case 'ask': return <IconGitMergeLine aria-hidden className={cx(OPTION_ICON, '-scale-y-100')} />;
    case 'accept-edits': return <IconEditLine aria-hidden className={OPTION_ICON} />;
    case 'auto': return <IconSpeedUpLine aria-hidden className={OPTION_ICON} />;
    case 'full-access': return <IconShieldCheckLine aria-hidden className={OPTION_ICON} />;
    default: return <IconShieldLine aria-hidden className={OPTION_ICON} />;
  }
}

// Localized progressGroupLabel from @todex/protocol/mobileParity, naming the
// running call and, once done, what the run did.
function progressGroupLabel(entries: readonly TimelineEntry[], active: boolean, pendingCount = 0): string {
  if (pendingCount > 0) return t('chat.pendingApproval');
  if (!active) return finishedGroupLabel(entries);
  const latest = entries[entries.length - 1];
  // A subagent's step is not what the main agent is doing.
  if (latest?.subagentId) return t(ACTION_RUNNING_KEYS.agent);
  if (latest?.category === 'reasoning') return t('chat.thinking');
  if (latest && isChatToolEntry(latest) && !latest.detailStub) {
    return runningActionLabel(toolCardPresentation(latest, true)) ?? t('chat.executing');
  }
  if (latest?.category === 'tool' || latest?.category === 'approval') return t('chat.executing');
  return t('chat.working');
}

function formatTokenCount(value: number): string {
  return new Intl.NumberFormat(getLocale(), { notation: value >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value);
}

function isImeCompositionKey(event: KeyboardEvent): boolean {
  // WebKit may expose an active IME key as 229 even when isComposing is false.
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

function isChatReminderEntry(entry: { subtitle: string; title: string }): boolean {
  return entry.subtitle.includes('本地会话启动超时')
    || entry.title === '本地会话启动超时'
    || entry.subtitle.trim() === 'codex.local.start';
}

/** Context meter in the composer-panel recipe: a 16px ring that opens the
 * BoardUI agent-limits card with the conversation's context window and the
 * current agent's plan limits. */
function ContextUsageIndicator({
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

const NO_AGENT_CALLS: readonly AgentCallSession[] = [];
const NO_SUBAGENT_RUNS: readonly SubagentRun[] = [];

/** Whether a row folds subagent steps, so it needs the conversation's
 * subagent runs to name them. */
function rowHasSubagentSteps(item: ChatRenderItem): boolean {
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
function rowHasAgentCallTool(item: ChatRenderItem): boolean {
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

function chatRenderItemKey(item: ChatRenderItem): string {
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
const ChatTimelineItem = memo(function ChatTimelineItem({
  item,
  conversationId,
  checkpointed,
  agentName,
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
      const tool = toolCardPresentation(entry, isStreamingGroup, launchesBackgroundTask(entry, backgroundToolIds));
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
          title={progressGroupLabel(item.entries, isStreamingGroup, groupPendingCount)}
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
        {providerNoticeText(entry.providerNotice, entry, agentName, (id) => (
          // Only Claude Code hands a plan off or re-plans (smart work mode).
          session.providerModels['claude-code']?.find((item) => item.id === id)?.displayName || id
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
    const tool = toolCardPresentation(entry, thinking, launchesBackgroundTask(entry, backgroundToolIds));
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
        <Markdown id={entry.id} components={markdownComponents} className="w-full min-w-0 text-body-regular text-text-primary">
          {entry.subtitle}
        </Markdown>
      )}
      {entry.kind === 'incoming' && isActionable && !isPendingReply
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
  && prev.markdownComponents === next.markdownComponents
  && prev.onHydrateGroup === next.onHydrateGroup
  && prev.onApprove === next.onApprove
  && prev.agentCalls === next.agentCalls
  && prev.subagentRuns === next.subagentRuns);

/** One row that failed to render; the rest of the conversation stays usable. */
/** The scheduled time on the send-mode chip: the time today, else month and day too. */
function formatScheduleChip(at: string): string {
  const date = new Date(at);
  const today = new Date();
  const time = date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === today.toDateString()
    ? time
    : `${date.toLocaleDateString(getLocale(), { month: 'numeric', day: 'numeric' })} ${time}`;
}

function RowRenderError() {
  const t = useT();
  return <p className="px-1 py-0.5 text-caption-1-regular text-text-tertiary">{t('chat.rowRenderFailed')}</p>;
}

/** A composer menu row and what picking it puts in place of the trigger text. */
type ComposerSuggestion = TokenSuggestion & { pick: () => ReturnType<NonNullable<TokenTrigger['onChoose']>> };
/** The composer's lists arrive narrowed to the query already. */
const matchesAlready = () => true;

function isHttpUrl(href: string | undefined): boolean {
  try {
    const { protocol } = new URL(href?.trim() ?? '');
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function ChatPanel({ session, conversationId, variant = 'main', focused = false }: Props) {
  const t = useT();
  const side = variant === 'side';
  const conversation = conversationId === undefined
    ? session.activeConversation
    : session.conversations.find((item) => item.id === conversationId) ?? null;
  const ownWorkspaceRecord = conversationId === undefined ? undefined : session.workspaces.find((item) => item.id === conversation?.workspaceId);
  const workspace = conversationId === undefined
    ? session.activeWorkspace
    : ownWorkspaceRecord ? workspaceForConversation(ownWorkspaceRecord, conversation) : null;
  // Subscribed here, not read from `session`: typing re-renders this panel only.
  const draft = useConversationDraft(session.stores, conversation?.id);
  const composerRef = useRef<ReferenceComposerHandle>(null);
  // Attachment reads are async; insert against the live draft, not the render
  // that started the read.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const conversationIdRef = useRef(conversation?.id);
  conversationIdRef.current = conversation?.id;
  const voiceBackendId = conversation?.backendConnectionId ?? session.activeBackendConnectionId;
  const voiceApi = () => backendApi(session.settingsForBackend(voiceBackendId));
  const voiceServiceOn = useVoiceServiceOn(
    voiceBackendId,
    voiceInputSupported() && Boolean(session.backendLinkStatus[voiceBackendId]?.serverVersion?.transcription),
    voiceApi,
  );
  const voice = useVoiceInput({
    target: conversation?.id ?? '',
    backendId: voiceBackendId,
    api: voiceApi,
    // The transcript only joins the draft; sending it stays the user's step.
    onTranscript: (conversationId, text) => {
      const composer = composerRef.current;
      if (!composer || conversationIdRef.current !== conversationId) {
        session.setConversationChatDraft(conversationId, (current) => `${current}${transcriptSeparator(current)}${text}`);
        return;
      }
      // Unfocused, the editor inserts at the end.
      const caret = composer.caretEdge();
      composer.insertText(`${!caret || caret.atEnd ? transcriptSeparator(draftRef.current) : ''}${text}`);
    },
  });
  // The `@`, `/` or `#` match the composer's menu follows (TokenInput finds it
  // at the caret; chips never take part in a match).
  const [composerMatch, setComposerMatch] = useState<ComposerMatch | null>(null);
  const mention = conversation && composerMatch?.trigger === '@' ? { query: composerMatch.query } : null;
  const capability = conversation && composerMatch?.trigger === '#' ? { query: composerMatch.query } : null;
  const capabilityActive = Boolean(capability);
  // `@` opens a type menu; `@type:query` searches one type (see referenceMenu).
  // Nothing is searched until a type is chosen.
  const referenceState = mention ? referenceMenuState(mention.query) : null;
  const referenceType = referenceState?.stage === 'item' ? referenceState.type : null;
  const referenceQuery = referenceState?.stage === 'item' ? referenceState.query : '';
  // Workspace entries back the `@file:` / `@folder:` lists.
  const entryMode = referenceType === 'file' || referenceType === 'folder' ? referenceType : null;
  const [entryResults, setEntryResults] = useState<{ mode: string; query: string; items: ReferenceSuggestion[]; truncated: boolean }>(
    { mode: '', query: '', items: [], truncated: false });
  const [mentionSearchPending, setMentionSearchPending] = useState(false);
  const [expandedProcessIds, setExpandedProcessIds] = useState<Set<string>>(() => new Set());
  const [processGroupLoad, setProcessGroupLoad] = useState<Record<string, 'loading' | 'error'>>({});
  const [isDraggingAttachment, setIsDraggingAttachment] = useState(false);
  const [schedulingSend, setSchedulingSend] = useState(false);
  /** The send button's wheel: open, and whether a long press still holds it. */
  const [sendWheel, setSendWheel] = useState<{ dragging: boolean } | null>(null);
  /** Wraps the send button: the wheel fans out around it. */
  const sendButtonRef = useRef<HTMLSpanElement>(null);
  const sendWheelTrigger = useRadialMenuTrigger((dragging) => setSendWheel({ dragging }));
  const features = useFeatureModes();
  // A kanban task scheduled from the board opens here with the picker up.
  const scheduleRequested = Boolean(conversation) && session.composerScheduleRequest === conversation?.id;
  const { requestComposerSchedule } = session;
  useEffect(() => {
    if (!scheduleRequested) return;
    setSchedulingSend(true);
    requestComposerSchedule(null);
  }, [requestComposerSchedule, scheduleRequested]);
  /** Files kept for retrying a failed upload, by attachment id. */
  const uploadBlobsRef = useRef(new Map<string, Blob>());
  /** A drag that started inside the composer moves its own text. */
  const internalDragRef = useRef(false);
  // Let go of retry copies once their attachment is gone (sent or removed).
  useEffect(() => {
    const live = new Set(Object.values(session.composerAttachments).flat().map((item) => item.id));
    for (const id of uploadBlobsRef.current.keys()) if (!live.has(id)) uploadBlobsRef.current.delete(id);
  }, [session.composerAttachments]);
  const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachmentDraft | null>(null);
  const isComposingRef = useRef(false);
  useEffect(() => {
    let active = true;
    if (!entryMode || !workspace) {
      setMentionSearchPending(false);
      return () => { active = false; };
    }
    setMentionSearchPending(true);
    // The backend has no kind filter: fetch more and filter here.
    const settle = (items: ReferenceSuggestion[], truncated: boolean) => {
      if (!active) return;
      setEntryResults({ mode: entryMode, query: referenceQuery, items, truncated });
      setMentionSearchPending(false);
    };
    void session.fetchWorkspaceEntries(workspace.path, referenceQuery, TYPED_ENTRY_FETCH_LIMIT)
      .then((result) => settle(
        buildEntryReferenceSuggestions(result.entries, entryMode),
        result.entries.length >= TYPED_ENTRY_FETCH_LIMIT))
      .catch(() => settle([], false));
    return () => { active = false; };
  }, [entryMode, referenceQuery, workspace?.path, session.fetchWorkspaceEntries]);
  // `@ssh:` hosts come from the backend once and are filtered client-side;
  // the list stays cached for the mounted panel.
  const [sshHosts, setSshHosts] = useState<SshHost[] | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'ssh' || sshHosts !== null) {
      return () => { active = false; };
    }
    void session.fetchSshHosts()
      .then((result) => { if (active) setSshHosts(result.hosts); })
      .catch(() => { if (active) setSshHosts([]); });
    return () => { active = false; };
  }, [referenceType, sshHosts, session.fetchSshHosts]);
  // `@app:` lists apps on the backend host the same way. A 409 means
  // Computer Use is off and a 404 a backend without the list; both show as
  // the empty text instead of an error.
  const [hostApps, setHostApps] = useState<{ apps: HostApp[]; empty?: 'off' | 'unsupported' | 'failed' } | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'app') {
      // Off and failed are retried on the next @app:, so turning Computer
      // Use on in Settings shows the list without reopening the panel.
      if (hostApps?.empty === 'off' || hostApps?.empty === 'failed') setHostApps(null);
      return () => { active = false; };
    }
    if (hostApps !== null) {
      return () => { active = false; };
    }
    void session.fetchHostApps()
      .then((result) => { if (active) setHostApps({ apps: result.apps }); })
      .catch((error: unknown) => {
        if (!active) return;
        const status = error instanceof ConnectionError ? error.httpStatus : undefined;
        if (status !== 409 && status !== 404) console.warn('Could not list backend apps', error);
        setHostApps({ apps: [], empty: status === 409 ? 'off' : status === 404 ? 'unsupported' : 'failed' });
      });
    return () => { active = false; };
  }, [referenceType, hostApps, session.fetchHostApps]);
  // `@agent:` lists the backend's agent presets the same way; a 404 is a
  // backend without presets.
  const [agentPresets, setAgentPresets] = useState<{ presets: AgentPreset[]; empty?: 'unsupported' | 'failed' } | null>(null);
  useEffect(() => {
    let active = true;
    if (referenceType !== 'agent') {
      // A failed list is retried on the next @agent:; a fresh one also picks
      // up presets created in Settings meanwhile.
      if (agentPresets?.empty !== 'unsupported') setAgentPresets(null);
      return () => { active = false; };
    }
    if (agentPresets !== null) {
      return () => { active = false; };
    }
    void session.fetchAgentPresets()
      .then((result) => { if (active) setAgentPresets({ presets: result.presets }); })
      .catch((error: unknown) => {
        if (!active) return;
        const status = error instanceof ConnectionError ? error.httpStatus : undefined;
        if (status !== 404) console.warn('Could not list agent presets', error);
        setAgentPresets({ presets: [], empty: status === 404 ? 'unsupported' : 'failed' });
      });
    return () => { active = false; };
  }, [referenceType, agentPresets, session.fetchAgentPresets]);
  // "Custom…" in that list: the composer holds the `@agent:` text while the
  // dialog is open, and takes the chip (or null, cancelled) once it has closed
  // and given up the focus it contains.
  const [pickingAgent, setPickingAgent] = useState(false);
  const agentPickRef = useRef<{ picked: CustomAgentMention | null; settle: (chip: Omit<Token, 'id'> | null) => void } | null>(null);
  const settleAgentPick = () => {
    const pick = agentPickRef.current;
    agentPickRef.current = null;
    pick?.settle(pick.picked && referenceChip(formatCustomAgentMention(pick.picked)));
  };
  const pickCustomAgent = () => new Promise<Omit<Token, 'id'> | null>((settle) => {
    agentPickRef.current = { picked: null, settle };
    setPickingAgent(true);
  });
  useEffect(() => { if (!pickingAgent) settleAgentPick(); }, [pickingAgent]);
  // Another conversation's draft never takes the pick.
  useEffect(() => () => setPickingAgent(false), [conversation?.id]);
  const agentModelName = useCallback((agent: string, model: string) => {
    const live = session.providerModels[agent as ProviderKind];
    const models = live?.length ? live : session.v2Providers.find((item) => item.id === agent)?.models;
    return models?.find((item) => item.id === model)?.displayName || modelDisplayLabel(model, session.modelCatalog);
  }, [session.providerModels, session.v2Providers, session.modelCatalog]);
  // This conversation's rows (and runtime), from the session stores: they
  // keep their identity, and this panel does not re-render, while other
  // conversations stream.
  const conversationTimeline = useConversationTimeline(session.stores, conversation?.id);
  const conversationRuntime = useConversationRuntime(session.stores, conversation?.id);
  const agentDesktopPreferences = useAgentDesktopPreferences();
  const chatEntries = useMemo(() => sortChatEntries(conversationTimeline
    .filter((entry) => isChatTimelineEntry(entry) && !isChatReminderEntry(entry))), [conversationTimeline]);
  const items = useMemo(() => buildChatRenderItems(chatEntries), [chatEntries]);
  // Rows with Agent Calling tools, the only ones that read agent calls.
  const agentCallRowKeys = useMemo(() => new Set(items.filter(rowHasAgentCallTool).map(chatRenderItemKey)), [items]);
  const subagentRowKeys = useMemo(() => new Set(items.filter(rowHasSubagentSteps).map(chatRenderItemKey)), [items]);
  // Loaded user rows plus the prompts of the turn outline whose history is
  // not loaded, so the navigator reaches every turn of the conversation.
  const turnOutline = conversation?.id ? session.turnOutlines?.[conversation.id] : undefined;
  const chatTurns = useMemo<ChatTurn[]>(() => outlineTurns(turnOutline, items.flatMap((item) => (
    item.type === 'entry' && item.entry.kind === 'outgoing'
      ? [{ id: item.entry.id, sequence: item.entry.firstSequence ?? item.entry.sequence, preview: item.entry.subtitle.trim() }]
      : []
  ))).map((turn) => ({
    id: turn.id ?? `turn-sequence-${turn.sequence}`,
    preview: turn.preview,
    sequence: turn.sequence,
    loaded: Boolean(turn.id),
  })), [items, turnOutline]);
  const actionableIncoming = useMemo(() => latestIncomingEntryIds(chatEntries), [chatEntries]);
  const latestReplyId = useMemo(() => {
    for (let index = chatEntries.length - 1; index >= 0; index--) {
      if (actionableIncoming.has(chatEntries[index].id)) return chatEntries[index].id;
    }
    return undefined;
  }, [actionableIncoming, chatEntries]);
  const checkpointList = conversation?.id ? session.checkpointTurns[conversation.id] : undefined;
  const checkpointTurnIds = useMemo(() => new Set(checkpointList ?? []), [checkpointList]);
  const sentHistory = useMemo(() => {
    const texts: string[] = [];
    for (const entry of chatEntries) {
      if (entry.kind !== 'outgoing' || entry.subtitle === STREAMING_REPLY_PLACEHOLDER) continue;
      const text = entry.subtitle.trim();
      if (text && texts[texts.length - 1] !== text) texts.push(text);
    }
    return texts;
  }, [chatEntries]);
  const sentHistoryBrowseRef = useRef<{ conversationId: string; index: number; recalled: string } | null>(null);
  // Background tasks the agent still waits on; the calls that launched them
  // read as running.
  const runtimeBackgroundTasks = conversationRuntime?.backgroundTasks;
  // Agent calls give their tool rows a stop button.
  const agentCalls = conversationRuntime?.agentCalls ?? NO_AGENT_CALLS;
  // Subagent runs name the subagent rows folded into a trace.
  const subagentRuns = conversationRuntime?.subagents ?? NO_SUBAGENT_RUNS;
  const backgroundTasks = useMemo(() => awaitedBackgroundTasks(runtimeBackgroundTasks ?? []), [runtimeBackgroundTasks]);
  const backgroundToolIds = useMemo(() => {
    const ids = backgroundTasks.flatMap(task => task.toolUseId ? [task.toolUseId] : []);
    return ids.length ? new Set(ids) : NO_BACKGROUND_TOOLS;
  }, [backgroundTasks]);
  // Every loaded row stays mounted; only history that is not loaded yet pages
  // in, when the reader scrolls near the top.
  const oldestItemKey = items[0] ? chatRenderItemKey(items[0]) : '';
  const messagesRef = useRef<HTMLDivElement>(null);
  const [quote, setQuote] = useState<{ text: string; left: number; top: number; messageId?: string } | null>(null);
  useEffect(() => {
    const update = () => {
      const container = messagesRef.current;
      const inside = container ? selectionInside(container) : null;
      if (!inside) {
        setQuote(null);
        return;
      }
      const anchor = window.getSelection()?.anchorNode;
      const element = anchor instanceof Element ? anchor : anchor?.parentElement;
      const messageId = element?.closest('[data-message-id]')?.getAttribute('data-message-id') ?? undefined;
      setQuote({ ...inside, messageId });
    };
    const hide = () => setQuote(null);
    document.addEventListener('selectionchange', update);
    document.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('scroll', hide, true);
    };
  }, []);
  // A side chat on screen takes quotes from the main chat's selection; the
  // main chat offers that next to quoting into its own composer.
  const addQuoteRef = useRef<((quote: ChatQuote) => void) | null>(null);
  const focusedSideId = side && focused ? conversation?.id ?? '' : '';
  useEffect(() => (focusedSideId
    ? focusSideChat({ conversationId: focusedSideId, addQuote: (item) => addQuoteRef.current?.(item) })
    : undefined), [focusedSideId]);
  const focusedSideChat = useFocusedSideChat();
  const sideQuoteTarget = !side && focusedSideChat && focusedSideChat.conversationId !== conversation?.id ? focusedSideChat : null;
  const workspacePath = workspace?.path;
  const markdownComponents = useMemo<MarkdownComponents>(() => ({
    ...baseMarkdownComponents,
    a: ({ href, children, node: _node, ref: _ref, ...props }) => {
      const target = workspaceLinkTarget(href, workspacePath);
      // Loopback pages open in the Workbench browser tab (where the host has
      // one) and workspace files in the Files preview; other http(s) links
      // open outside the app (a new browser tab, or the system browser).
      const external = !target && isHttpUrl(href);
      return (
        <a
          {...props}
          href={href}
          {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          onClick={(event) => {
            if (!target) {
              // A path that resolves to nothing would navigate the app itself.
              if (!externalHref(href)) event.preventDefault();
              return;
            }
            event.preventDefault();
            if (target.kind === 'browser-url') {
              session.openPanel('Browser', { url: target.url });
            } else {
              session.openPanel('Files', { filePath: target.filePath });
            }
          }}
        >
          {children}
        </a>
      );
    },
  }), [workspacePath, session.openPanel]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const lastScrollRef = useRef({ top: 0, height: 0 });
  const [isAtBottom, setIsAtBottom] = useState(true);
  const scrollToLatest = (behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior });
  };
  const earlierHistoryStatus = conversation?.id ? session.earlierHistory?.[conversation.id] : undefined;
  /** Records where the viewport sat before an earlier-history prepend so the
   * rendered rows can be shifted back onto the same content. */
  const historyAnchorRef = useRef<{ conversationId: string; scrollHeight: number; scrollTop: number; oldestEntryId: string } | null>(null);
  /** Automatic triggers skip a conversation whose last page failed; `retry`
   * is the explicit request that fetches it again. */
  const requestEarlierHistory = (retry = false) => {
    const element = scrollRef.current;
    if (!element || !conversation || historyAnchorRef.current) return;
    const anchor = {
      conversationId: conversation.id,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      oldestEntryId: oldestItemKey,
    };
    if (retry ? !earlierHistoryStatus?.failed || earlierHistoryStatus.loading : !canAutoLoadEarlierHistory(earlierHistoryStatus)) return;
    historyAnchorRef.current = anchor;
    void session.loadEarlierHistory(conversation.id);
  };
  // The turn being read: the last user message whose top has passed a line
  // just below the viewport top (the newest one once scrolled to the bottom).
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const activeTurnFrameRef = useRef(0);
  const updateActiveTurn = () => {
    const viewport = scrollRef.current;
    const list = messagesRef.current;
    if (!viewport || !list || chatTurns.length === 0) return;
    if (atBottomRef.current) {
      setActiveTurnId(chatTurns[chatTurns.length - 1].id);
      return;
    }
    const turnIds = new Set(chatTurns.map((turn) => turn.id));
    const line = viewport.getBoundingClientRect().top + 96;
    // Above the first loaded user row the reader is still in that turn's
    // history, not in an unloaded earlier one.
    let current = (chatTurns.find((turn) => turn.loaded) ?? chatTurns[0]).id;
    for (const row of list.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const id = row.dataset.messageId ?? '';
      if (!turnIds.has(id)) continue;
      if (row.getBoundingClientRect().top > line) break;
      current = id;
    }
    setActiveTurnId(current);
  };
  const updateActiveTurnRef = useRef(updateActiveTurn);
  updateActiveTurnRef.current = updateActiveTurn;
  /** Scrolls a mounted message to the top of the viewport; false when it is not mounted. */
  const scrollMessageToTop = (id: string, behavior: ScrollBehavior = 'smooth') => {
    const viewport = scrollRef.current;
    const target = messagesRef.current?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
    if (!viewport || !target) return false;
    const offset = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollTo({ top: viewport.scrollTop + offset - 16, behavior });
    setActiveTurnId(id);
    return true;
  };
  const updateScrollPosition = () => {
    const element = scrollRef.current;
    if (!element) return;
    const previous = lastScrollRef.current;
    lastScrollRef.current = { top: element.scrollTop, height: element.scrollHeight };
    // Distance alone cannot tell a reader from the follow mode: a slow scroll
    // up stays inside the bottom band, so the next streamed event snapped it
    // back down. Any upward move by the reader leaves follow mode at once;
    // a shrinking scrollHeight clamps scrollTop without the reader moving.
    const scrolledUp = element.scrollTop < previous.top && element.scrollHeight >= previous.height;
    const atBottom = !scrolledUp && element.scrollHeight - element.scrollTop - element.clientHeight < 120;
    atBottomRef.current = atBottom;
    setIsAtBottom(atBottom);
    if (element.scrollTop < 240) requestEarlierHistory();
    // Measuring every user row on each scroll event forced a layout per
    // event; once per frame is enough for the turn navigator.
    if (!activeTurnFrameRef.current) {
      activeTurnFrameRef.current = requestAnimationFrame(() => {
        activeTurnFrameRef.current = 0;
        updateActiveTurnRef.current();
      });
    }
  };
  useLayoutEffect(() => {
    const anchor = historyAnchorRef.current;
    const element = scrollRef.current;
    if (!element) return;
    if (anchor && anchor.conversationId === conversation?.id) {
      if (oldestItemKey !== anchor.oldestEntryId) {
        // Older rows mounted above the viewport: compensate by the height they
        // added so the visible content does not move.
        historyAnchorRef.current = null;
        element.scrollTop = anchor.scrollTop + (element.scrollHeight - anchor.scrollHeight);
      } else if (!earlierHistoryStatus?.loading) {
        // The page resolved without new rows (empty or fully deduplicated).
        historyAnchorRef.current = null;
      }
    }
    // Content shorter than the viewport, or a reader already parked at the
    // top, cannot produce another scroll event: fetch from here.
    if (canAutoLoadEarlierHistory(earlierHistoryStatus)
      && (element.scrollHeight <= element.clientHeight || (!atBottomRef.current && element.scrollTop < 240))) {
      requestEarlierHistory();
    }
  }, [conversationTimeline, oldestItemKey, earlierHistoryStatus?.loading, conversation?.id]);
  useEffect(() => {
    atBottomRef.current = true;
    lastScrollRef.current = { top: 0, height: 0 };
    setIsAtBottom(true);
    historyAnchorRef.current = null;
    scrollToLatest();
  }, [conversation?.id]);
  // Following a stream reads scrollHeight, which forces a layout: commits
  // landing in the same frame share one.
  const followFrameRef = useRef(0);
  useEffect(() => {
    if (!atBottomRef.current || followFrameRef.current) return;
    followFrameRef.current = requestAnimationFrame(() => {
      followFrameRef.current = 0;
      if (atBottomRef.current) scrollToLatest();
    });
  }, [conversationTimeline]);
  useEffect(() => () => {
    // Reset as well: a pending id left behind (StrictMode replays this
    // cleanup on mount) would block every later frame.
    cancelAnimationFrame(followFrameRef.current);
    cancelAnimationFrame(activeTurnFrameRef.current);
    followFrameRef.current = 0;
    activeTurnFrameRef.current = 0;
  }, []);
  useEffect(updateActiveTurn, [chatTurns]);
  useEffect(() => {
    if (conversation?.id) void session.loadTurnOutline?.(conversation.id);
  }, [conversation?.id]);
  /** A turn picked in the navigator whose history is still loading. */
  const [revealing, setRevealing] = useState<{ conversationId: string; sequence: number } | null>(null);
  const selectTurn = (id: string) => {
    const turn = chatTurns.find((item) => item.id === id);
    if (!conversation || !turn) return;
    if (turn.loaded || !turn.sequence) {
      scrollMessageToTop(id);
      return;
    }
    const target = { conversationId: conversation.id, sequence: turn.sequence };
    // The reader leaves follow mode now: pages landing meanwhile must not
    // pull the view back to the newest message.
    atBottomRef.current = false;
    cancelAnimationFrame(followFrameRef.current);
    followFrameRef.current = 0;
    setRevealing(target);
    void session.revealTurn(target.conversationId, target.sequence).then((revealed) => {
      if (!revealed) setRevealing((current) => (current === target ? null : current));
    });
  };
  // Once the picked turn's row mounted, scroll to it.
  useEffect(() => {
    if (!revealing) return;
    if (revealing.conversationId !== conversation?.id) {
      setRevealing(null);
      return;
    }
    const turn = chatTurns.find((item) => item.sequence === revealing.sequence && item.loaded);
    if (!turn || !scrollMessageToTop(turn.id, 'auto')) return;
    setRevealing(null);
    // Rows paged in just now may still change height (folded groups,
    // Markdown) after this commit: land on the row again once they settled.
    const frame = requestAnimationFrame(() => scrollMessageToTop(turn.id, 'auto'));
    return () => cancelAnimationFrame(frame);
  }, [chatTurns, revealing, conversation?.id]);
  // Rows on screen when a conversation opens stay still; rows that arrive
  // later in a live turn blur in (see RowEntrance).
  const [entranceArmedFor, setEntranceArmedFor] = useState<string | null>(null);
  useEffect(() => {
    const id = conversation?.id;
    if (!id) return;
    const timer = window.setTimeout(() => setEntranceArmedFor(id), ENTRANCE_ARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [conversation?.id]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  if (!conversation || !workspace) {
    return (
      <EmptyState
        icon={IconChat3Line}
        title={t('chat.pickConversation')}
        description={t('chat.pickConversationHint')}
        className="h-full px-8"
      />
    );
  }

  const attachments = session.composerAttachments[conversation.id] ?? [];
  const tokenStates: Record<string, { state?: ComposerTokenState; title?: string }> = {};
  for (const item of attachments) {
    // A linked file names the original, so its capsule shows where it is.
    if (item.linked && item.uploadedPath && !item.uploadState) tokenStates[attachmentToken(item)] = { title: item.uploadedPath };
    if (!item.uploadState) continue;
    tokenStates[attachmentToken(item)] = item.uploadState === 'uploading'
      ? { state: 'uploading', title: t('chat.uploading', { name: item.name }) }
      : { state: 'failed', title: uploadBlobsRef.current.has(item.id) ? t('chat.uploadFailedRetry', { name: item.name, error: item.uploadError ?? '' }) : item.uploadError };
  }
  const currentProvider = isV2Conversation(conversation) ? conversation.provider || '' : '';
  const agentProvider = conversation.provider || '';
  // `/` opens only at the very start of the draft (TokenInput's "start" boundary).
  const slashQuery = composerMatch?.trigger === '/' ? composerMatch.query : null;
  // Pi reads its session's own catalog (extensions add commands); other
  // agents use the backend's per-provider list.
  const commandCatalog = currentProvider === 'pi' ? session.getProviderCommandCatalog(conversation.id) : undefined;
  const liveCommands = currentProvider === 'pi'
    ? (commandCatalog?.status === 'ready' ? commandCatalog.commands : [])
    : currentProvider ? (session.providerCommands[currentProvider as ProviderKind] ?? []) : [];
  const providerSlashCatalog = liveCommands.length > 0
    ? liveCommands.map((item) => ({
      command: `/${item.name}`,
      title: item.name,
      description: `${item.description || `${item.source} command`}${currentProvider === 'pi' ? ` · ${piCommandCompatibility(item).label}` : ''}`,
      category: 'context' as const,
    }))
    : currentProvider === 'pi' ? [] : SLASH_COMMANDS;
  // The backend refuses to compact a private conversation.
  const canCompact = session.v2Providers.find(item => item.id === currentProvider)?.capabilities.controlActions?.includes('compact') === true
    && !isPrivateConversation(conversation);
  const slashCatalog = currentProvider === 'pi' ? [...providerSlashCatalog, ...piTodexCommands] : [
    ...(canCompact ? [{ command: '/compact', title: t('chat.compactTitle'), description: t('chat.compactDescription'), category: 'thread' as const }] : []),
    // The synthetic /compact item already covers the catalog entry when the
    // provider offers a native control action; otherwise keep the catalog's.
    // A private conversation offers no /compact at all.
    ...providerSlashCatalog.filter(item => !(canCompact || isPrivateConversation(conversation)) || canonicalSlashCommand(item.command) !== '/compact'),
  ];
  // Read when a pick happens; the run state is declared further down.
  const compactBlocked = () => thinking || executionUnknown || submissionStatus === 'sending' || compaction?.status === 'running';
  /** A picked command becomes the draft's leading chip; `/compact` runs at once. */
  const chooseSlashCommand = (command: string) => {
    if (command === '/compact' && currentProvider !== 'pi') {
      if (compactBlocked()) return null;
      session.sendSlashCommand(command, conversation.id);
      session.setConversationChatDraft(conversation.id, '');
      return null;
    }
    return commandChip(command);
  };
  // The query is the command word after `/`; Pi's `/todex <command>` items
  // match on their first word, so `/todex` lists them all.
  const slashSuggestions = slashQuery === null ? []
    : slashCatalog.filter(item => currentProvider === 'pi'
      ? item.command.startsWith(`/${slashQuery}`)
      : canonicalSlashCommand(item.command).startsWith(canonicalSlashCommand(`/${slashQuery}`)));
  // The conversation's own provider catalog leads the `#` list; the rest follow.
  const capabilityProviderOrder: ProviderKind[] = currentProvider
    ? [currentProvider as ProviderKind, ...session.v2Providers.map(item => item.id).filter(id => id !== currentProvider)]
    : session.v2Providers.map(item => item.id);
  const selectedSkillAttachments = session.selectedSkills[conversation.id] ?? [];
  const isSkillAttached = (skill: SkillCatalogDescriptor) =>
    selectedSkillAttachments.some(item => item.resourceId === skill.resourceId || (item.name === skill.name && item.path === skill.source));
  const capabilitySuggestions = capabilityActive && capability
    ? buildCapabilitySuggestions(session.capabilityCatalogs, capabilityProviderOrder, capability.query, { isSkillAttached })
    : [];
  const capabilityLoading = capabilityActive && capabilityCatalogsPending(session.capabilityCatalogs, capabilityProviderOrder);
  const capabilityDescription = (item: CapabilitySuggestion) => item.kind === 'skill'
    ? `Skill${item.attached ? ` · ${t('chat.capabilityAttached')}` : ''}${item.description ? ` · ${item.description}` : ''}`
    : `MCP${item.description ? ` · ${item.description}` : ''}`;
  const entryRows = entryMode && entryResults.mode === entryMode && entryResults.query === referenceQuery ? entryResults.items : [];
  const referenceSuggestions: ReferenceSuggestion[] = !referenceState ? []
    : referenceState.stage === 'type'
      ? buildReferenceTypeSuggestions(referenceState.prefix, (type) => t(REFERENCE_TYPE_KEYS[type]))
      : referenceType === 'chat'
        ? buildChatReferenceSuggestions(referenceQuery, session.conversations.filter((item) => isListedConversation(item) && !isPrivateConversation(item)), conversation.workspaceId, conversation.id, t('chat.newConversation'))
        : referenceType === 'skill' || referenceType === 'mcp'
          ? buildCapabilityReferenceSuggestions(
            buildCapabilitySuggestions(session.capabilityCatalogs, capabilityProviderOrder, referenceQuery, { limit: 100, isSkillAttached }),
            referenceType)
          : referenceType === 'ssh'
            ? buildSshReferenceSuggestions(referenceQuery, sshHosts ?? [])
            : referenceType === 'app'
              ? buildAppReferenceSuggestions(referenceQuery, hostApps?.apps ?? [],
                (app) => (app.running ? `${app.id} · ${t('chat.appRunning')}` : app.id))
              : referenceType === 'agent'
                ? buildAgentReferenceSuggestions(referenceQuery, agentPresets?.presets ?? [])
                : entryRows;
  const referenceEmptyText = referenceState?.stage === 'type' ? t('chat.noReferenceTypes')
    : referenceType === 'chat' ? t('chat.noChatSuggestions')
    : referenceType === 'skill' || referenceType === 'mcp'
      ? (capabilityCatalogsPending(session.capabilityCatalogs, capabilityProviderOrder) ? t('chat.loadingCapabilities') : t('chat.noCapabilities'))
      : referenceType === 'ssh'
        ? (sshHosts === null ? t('chat.loadingSshHosts') : t('chat.noSshSuggestions'))
        : referenceType === 'app'
          ? (hostApps === null ? t('chat.loadingApps')
            : hostApps.empty === 'off' ? t('chat.appsComputerUseOff')
              : hostApps.empty === 'unsupported' ? t('chat.appsUnsupported')
                : hostApps.empty === 'failed' ? t('chat.appsLoadFailed') : t('chat.noAppSuggestions'))
        : referenceType === 'agent'
          ? (agentPresets === null ? t('chat.loadingAgentPresets')
            : agentPresets.empty === 'unsupported' ? t('chat.agentPresetsUnsupported')
              : agentPresets.empty === 'failed' ? t('chat.agentPresetsLoadFailed')
                : agentPresets.presets.length ? t('chat.noAgentSuggestions') : t('chat.noAgentPresets'))
        : mentionSearchPending ? t('chat.searchingFiles')
        : referenceType === 'folder' ? t('chat.noFolderSuggestions') : t('chat.noFileSuggestions');
  /** Shared by the `#` list and `@skill:` / `@mcp:`: what replaces the trigger text. */
  const applyCapabilitySuggestion = (item: CapabilitySuggestion) => {
    if (item.kind === 'skill') {
      // Attaching produces the same chip the capability manager creates, so
      // the trigger text (`#name`, `@skill:name`) is dropped instead of sent.
      session.toggleCatalogSkill(conversation.id, item.skill, item.provider);
      return null;
    }
    return capabilityChip(`#${item.name}`);
  };
  // Up/Down recall this conversation's earlier messages, shell style: browsing
  // starts from an empty composer and lasts until the recalled text is edited.
  const browsingHistory = sentHistoryBrowseRef.current?.conversationId === conversation.id
    && sentHistoryBrowseRef.current.recalled === draft;
  const handleHistoryKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (isComposingRef.current || isImeCompositionKey(event) || readOnly) return;
    const browse = browsingHistory ? sentHistoryBrowseRef.current : null;
    if (!browse && draft.trim()) return;
    // Inside a recalled multi-line message the arrows still move the caret
    // until it reaches either end.
    const edge = composerRef.current?.caretEdge();
    if (browse && !(edge && (edge.atStart || edge.atEnd))) return;
    const index = (browse ? browse.index : sentHistory.length) + (event.key === 'ArrowUp' ? -1 : 1);
    if (index < 0 || (!browse && event.key === 'ArrowDown')) return;
    event.preventDefault();
    const next = sentHistory[index] ?? '';
    sentHistoryBrowseRef.current = index < sentHistory.length
      ? { conversationId: conversation.id, index, recalled: next }
      : null;
    session.setConversationChatDraft(conversation.id, next);
    composerRef.current?.focus('end');
  };
  const handleComposerKeyDown = (event: KeyboardEvent) => {
    // An open menu keeps the arrows (TokenInput moves its highlight).
    if (event.defaultPrevented || (composerMatch && !browsingHistory)) return;
    handleHistoryKeyDown(event);
  };
  const thinking = session.thinkingConversations[conversation.id] === true;
  const submissionStatus = session.submissionStatusByConversation[conversation.id];
  const executionUnknown = submissionStatus === 'unknown';
  // Legacy plaintext history (stored before history became end-to-end
  // encrypted) and retired local Codex history: viewable, exportable,
  // archivable and deletable, nothing else.
  const readOnly = isReadOnlyConversation(conversation);
  const runtime = conversationRuntime;
  const sessionPermissionIds = new Set((runtime?.pendingPermissions ?? []).filter(item => item.scope === 'session').map(item => item.id));
  const pendingPermissionIds = new Set((runtime?.pendingPermissions ?? []).map(item => item.id));
  const permissionRequests = session.pendingRequests.filter(item => item.requestId && pendingPermissionIds.has(item.requestId));
  const compaction = session.compactionByConversation[conversation.id];
  const latestProcessGroupId = activeChatProcessId(items, runtime?.activeTurnId || session.turnIds[conversation.id]);
  // The agent has stopped answering and only waits on provider background
  // tasks (e.g. a CI watcher), within its turn or after it completed.
  const backgroundTaskCount = backgroundTasks.length;
  // Once the agent has replied after its last steps, the live status moves
  // below that reply instead of staying on the finished group above it.
  const lastItem = items[items.length - 1];
  const showTrailingStatus = (backgroundTaskCount > 0 || (thinking && !latestProcessGroupId)) && items.length > 0
    && !(lastItem?.type === 'entry' && lastItem.entry.subtitle === STREAMING_REPLY_PLACEHOLDER);
  // A trailing reply whose turn is still running is unfinished: hide its
  // copy/fork/usage actions until the turn settles. A newer outgoing entry
  // means the last reply already belongs to a completed turn.
  const runActive = thinking || executionUnknown || submissionStatus === 'sending' || compaction?.status === 'running';
  let pendingReplyId: string | undefined;
  if (runActive) {
    for (let index = chatEntries.length - 1; index >= 0; index -= 1) {
      const candidate = chatEntries[index];
      if (candidate.kind === 'incoming') {
        pendingReplyId = candidate.id;
        break;
      }
      if (candidate.kind === 'outgoing') break;
    }
  }
  const canSwitchAgent = canSwitchConversationAgent(conversation, {
    timeline: conversationTimeline,
    thinking,
  });
  const agentLabel = agentProvider
    ? providerDisplayName(agentProvider, 'Agent')
    : 'Agent';
  // A container also offers the agents it installs on the conversation's first send.
  const installableProviders = session.installableProvidersByBackend[session.activeBackendConnectionId] ?? [];
  const availableProviders = session.v2Providers.filter((item) => item.available || installableProviders.includes(item.id));
  const preparing = session.preparingByConversation[conversation.id];
  const providerDescriptor = session.v2Providers.find((item) => item.id === currentProvider);
  // Once the turn ended, only background tasks keep the agent working.
  const canStopBackgroundTasks = !thinking && !readOnly && backgroundTaskCount > 0
    && providerDescriptor?.capabilities.backgroundTaskStop === true;
  const liveProviderModels = session.providerModels[currentProvider as ProviderKind];
  const providerModels = liveProviderModels?.length ? liveProviderModels : providerDescriptor?.models ?? [];
  const permissionConfig = conversationPermissionCapabilities(conversation, session.v2Providers);
  // Smart work mode: the phase's model and effort come from its setting.
  const smartAvailable = smartWorkModeAvailable(currentProvider, permissionConfig);
  const smartPhase = conversation.mode === 'smart' && smartAvailable ? conversation.smartPhase ?? 'plan' : null;
  const smartStage = smartPhase ? resolveSmartStage(session.smartWorkMode[smartPhase], providerModels) : null;
  // What approving a smart conversation's plan switches to.
  const smartExecuteStage = smartPhase === 'plan' ? resolveSmartStage(session.smartWorkMode.execute, providerModels) : null;
  const currentModel = smartStage?.model || conversation.model || providerModels.find((item) => item.isDefault)?.id || (currentProvider === 'codex' ? workspace.model || session.settings.defaultModel : '');
  const currentModelDescriptor = providerModels.find((item) => item.id === currentModel);
  const supportedReasoningEfforts = currentModelDescriptor?.supportedReasoningEfforts ?? [];
  // An unset Pi/agent effort is meaningful: let the provider apply its own default.
  const currentReasoningEffort = smartStage ? smartStage.reasoningEffort : conversation.reasoningEffort ?? null;
  const displayedReasoningEffort = currentReasoningEffort
    ?? currentModelDescriptor?.defaultReasoningEffort
    ?? (supportedReasoningEfforts.includes('medium') ? 'medium' : supportedReasoningEfforts[0])
    ?? null;
  const reasoningIndex = Math.max(0, supportedReasoningEfforts.indexOf(displayedReasoningEffort ?? ''));
  const displayedEffortLevel = normalizeReasoningEffort(displayedReasoningEffort) ?? undefined;
  const contextUsage = session.contextUsageByConversation[conversation.id];
  const contextModelId = contextUsage?.model || currentModel;
  const currentContextWindow = contextUsage?.contextWindow
    ?? providerModels.find((item) => item.id === contextModelId || item.id.endsWith(`/${contextModelId}`))?.contextWindow;
  // Client menu order, limited to the modes the agent declares.
  const permissionModes = PERMISSION_MODES.filter((mode) => permissionConfig?.modes?.includes(mode));
  // Smart execution always runs with auto-approval.
  const currentPermission = smartPhase === 'execute' ? SMART_EXECUTE_PERMISSION : session.resolvePermissionMode(conversation, workspace);
  const fixedPermission = permissionModes.length === 1;
  const canChoosePermission = permissionModes.length > 0;
  const permissionHint = smartPhase === 'execute' ? t('chat.smartPermissionHint')
    : agentProvider === 'pi' ? t('chat.permissionHintPi')
    : !canChoosePermission ? t('chat.permissionHintUnavailable')
      : !currentPermission ? t('chat.permissionHintReselect')
        : t('chat.permissionHintApply');

  const openAttachmentSource = (item: ComposerAttachmentDraft) => {
    setPreviewAttachment(null);
    if (item.path) {
      session.openPanel('Files', { filePath: item.path });
      return;
    }
    if (item.messageId) {
      messagesRef.current
        ?.querySelector(`[data-message-id="${CSS.escape(item.messageId)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  /** Quoted text goes into this composer as a reference capsule. */
  const addQuoteToComposer = ({ text, messageId }: ChatQuote) => {
    const existing = session.composerAttachments[conversation.id] ?? [];
    const name = uniqueAttachmentName(t('chat.quoteName'), existing, draft);
    session.setConversationAttachments(conversation.id, (current) => [...current, {
      id: attachmentId(), kind: 'reference', name, mimeType: 'text/plain',
      sizeBytes: new TextEncoder().encode(text).length, dataUrl: '',
      textContent: text, source: 'message',
      ...(messageId ? { messageId } : {}),
    }]);
    insertAttachmentTokens([referenceToken(name)]);
  };
  addQuoteRef.current = addQuoteToComposer;
  /** Hands the selection to a composer (this one or the focused side
   * chat's) and clears it. */
  const sendQuote = (add: (quote: ChatQuote) => void) => {
    if (!quote) return;
    add({ text: quote.text, ...(quote.messageId ? { messageId: quote.messageId } : {}) });
    window.getSelection()?.removeAllRanges();
    setQuote(null);
    toast.success(t('chat.quoteAdded'));
  };

  /** Capsule tokens go in at the caret (the end when the composer is unfocused), as chips. */
  const insertAttachmentTokens = (tokens: string[]) => {
    if (!tokens.length) return;
    const composer = composerRef.current;
    if (!composer) {
      session.setConversationChatDraft(conversation.id, (current) => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${tokens.join(' ')}`);
      return;
    }
    composer.insertText(tokens.join(' '));
  };

  /** What an `@` pick puts in place of its trigger text: a chip, text that
   * steps into a sub-list (`@file:`, a folder), or nothing when it acts. */
  const applyReferenceSuggestion = (item: ReferenceSuggestion) => {
    const { action } = item;
    if (action.kind === 'conversation') {
      void attachConversationMention(action.conversationId, action.title);
      return null;
    }
    if (action.kind === 'capability') return applyCapabilitySuggestion(action.item);
    // A finished pick ends in a space; anything else keeps the menu going.
    return action.text.endsWith(' ') ? referenceChip(action.text) : action.text;
  };

  /** `@chat:` exports the picked conversation as Markdown and attaches it as
   * a file capsule in place of the trigger text. */
  const attachConversationMention = async (referencedId: string, title: string) => {
    const conversationId = conversation.id;
    if (attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }
    let markdown: string;
    try {
      markdown = await session.exportConversationMarkdown(referencedId, MAX_COMPOSER_TEXT_BYTES);
    } catch (error) {
      toast.danger(t('chat.chatMentionFailed'), { description: error instanceof Error ? error.message : String(error) });
      return;
    }
    const stillActive = conversationIdRef.current === conversationId;
    const currentDraft = stillActive ? draftRef.current : (session.chatDrafts[conversationId] ?? '');
    const attachment: ComposerAttachmentDraft = {
      id: attachmentId(),
      kind: 'file',
      // Every attachment is a token in the draft, so the live draft catches name clashes.
      name: uniqueAttachmentName(`${tokenSafeName(title).trim() || 'conversation'}.md`, session.composerAttachments[conversationId] ?? [], currentDraft),
      mimeType: 'text/markdown',
      sizeBytes: new TextEncoder().encode(markdown).length,
      dataUrl: '',
      textContent: markdown,
      source: 'file',
    };
    session.setConversationAttachments(conversationId, (current) => [...current, attachment]);
    if (stillActive) insertAttachmentTokens([attachmentToken(attachment)]);
    else session.setConversationChatDraft(conversationId, (current) => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${attachmentToken(attachment)}`);
    toast.success(t('chat.chatMentionAdded'));
  };

  const patchAttachment = (conversationId: string, id: string, patch: Partial<ComposerAttachmentDraft>) => {
    session.setConversationAttachments(conversationId, (current) =>
      current.some((entry) => entry.id === id)
        ? current.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)
        : current);
  };

  /** Uploads an attachment to the backend; the prompt then names the stored
   * path. A file on disk that a backend on this machine can read is linked
   * in place instead of copied. A backend without `/v2/uploads` gets the
   * content inline instead, when it is an image or text file small enough
   * for that. */
  const uploadAttachment = async (conversationId: string, attachment: ComposerAttachmentDraft, blob: Blob) => {
    uploadBlobsRef.current.set(attachment.id, blob);
    patchAttachment(conversationId, attachment.id, { uploadState: 'uploading', uploadError: undefined, uploadedPath: undefined, linked: undefined });
    try {
      const stored = await session.uploadComposerFile(conversationId, attachment.name, blob, diskPath(blob));
      uploadBlobsRef.current.delete(attachment.id);
      patchAttachment(conversationId, attachment.id, {
        uploadState: undefined,
        uploadedPath: stored.path,
        sizeBytes: stored.sizeBytes,
        linked: stored.linked || undefined,
      });
    } catch (error) {
      if (isPromptUploadUnsupported(error)) {
        const inline = await inlineAttachmentContent(attachment, blob);
        if (inline) {
          uploadBlobsRef.current.delete(attachment.id);
          patchAttachment(conversationId, attachment.id, { uploadState: undefined, ...inline });
          return;
        }
        // Retrying cannot help until the backend is updated.
        uploadBlobsRef.current.delete(attachment.id);
        patchAttachment(conversationId, attachment.id, { uploadState: 'failed', uploadError: t('chat.uploadUnsupported') });
        return;
      }
      patchAttachment(conversationId, attachment.id, {
        uploadState: 'failed',
        uploadError: error instanceof ConnectionError ? error.userMessage : error instanceof Error ? error.message : String(error),
      });
    }
  };

  const addBrowserFiles = async (files: File[], source: 'clipboard' | 'file' = 'file') => {
    const conversationId = conversation.id;
    const remaining = MAX_COMPOSER_ATTACHMENTS - attachments.length;
    if (remaining <= 0) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }
    const nextAttachments: { attachment: ComposerAttachmentDraft; file: File }[] = [];
    let reachedLimit = false;
    for (const [index, file] of files.entries()) {
      if (nextAttachments.length >= remaining) {
        reachedLimit = true;
        break;
      }
      try {
        // A file on disk may be linked in place, with no size limit; if it
        // has to be uploaded after all, the upload reports the limit.
        if (file.size > PROMPT_UPLOAD_MAX_BYTES && !diskPath(file)) throw new Error(t('chat.uploadTooLarge', { name: file.name }));
        const mimeType = file.type || inferMimeType(file.name);
        const image = isImageMimeType(mimeType);
        const name = uniqueAttachmentName(
          attachmentName(file, index, mimeType, source),
          [...attachments, ...nextAttachments.map((item) => item.attachment)],
          draft,
        );
        const previewImage = isSupportedComposerImage(mimeType) && file.size <= MAX_COMPOSER_IMAGE_BYTES;
        const previewText = !image && isTextFile(file) && file.size <= MAX_COMPOSER_TEXT_BYTES;
        nextAttachments.push({
          file,
          attachment: {
            id: attachmentId(),
            kind: image ? 'image' : 'file',
            name,
            mimeType,
            sizeBytes: file.size,
            dataUrl: previewImage ? await readFileAsDataUrl(file) : '',
            textContent: previewText ? await file.text() : undefined,
            source,
            uploadState: 'uploading',
          },
        });
      } catch (error) {
        toast.danger(error instanceof Error ? error.message : t('chat.attachmentReadFailed'));
      }
    }
    if (nextAttachments.length > 0) {
      session.setConversationAttachments(conversationId, (current) => [
        ...current,
        ...nextAttachments.map((item) => item.attachment),
      ].slice(0, MAX_COMPOSER_ATTACHMENTS));
      // Every attachment lives in the draft as a capsule token, exactly like a quote.
      insertAttachmentTokens(nextAttachments.map((item) => attachmentToken(item.attachment)));
      for (const { attachment, file } of nextAttachments) void uploadAttachment(conversationId, attachment, file);
    }
    if (reachedLimit) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
    }
  };

  /** Short single-line text is typed in as is; longer text becomes a text
   * capsule, and text beyond the capsule limit is uploaded as a Markdown
   * file. Returns true when the text was taken as an attachment. */
  const addPastedText = (text: string): boolean => {
    // Copied capsules paste back as capsules (the editor rebuilds them).
    if (composerTokenPattern('').test(text)) return false;
    const disposition = pastedTextDisposition(text);
    if (disposition === 'inline') return false;
    if (attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return true;
    }
    const conversationId = conversation.id;
    const blob = new Blob([text], { type: 'text/markdown' });
    if (blob.size > PROMPT_UPLOAD_MAX_BYTES) {
      toast.danger(t('chat.uploadTooLarge', { name: t('chat.pastedTextName') }));
      return true;
    }
    const capsule = disposition === 'capsule';
    const attachment: ComposerAttachmentDraft = {
      id: attachmentId(),
      kind: capsule ? 'text' : 'file',
      name: uniqueAttachmentName(capsule ? t('chat.pastedTextName') : `${t('chat.pastedTextName')}.md`, attachments, draft),
      mimeType: capsule ? 'text/plain' : 'text/markdown',
      sizeBytes: blob.size,
      dataUrl: '',
      textContent: capsule || blob.size <= MAX_COMPOSER_TEXT_BYTES ? text : undefined,
      source: 'clipboard',
      ...(capsule ? {} : { uploadState: 'uploading' as const }),
    };
    session.setConversationAttachments(conversationId, (current) => [...current, attachment]);
    insertAttachmentTokens([attachmentToken(attachment)]);
    if (!capsule) void uploadAttachment(conversationId, attachment, blob);
    return true;
  };

  /** Saving an edited text attachment: an uploaded file is uploaded again, and
   * a text capsule that outgrew the capsule limit turns into a Markdown file. */
  const saveAttachmentText = (item: ComposerAttachmentDraft, text: string) => {
    const conversationId = conversation.id;
    const sizeBytes = new TextEncoder().encode(text).length;
    if (item.kind === 'text' && pastedTextDisposition(text) === 'file') {
      const name = uniqueAttachmentName(`${t('chat.pastedTextName')}.md`, attachments, draft);
      const next: ComposerAttachmentDraft = { ...item, kind: 'file', name, mimeType: 'text/markdown', textContent: text, sizeBytes };
      session.setConversationAttachments(conversationId, (current) => current.map((entry) => entry.id === item.id ? next : entry));
      session.setConversationChatDraft(conversationId, (current) => current.replace(attachmentToken(item), attachmentToken(next)));
      void uploadAttachment(conversationId, next, new Blob([text], { type: 'text/markdown' }));
      return;
    }
    patchAttachment(conversationId, item.id, { textContent: text, sizeBytes });
    if (item.kind !== 'text' && item.kind !== 'reference' && (item.uploadedPath || item.uploadState)) {
      void uploadAttachment(conversationId, { ...item, textContent: text, sizeBytes }, new Blob([text], { type: item.mimeType || 'text/plain' }));
    }
  };

  /** Expanding a text capsule puts its (possibly edited) text back into the
   * draft where the capsule was, so it can be edited inline; dropping the
   * token also drops the attachment. */
  const expandAttachmentText = (item: ComposerAttachmentDraft, text: string) => {
    const conversationId = conversation.id;
    session.setConversationChatDraft(conversationId, (current) => current.replace(attachmentToken(item), () => text));
    session.setConversationAttachments(conversationId, (current) => current.filter((entry) => entry.id !== item.id));
  };

  const retryAttachmentUpload = (item: ComposerAttachmentDraft): boolean => {
    const blob = uploadBlobsRef.current.get(item.id);
    if (item.uploadState !== 'failed' || !blob) return false;
    void uploadAttachment(conversation.id, item, blob);
    return true;
  };

  // The composer's menus. Each list is already narrowed to its query here, so
  // TokenInput shows it as is; a pick returns what replaces the trigger text.
  const composerTriggers: TokenTrigger<ComposerSuggestion>[] = [
    {
      char: '@',
      type: 'reference',
      title: t('chat.referenceSuggestions'),
      // Paths, `type:` prefixes and quoted agent names: anything up to whitespace.
      pattern: /[^\s@]/u,
      maxLength: 200,
      filter: matchesAlready,
      emptyState: referenceEmptyText,
      items: [
        ...referenceSuggestions.map((item): ComposerSuggestion => ({
          id: item.id,
          label: item.label,
          description: item.action.kind === 'capability' ? capabilityDescription(item.action.item) : item.description,
          pick: () => applyReferenceSuggestion(item),
        })),
        ...(referenceType === 'folder' && entryResults.truncated
          ? [{ id: 'folder-search-hint', label: t('chat.folderSearchHint'), isDisabled: true, pick: () => null }]
          : []),
        // Last, whatever the query: an agent put together on the spot.
        ...(referenceType === 'agent' && agentPresets && agentPresets.empty !== 'unsupported'
          ? [{
            id: 'agent-custom',
            label: t('chat.customAgent'),
            description: t(agentPresets.empty === 'failed' ? 'chat.agentPresetsLoadFailed' : 'chat.customAgentHint'),
            pick: pickCustomAgent,
          }]
          : []),
      ],
      onChoose: (item) => item.pick(),
    },
    {
      char: '#',
      type: 'capability',
      title: t('chat.capabilitySuggestions'),
      pattern: /[^\s@#]/u,
      maxLength: 200,
      filter: matchesAlready,
      emptyState: capabilityLoading ? t('chat.loadingCapabilities') : t('chat.noCapabilities'),
      items: capabilitySuggestions.map((item): ComposerSuggestion => ({
        id: item.id,
        label: `#${item.name}`,
        description: capabilityDescription(item),
        pick: () => applyCapabilitySuggestion(item),
      })),
      onChoose: (item) => item.pick(),
    },
    {
      char: '/',
      type: 'command',
      title: t('chat.commandSuggestions'),
      boundary: 'start',
      pattern: /[^\s]/u,
      filter: matchesAlready,
      tone: 'accent',
      items: slashSuggestions.map((item): ComposerSuggestion => ({
        id: item.command,
        label: item.command,
        description: item.description,
        isDisabled: currentProvider !== 'pi' && item.command === '/compact' && compactBlocked(),
        pick: () => chooseSlashCommand(item.command),
      })),
      onChoose: (item) => item.pick(),
    },
  ];

  const sendMode = session.composerSendModes[conversation.id];
  const submitComposer = () => {
    if (!conversation) return;
    if (readOnly || executionUnknown || submissionStatus === 'sending') return;
    if (currentProvider !== 'pi' && draft.trim().startsWith('/')) {
      session.sendSlashCommand(draft, conversation.id);
    } else if (sendMode?.kind === 'schedule') {
      // Set on the wheel; sending is what applies it.
      const conversationId = conversation.id;
      void session.scheduleChat(conversationId, sendMode.at).then((sent) => {
        if (sent) session.setComposerSendMode(conversationId, null);
      });
    } else if (sendMode?.kind === 'private') {
      void session.sendPrivateChat(conversation.id);
    } else {
      session.submitChat(conversation.id);
    }
  };

  // Rows mounting while a turn runs blur in; history reveals and prepends stay still.
  const animateEntrance = entranceArmedFor === conversation.id && runActive && !historyAnchorRef.current;
  // A private send cannot take attachments uploaded outside its conversation.
  const attachDisabled = readOnly || executionUnknown || attachments.length >= MAX_COMPOSER_ATTACHMENTS || sendMode?.kind === 'private';
  /** A drag of files from outside the composer that may become attachments. */
  const acceptsFileDrag = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes('Files') && !internalDragRef.current && !readOnly && !executionUnknown && sendMode?.kind !== 'private';
  /** Takes dropped files as attachments; false when the drop carried none. */
  const dropAttachmentFiles = (event: DragEvent<HTMLElement>): boolean => {
    const files = droppedFiles(event.dataTransfer);
    if (files.files.length === 0 && files.folders === 0) return false;
    event.preventDefault();
    if (files.folders > 0) toast.danger(t('chat.folderUnsupported'));
    if (files.files.length > 0) void addBrowserFiles(files.files);
    return true;
  };
  const canSend = !readOnly && !executionUnknown && submissionStatus !== 'sending'
    && Boolean(draft.trim() || attachments.length > 0 || selectedSkillAttachments.length > 0);
  // The send button's wheel sets how the next message goes; sending applies
  // it. Scheduled send keeps this conversation's agent, model and modes; a
  // private send starts a private conversation with them. The two exclude
  // each other (a private conversation cannot be scheduled).
  const isPrivate = isPrivateConversation(conversation);
  const sendWheelItems: RadialMenuItem[] = [
    ...(features.scheduledConversations !== 'off' && !isPrivate ? [{
      id: 'schedule',
      label: t('schedule.send'),
      icon: IconTimerLine,
      description: t('sendWheel.scheduleHint'),
      disabledReason: !providerSupportsScheduledConversations(session.v2Providers, currentProvider) ? t('sess.scheduleNeedsUpgrade')
        : activeConversationSchedule(conversation) ? t('sendWheel.alreadyScheduled') : undefined,
      selected: sendMode?.kind === 'schedule',
    }] : []),
    ...(!isPrivate ? [{
      id: 'private',
      label: t('sendWheel.private'),
      icon: IconSpyLine,
      description: t('sendWheel.privateHint'),
      disabledReason: session.privateSendUnavailable(conversation.id) || undefined,
      selected: sendMode?.kind === 'private',
    }] : []),
  ];
  const canOpenSendWheel = !readOnly && sendWheelItems.length > 0;
  const sendModeLabel = sendMode?.kind === 'schedule'
    ? t('sendWheel.scheduledFor', { at: formatResetInstant(Date.parse(sendMode.at)) })
    : sendMode?.kind === 'private' ? t('sendWheel.privateSet') : '';
  const effortClass = displayedEffortLevel ? EFFORT_TEXT[displayedEffortLevel] : undefined;
  const modelTrigger = (
    <>
      <IconBrainLine aria-hidden className={cx(COMPOSER_CONTROL_ICON, effortClass ?? (displayedReasoningEffort ? 'text-text-accent' : undefined))} />
      <span className="composer-control__text">{currentModelDescriptor?.displayName || modelDisplayLabel(currentModel, session.modelCatalog)}</span>
      {displayedReasoningEffort ? (
        <span className={cx('composer-control__effort text-caption-1-semibold', effortClass ?? 'text-text-accent')}>
          · {reasoningEffortLabel(displayedReasoningEffort)}
        </span>
      ) : null}
    </>
  );
  const focusComposerFromPadding = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) {
      event.preventDefault();
      composerRef.current?.focus();
    }
  };

  return (
    <AgentModelNameContext value={agentModelName}>
    <div
      className="relative flex h-full min-h-0 flex-col"
      // Files dropped anywhere on the conversation become attachments, not
      // only on the composer card.
      onDragEnter={(event) => {
        if (!acceptsFileDrag(event)) return;
        event.preventDefault();
        setIsDraggingAttachment(true);
      }}
      onDragOver={(event) => {
        if (!acceptsFileDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setIsDraggingAttachment(true);
      }}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget;
        if (!nextTarget || !event.currentTarget.contains(nextTarget as Node)) setIsDraggingAttachment(false);
      }}
      onDrop={(event) => {
        // The composer card took it already (or it was text dropped there).
        if (event.defaultPrevented) return;
        setIsDraggingAttachment(false);
        if (!internalDragRef.current) dropAttachmentFiles(event);
      }}
    >
      <div className="@container relative min-h-0 flex-1">
        <ScrollArea
          viewportRef={scrollRef}
          onScroll={updateScrollPosition}
          surface="secondary"
          className="h-full"
          contentClassName={side ? 'px-3 py-3' : 'px-5 py-5'}
        >
        <div ref={messagesRef} className="mx-auto flex max-w-2xl flex-col gap-3">
          {readOnly ? <Alert status="warning" description={t(conversation.legacyCodex ? 'history.legacyCodexBanner' : 'history.readOnlyBanner')} /> : null}
          {earlierHistoryStatus?.loading ? (
            <p className="flex items-center justify-center gap-2 py-2 text-caption-1-regular text-text-tertiary" role="status">
              <Spinner size="xs" />
              {t('chat.loadingEarlier')}
            </p>
          ) : earlierHistoryStatus?.failed ? (
            <div className="flex items-center justify-center gap-2 py-1" role="alert">
              <p className="text-caption-1-regular text-text-error-primary">{t('chat.loadEarlierFailed')}</p>
              <Button size="xs" variant="secondary" onClick={() => requestEarlierHistory(true)}>
                {t('chat.retry')}
              </Button>
            </div>
          ) : earlierHistoryStatus?.capped ? (
            <p className="py-2 text-center text-caption-1-regular text-text-tertiary" role="status">{t('chat.earlierHistoryCapped')}</p>
          ) : earlierHistoryStatus?.hasMore ? (
            <div className="flex justify-center py-1">
              <Button size="xs" variant="secondary" onClick={() => requestEarlierHistory()}>
                {t('chat.loadEarlier')}
              </Button>
            </div>
          ) : null}
          {items.length === 0 && !thinking && session.openStatusByConversation[conversation.id] === 'failed' ? (
            <div className="flex flex-col items-center gap-2 py-16" role="alert">
              <p className="text-body-regular text-text-error-primary">{t('chat.openHistoryFailed')}</p>
              <Button size="small" variant="secondary" onClick={() => { void session.recoverConversation(conversation.id); }}>
                {t('chat.retry')}
              </Button>
            </div>
          ) : items.length === 0 ? (
            thinking ? (
              <AgentThinking variant="wave" tone="subtle" showTimer={false} label={t('chat.working')} className="justify-center py-16" />
            ) : (
              <p className="py-16 text-center text-body-regular text-text-tertiary" role="status">
                {session.openStatusByConversation[conversation.id] === 'opening' ? t('chat.openingHistory')
                  : session.recoveringConversations[conversation.id] ? t('chat.recovering')
                    : t('chat.emptyHint')}
              </p>
            )
          ) : null}
          {items.map((item) => (
            <ErrorBoundary key={chatRenderItemKey(item)} label="chat row" fallback={() => <RowRenderError />}>
            <ChatTimelineItem
              item={item}
              conversationId={conversation.id}
              agentName={agentLabel}
              thinking={thinking}
              isStreamingGroup={item.type === 'executionGroup' && thinking && backgroundTaskCount === 0 && item.id === latestProcessGroupId}
              backgroundToolIds={backgroundToolIds}
              groupExpanded={item.type === 'executionGroup' && expandedProcessIds.has(item.id)}
              groupLoadState={item.type === 'executionGroup' ? processGroupLoad[item.id] : undefined}
              groupPendingCount={item.type === 'executionGroup'
                ? item.entries.filter((entry) => entry.requestId && session.pendingRequests.some((request) => request.requestId === entry.requestId)).length
                : 0}
              // A plan row is answered from the composer's approval card.
              request={item.type === 'entry' && !readOnly && item.entry.plan === undefined
                ? session.pendingRequests.find((pendingItem) => pendingItem.requestId && (item.entry.requestId === pendingItem.requestId || item.entry.raw.includes(pendingItem.requestId)))
                : undefined}
              isActionable={item.type === 'entry' && actionableIncoming.has(item.entry.id)}
              isLatestReply={item.type === 'entry' && item.entry.id === latestReplyId}
              checkpointed={item.type === 'entry' && Boolean(item.entry.turnId) && checkpointTurnIds.has(item.entry.turnId!)}
              isPendingReply={item.type === 'entry' && item.entry.id === pendingReplyId}
              markdownComponents={markdownComponents}
              onHydrateGroup={session.hydrateProcessGroup}
              onApprove={session.sendApprovalResponse}
              setExpandedProcessIds={setExpandedProcessIds}
              setProcessGroupLoad={setProcessGroupLoad}
              animateEntrance={animateEntrance}
              agentCalls={agentCallRowKeys.has(chatRenderItemKey(item)) ? agentCalls : NO_AGENT_CALLS}
              subagentRuns={subagentRowKeys.has(chatRenderItemKey(item)) ? subagentRuns : NO_SUBAGENT_RUNS}
              session={session}
            />
            </ErrorBoundary>
          ))}
          {showTrailingStatus ? (
            backgroundTaskCount > 0 ? <BackgroundTasksStatus tasks={backgroundTasks} items={items} /> : (
              <AgentThinking variant="wave" showTimer={false} label={t('chat.working')} className="min-h-7 py-1" />
            )
          ) : null}
        </div>
        </ScrollArea>
        {/* Sits in the gutter beside the centered message column; collapses to a hover reveal when the gutter is too narrow. */}
        <TurnNavigator
          turns={chatTurns}
          activeId={activeTurnId}
          loadingId={revealing ? chatTurns.find((turn) => turn.sequence === revealing.sequence)?.id ?? null : null}
          onSelect={selectTurn}
          onLoadEarlier={earlierHistoryStatus?.hasMore ? () => requestEarlierHistory() : undefined}
          className="absolute inset-y-0 start-0 z-20 ps-3"
        />
        {isAtBottom ? null : (
          <Button
            size="small"
            variant="secondary"
            leadingIcon={IconArrowDownDoubleLine}
            className="absolute end-4 bottom-3 z-20 shadow-dropdown"
            onClick={() => scrollToLatest('smooth')}
          >
            {t('chat.scrollToLatest')}
          </Button>
        )}
      </div>
      {quote ? (
        // Pressing the button must not collapse the selection it quotes.
        <div className="fixed z-50 flex -translate-x-1/2 gap-1" style={{ left: quote.left, top: quote.top }} onMouseDown={(event) => event.preventDefault()}>
          <Button size="small" variant="secondary" className="shadow-dropdown" onClick={() => sendQuote(addQuoteToComposer)}>{t('chat.quoteAdd')}</Button>
          {sideQuoteTarget ? (
            <Button size="small" variant="secondary" className="shadow-dropdown" onClick={() => sendQuote(sideQuoteTarget.addQuote)}>{t('chat.quoteAddSide')}</Button>
          ) : null}
        </div>
      ) : null}
      <ComposerAttachmentPreview
        attachment={previewAttachment}
        onOpenChange={(open) => { if (!open) setPreviewAttachment(null); }}
        onOpenSource={openAttachmentSource}
        onSaveText={(item, text) => {
          saveAttachmentText(item, text);
          setPreviewAttachment(null);
        }}
        onExpandText={(item, text) => {
          expandAttachmentText(item, text);
          setPreviewAttachment(null);
        }}
      />
      <div className={cx('shrink-0 pt-2', side ? 'px-3 pb-3' : 'px-4 pb-4')}>
        <div className="relative mx-auto max-w-2xl">
          {/* Pinned here only when chosen in Settings; by default both live in the side panel. */}
          {agentDesktopPreferences.browserPlacement === 'composer' ? <AgentBrowserLiveView session={session} conversationId={conversation.id} variant="card" /> : null}
          {agentDesktopPreferences.computerPlacement === 'composer' ? <ComputerLiveView session={session} conversationId={conversation.v2ConversationId ?? conversation.id} state={conversationRuntime?.desktopComputer} /> : null}
          <CameraLiveView session={session} conversationId={conversation.v2ConversationId ?? conversation.id} state={conversationRuntime?.desktopCamera} />
          {readOnly ? null : permissionRequests.map(request => {
            const camera = cameraRequestDetails(request);
            return camera ? <CameraRequestCard
              key={request.requestId}
              session={session}
              conversationId={conversation.v2ConversationId ?? conversation.id}
              request={request}
              details={camera}
              onSelect={(option, data) => { session.sendApprovalResponse(option, request, data); }}
            /> : <PermissionRequestCard
            key={request.requestId}
            request={request}
            fallbackTitle={sessionPermissionIds.has(request.requestId) ? t('chat.piPluginRequest') : request.title || t('chat.permissionApproval')}
            deviceSecret={session.settings.deviceSecret}
            planHint={smartPhase === 'plan' && smartExecuteStage
              ? t('runStatus.planReviewSmartHint', { model: providerModels.find((item) => item.id === smartExecuteStage.model)?.displayName || modelDisplayLabel(smartExecuteStage.model, session.modelCatalog) })
              : undefined}
            onSelect={(option, data) => { session.sendApprovalResponse(option, request, data); }}
          />;
          })}
          {currentProvider === 'pi' && runtime ? <PiExtensionPanel placement="aboveEditor"
            extensionUi={runtime.extensionUi} providerRuntime={runtime.providerRuntime}
            pendingEditorRequest={session.pendingPluginDrafts[conversation.id]}
            onReplaceEditor={request => session.handlePluginDraft(conversation.id, request, true)}
            onDismissEditor={request => session.handlePluginDraft(conversation.id, request, false)}
            onStopRuntime={providerDescriptor?.capabilities.runtimeStop ? () => { void session.stopProviderRuntime(conversation.id); } : undefined}
            isStopping={session.stoppingProviderRuntimes[conversation.id]}
            isConnected={session.connectionState === 'open'} /> : null}
          {currentProvider === 'pi' && slashQuery !== null ? <div className="mb-2 flex items-center gap-2 text-caption-1-regular text-text-tertiary">
            <span>{commandCatalog?.status === 'ready' ? (commandCatalog.source === 'session' ? t('chat.piCommandsSession') : t('chat.piCommandsWorkspace'))
              : commandCatalog?.status === 'error' ? t('chat.commandCatalogFailed') : t('chat.piCommandsLoading')}</span>
            <Button size="xs" variant="ghost" disabled={commandCatalog?.status === 'loading'}
              onClick={session.refreshProviderCommands}>{t('chat.refreshCommands')}</Button>
          </div> : null}
          {(session.selectedSkills[conversation.id] ?? []).length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-2">
              {(session.selectedSkills[conversation.id] ?? []).map((skill) => (
                <Button
                  key={skill.resourceId || `${skill.name}:${skill.path}`}
                  size="xs"
                  variant="secondary"
                  trailingIcon={IconCloseLine}
                  onClick={() => session.setConversationSelectedSkills(conversation.id, (current) =>
                    current.filter((item) => (item.resourceId || item.name) !== (skill.resourceId || skill.name)))}
                >
                  Skill · {skill.displayName || skill.name}
                </Button>
              ))}
            </div>
          ) : null}
          {runtime?.goal && !readOnly ? (
            <ConversationGoalBar
              className="mb-2"
              goal={runtime.goal}
              onChange={(action) => session.sendConversationGoal(conversation.id, action)}
            />
          ) : null}
          {runtime?.plan ? <ConversationPlanBar key={runtime.plan.turnId} className="mb-2" plan={runtime.plan} /> : null}
          {isPrivateConversation(conversation) ? (
            <Alert
              className="mb-2"
              status="neutral"
              icon={IconSpyLine}
              description={session.backendLinkStatus[conversation.backendConnectionId ?? session.activeBackendConnectionId]?.serverVersion?.privateConversationStorage === 'disk'
                ? `${t('private.notice')} ${t('private.noticeDisk')}`
                : t('private.notice')}
            />
          ) : null}
          {conversation.schedule ? (
            <ConversationScheduleBar
              className="mb-2"
              schedule={conversation.schedule}
              heldCount={runtime?.followUps.items.length ?? 0}
              onSendNow={() => { void session.sendScheduledNow(conversation.id); }}
              onReschedule={(at) => session.scheduleConversation(conversation.id, at)}
              onCancel={() => { void session.scheduleConversation(conversation.id, null); }}
            />
          ) : null}
          <NoticeToast
            message={!currentPermission && agentProvider !== 'pi' && session.connectionState === 'open'
              && session.v2Providers.some(provider => provider.id === agentProvider) ? permissionHint : null}
            scope={conversation.id}
          />
          <ConversationRunStatus
            submissionStatus={submissionStatus}
            preparing={preparing ? { ...preparing, agent: agentLabel } : undefined}
            runtime={runtime}
            compaction={compaction}
            automaticCompaction={agentProvider === 'codex'}
            onRecover={() => session.reconcilePendingSubmission(conversation.id)}
          />
          {conversation.v2ConversationId && !readOnly ? <ConversationControls
            runtime={runtime}
            // The session's last error is not tied to a conversation; the
            // main view shows it.
            reportedError={side ? '' : session.lastError}
            running={thinking}
            canUseNativeQueue={providerDescriptor?.capabilities.followUpQueue === true}
            piQueue={currentProvider === 'pi'}
            controlStatus={session.controlStatusByConversation[conversation.id]}
            canPauseBackend={providerDescriptor?.capabilities.backendQueue === true && providerDescriptor.capabilities.backendQueueControl === true}
            onRecover={() => { void session.recoverConversation(conversation.id); }}
            onRemoveNative={itemId => { void session.controlConversation(conversation.id, { action: 'queueRemove', itemId }); }}
            onClearNative={() => { void session.controlConversation(conversation.id, { action: 'queueClear' }); }}
            onRemoveBackend={itemId => { void session.editFollowUpQueue(conversation.id, 'remove', itemId); }}
            onClearBackend={() => { void session.editFollowUpQueue(conversation.id, 'clear'); }}
            onResumeBackend={() => { void session.editFollowUpQueue(conversation.id, 'resume'); }}
            onPauseBackend={() => { void session.editFollowUpQueue(conversation.id, 'pause'); }}
          /> : null}
          <input
            ref={fileInputRef}
            type="file"
            hidden
            multiple
            disabled={attachDisabled}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              // Reset so picking the same file again still fires a change.
              event.currentTarget.value = '';
              if (files.length > 0) void addBrowserFiles(files);
            }}
          />
          <ConversationPromptInput
            submissionStatus={submissionStatus}
            value={draft}
            status={submissionStatus === 'sending' ? 'submitted' : thinking ? 'streaming' : 'ready'}
            isDisabled={readOnly || executionUnknown}
            onKeyDownCapture={(event) => {
              if (event.key === 'Enter' && (isComposingRef.current || isImeCompositionKey(event))) {
                event.stopPropagation();
                return;
              }
            }}
            onValueChange={(value: string) => { session.setConversationChatDraft(conversation.id, value); }}
            onSubmit={submitComposer}
            onStop={() => session.stopThinking(conversation.id)}
          >
            {/* Lit while the agent still works, including after its turn ended
                while it only waits on background tasks to report back. */}
            <ComposerLoader active={(thinking || backgroundTaskCount > 0) && !readOnly} radius={24}>
              <div
                data-dragging={isDraggingAttachment || undefined}
                onDragStart={() => { internalDragRef.current = true; }}
                onDragEnd={() => { internalDragRef.current = false; }}
                // Capture phase, ahead of the editor's own drop: files become
                // attachments and long text a capsule. Short text, and a drag
                // inside the editor, are the editor's to place at the pointer.
                onDropCapture={(event) => {
                  setIsDraggingAttachment(false);
                  if (internalDragRef.current) return;
                  if (dropAttachmentFiles(event)) {
                    event.stopPropagation();
                    return;
                  }
                  const text = event.dataTransfer.getData('text/plain');
                  if (text && addPastedText(text)) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                }}
                // Capture phase so long text pastes become capsules before the
                // editor inserts them as plain text.
                onPasteCapture={(event) => {
                  const files = clipboardFiles(event.clipboardData);
                  if (files.length > 0) {
                    event.preventDefault();
                    void addBrowserFiles(files, 'clipboard');
                    return;
                  }
                  const text = event.clipboardData.getData('text/plain');
                  if (text && addPastedText(text)) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                }}
                onMouseDown={focusComposerFromPadding}
                className={cx(
                  'flex flex-col gap-3 rounded-3xl border border-border-button-default p-2.5',
                  'transition-[border-color,box-shadow] duration-150 ease focus-within:border-border-button-hover',
                  'data-[dragging]:border-border-focus-ring data-[dragging]:ring-2 data-[dragging]:ring-border-focus-ring',
                  readOnly || executionUnknown ? 'cursor-not-allowed' : 'cursor-text',
                )}
              >
                <div
                  className="px-1.5 pt-1.5"
                  onMouseDown={focusComposerFromPadding}
                  onKeyDown={handleComposerKeyDown}
                  onCompositionStart={() => { isComposingRef.current = true; }}
                  onCompositionEnd={() => { isComposingRef.current = false; }}
                >
                  <ReferenceComposer
                    ref={composerRef}
                    value={draft}
                    isDisabled={readOnly || executionUnknown}
                    placeholder={readOnly ? t(conversation.legacyCodex ? 'history.legacyCodexPlaceholder' : 'history.readOnlyPlaceholder')
                      : t('chat.placeholderFull')}
                    onChange={(value) => {
                      session.setConversationChatDraft(conversation.id, value);
                      // A capsule token owns its attachment's lifetime.
                      session.setConversationAttachments(conversation.id, (current) =>
                        current.every((item) => value.includes(attachmentToken(item)))
                          ? current
                          : liveComposerAttachments(value, current));
                    }}
                    onSubmit={submitComposer}
                    triggers={composerTriggers}
                    onMatchChange={setComposerMatch}
                    resolveTokenLabel={(kind, name) => {
                      const item = attachments.find((entry) => entry.kind === kind && entry.name === name);
                      if (!item) return undefined;
                      if (item.kind === 'reference') return referencePreview(item.textContent) || item.name;
                      if (item.kind === 'text') return referencePreview(item.textContent, 16) || item.name;
                      return item.name;
                    }}
                    onTokenClick={(kind, name) => {
                      const item = attachments.find((entry) => entry.kind === kind && entry.name === name);
                      if (item && !retryAttachmentUpload(item)) setPreviewAttachment(item);
                    }}
                    tokenStates={tokenStates}
                  />
                </div>
                {/* Too narrow for one row (a side chat), the send group wraps
                    below instead of painting over the controls. */}
                <div className="composer-toolbar flex cursor-default flex-wrap items-center justify-between gap-2">
                  <div className="flex shrink-0 grow items-center gap-1">
                    <TooltipTrigger delay={200}>
                      <Focusable>
                        <button
                          type="button"
                          aria-label={t('chat.addAttachment')}
                          disabled={attachDisabled}
                          onClick={() => fileInputRef.current?.click()}
                          className={cx(
                            'me-1 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full p-2 outline-none',
                            'bg-composer-panel-add-background transition-colors duration-150 ease hover:bg-composer-panel-add-hover-background',
                            'focus-visible:ring-2 focus-visible:ring-border-focus-ring',
                            'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-composer-panel-add-background',
                          )}
                        >
                          <IconAttachment2 aria-hidden className="size-5 text-foreground-icon-primary" />
                        </button>
                      </Focusable>
                      <Tooltip placement="top">
                        {attachments.length >= MAX_COMPOSER_ATTACHMENTS
                          ? t('chat.maxAttachmentsTooltip', { max: MAX_COMPOSER_ATTACHMENTS })
                          : t('chat.addImageOrText')}
                      </Tooltip>
                    </TooltipTrigger>
                    <ComposerSelect
                      label={t('chat.selectAgent')}
                      icon={<ProviderIcon className={COMPOSER_CONTROL_ICON} provider={agentProvider} />}
                      text={agentLabel}
                      selectedKey={currentProvider || agentProvider || null}
                      isDisabled={readOnly || !canSwitchAgent}
                      options={availableProviders.map((item) => ({
                        id: item.id,
                        label: providerDisplayName(item.id, item.displayName),
                        icon: <ProviderIcon provider={item.id} className="size-5 shrink-0" />,
                        ...(item.available ? {} : { description: t('chat.agentInstallsOnSend') }),
                      }))}
                      onChange={(key) => {
                        if (!key || key === currentProvider) {
                          return;
                        }
                        session.switchConversationAgent(conversation.id, key as ProviderKind);
                      }}
                    />
                    {smartStage ? (
                      <TooltipTrigger delay={200}>
                        <Focusable>
                          <span
                            role="button"
                            tabIndex={0}
                            aria-disabled="true"
                            aria-label={t('chat.selectModel')}
                            aria-description={t('chat.smartModelHint')}
                            data-disabled="true"
                            data-effort={displayedEffortLevel}
                            className={cx(COMPOSER_CONTROL, 'composer-model-control__trigger')}
                          >
                            {modelTrigger}
                          </span>
                        </Focusable>
                        <Tooltip placement="top">{t('chat.smartModelHint')}</Tooltip>
                      </TooltipTrigger>
                    ) : (
                      <ComposerPopover
                        label={t('chat.selectModel')}
                        dialogLabel={t('chat.modelPopover')}
                        isDisabled={readOnly || providerModels.length === 0}
                        triggerClassName="composer-model-control__trigger"
                        data-effort={displayedEffortLevel}
                        popoverClassName="w-[min(20.5rem,calc(100vw-2rem))]"
                        trigger={modelTrigger}
                      >
                        <ModelReasoningCard
                          currentModel={currentModel}
                          currentModelDescriptor={currentModelDescriptor}
                          modelCatalog={session.modelCatalog}
                          providerModels={providerModels}
                          supportedReasoningEfforts={supportedReasoningEfforts}
                          currentReasoningEffort={currentReasoningEffort}
                          displayedReasoningEffort={displayedReasoningEffort}
                          onSelectModel={(modelId) => {
                            session.applyConversationModelSelection(conversation.id, modelId, null);
                          }}
                          onSelectReasoningEffort={(effort) => {
                            session.applyConversationModelSelection(conversation.id, currentModel, effort);
                          }}
                        />
                      </ComposerPopover>
                    )}
                    <ComposerSelect
                      label={t('chat.selectPermission')}
                      hint={permissionHint}
                      icon={<IconShieldLine aria-hidden className={COMPOSER_CONTROL_ICON} />}
                      text={currentPermission ? permissionModeLabel(currentPermission) : canChoosePermission ? t('chat.permissionSelect') : t('chat.permissionUnavailable')}
                      textTitle={permissionHint}
                      selectedKey={currentPermission}
                      showIndicator={!fixedPermission}
                      isDisabled={readOnly || thinking || executionUnknown || !canChoosePermission || smartPhase === 'execute' || (fixedPermission && currentPermission !== null)}
                      options={permissionModes.map((mode) => ({ id: mode, label: permissionModeLabel(mode), icon: permissionModeIcon(mode) }))}
                      onChange={(key) => {
                        if (permissionModes.includes(key as PermissionMode)) {
                          void session.applyConversationPermissionMode(conversation.id, key as PermissionMode);
                        }
                      }}
                    />
                    {permissionConfig?.supportsPlan ? <ComposerSelect
                      label={t('chat.selectWorkMode')}
                      hint={t('chat.workModeApply')}
                      icon={<IconListCheck2 aria-hidden className={COMPOSER_CONTROL_ICON} />}
                      text={smartPhase === 'execute' ? t('chat.modeSmartExecuting') : smartPhase ? t('chat.modeSmartPlanning')
                        : conversation.mode === 'plan' ? t('chat.modePlan') : t('chat.modeImplement')}
                      textTitle={t('chat.workModeApply')}
                      selectedKey={smartPhase ? 'smart' : conversation.mode === 'plan' ? 'plan' : 'implement'}
                      isDisabled={readOnly || thinking || executionUnknown}
                      options={[
                        { id: 'implement', label: t('chat.modeImplement'), icon: <IconCodeSSlashLine aria-hidden className={OPTION_ICON} /> },
                        { id: 'plan', label: t('chat.modePlan'), icon: <IconRouteLine aria-hidden className={cx(OPTION_ICON, '-scale-y-100')} /> },
                        ...(smartAvailable ? [{ id: 'smart', label: t('chat.modeSmart'), icon: <IconSparkling2Line aria-hidden className={OPTION_ICON} /> }] : []),
                      ]}
                      onChange={(key) => {
                        // Smart, even when already chosen, starts over with a plan.
                        if (key === 'plan' || key === 'implement' || key === 'smart') {
                          void session.applyConversationWorkMode(conversation.id, key);
                        }
                      }}
                    /> : null}
                  </div>
                  <div className="ms-auto flex shrink-0 items-center gap-2">
                    <ContextUsageIndicator
                      key={conversation.id}
                      session={session}
                      conversationId={conversation.id}
                      provider={conversation.provider}
                      usedTokens={contextUsage?.usedTokens ?? 0}
                      contextWindow={currentContextWindow}
                      inputTokens={contextUsage?.inputTokens ?? 0}
                      outputTokens={contextUsage?.outputTokens ?? 0}
                      cachedInputTokens={contextUsage?.cachedInputTokens ?? 0}
                      cacheWriteTokens={contextUsage?.cacheWriteTokens ?? 0}
                    />
                    {thinking && !readOnly ? (
                      <TooltipTrigger delay={200}>
                        <Focusable>
                          <ComposerRoundButton aria-label={t('chat.stop')} onClick={() => session.stopThinking(conversation.id)}>
                            <IconStopFill aria-hidden className="size-4" />
                          </ComposerRoundButton>
                        </Focusable>
                        <Tooltip placement="top">{t('chat.stop')}</Tooltip>
                      </TooltipTrigger>
                    ) : canStopBackgroundTasks ? (
                      <TooltipTrigger delay={200}>
                        <Focusable>
                          <ComposerRoundButton aria-label={t('chat.stopBackground')}
                            disabled={session.stoppingBackgroundTasks[conversation.id] === true}
                            onClick={() => { void session.stopBackgroundTasks(conversation.id); }}>
                            <IconStopFill aria-hidden className="size-4" />
                          </ComposerRoundButton>
                        </Focusable>
                        <Tooltip placement="top">{t('chat.stopBackground')}</Tooltip>
                      </TooltipTrigger>
                    ) : null}
                    {sendMode ? (
                      // How the next message goes; pressing it goes back to sending now.
                      <TooltipTrigger delay={200}>
                        <Focusable>
                          <button
                            type="button"
                            aria-label={`${sendModeLabel} · ${t('sendWheel.clear')}`}
                            onClick={() => session.setComposerSendMode(conversation.id, null)}
                            className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-accent-500 bg-background-primary-default ps-2.5 pe-3 text-text-accent outline-none transition-colors duration-150 ease-out hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                          >
                            {sendMode.kind === 'schedule' ? <IconTimerLine aria-hidden className="size-4" /> : <IconSpyLine aria-hidden className="size-4" />}
                            <span className="text-body-2-medium">
                              {sendMode.kind === 'schedule' ? formatScheduleChip(sendMode.at) : t('sendWheel.private')}
                            </span>
                          </button>
                        </Focusable>
                        <Tooltip placement="top">{`${sendModeLabel} · ${t('sendWheel.clear')}`}</Tooltip>
                      </TooltipTrigger>
                    ) : null}
                    {/* A running recording keeps its controls if the service is turned off meanwhile. */}
                    {voiceServiceOn || voice.phase !== 'idle' ? (
                      <VoiceInputButton voice={voice} isDisabled={readOnly || executionUnknown} />
                    ) : null}
                    <span ref={sendButtonRef} className="inline-flex">
                    <TooltipTrigger delay={400} isDisabled={sendWheel !== null}>
                      <Focusable>
                        <ComposerSendButton
                          aria-label={canOpenSendWheel ? `${t('workbench.send')} · ${t('sendWheel.hint')}` : t('workbench.send')}
                          aria-disabled={!canSend || undefined}
                          aria-haspopup={canOpenSendWheel ? 'menu' : undefined}
                          aria-expanded={canOpenSendWheel ? sendWheel !== null : undefined}
                          {...(canOpenSendWheel ? sendWheelTrigger : {})}
                          onClick={() => { if (canSend) submitComposer(); }}
                        >
                          <IconArrowUpLine aria-hidden className="size-5" />
                        </ComposerSendButton>
                      </Focusable>
                      <Tooltip placement="top">{canOpenSendWheel ? t('sendWheel.hint') : t('workbench.send')}</Tooltip>
                    </TooltipTrigger>
                    </span>
                  </div>
                </div>
              </div>
            </ComposerLoader>
          </ConversationPromptInput>
          {currentProvider === 'pi' && runtime ? <PiExtensionPanel placement="belowEditor"
            extensionUi={runtime.extensionUi} /> : null}
          <RadialMenu
            open={sendWheel !== null}
            dragging={sendWheel?.dragging ?? false}
            anchorRef={sendButtonRef}
            label={t('sendWheel.label')}
            items={sendWheelItems}
            onSelect={(id) => {
              if (id === 'schedule') setSchedulingSend(true);
              else if (id === 'private') session.setComposerSendMode(conversation.id, { kind: 'private' });
            }}
            onClose={() => setSendWheel(null)}
          />
          {/* Picks the time only: the message goes when it is sent. */}
          <ScheduleConversationDialog
            isOpen={schedulingSend}
            mode="create"
            initialAt={sendMode?.kind === 'schedule' ? sendMode.at : undefined}
            backendId={conversation.backendConnectionId ?? undefined}
            onConfirm={(at) => {
              session.setComposerSendMode(conversation.id, { kind: 'schedule', at });
              return Promise.resolve(true);
            }}
            onClose={() => setSchedulingSend(false)}
          />
          <CustomAgentDialog
            isOpen={pickingAgent}
            session={session}
            initialAgent={currentProvider}
            onInsert={(picked) => {
              if (agentPickRef.current) agentPickRef.current.picked = picked;
              setPickingAgent(false);
            }}
            onClose={() => setPickingAgent(false)}
          />
        </div>
      </div>
      {isDraggingAttachment ? <AttachmentDropOverlay /> : null}
    </div>
    </AgentModelNameContext>
  );
}

/** Shown over the whole conversation while files are dragged onto it. Pointer
 * input passes through to the panel underneath, which takes the drop.
 * Mounted only during the drag: a backdrop filter, even a transparent one,
 * composites the panel and costs its text subpixel antialiasing. */
function AttachmentDropOverlay() {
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
