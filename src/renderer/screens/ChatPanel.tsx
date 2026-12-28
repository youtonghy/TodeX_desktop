import { AttachmentDropOverlay, BackgroundTasksStatus, chatRenderItemKey, ChatTimelineItem, clipboardFiles, ContextUsageIndicator, formatScheduleChip, isImeCompositionKey, NO_AGENT_CALLS, NO_SUBAGENT_RUNS, OPTION_ICON, permissionModeIcon, permissionModeLabel, type Props, RowRenderError, WaitingAgentCallsStatus } from '../components/chat/ChatTimelineParts';
import { EmptyState } from '@/components/ui/empty-state';
import { IconArrowDownDoubleLine, IconArrowUpLine, IconAttachment2, IconChat3Line, IconCloseLine, IconCodeSSlashLine, IconListCheck2, IconRouteLine, IconShieldLine, IconSparkling2Line, IconSpyLine, IconStopFill, IconTimerLine } from '@/components/foundations/icons/icons';
import { AgentModelNameContext, ReferenceComposer } from '../components/ReferenceComposer';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Alert } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/base/buttons/button';
import { AgentThinking } from '@/components/application/agent-thinking/agent-thinking';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { isChatToolEntry } from '../components/conversationTimeline';
import { TurnNavigator } from '../components/chat/TurnNavigator';
import { ComposerAttachmentPreview } from '../components/ComposerAttachmentPreview';
import { cx } from '@/utils/cx';
import { AgentBrowserLiveView } from '../components/AgentBrowserLiveView';
import { ComputerLiveView } from '../components/ComputerLiveView';
import { CameraLiveView, CameraRequestCard, cameraRequestDetails } from '../components/AgentCamera';
import { ConversationPromptInput, ConversationRunStatus, PermissionRequestCard } from '../components/ConversationRunStatus';
import { attachmentToken, isPrivateConversation, liveComposerAttachments, MAX_COMPOSER_ATTACHMENTS, modelDisplayLabel, referencePreview } from '../session/helpers';
import { PiExtensionPanel } from '../components/PiExtensionPanel';
import { ConversationGoalBar } from '../components/ConversationGoal';
import { ConversationPlanBar } from '../components/ConversationPlan';
import { ConversationScheduleBar } from '../components/ConversationSchedule';
import { NoticeToast } from '../components/NoticeToast';
import { toast } from '@/components/ui/toast-store';
import { ConversationControls } from '../components/ConversationControls';
import { ComposerLoader } from '@/components/application/composer-loader/composer-loader';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { Focusable } from 'react-aria-components';
import { COMPOSER_CONTROL, COMPOSER_CONTROL_ICON, ComposerPopover, ComposerRoundButton, ComposerSelect, ComposerSendButton } from '../components/chat/ComposerControls';
import { ProviderIcon } from '../components/ProviderIcon';
import { type PermissionMode, providerDisplayName, type ProviderKind } from '@todex/protocol/v2';
import { ModelReasoningCard } from '../components/ModelReasoningCard';
import { VoiceCapturePopover, VoiceInputButton } from '../components/chat/VoiceInputButton';
import { RadialMenu } from '@/components/ui/radial-menu';
import { ScheduleConversationDialog } from '../components/ScheduleConversationDialog';
import { CustomAgentDialog } from '../components/CustomAgentDialog';
import { useChatPanelState } from '../components/chat/useChatPanelState';
import { buildChatComposerProps } from '../components/chat/buildChatComposerProps';
import { FileSystemContextMenu } from '../components/workbench/FileSystemContextMenu';


