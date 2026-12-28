import { useEffect, useState } from 'react';
import { providerDisplayName, type ProviderModelDescriptor } from '@todex/protocol/v2';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Select, SelectItem } from '@/components/base/select/select';
import { useT } from '../../i18n';
import { resolveSmartStage, SMART_EXECUTE_PERMISSIONS, SMART_WORK_MODE_PROVIDERS, smartStages, type SmartStage, type SmartStages, type SmartWorkModeProvider, withSmartStages } from '../../session/smartWorkMode';
import type { SmartWorkModeSession } from '../../session/sessionTypes';
import { ModelEffortPicker } from './ModelEffortPicker';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow, SettingsValueField } from './SettingsRows';

/** Compact select trigger for the right side of a settings row (as in SettingsPanel). */
const ROW_SELECT_TRIGGER = 'h-8 w-auto gap-1 rounded-lg px-2 py-1.5';
const NO_SKILL = '__none__';

/**
 * Settings → Smart work mode: the plan and execute stages (models, efforts
 * and the plan skill) of each agent it runs on, one configuration per agent
 * for this device. Models and skills come from the focused backend's agent.
 */
export function SmartWorkModeSettings({ session }: { session: SmartWorkModeSession }) {
  const t = useT();
  const [picked, setPicked] = useState<SmartWorkModeProvider | null>(null);
  const available = (id: SmartWorkModeProvider) => session.v2Providers.find((item) => item.id === id && item.available);
  // Opens on the first agent the backend has, until one is picked.
  const agent = picked ?? SMART_WORK_MODE_PROVIDERS.find((id) => available(id)) ?? SMART_WORK_MODE_PROVIDERS[0];
  const agentName = providerDisplayName(agent);
  const config = smartStages(session.smartWorkMode, agent);
  const provider = available(agent);
  const liveModels = session.providerModels[agent];
  const models = liveModels?.length ? liveModels : provider?.models ?? [];
  const catalog = session.capabilityCatalogs[agent];
  const { refreshCapabilityCatalog } = session;
  useEffect(() => {
    if (provider && !catalog) void refreshCapabilityCatalog(agent);
  }, [agent, catalog, provider, refreshCapabilityCatalog]);

  const header = (
    <div className="flex flex-col gap-4">
      <p className="px-3 text-body-2-regular text-text-secondary">{t('smart.description')}</p>
      <SegmentedControl
        aria-label={t('smart.agent')}
        className="self-start"
        selectedKeys={[agent]}
        onSelectionChange={(keys) => {
          const [next] = [...keys] as SmartWorkModeProvider[];
          if (next) setPicked(next);
        }}
      >
        {SMART_WORK_MODE_PROVIDERS.map((id) => (
          <SegmentedControlItem key={id} id={id}>{providerDisplayName(id)}</SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );

  // A backend from before Pi's Plan mode has the agent, but not the mode.
  const unsupported = provider?.capabilities.permissionConfig?.supportsPlan === false;
  if (!provider || unsupported) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <SettingsCard>
          <SettingsNote role="status">{t(unsupported ? 'smart.unsupported' : 'smart.unavailable', { agent: agentName })}</SettingsNote>
        </SettingsCard>
      </div>
    );
  }

  const skills = [...new Set((catalog?.skills?.skills ?? []).filter((item) => item.valid).map((item) => item.name))]
    .sort((a, b) => a.localeCompare(b));
  const configuredSkill = config.plan.skill;
  const skillListed = !configuredSkill || skills.includes(configuredSkill);
  const update = (next: SmartStages) => session.setSmartWorkMode(withSmartStages(session.smartWorkMode, agent, next));
  const fullAccess = SMART_EXECUTE_PERMISSIONS[agent] === 'full-access';
  const disabled = !session.smartWorkModeHydrated;

  return (
    <div className="flex flex-col gap-6">
      {header}
      <SettingsGroup label={t('smart.planStage')}>
        <SettingsCard>
          <SettingsRow label={t('smart.model')} description={t('smart.planModelHint')}>
            <StageModelPicker
              session={session}
              agent={agent}
              label={`${t('smart.planStage')} · ${t('smart.model')}`}
              stage={config.plan}
              models={models}
              isDisabled={disabled}
              onChange={(stage) => update({ ...config, plan: { ...config.plan, ...stage } })}
            />
          </SettingsRow>
          <SettingsRow label={t('smart.skill')} description={t('smart.skillHint', { agent: agentName })}>
            <Select
              aria-label={t('smart.skill')}
              selectedKey={configuredSkill || NO_SKILL}
              isDisabled={disabled}
              triggerClassName={ROW_SELECT_TRIGGER}
              onSelectionChange={(value) => {
                const skill = value === NO_SKILL || value == null ? '' : String(value);
                update({ ...config, plan: { ...config.plan, skill } });
              }}
            >
              <SelectItem id={NO_SKILL} textValue={t('smart.skillNone')}>{t('smart.skillNone')}</SelectItem>
              {!skillListed ? (
                <SelectItem id={configuredSkill} textValue={t('smart.skillNotFound', { skill: configuredSkill })}>
                  {t('smart.skillNotFound', { skill: configuredSkill })}
                </SelectItem>
              ) : null}
              {skills.map((name) => <SelectItem key={name} id={name} textValue={name}>{name}</SelectItem>)}
            </Select>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup label={t('smart.executeStage')}>
        <SettingsCard>
          <SettingsRow label={t('smart.model')} description={t('smart.executeModelHint')}>
            <StageModelPicker
              session={session}
              agent={agent}
              label={`${t('smart.executeStage')} · ${t('smart.model')}`}
              stage={config.execute}
              models={models}
              isDisabled={disabled}
              onChange={(stage) => update({ ...config, execute: stage })}
            />
          </SettingsRow>
          <SettingsRow label={t('smart.permission')} description={fullAccess ? t('smart.permissionHintFullAccess', { agent: agentName }) : t('smart.permissionHint')}>
            <SettingsValueField className="w-auto pe-2">{fullAccess ? t('chat.permissionFullAccess') : t('smart.permissionAuto')}</SettingsValueField>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
    </div>
  );
}

/** A stage's model and effort; an unlisted model shows (and runs) as the
 * default. Without a model list there is no default to show either. */
function StageModelPicker({ session, agent, label, stage, models, isDisabled, onChange }: {
  session: SmartWorkModeSession;
  agent: SmartWorkModeProvider;
  label: string;
  stage: SmartStage;
  models: ProviderModelDescriptor[];
  isDisabled: boolean;
  onChange: (stage: SmartStage) => void;
}) {
  const t = useT();
  const resolved = resolveSmartStage(stage, models);
  const meta = session.providerModelsMeta?.[agent];
  if (!resolved.model) return <SettingsValueField className="w-auto pe-2">{t('smart.modelUnset')}</SettingsValueField>;
  return (
    <ModelEffortPicker
      label={label}
      value={resolved}
      models={models}
      hasMoreModels={Boolean(meta?.hasMore)}
      isLoadingMoreModels={Boolean(meta?.loadingMore)}
      onLoadMoreModels={session.loadMoreProviderModels ? () => session.loadMoreProviderModels(agent) : undefined}
      modelCatalog={session.modelCatalog}
      isDisabled={isDisabled}
      onChange={(next) => onChange({ model: next.model ?? resolved.model, reasoningEffort: next.reasoningEffort })}
    />
  );
}
