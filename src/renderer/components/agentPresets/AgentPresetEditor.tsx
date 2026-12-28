import { useEffect, useMemo, useState } from 'react';
import type { AgentPreset, AgentPresetInput, ProviderDescriptor, ProviderKind, ProviderModelDescriptor, V2ApiClient } from '@todex/protocol/v2';
import { AGENT_PRESET_LIMITS, providerDisplayName } from '@todex/protocol/v2';
import { AgentCreator } from '@/components/application/multi-agent-chat/agent-editor';
import type { Agent } from '@/components/application/multi-agent-chat/data';
import { Button } from '@/components/base/buttons/button';
import { Label } from '@/components/base/input/label';
import { Select, SelectItem } from '@/components/base/select/select';
import { Textarea } from '@/components/base/textarea/textarea';
import { TemplateCopyProvider } from '@/components/foundations/template-copy/template-copy';
import { useT } from '../../i18n';
import { presetAvatar } from '../../session/agentPresetAvatar';
import type { ModelCatalog } from '../../session/sessionTypes';
import { ProviderIcon } from '../ProviderIcon';
import { ModelEffortPicker } from '../settings/ModelEffortPicker';
import { SettingsSubpage } from '../settings/SettingsRows';
import { agentCreatorTranslator } from './agentCreatorCopy';

/** The Select key of "left to the caller". */
const CALLER = '__caller__';
/** Agents that take a true system prompt; the others get it as an instruction block in the first message. */
const NATIVE_SYSTEM_PROMPT: readonly ProviderKind[] = ['claude-code', 'codex'];

const encoder = new TextEncoder();

/**
 * Create or edit an Agent preset (`preset` set means edit) on a settings
 * subpage: the BoardUI agent creator for its avatar, name and description,
 * then the system prompt and the agent, model and effort, each locked when
 * set and left to the calling agent when empty.
 */
