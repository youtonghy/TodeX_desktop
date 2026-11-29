import { useEffect, useState } from 'react';
import type { AgentPreset, AgentPresetInput, ProviderDescriptor, ProviderKind, ProviderModelDescriptor, V2ApiClient } from '@todex/protocol/v2';
import { AGENT_PRESET_LIMITS, providerDisplayName } from '@todex/protocol/v2';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Label } from '@/components/base/input/label';
import { Select, SelectItem } from '@/components/base/select/select';
import { Textarea } from '@/components/base/textarea/textarea';
import { Modal } from '@/components/ui/modal';
import { useT } from '../../i18n';
import type { TodeXSession } from '../../session/useTodeXSession';
import { ProviderIcon } from '../ProviderIcon';
import { ModelEffortPicker } from '../settings/ModelEffortPicker';

/** The Select key of "left to the caller". */
const CALLER = '__caller__';
/** Agents that take a true system prompt; the others get it as an instruction block in the first message. */
const NATIVE_SYSTEM_PROMPT: readonly ProviderKind[] = ['claude-code', 'codex'];

const encoder = new TextEncoder();

/**
 * Create or edit an Agent preset (`preset` set means edit). The agent, model
 * and effort are each locked when set and left to the calling agent when
 * empty; a model needs an agent and an effort needs a model.
 */
export function AgentPresetFormModal({ preset, presets, api, providers, workspace, modelCatalog, onSubmit, onClose }: {
  preset?: AgentPreset;
  /** Every preset of the backend, for the unique-name check. */
  presets: AgentPreset[];
  api: Pick<V2ApiClient, 'listProviderModels'>;
  providers: ProviderDescriptor[];
  workspace: string;
  modelCatalog: TodeXSession['modelCatalog'];
  onSubmit: (input: AgentPresetInput) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const editing = Boolean(preset);
  const [name, setName] = useState(preset?.name ?? '');
  const [description, setDescription] = useState(preset?.description ?? '');
  const [systemPrompt, setSystemPrompt] = useState(preset?.systemPrompt ?? '');
  const [agent, setAgent] = useState<ProviderKind | null>(preset?.agent ?? null);
  const [model, setModel] = useState<string | null>(preset?.model ?? null);
  const [reasoningEffort, setReasoningEffort] = useState<string | null>(preset?.reasoningEffort ?? null);
  const [models, setModels] = useState<ProviderModelDescriptor[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // The agent's live model list, its descriptor's models until (or unless) it answers.
  useEffect(() => {
    const provider = providers.find(item => item.id === agent);
    setModels(provider?.models ?? []);
    if (!agent || !workspace) return;
    let current = true;
    api.listProviderModels(agent, workspace)
      .then((result) => { if (current && result.models.length) setModels(result.models); })
      .catch(() => { /* keep the descriptor's models */ });
    return () => { current = false; };
  }, [agent, api, providers, workspace]);

  // Available agents, plus a locked one the backend no longer offers so it stays shown.
  const listed = providers.filter(provider => provider.available || provider.id === agent);
  const unknownAgent = agent && !providers.some(provider => provider.id === agent) ? agent : null;

  const trimmed = name.trim();
  const nameError = !trimmed ? t('agentPresets.nameRequired')
    : trimmed.length > AGENT_PRESET_LIMITS.nameMaxChars ? t('agentPresets.nameTooLong', { max: AGENT_PRESET_LIMITS.nameMaxChars })
      : presets.some(item => item.id !== preset?.id && item.name.trim().toLowerCase() === trimmed.toLowerCase()) ? t('agentPresets.nameTaken')
        : '';
  const promptError = !systemPrompt.trim() ? t('agentPresets.systemPromptRequired')
    : encoder.encode(systemPrompt).length > AGENT_PRESET_LIMITS.systemPromptMaxBytes ? t('agentPresets.systemPromptTooLong')
      : '';
  const descriptionError = description.length > AGENT_PRESET_LIMITS.descriptionMaxChars;
  const valid = !nameError && !promptError && !descriptionError;

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onSubmit({
        name: trimmed,
        description: description.trim(),
        systemPrompt,
        agent,
        model: agent ? model : null,
        reasoningEffort: agent && model ? reasoningEffort : null,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('agentPresets.saveFailed'));
      setSubmitting(false);
    }
  };

  const formId = editing ? 'agent-preset-edit' : 'agent-preset-create';
  return (
    <Modal
      isOpen
      onOpenChange={(open) => { if (!open && !submitting) onClose(); }}
      title={editing ? t('agentPresets.editTitle') : t('agentPresets.createTitle')}
      description={editing ? preset?.name : t('agentPresets.formHint')}
      size="md"
      isDismissable={!submitting}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>{t('common.cancel')}</Button>
          <Button type="submit" form={formId} disabled={!valid || submitting} aria-busy={submitting || undefined}>
            {editing ? t('common.save') : t('agentPresets.create')}
          </Button>
        </>
      )}
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Input
          className="w-full"
          label={t('agentPresets.name')}
          placeholder={t('agentPresets.namePlaceholder')}
          value={name}
          onChange={setName}
          autoFocus
          maxLength={AGENT_PRESET_LIMITS.nameMaxChars}
          isRequired
          isInvalid={Boolean(name) && Boolean(nameError)}
          hint={name ? nameError || undefined : undefined}
        />
        <Textarea
          label={t('agentPresets.descriptionLabel')}
          placeholder={t('agentPresets.descriptionPlaceholder')}
          value={description}
          onChange={setDescription}
          rows={2}
          autoResize
          maxRows={5}
          maxLength={AGENT_PRESET_LIMITS.descriptionMaxChars}
          showCount
          hint={t('agentPresets.descriptionHint')}
        />
        <Textarea
          label={t('agentPresets.systemPrompt')}
          placeholder={t('agentPresets.systemPromptPlaceholder')}
          value={systemPrompt}
          onChange={setSystemPrompt}
          rows={5}
          autoResize
          maxRows={14}
          isRequired
          isInvalid={Boolean(systemPrompt) && Boolean(promptError)}
          hint={systemPrompt && promptError ? promptError : undefined}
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
      </form>
    </Modal>
  );
}
