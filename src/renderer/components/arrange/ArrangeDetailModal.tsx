import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { backendWallClockToIso, normalizeReasoningEffort, type KanbanTimeZone } from '@todex/protocol/todex';
import { providerDisplayName, type PermissionMode, type ProviderDescriptor, type ProviderKind } from '@todex/protocol/v2';
import {
  IconCodeSSlashLine,
  IconEditLine,
  IconExternalLinkLine,
  IconFolder6Line,
  IconGitMergeLine,
  IconRouteLine,
  IconShieldCheckLine,
  IconShieldLine,
  IconSparkling2Line,
  IconSpeedUpLine,
} from '@/components/foundations/icons/icons';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Select, SelectItem } from '@/components/base/select/select';
import { Textarea } from '@/components/base/textarea/textarea';
import { Alert } from '@/components/ui/alert';
import { Modal } from '@/components/ui/modal';
import { toast } from '@/components/ui/toast-store';
import { cx } from '@/utils/cx';
import { useLocale, useT } from '../../i18n';
import { ARRANGE_DURATIONS, formatArrangeDuration, type ArrangeEntry } from '../../session/arrange';
import { formatResetInstant, modelDisplayLabel } from '../../session/helpers';
import { kanbanBackendLocalTime, kanbanTaskDraftText, kanbanTimeZoneLabel } from '../../session/kanbanTasks';
import { PERMISSION_MODES } from '../../session/permissions';
import type { ScheduleAgentConfig, ScheduleWorkMode } from '../../session/scheduleConfig';
import { SMART_EXECUTE_PERMISSIONS, resolveSmartStage, smartStages, smartWorkModeAvailable } from '../../session/smartWorkMode';
import type { ArrangeDetailSession } from '../../session/sessionTypes';
import { ModelReasoningCard } from '../ModelReasoningCard';
import { ProviderIcon } from '../ProviderIcon';

export type ArrangeDetailModalProps = {
  isOpen: boolean;
  entry: ArrangeEntry | null;
  revision: number;
  backendId: string;
  zone: KanbanTimeZone;
  hasZone: boolean;
  providers: readonly ProviderDescriptor[];
  workspaceName: string;
  defaultConfig: ScheduleAgentConfig | null;
  duration: number;
  onChangeDuration: (minutes: number) => void;
  session: ArrangeDetailSession;
  onOpenConversation: (workspaceId: string, conversationId: string) => void;
  onCancelSchedule: (entry: ArrangeEntry) => Promise<void>;
  onSaved?: (nextConversationId?: string) => void;
  onClose: () => void;
};

function permissionModeLabel(mode: PermissionMode, t: ReturnType<typeof useT>): string {
  switch (mode) {
    case 'ask': return t('chat.permissionAsk');
    case 'accept-edits': return t('chat.permissionAcceptEdits');
    case 'auto': return t('chat.permissionAuto');
    case 'full-access': return t('chat.permissionFullAccess');
    default: return String(mode);
  }
}

function permissionModeIcon(mode: PermissionMode): ReactNode {
  const cls = 'size-4 shrink-0 text-foreground-icon-secondary';
  switch (mode) {
    case 'ask': return <IconGitMergeLine aria-hidden className={cx(cls, '-scale-y-100')} />;
    case 'accept-edits': return <IconEditLine aria-hidden className={cls} />;
    case 'auto': return <IconSpeedUpLine aria-hidden className={cls} />;
    case 'full-access': return <IconShieldCheckLine aria-hidden className={cls} />;
    default: return <IconShieldLine aria-hidden className={cls} />;
  }
}

