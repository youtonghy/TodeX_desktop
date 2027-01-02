import type { ComposerTokenState } from '../ReferenceComposer';
import { activeConversationSchedule, attachmentId, attachmentToken, canonicalSlashCommand, canSwitchConversationAgent, type ComposerAttachmentDraft, composerTokenPattern, conversationPermissionCapabilities, formatResetInstant, inferMimeType, isImageMimeType, isListedConversation, isPrivateConversation, isReadOnlyConversation, isV2Conversation, MAX_COMPOSER_ATTACHMENTS, modelDisplayLabel, PERMISSION_MODES, providerSupportsScheduledConversations, reasoningEffortLabel, referenceToken, SLASH_COMMANDS, STREAMING_REPLY_PLACEHOLDER, terminalIdForConversation, terminalStatusLabel, tokenSafeName, uniqueAttachmentName } from '../../session/helpers';
import { providerDisplayName, type ProviderKind, type SkillCatalogDescriptor } from '@todex/protocol/v2';
import { piCommandCompatibility, piTodexCommands } from '../../session/providerCommands';
import { attachmentChip, capabilityChip, commandChip, referenceChip } from '../../session/composerTokens';
import { buildCapabilitySuggestions, capabilityCatalogsPending, type CapabilitySuggestion } from '@todex/protocol/capabilityCatalog';
import { buildAgentReferenceSuggestions, buildAppReferenceSuggestions, buildCapabilityReferenceSuggestions, buildChatReferenceSuggestions, buildReferenceTypeSuggestions, buildSshReferenceSuggestions, buildTerminalReferenceSuggestions, type TerminalReferenceLike, WORKBENCH_REFERENCE_TYPES, type WorkbenchReferenceSuggestion } from '@todex/protocol/referenceMenu';
import { formatTerminalReferenceMarkdown, stripTerminalSequences, TERMINAL_REFERENCE_MAX_BYTES } from '@todex/protocol/terminalText';
import { terminalActivity } from '../../session/terminalActivity';
import { terminalViews } from '../../session/terminal/terminalViewPool';
import { attachmentName, type ComposerSuggestion, createComposerImagePreview, diskPath, droppedFiles, inlineAttachmentContent, isImeCompositionKey, isSupportedComposerImage, isTextFile, matchesAlready, MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_TEXT_BYTES, type Props, readFileAsDataUrl, REFERENCE_TYPE_KEYS } from './ChatTimelineParts';
import type { DragEvent, KeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { activeChatProcessId } from '../conversationTimeline';
import { resolveSmartStage, SMART_EXECUTE_PERMISSIONS, smartStages, smartWorkModeAvailable } from '../../session/smartWorkMode';
import { normalizeReasoningEffort } from '@todex/protocol/todex';
import type { ChatQuote } from '../../screens/focusedSideChat';
import { toast } from '@/components/ui/toast-store';
import { isPromptUploadUnsupported, pastedTextDisposition, PROMPT_UPLOAD_MAX_BYTES } from '@todex/protocol/promptUploads';
import { CHAT_REFERENCE_MAX_BYTES } from '@todex/protocol/conversationExport';
import { ConnectionError } from '@todex/protocol/connectionError';
import type { TokenTrigger } from '@/components/base/token-input/token-input';
import type { RadialMenuItem } from '@/components/ui/radial-menu';
import { IconBrainLine, IconSpyLine, IconTimerLine } from '@/components/foundations/icons/icons';
import { EFFORT_TEXT } from '../modelReasoning';
import { cx } from '@/utils/cx';
import { COMPOSER_CONTROL_ICON } from './ComposerControls';
import type { ChatPanelState } from './useChatPanelState';

/** Builds the composer file attachment and Markdown blob for a `@chat:`
 * reference. Uploaded via `/v2/uploads` like dropped files and long pasted text
 * so full transcripts travel by path rather than inline in `conversation.prompt`;
 * `textContent` stays on the draft only up to `MAX_COMPOSER_TEXT_BYTES` for
 * local preview and editing. */
export function buildConversationMentionAttachment(
  title: string,
  markdown: string,
  existingAttachments: readonly ComposerAttachmentDraft[],
  draft: string,
): { attachment: ComposerAttachmentDraft; blob: Blob } {
  const blob = new Blob([markdown], { type: 'text/markdown' });
  const name = uniqueAttachmentName(`${tokenSafeName(title).trim() || 'conversation'}.md`, existingAttachments, draft);
  return {
    blob,
    attachment: {
      id: attachmentId(),
      kind: 'file',
      name,
      mimeType: 'text/markdown',
      sizeBytes: blob.size,
      dataUrl: '',
      textContent: blob.size <= MAX_COMPOSER_TEXT_BYTES ? markdown : undefined,
      source: 'file',
      uploadState: 'uploading',
    },
  };
}

/** Strips characters that would break filenames or inline capsule tokens. */
function sanitizeMentionFileNameStem(title: string, fallback: string): string {
  const cleaned = tokenSafeName(title)
    .replace(/[/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  return cleaned || fallback;
}

/** Builds the composer file attachment and Markdown blob for a `@terminal:`
 * snapshot. Uploaded via `/v2/uploads` like `@chat:` exports so each trigger
 * produces its own `.md` file passed to the conversation by path. */
export function buildTerminalMentionAttachment(
  title: string,
  markdown: string,
  existingAttachments: readonly ComposerAttachmentDraft[],
  draft: string,
): { attachment: ComposerAttachmentDraft; blob: Blob } {
  const blob = new Blob([markdown], { type: 'text/markdown' });
  const name = uniqueAttachmentName(`${sanitizeMentionFileNameStem(title, 'terminal')}.md`, existingAttachments, draft);
  return {
    blob,
    attachment: {
      id: attachmentId(),
      kind: 'file',
      name,
      mimeType: 'text/markdown',
      sizeBytes: blob.size,
      dataUrl: '',
      textContent: blob.size <= MAX_COMPOSER_TEXT_BYTES ? markdown : undefined,
      source: 'file',
      uploadState: 'uploading',
    },
  };
}

export function buildChatComposerProps(
  props: Props,
  state: Omit<ChatPanelState, 'conversation' | 'workspace'> & {
    conversation: NonNullable<ChatPanelState['conversation']>;
    workspace: NonNullable<ChatPanelState['workspace']>;
  },
) {
  const { session } = props;
  const {
    activeAgentCalls,
    addQuoteRef,
    agentPresets,
    backgroundTasks,
    capability,
    capabilityActive,
    chatEntries,
    composerMatch,
    composerRef,
    conversation,
    conversationIdRef,
    conversationRuntime,
    conversationTimeline,
    draft,
    draftRef,
    entranceArmedFor,
    entryMode,
    entryResults,
    features,
    historyAnchorRef,
    hostApps,
    internalDragRef,
    isComposingRef,
    items,
    mentionSearchPending,
    messagesRef,
    pickCustomAgent,
    quote,
    referenceQuery,
    referenceState,
    referenceType,
    sentHistory,
    sentHistoryBrowseRef,
    setPreviewAttachment,
    setQuote,
    sshHosts,
    t,
    terminalWorkbenchEphemeral,
    terminalWorkbenchScopeKey,
    uploadBlobsRef,
    workbenchItems,
    workspace,
  } = state;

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
  const sidebarTerminals: TerminalReferenceLike[] = referenceType === 'terminal' && terminalWorkbenchScopeKey
    ? (workbenchItems ?? [])
      .filter((item) => item.type === 'terminal')
      .map((item) => {
        const terminalId = terminalIdForConversation(terminalWorkbenchScopeKey, item.id);
        const activity = terminalActivity(terminalId);
        const termState = session.terminalById[terminalId];
        const sshHost = item.ssh?.host || termState?.ssh?.host;
        return {
          terminalId,
          title: item.title,
          shellTitle: activity.title || undefined,
          sshHost,
          cwd: sshHost ? undefined : (activity.cwd || termState?.cwd || workspace.path),
          statusLabel: termState ? terminalStatusLabel(termState.status) : undefined,
        };
      })
    : [];
  const terminalListLoading = referenceType === 'terminal'
    && Boolean(terminalWorkbenchScopeKey)
    && workbenchItems === undefined
    && !terminalWorkbenchEphemeral;
  const entryRows = entryMode && entryResults.mode === entryMode && entryResults.query === referenceQuery ? entryResults.items : [];
  const referenceSuggestions: WorkbenchReferenceSuggestion[] = !referenceState ? []
    : referenceState.stage === 'type'
      ? buildReferenceTypeSuggestions(referenceState.prefix, (type) => t(REFERENCE_TYPE_KEYS[type]), WORKBENCH_REFERENCE_TYPES)
      : referenceType === 'chat'
        ? buildChatReferenceSuggestions(referenceQuery, session.conversations.filter((item) => isListedConversation(item) && !isPrivateConversation(item)), conversation.workspaceId, conversation.id, t('chat.newConversation'))
        : referenceType === 'terminal'
          ? buildTerminalReferenceSuggestions(referenceQuery, sidebarTerminals)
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
    : referenceType === 'terminal'
      ? (terminalListLoading ? t('chat.loadingTerminals')
        : sidebarTerminals.length === 0 ? t('chat.noOpenTerminals') : t('chat.noTerminalSuggestions'))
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
  // tasks (e.g. a CI watcher) or background child agents, within its turn or
  // after it completed.
  const backgroundTaskCount = backgroundTasks.length;
  // Active child calls while the parent's own turn is not running: the parent
  // handed off work and waits for their response. (During an active turn, the
  // running process group already shows the live call.)
  const waitingAgentCalls = !thinking ? activeAgentCalls : [];
  const waitingOnSubagents = waitingAgentCalls.length > 0;
  // Once the agent has replied after its last steps, the live status moves
  // below that reply instead of staying on the finished group above it.
  const lastItem = items[items.length - 1];
  const showTrailingStatus = (backgroundTaskCount > 0 || waitingOnSubagents || (thinking && !latestProcessGroupId)) && items.length > 0
    && !(lastItem?.type === 'entry' && lastItem.entry.subtitle === STREAMING_REPLY_PLACEHOLDER);
  // A trailing reply whose turn is still running is unfinished: hide its
  // copy/fork/usage actions until the turn settles. A newer outgoing entry
  // means the last reply already belongs to a completed turn.
  const runActive = thinking || executionUnknown || submissionStatus === 'sending' || compaction?.status === 'running';
  let latestTrailingIncomingId: string | undefined;
  if (runActive || waitingOnSubagents) {
    for (let index = chatEntries.length - 1; index >= 0; index -= 1) {
      const candidate = chatEntries[index];
      if (candidate.kind === 'incoming') {
        latestTrailingIncomingId = candidate.id;
        break;
      }
      if (candidate.kind === 'outgoing') break;
    }
  }
  const pendingReplyId = runActive ? latestTrailingIncomingId : undefined;
  // While waiting on background subagents, the handoff reply is already final
  // text (not streaming Markdown), but its finished-turn action bar stays
  // hidden so the conversation does not look finished.
  const waitingReplyId = !runActive && waitingOnSubagents ? latestTrailingIncomingId : undefined;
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
  // Once the turn ended, only background tasks or child agents keep the agent working.
  const canStopBackgroundTasks = !thinking && !readOnly && backgroundTaskCount > 0
    && providerDescriptor?.capabilities.backgroundTaskStop === true;
  const canStopWaitingSubagents = !thinking && !readOnly && waitingOnSubagents;
  const liveProviderModels = session.providerModels[currentProvider as ProviderKind];
  const providerModels = liveProviderModels?.length ? liveProviderModels : providerDescriptor?.models ?? [];
  const providerModelsMeta = session.providerModelsMeta?.[currentProvider as ProviderKind];
  const hasMoreModels = Boolean(providerModelsMeta?.hasMore);
  const isLoadingMoreModels = Boolean(providerModelsMeta?.loadingMore);
  const onLoadMoreModels = session.loadMoreProviderModels
    ? () => session.loadMoreProviderModels(currentProvider as ProviderKind)
    : undefined;
  const permissionConfig = conversationPermissionCapabilities(conversation, session.v2Providers);
  // Smart work mode: the phase's model and effort come from its setting.
  const smartProvider = smartWorkModeAvailable(currentProvider, permissionConfig) ? currentProvider : null;
  const smartAvailable = smartProvider !== null;
  const smartPhase = conversation.mode === 'smart' && smartProvider ? conversation.smartPhase ?? 'plan' : null;
  const smartConfig = smartPhase && smartProvider ? smartStages(session.smartWorkMode, smartProvider) : null;
  const smartStage = smartPhase && smartConfig ? resolveSmartStage(smartConfig[smartPhase], providerModels) : null;
  // What approving a smart conversation's plan switches to.
  const smartExecuteStage = smartPhase === 'plan' && smartConfig ? resolveSmartStage(smartConfig.execute, providerModels) : null;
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
  // Smart execution always runs with the agent's fixed permission mode.
  const smartPermission = smartProvider ? SMART_EXECUTE_PERMISSIONS[smartProvider] : null;
  const currentPermission = smartPhase === 'execute' && smartPermission ? smartPermission : session.resolvePermissionMode(conversation, workspace);
  const fixedPermission = permissionModes.length === 1;
  const canChoosePermission = permissionModes.length > 0;
  const permissionHint = smartPhase === 'execute' && smartPermission === 'auto' ? t('chat.smartPermissionHint')
    : agentProvider === 'pi' ? t('chat.permissionHintPi')
    : !canChoosePermission ? t('chat.permissionHintUnavailable')
      : !currentPermission ? t('chat.permissionHintReselect')
        : t('chat.permissionHintApply');
  const openAttachmentSource = (item: ComposerAttachmentDraft) => {
    setPreviewAttachment(null);
    if (item.path) {
      session.openPanel('FilePreview', { filePath: item.path });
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
  const applyReferenceSuggestion = (item: WorkbenchReferenceSuggestion) => {
    const { action } = item;
    if (action.kind === 'conversation') {
      void attachConversationMention(action.conversationId, action.title);
      return null;
    }
    if (action.kind === 'terminal') {
      return attachTerminalMention(action.terminalId, action.title);
    }
    if (action.kind === 'capability') return applyCapabilitySuggestion(action.item);
    // A finished pick ends in a space; anything else keeps the menu going.
    return action.text.endsWith(' ') ? referenceChip(action.text) : action.text;
  };
  /** `@terminal:` snapshots the picked sidebar terminal's current content into
   * a Markdown file attachment and replaces the trigger text with its capsule
   * chip atomically so `onChange` keeps the newly added attachment. */
  const attachTerminalMention = (terminalId: string, title: string) => {
    const conversationId = conversation.id;
    if (session.composerSendModes[conversationId]?.kind === 'private') {
      toast.danger(t('sendWheel.privateNoAttachments'));
      return null;
    }
    const currentAttachments = session.composerAttachments[conversationId] ?? [];
    if (currentAttachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return null;
    }
    const stream = session.terminalStreams.peek(terminalId);
    const content = stream ? (terminalViews.readText(stream) ?? stripTerminalSequences(stream.snapshot())) : '';
    if (!content.trim()) {
      toast.info(t('chat.terminalMentionEmpty'));
      return null;
    }
    const activity = terminalActivity(terminalId);
    const termState = session.terminalById[terminalId];
    const sshHost = termState?.ssh?.host;
    const displayTitle = activity.title && activity.title !== title ? `${title} · ${activity.title}` : title;
    const markdown = formatTerminalReferenceMarkdown(content, {
      title: displayTitle,
      cwd: sshHost ? undefined : (activity.cwd || termState?.cwd || workspace.path),
      sshHost,
      shell: termState?.shell,
      status: termState?.status,
      exitCode: termState?.exitCode,
      capturedAt: new Date(),
      maxBytes: TERMINAL_REFERENCE_MAX_BYTES,
    });
    const currentDraft = draftRef.current;
    const { attachment, blob } = buildTerminalMentionAttachment(title, markdown, currentAttachments, currentDraft);
    if (blob.size > PROMPT_UPLOAD_MAX_BYTES) {
      toast.danger(t('chat.uploadTooLarge', { name: attachment.name }));
      return null;
    }
    const chip = attachmentChip(attachmentToken(attachment));
    if (!chip) return null;
    session.setConversationAttachments(conversationId, (current) => [...current, attachment]);
    void uploadAttachment(conversationId, attachment, blob);
    toast.success(t('chat.terminalMentionAdded'));
    return chip;
  };
  /** `@chat:` exports the picked conversation as Markdown and uploads it as
   * a file capsule in place of the trigger text. */
  const attachConversationMention = async (referencedId: string, title: string) => {
    const conversationId = conversation.id;
    if (attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }
    let markdown: string;
    try {
      markdown = await session.exportConversationMarkdown(referencedId, CHAT_REFERENCE_MAX_BYTES);
    } catch (error) {
      toast.danger(t('chat.chatMentionFailed'), { description: error instanceof Error ? error.message : String(error) });
      return;
    }
    const stillActive = conversationIdRef.current === conversationId;
    const currentAttachments = session.composerAttachments[conversationId] ?? [];
    if (currentAttachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      toast.danger(t('chat.maxAttachments', { max: MAX_COMPOSER_ATTACHMENTS }));
      return;
    }
    const currentDraft = stillActive ? draftRef.current : (session.chatDrafts[conversationId] ?? '');
    // Every attachment is a token in the draft, so the live draft catches name clashes.
    const { attachment, blob } = buildConversationMentionAttachment(title, markdown, currentAttachments, currentDraft);
    if (blob.size > PROMPT_UPLOAD_MAX_BYTES) {
      toast.danger(t('chat.uploadTooLarge', { name: attachment.name }));
      return;
    }
    session.setConversationAttachments(conversationId, (current) => [...current, attachment]);
    if (stillActive) insertAttachmentTokens([attachmentToken(attachment)]);
    else session.setConversationChatDraft(conversationId, (current) => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${attachmentToken(attachment)}`);
    void uploadAttachment(conversationId, attachment, blob);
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
        const dataUrl = previewImage ? await readFileAsDataUrl(file) : '';
        const previewUrl = image && !dataUrl ? await createComposerImagePreview(file) : undefined;
        nextAttachments.push({
          file,
          attachment: {
            id: attachmentId(),
            kind: image ? 'image' : 'file',
            name,
            mimeType,
            sizeBytes: file.size,
            dataUrl,
            ...(previewUrl ? { previewUrl } : {}),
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

  return {
    acceptsFileDrag,
    addBrowserFiles,
    addPastedText,
    addQuoteToComposer,
    agentLabel,
    agentProvider,
    animateEntrance,
    attachDisabled,
    attachments,
    availableProviders,
    backgroundTaskCount,
    canChoosePermission,
    canOpenSendWheel,
    canSend,
    canStopBackgroundTasks,
    canStopWaitingSubagents,
    canSwitchAgent,
    commandCatalog,
    compaction,
    composerTriggers,
    contextUsage,
    currentContextWindow,
    currentModel,
    currentModelDescriptor,
    currentPermission,
    currentProvider,
    currentReasoningEffort,
    displayedEffortLevel,
    displayedReasoningEffort,
    dropAttachmentFiles,
    executionUnknown,
    expandAttachmentText,
    fixedPermission,
    focusComposerFromPadding,
    handleComposerKeyDown,
    hasMoreModels,
    isLoadingMoreModels,
    latestProcessGroupId,
    modelTrigger,
    onLoadMoreModels,
    openAttachmentSource,
    pendingReplyId,
    permissionConfig,
    permissionHint,
    permissionModes,
    permissionRequests,
    preparing,
    providerDescriptor,
    providerModels,
    readOnly,
    retryAttachmentUpload,
    runtime,
    saveAttachmentText,
    sendMode,
    sendModeLabel,
    sendQuote,
    sendWheelItems,
    sessionPermissionIds,
    showTrailingStatus,
    slashQuery,
    smartAvailable,
    smartExecuteStage,
    smartPermission,
    smartPhase,
    smartStage,
    submissionStatus,
    submitComposer,
    supportedReasoningEfforts,
    thinking,
    tokenStates,
    waitingAgentCalls,
    waitingReplyId,
  };
}