export function AgentPresetEditor({ preset, presets, api, providers, workspace, modelCatalog, storesAvatars, onSubmit, onClose }: {
  preset?: AgentPreset;
  /** Every preset of the backend, for the unique-name check. */
  presets: AgentPreset[];
  api: Pick<V2ApiClient, 'listProviderModels'>;
  providers: ProviderDescriptor[];
  workspace: string;
  modelCatalog: ModelCatalog;
  /** `false`: the backend keeps no avatar, so changes to it are not saved. */
  storesAvatars: boolean | null;
  onSubmit: (input: AgentPresetInput) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const translate = useMemo(() => agentCreatorTranslator(t), [t]);
  const editing = Boolean(preset);
  // The creator's own shape; `label` and the voice preferences are not used.
  const [agentCard, setAgentCard] = useState<Agent>(() => ({
    id: preset?.id ?? 'new',
    name: preset?.name ?? '',
    label: '',
    description: preset?.description ?? '',
    // A new preset's generated avatar is seeded by the count: stable, and
    // different from the previous new one.
    avatar: presetAvatar({ id: preset?.id ?? `new-${presets.length}`, avatar: preset?.avatar ?? null }),
  }));
  const [systemPrompt, setSystemPrompt] = useState(preset?.systemPrompt ?? '');
  const [agent, setAgent] = useState<ProviderKind | null>(preset?.agent ?? null);
  const [model, setModel] = useState<string | null>(preset?.model ?? null);
  const [reasoningEffort, setReasoningEffort] = useState<string | null>(preset?.reasoningEffort ?? null);
  const [models, setModels] = useState<ProviderModelDescriptor[]>([]);
  const [hasMoreModels, setHasMoreModels] = useState(false);
  const [loadingMoreModels, setLoadingMoreModels] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // The agent's live model list, its descriptor's models until (or unless) it answers.
  useEffect(() => {
    const provider = providers.find(item => item.id === agent);
    setModels(provider?.models ?? []);
    setHasMoreModels(false);
    setLoadingMoreModels(false);
    if (!agent || !workspace) return;
    let current = true;
    api.listProviderModels(agent, workspace)
      .then((result) => {
        if (!current) return;
        if (result.models.length) setModels(result.models);
        const more = Boolean(result.hasMoreModels);
        setHasMoreModels(more);
        if (more && preset?.model && preset.agent === agent && !result.models.some((item) => item.id === preset.model)) {
          setLoadingMoreModels(true);
          void api.listProviderModels(agent, workspace, { includeMore: true })
            .then((full) => {
              if (!current) return;
              if (full.models.length) setModels(full.models);
              setHasMoreModels(Boolean(full.hasMoreModels));
            })
            .catch(() => {})
            .finally(() => { if (current) setLoadingMoreModels(false); });
        }
      })
      .catch(() => { /* keep the descriptor's models */ });
    return () => { current = false; };
  }, [agent, api, preset?.agent, preset?.model, providers, workspace]);

  const loadMoreModels = async () => {
    if (!agent || !workspace || loadingMoreModels) return;
    setLoadingMoreModels(true);
    try {
      const result = await api.listProviderModels(agent, workspace, { includeMore: true });
      if (result.models.length) setModels(result.models);
      setHasMoreModels(Boolean(result.hasMoreModels));
    } catch {
      // Keep the pinned list; the user can retry.
    } finally {
      setLoadingMoreModels(false);
    }
  };

  // Available agents, plus a locked one the backend no longer offers so it stays shown.
  const listed = providers.filter(provider => provider.available || provider.id === agent);
  const unknownAgent = agent && !providers.some(provider => provider.id === agent) ? agent : null;

  const name = agentCard.name;
  const trimmed = name.trim();
  const nameError = !trimmed ? t('agentPresets.nameRequired')
    : trimmed.length > AGENT_PRESET_LIMITS.nameMaxChars ? t('agentPresets.nameTooLong', { max: AGENT_PRESET_LIMITS.nameMaxChars })
      : presets.some(item => item.id !== preset?.id && item.name.trim().toLowerCase() === trimmed.toLowerCase()) ? t('agentPresets.nameTaken')
        : '';
  const promptError = encoder.encode(systemPrompt).length > AGENT_PRESET_LIMITS.systemPromptMaxBytes ? t('agentPresets.systemPromptTooLong') : '';
  const descriptionError = agentCard.description.length > AGENT_PRESET_LIMITS.descriptionMaxChars;
  const valid = !nameError && !promptError && !descriptionError;

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onSubmit({
        name: trimmed,
        description: agentCard.description.trim(),
        systemPrompt,
        agent,
        model: agent ? model : null,
        reasoningEffort: agent && model ? reasoningEffort : null,
        // A backend without avatars refuses the field.
        ...(storesAvatars === false ? {} : { avatar: { ...agentCard.avatar } }),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('agentPresets.saveFailed'));
      setSubmitting(false);
    }
  };

  return (
    <SettingsSubpage
      title={editing ? t('agentPresets.editTitle') : t('agentPresets.createTitle')}
      description={t('agentPresets.formHint')}
      onBack={() => { if (!submitting) onClose(); }}
    >
      <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <TemplateCopyProvider translate={translate}>
          {/* The creator is laid out for a ~360px panel (its shape arc spans
              the width); wider, the arc spreads past its stage. */}
          <div className="mx-auto w-full max-w-[420px]">
          <AgentCreator
            agent={agentCard}
            onChange={setAgentCard}
            embedded
            hideLabel
            nameMaxLength={AGENT_PRESET_LIMITS.nameMaxChars}
          />
          </div>
        </TemplateCopyProvider>
        {storesAvatars === false ? <p className="px-3 text-caption-1-regular text-text-tertiary">{t('agentPresets.avatarUnsupported')}</p> : null}
        {name && nameError ? <p role="alert" className="px-3 text-body-2-regular text-text-error-primary">{nameError}</p> : null}
        <Textarea
          label={t('agentPresets.systemPrompt')}
          placeholder={t('agentPresets.systemPromptPlaceholder')}
          value={systemPrompt}
          onChange={setSystemPrompt}
          rows={6}
          autoResize
          maxRows={20}
          isInvalid={Boolean(promptError)}
          hint={promptError || t('agentPresets.systemPromptHint')}
        />
        <div className="flex flex-col gap-3">
          <Select
            label={t('agentPresets.agent')}
            selectedKey={agent ?? CALLER}
            onSelectionChange={(value) => {
              const next = value === CALLER || value == null ? null : String(value) as ProviderKind;
              if (next === agent) return;
              setAgent(next);
              setModel(null);
              setReasoningEffort(null);
            }}
          >
            {[
              <SelectItem key={CALLER} id={CALLER} textValue={t('agentPresets.caller')}>{t('agentPresets.caller')}</SelectItem>,
              ...listed.map(provider => (
                <SelectItem key={provider.id} id={provider.id} textValue={provider.displayName}>
                  <ProviderIcon provider={provider.id} className="size-4 shrink-0 text-foreground-icon-secondary" />
                  {provider.displayName}
                </SelectItem>
              )),
              ...(unknownAgent ? [
                <SelectItem key={unknownAgent} id={unknownAgent} textValue={providerDisplayName(unknownAgent)}>
                  <ProviderIcon provider={unknownAgent} className="size-4 shrink-0 text-foreground-icon-secondary" />
                  {providerDisplayName(unknownAgent)}
                </SelectItem>,
              ] : []),
            ]}
          </Select>
          <div className="flex flex-col gap-1.5">
            <Label elementType="span">{t('agentPresets.modelEffort')}</Label>
            <div className="flex">
              <ModelEffortPicker
                label={t('agentPresets.modelEffort')}
                value={{ model, reasoningEffort }}
                models={models}
                hasMoreModels={hasMoreModels}
                isLoadingMoreModels={loadingMoreModels}
                onLoadMoreModels={loadMoreModels}
                modelCatalog={modelCatalog}
                isDisabled={!agent}
                unset={{
                  model: agent ? t('agentPresets.modelUnset') : t('agentPresets.modelNeedsAgent'),
                  effort: t('agentPresets.effortUnset'),
                  clearModel: t('agentPresets.clearModel'),
                  clearEffort: t('agentPresets.clearEffort'),
                }}
                onChange={(next) => {
                  setModel(next.model);
                  setReasoningEffort(next.model ? next.reasoningEffort : null);
                }}
              />
            </div>
          </div>
          <p className="text-body-2-regular text-text-secondary">{t('agentPresets.lockedHint')}</p>
          {!agent || !NATIVE_SYSTEM_PROMPT.includes(agent) ? (
            <p className="text-caption-1-regular text-text-tertiary">{t('agentPresets.promptDelivery')}</p>
          ) : null}
        </div>
        {error ? <p role="alert" className="text-body-2-regular text-text-error-primary">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>{t('common.cancel')}</Button>
          <Button type="submit" disabled={!valid || submitting} aria-busy={submitting || undefined}>
            {editing ? t('common.save') : t('agentPresets.create')}
          </Button>
        </div>
      </form>
    </SettingsSubpage>
  );
}