export function ArrangeDetailModal({
  isOpen,
  entry,
  revision,
  backendId,
  zone,
  hasZone,
  providers,
  workspaceName,
  defaultConfig,
  duration,
  onChangeDuration,
  session,
  onOpenConversation,
  onCancelSchedule,
  onSaved,
  onClose,
}: ArrangeDetailModalProps) {
  return (
    <Modal
      isOpen={isOpen && entry !== null}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={entry?.title}
      size="xl"
      bodyClassName="flex flex-col gap-4"
    >
      {entry ? (
        <ArrangeDetailBody
          key={`${entry.id}:${revision}`}
          entry={entry}
          backendId={backendId}
          zone={zone}
          hasZone={hasZone}
          providers={providers}
          workspaceName={workspaceName}
          defaultConfig={defaultConfig}
          duration={duration}
          onChangeDuration={onChangeDuration}
          session={session}
          onOpenConversation={onOpenConversation}
          onCancelSchedule={onCancelSchedule}
          onSaved={onSaved}
          onClose={onClose}
        />
      ) : null}
    </Modal>
  );
}

function ArrangeDetailBody({
  entry,
  backendId,
  zone,
  hasZone,
  providers,
  workspaceName,
  defaultConfig,
  duration,
  onChangeDuration,
  session,
  onOpenConversation,
  onCancelSchedule,
  onSaved,
  onClose,
}: Omit<ArrangeDetailModalProps, 'isOpen' | 'entry' | 'revision'> & { entry: ArrangeEntry }) {
  const t = useT();
  const locale = useLocale();
  const isScheduledConv = entry.kind === 'conversation' && Boolean(entry.conversation);
  const isLegacy = entry.kind === 'legacy';
  const conv = entry.conversation;

  const schedulableProviders = useMemo(
    () => providers.filter((item) => item.available && item.capabilities.scheduledConversations === true),
    [providers],
  );
  const fallbackProviders = useMemo(
    () => (schedulableProviders.length > 0 ? schedulableProviders : providers.filter((item) => item.available)),
    [providers, schedulableProviders],
  );

  const initialProvider = useMemo<ProviderKind | ''>(() => {
    if (conv?.provider) return conv.provider as ProviderKind;
    if (defaultConfig?.provider) return defaultConfig.provider;
    return fallbackProviders[0]?.id ?? '';
  }, [conv?.provider, defaultConfig?.provider, fallbackProviders]);

  const initialSeedConfig = useMemo(() => {
    if (conv) {
      return {
        provider: (conv.provider as ProviderKind) || initialProvider,
        providerProfile: conv.providerProfile,
        model: conv.model,
        reasoningEffort: conv.reasoningEffort ?? null,
        permissionMode: conv.permissionMode,
        mode: (conv.mode ?? 'implement') as ScheduleWorkMode,
      };
    }
    return {
      provider: initialProvider,
      providerProfile: defaultConfig?.providerProfile,
      model: defaultConfig?.model,
      reasoningEffort: defaultConfig?.reasoningEffort ?? null,
      permissionMode: defaultConfig?.permissionMode,
      mode: (defaultConfig?.mode ?? 'implement') as ScheduleWorkMode,
    };
  }, [conv, defaultConfig, initialProvider]);

  const [selectedProvider, setSelectedProvider] = useState<ProviderKind | ''>(initialSeedConfig.provider);
  const [selectedProfile, setSelectedProfile] = useState<string | undefined>(initialSeedConfig.providerProfile);
  const [selectedModel, setSelectedModel] = useState<string>(initialSeedConfig.model ?? '');
  const [selectedEffort, setSelectedEffort] = useState<string | null>(initialSeedConfig.reasoningEffort ?? null);
  const [selectedPermission, setSelectedPermission] = useState<PermissionMode | undefined>(initialSeedConfig.permissionMode);
  const [selectedMode, setSelectedMode] = useState<ScheduleWorkMode>(initialSeedConfig.mode);

  const initialPrompt = useMemo(() => {
    if (entry.kind === 'task') {
      const draftText = conv ? (session.chatDrafts[conv.id] ?? '') : '';
      return draftText || (entry.task ? kanbanTaskDraftText(entry.task) : '');
    }
    if (isScheduledConv && conv) {
      const runtime = conv.v2ConversationId ? session.conversationRuntimeById[conv.v2ConversationId] : undefined;
      return runtime?.followUps.items[0]?.text ?? '';
    }
    return entry.task?.schedule?.text ?? '';
  }, [conv, entry, isScheduledConv, session.chatDrafts, session.conversationRuntimeById]);

  const [prompt, setPrompt] = useState<string>(initialPrompt);
  const [loadingQueue, setLoadingQueue] = useState<boolean>(isScheduledConv);
  const [queueCount, setQueueCount] = useState<number>(() => {
    if (!isScheduledConv || !conv?.v2ConversationId) return 0;
    return session.conversationRuntimeById[conv.v2ConversationId]?.followUps.items.length ?? 0;
  });
  const [hasExtras, setHasExtras] = useState<boolean>(false);
  const [hasHistory, setHasHistory] = useState<boolean>(() => (
    conv ? session.hasConversationHistory(conv.id) : false
  ));
  const [saving, setSaving] = useState(false);
  const [timeError, setTimeError] = useState('');

  const [atInput, setAtInput] = useState<string>(() => {
    const parsed = entry.at ? Date.parse(entry.at) : NaN;
    const seed = Number.isFinite(parsed) && parsed > Date.now() && !entry.interrupted
      ? parsed
      : Date.now() + 60 * 60_000;
    return kanbanBackendLocalTime(zone, seed);
  });

  const sessionRef = useRef(session);
  sessionRef.current = session;

  const convId = conv?.id ?? '';
  const convV2Id = conv?.v2ConversationId ?? '';

  useEffect(() => {
    if (!isScheduledConv || !convId) return;
    let cancelled = false;
    setLoadingQueue(true);
    void (async () => {
      const currentSession = sessionRef.current;
      await currentSession.recoverConversation(convId);
      const queue = await currentSession.refreshFollowUpQueue(convId);
      if (cancelled) return;
      const runtimeQueue = convV2Id
        ? currentSession.conversationRuntimeById[convV2Id]?.followUps
        : undefined;
      const effectiveQueue = queue ?? runtimeQueue;
      const first = effectiveQueue?.items[0];
      if (first) setPrompt(first.text);
      else setPrompt('');
      setQueueCount(effectiveQueue?.items.length ?? 0);
      setHasExtras(Boolean(first && (first.contentCount > 0 || first.skills.length > 0)));
      setHasHistory(currentSession.hasConversationHistory(convId));
      setLoadingQueue(false);
    })();
    return () => { cancelled = true; };
  }, [convId, convV2Id, isScheduledConv]);

  const providerDescriptor = useMemo(
    () => providers.find((item) => item.id === selectedProvider),
    [providers, selectedProvider],
  );
  const providerModels = useMemo(() => {
    if (!selectedProvider) return [];
    const live = session.providerModelsByBackend[backendId]?.[selectedProvider];
    return live?.length ? live : providerDescriptor?.models ?? [];
  }, [backendId, providerDescriptor?.models, selectedProvider, session.providerModelsByBackend]);

  const permissionConfig = providerDescriptor?.capabilities.permissionConfig;
  const permissionModes = useMemo(
    () => PERMISSION_MODES.filter((mode) => permissionConfig?.modes?.includes(mode)),
    [permissionConfig?.modes],
  );
  const agent: string = selectedProvider ?? '';
  const smartProvider = smartWorkModeAvailable(agent, permissionConfig) ? agent : null;
  const smartAvailable = smartProvider !== null;
  const effectiveMode: ScheduleWorkMode = selectedMode === 'smart' && smartAvailable
    ? 'smart'
    : selectedMode === 'plan' && permissionConfig?.supportsPlan
      ? 'plan'
      : 'implement';

  const smartPermission = effectiveMode === 'smart' && smartProvider ? SMART_EXECUTE_PERMISSIONS[smartProvider] : null;
  const smartPlanStage = effectiveMode === 'smart' && smartProvider
    ? resolveSmartStage(smartStages(session.smartWorkMode, smartProvider).plan, providerModels)
    : null;

  const resolvedModel = useMemo(() => {
    if (smartPlanStage) return smartPlanStage.model;
    return selectedModel
      || providerModels.find((item) => item.isDefault)?.id
      || providerModels[0]?.id
      || '';
  }, [providerModels, selectedModel, smartPlanStage]);

  const providerModelsMeta = selectedProvider
    ? session.providerModelsMetaByBackend?.[backendId]?.[selectedProvider]
    : undefined;
  const currentModelDescriptor = useMemo(
    () => providerModels.find((item) => item.id === resolvedModel),
    [providerModels, resolvedModel],
  );
  const supportedReasoningEfforts = currentModelDescriptor?.supportedReasoningEfforts ?? [];
  const displayedReasoningEffort = smartPlanStage
    ? smartPlanStage.reasoningEffort
    : supportedReasoningEfforts.length === 0
      ? null
      : (selectedEffort && supportedReasoningEfforts.includes(selectedEffort) ? selectedEffort : null)
        ?? currentModelDescriptor?.defaultReasoningEffort
        ?? (supportedReasoningEfforts.includes('medium') ? 'medium' : supportedReasoningEfforts[0])
        ?? null;

  const effectivePermission: PermissionMode | undefined = smartPermission
    ? smartPermission
    : selectedPermission && permissionModes.includes(selectedPermission)
      ? selectedPermission
      : permissionConfig?.defaultMode && permissionModes.includes(permissionConfig.defaultMode)
        ? permissionConfig.defaultMode
        : permissionModes[0];

  const handleSelectProvider = (nextProvider: ProviderKind) => {
    if (nextProvider === selectedProvider) return;
    setSelectedProvider(nextProvider);
    const resolved = session.resolveDefaultScheduleConfig(backendId, entry.workspaceId, nextProvider);
    const descriptor = providers.find((item) => item.id === nextProvider);
    setSelectedProfile(resolved?.providerProfile ?? descriptor?.profiles[0]);
    setSelectedModel(resolved?.model ?? '');
    setSelectedEffort(resolved?.reasoningEffort ?? null);
    setSelectedPermission(resolved?.permissionMode ?? descriptor?.capabilities.permissionConfig?.defaultMode);
    setSelectedMode(resolved?.mode ?? 'implement');
  };

  const statusChip = (() => {
    if (isLegacy) return <Chip variant="caption" color="neutral">{t('arrange.detail.statusLegacy')}</Chip>;
    if (entry.interrupted) return <Chip variant="caption" color="rose">{t('arrange.detail.statusInterrupted')}</Chip>;
    if (isScheduledConv) return <Chip variant="caption" color="lime">{t('arrange.detail.statusScheduled')}</Chip>;
    if (entry.isDraft) return <Chip variant="caption" color="purple">{t('arrange.detail.statusDraft')}</Chip>;
    return <Chip variant="caption" color="blue">{t('arrange.detail.statusWaiting')}</Chip>;
  })();

  const switchingScheduledAgent = Boolean(isScheduledConv && conv && selectedProvider && selectedProvider !== conv.provider);
  const agentOptions = useMemo(() => {
    const map = new Map<string, ProviderDescriptor>();
    for (const item of fallbackProviders) map.set(item.id, item);
    if (selectedProvider && !map.has(selectedProvider)) {
      const current = providers.find((item) => item.id === selectedProvider);
      if (current) map.set(current.id, current);
    }
    return [...map.values()];
  }, [fallbackProviders, providers, selectedProvider]);

  const buildConfig = (): ScheduleAgentConfig | null => {
    if (!selectedProvider) return null;
    return {
      provider: selectedProvider,
      ...(selectedProfile ? { providerProfile: selectedProfile } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      reasoningEffort: normalizeReasoningEffort(displayedReasoningEffort) ?? displayedReasoningEffort ?? null,
      ...(effectivePermission ? { permissionMode: effectivePermission } : {}),
      mode: effectiveMode,
    };
  };

  const handleOpenChat = () => {
    if (isScheduledConv && conv) {
      session.selectConversation(conv.workspaceId, conv.id);
      onClose();
      onOpenConversation(conv.workspaceId, conv.id);
      return;
    }
    if (entry.kind === 'task' && entry.task) {
      const cfg = buildConfig();
      if (!cfg) return;
      const draftText = prompt.trim() ? prompt : kanbanTaskDraftText(entry.task);
      const created = session.prepareTaskDraft(entry.task, { ...cfg, prompt: draftText, open: true });
      if (created) {
        onClose();
        onOpenConversation(created.workspaceId, created.id);
      }
    }
  };

  const handleSave = async () => {
    if (saving || isLegacy) return;
    const cfg = buildConfig();
    if (!cfg || !prompt.trim()) return;

    if (entry.kind === 'task' && entry.task) {
      setSaving(true);
      const prepared = session.prepareTaskDraft(entry.task, { ...cfg, prompt: prompt.trim(), open: false });
      setSaving(false);
      if (prepared) {
        toast.success(t('arrange.detail.draftSaved', { title: entry.title }));
        onSaved?.(prepared.id);
        onClose();
      } else {
        toast.danger(t('arrange.detail.saveFailed'));
      }
      return;
    }

    if (isScheduledConv && conv) {
      if (!hasZone) return;
      const iso = backendWallClockToIso(atInput, zone);
      if (!iso || Date.parse(iso) <= Date.now()) {
        setTimeError(t('kanban.schedulePast'));
        return;
      }
      setSaving(true);
      const res = await session.updateScheduledConversation(conv.id, {
        ...cfg,
        prompt: prompt.trim(),
        at: iso,
        taskId: entry.task?.id,
      });
      setSaving(false);
      if (res.ok) {
        toast.success(t('arrange.detail.saved', { title: entry.title }));
        onSaved?.(res.conversationId);
        onClose();
      } else {
        toast.danger(t('arrange.detail.saveFailed'));
      }
    }
  };

  const handleSendNow = async () => {
    if (!conv || saving) return;
    setSaving(true);
    const ok = await session.sendScheduledNow(conv.id);
    setSaving(false);
    if (ok) onClose();
  };

  const handleCancel = async () => {
    if (saving) return;
    setSaving(true);
    await onCancelSchedule(entry);
    setSaving(false);
    onClose();
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {workspaceName ? (
          <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-body-2-medium text-text-secondary ring-1 ring-inset ring-border-button-default">
            <IconFolder6Line className="size-3.5 shrink-0 text-foreground-icon-tertiary" aria-hidden />
            {workspaceName}
          </span>
        ) : null}
        {statusChip}
        {entry.at && !entry.interrupted && Number.isFinite(Date.parse(entry.at)) ? (
          <span className="text-caption-1-regular text-text-tertiary tabular-nums">
            {formatResetInstant(Date.parse(entry.at))}
          </span>
        ) : null}
      </div>

      {isLegacy ? (
        <>
          <Alert status="info" description={t('arrange.detail.legacyNotice')} />
          {prompt ? (
            <div className="rounded-2xl border border-border-button-default bg-background-secondary-default p-3 text-body-regular whitespace-pre-wrap text-text-secondary">
              {prompt}
            </div>
          ) : null}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => { void handleCancel(); }} disabled={saving}>{t('schedule.cancel')}</Button>
            <Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          </div>
        </>
      ) : (
        <>
          {entry.interrupted ? (
            <Alert status="danger" title={t('schedule.interrupted')} />
          ) : null}

          <div className={cx('grid gap-3', isScheduledConv ? 'sm:grid-cols-2' : 'sm:grid-cols-1')}>
            {isScheduledConv ? (
              <Input
                label={t('schedule.at')}
                name="arrange-detail-at"
                type="datetime-local"
                value={atInput}
                isInvalid={Boolean(timeError)}
                onChange={(value) => { setAtInput(value); setTimeError(''); }}
                hint={timeError || (hasZone ? t('kanban.scheduleZone', { zone: kanbanTimeZoneLabel(zone) }) : t('kanban.scheduleZoneUnknown'))}
              />
            ) : null}
            <Select
              label={t('arrange.duration')}
              selectedKey={String(duration)}
              onSelectionChange={(key) => {
                if (key !== null) onChangeDuration(Number(key));
              }}
            >
              {ARRANGE_DURATIONS.map((minutes) => {
                const label = formatArrangeDuration(minutes, locale);
                return <SelectItem key={minutes} id={String(minutes)} textValue={label}>{label}</SelectItem>;
              })}
            </Select>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Select
              label={t('kanban.scheduleAgent')}
              selectedKey={selectedProvider || null}
              isDisabled={isScheduledConv && hasHistory}
              hint={isScheduledConv && hasHistory ? t('arrange.detail.agentLocked') : undefined}
              onSelectionChange={(key) => {
                if (key !== null) handleSelectProvider(String(key) as ProviderKind);
              }}
              renderValue={selectedProvider ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProviderIcon provider={selectedProvider} className="size-4 shrink-0" />
                  <span className="truncate">{providerDisplayName(selectedProvider, providerDescriptor?.displayName)}</span>
                </span>
              ) : undefined}
            >
              {agentOptions.map((item) => {
                const label = providerDisplayName(item.id, item.displayName);
                return (
                  <SelectItem key={item.id} id={item.id} textValue={label}>
                    <ProviderIcon provider={item.id} className="size-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </SelectItem>
                );
              })}
            </Select>

            <Select
              label={t('kanban.schedulePermission')}
              selectedKey={effectivePermission ?? null}
              isDisabled={effectiveMode === 'smart' || permissionModes.length <= 1}
              hint={smartPermission ? t(smartPermission === 'full-access' ? 'chat.permissionHintPi' : 'chat.smartPermissionHint') : undefined}
              onSelectionChange={(key) => {
                if (key !== null) setSelectedPermission(String(key) as PermissionMode);
              }}
              renderValue={effectivePermission ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  {permissionModeIcon(effectivePermission)}
                  <span className="truncate">{permissionModeLabel(effectivePermission, t)}</span>
                </span>
              ) : undefined}
            >
              {permissionModes.map((mode) => {
                const label = permissionModeLabel(mode, t);
                return (
                  <SelectItem key={mode} id={mode} textValue={label}>
                    {permissionModeIcon(mode)}
                    <span className="truncate">{label}</span>
                  </SelectItem>
                );
              })}
            </Select>

            {permissionConfig?.supportsPlan ? (
              <Select
                label={t('arrange.detail.workMode')}
                selectedKey={effectiveMode}
                onSelectionChange={(key) => {
                  if (key !== null) setSelectedMode(String(key) as ScheduleWorkMode);
                }}
              >
                <SelectItem id="implement" textValue={t('chat.modeImplement')}>
                  <IconCodeSSlashLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                  <span>{t('chat.modeImplement')}</span>
                </SelectItem>
                <SelectItem id="plan" textValue={t('chat.modePlan')}>
                  <IconRouteLine aria-hidden className="size-4 shrink-0 -scale-y-100 text-foreground-icon-secondary" />
                  <span>{t('chat.modePlan')}</span>
                </SelectItem>
                {smartAvailable ? (
                  <SelectItem id="smart" textValue={t('chat.modeSmart')}>
                    <IconSparkling2Line aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
                    <span>{t('chat.modeSmart')}</span>
                  </SelectItem>
                ) : null}
              </Select>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-body-2-medium text-text-secondary">{t('kanban.scheduleModel')}</span>
            {effectiveMode === 'smart' ? (
              <div className="flex flex-col gap-1 rounded-2xl border border-border-button-default bg-background-secondary-default px-3 py-2.5">
                <span className="text-body-medium text-text-primary">
                  {smartPlanStage?.model ? modelDisplayLabel(smartPlanStage.model, session.modelCatalog) : t('chat.modeSmart')}
                </span>
                <span className="text-caption-1-regular text-text-tertiary">{t('chat.smartModelHint')}</span>
              </div>
            ) : providerModels.length > 0 ? (
              <div className="rounded-2xl border border-border-button-default bg-background-primary-default p-1">
                <ModelReasoningCard
                  currentModel={resolvedModel}
                  currentModelDescriptor={currentModelDescriptor}
                  modelCatalog={session.modelCatalog}
                  providerModels={providerModels}
                  hasMoreModels={Boolean(providerModelsMeta?.hasMore)}
                  isLoadingMoreModels={Boolean(providerModelsMeta?.loadingMore)}
                  onLoadMoreModels={selectedProvider && session.loadMoreProviderModels ? () => session.loadMoreProviderModels(selectedProvider, backendId) : undefined}
                  supportedReasoningEfforts={supportedReasoningEfforts}
                  currentReasoningEffort={selectedEffort}
                  displayedReasoningEffort={displayedReasoningEffort}
                  onSelectModel={(modelId) => {
                    const nextModel = providerModels.find((item) => item.id === modelId);
                    setSelectedModel(modelId);
                    setSelectedEffort(nextModel?.defaultReasoningEffort ?? null);
                  }}
                  onSelectReasoningEffort={(effort) => {
                    setSelectedEffort(effort);
                  }}
                />
              </div>
            ) : (
              <div className="rounded-2xl border border-border-button-default bg-background-secondary-default px-3 py-2.5 text-body-regular text-text-tertiary">
                {t('kanban.scheduleModelDefault')}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Textarea
              label={t('arrange.detail.prompt')}
              placeholder={loadingQueue ? t('arrange.detail.loadingQueue') : t('arrange.detail.promptPlaceholder')}
              value={prompt}
              onChange={setPrompt}
              rows={5}
              isDisabled={loadingQueue}
              hint={
                loadingQueue
                  ? t('arrange.detail.loadingQueue')
                  : isScheduledConv && queueCount > 1
                    ? t('arrange.detail.queueCountNote', { count: queueCount })
                    : isScheduledConv && queueCount === 0
                      ? t('arrange.detail.emptyQueueHint')
                      : entry.kind === 'task'
                        ? t('arrange.detail.draftNote')
                        : undefined
              }
            />
            {hasExtras ? (
              <p className={cx(
                'text-caption-1-regular',
                switchingScheduledAgent ? 'text-text-error-primary' : 'text-text-tertiary',
              )}>
                {t('arrange.detail.hasAttachments')}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="small"
                leadingIcon={IconExternalLinkLine}
                onClick={handleOpenChat}
                disabled={saving}
              >
                {t('arrange.open')}
              </Button>
              {isScheduledConv && !entry.interrupted ? (
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() => { void handleSendNow(); }}
                  disabled={saving || loadingQueue || queueCount === 0}
                >
                  {t('schedule.sendNow')}
                </Button>
              ) : null}
              {isScheduledConv ? (
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => { void handleCancel(); }}
                  disabled={saving}
                >
                  {t('schedule.cancel')}
                </Button>
              ) : null}
            </div>
            <div className="ms-auto flex items-center gap-2">
              <Button variant="secondary" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
              <Button
                variant="primary"
                onClick={() => { void handleSave(); }}
                disabled={saving || loadingQueue || !selectedProvider || !prompt.trim() || (isScheduledConv && !hasZone)}
              >
                {t('common.save')}
              </Button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