export function ChatPanel(props: Props) {
  const { session } = props;
  const state = useChatPanelState(props);
  const { conversation, workspace } = state;
  const {
    actionableIncoming,
    activeTurnId,
    agentCallRowKeys,
    agentCalls,
    agentDesktopPreferences,
    agentModelName,
    agentPickRef,
    backgroundTasks,
    backgroundToolIds,
    chatTurns,
    checkpointTurnIds,
    closeFileLinkMenu,
    composerRef,
    conversationRuntime,
    draft,
    earlierHistoryStatus,
    expandedProcessIds,
    fileInputRef,
    fileLinkMenu,
    internalDragRef,
    isAtBottom,
    isComposingRef,
    isDraggingAttachment,
    items,
    latestReplyId,
    markdownComponents,
    messagesRef,
    pickingAgent,
    previewAttachment,
    processGroupLoad,
    quote,
    requestEarlierHistory,
    revealing,
    schedulingSend,
    scrollRef,
    scrollToLatest,
    selectTurn,
    sendButtonRef,
    sendWheel,
    sendWheelTrigger,
    setComposerMatch,
    setExpandedProcessIds,
    setIsDraggingAttachment,
    setPickingAgent,
    setPreviewAttachment,
    setProcessGroupLoad,
    setSchedulingSend,
    setSendWheel,
    side,
    sideQuoteTarget,
    stoppingWaitingSubagents,
    setStoppingWaitingSubagents,
    subagentRowKeys,
    subagentRuns,
    t,
    updateScrollPosition,
    voice,
    voiceServiceOn,
  } = state;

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

  const {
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
  } = buildChatComposerProps(props, { ...state, conversation, workspace });

  const stopWaitingWork = async () => {
    setStoppingWaitingSubagents(true);
    try {
      const ops: Promise<unknown>[] = waitingAgentCalls.map((call) =>
        session.stopAgentCall(conversation.id, call.childConversationId, call.childTurnId)
          .catch((error: unknown) => {
            toast.danger(t('agentCalls.stopFailed'), { description: error instanceof Error ? error.message : undefined });
          }),
      );
      if (canStopBackgroundTasks) ops.push(session.stopBackgroundTasks(conversation.id));
      await Promise.all(ops);
    } finally {
      setStoppingWaitingSubagents(false);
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
              provider={currentProvider}
              thinking={item.type === 'entry' && isChatToolEntry(item.entry) ? thinking : false}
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
              hideReplyActions={item.type === 'entry' && item.entry.id === waitingReplyId}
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
            backgroundTaskCount > 0 || waitingAgentCalls.length > 0 ? (
              <>
                {waitingAgentCalls.length > 0 ? (
                  <WaitingAgentCallsStatus calls={waitingAgentCalls} conversationId={conversation.id} session={session} />
                ) : null}
                {backgroundTaskCount > 0 ? <BackgroundTasksStatus tasks={backgroundTasks} items={items} /> : null}
              </>
            ) : (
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
        attachment={previewAttachment ? (attachments.find((item) => item.id === previewAttachment.id) ?? previewAttachment) : null}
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
              ? t(smartPermission === 'full-access' ? 'runStatus.planReviewSmartHintFullAccess' : 'runStatus.planReviewSmartHint', { model: providerModels.find((item) => item.id === smartExecuteStage.model)?.displayName || modelDisplayLabel(smartExecuteStage.model, session.modelCatalog) })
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
          <div className="relative">
            <VoiceCapturePopover voice={voice} />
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
                while it waits on background tasks or child agents to report back. */}
            <ComposerLoader active={(thinking || backgroundTaskCount > 0 || waitingAgentCalls.length > 0) && !readOnly} radius={24}>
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
                          hasMoreModels={hasMoreModels}
                          isLoadingMoreModels={isLoadingMoreModels}
                          onLoadMoreModels={onLoadMoreModels}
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
                    ) : canStopWaitingSubagents || canStopBackgroundTasks ? (
                      <TooltipTrigger delay={200}>
                        <Focusable>
                          <ComposerRoundButton
                            aria-label={t(canStopWaitingSubagents ? 'chat.stopWaitingSubagents' : 'chat.stopBackground')}
                            disabled={stoppingWaitingSubagents || session.stoppingBackgroundTasks[conversation.id] === true}
                            onClick={() => {
                              if (canStopWaitingSubagents) void stopWaitingWork();
                              else void session.stopBackgroundTasks(conversation.id);
                            }}
                          >
                            <IconStopFill aria-hidden className="size-4" />
                          </ComposerRoundButton>
                        </Focusable>
                        <Tooltip placement="top">{t(canStopWaitingSubagents ? 'chat.stopWaitingSubagents' : 'chat.stopBackground')}</Tooltip>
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
                      <VoiceInputButton voice={voice} isDisabled={readOnly || executionUnknown} inlineControls={false} />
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
          </div>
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
          <FileSystemContextMenu target={fileLinkMenu} onClose={closeFileLinkMenu} />
        </div>
      </div>
      {isDraggingAttachment ? <AttachmentDropOverlay /> : null}
    </div>
    </AgentModelNameContext>
  );
}
