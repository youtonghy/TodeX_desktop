import { useEffect } from 'react';
import type { ProviderModelDescriptor } from '@todex/protocol/v2';
import { Select, SelectItem } from '@/components/base/select/select';
import { useT } from '../../i18n';
import { resolveSmartStage, SMART_WORK_MODE_PROVIDER, type SmartStage, type SmartWorkModeConfig } from '../../session/smartWorkMode';
import type { SmartWorkModeSession } from '../../session/sessionTypes';
import { ModelEffortPicker } from './ModelEffortPicker';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow, SettingsValueField } from './SettingsRows';

/** Compact select trigger for the right side of a settings row (as in SettingsPanel). */
const ROW_SELECT_TRIGGER = 'h-8 w-auto gap-1 rounded-lg px-2 py-1.5';
const NO_SKILL = '__none__';

/**
 * Settings → Smart work mode: the plan and execute stages of Claude Code's
 * smart work mode (models, efforts and the plan skill), one configuration
 * for this device. Models and skills come from the focused backend's
 * Claude Code.
 */
export function SmartWorkModeSettings({ session }: { session: SmartWorkModeSession }) {
  const t = useT();
  const config = session.smartWorkMode;
  const provider = session.v2Providers.find((item) => item.id === SMART_WORK_MODE_PROVIDER && item.available);
  const liveModels = session.providerModels[SMART_WORK_MODE_PROVIDER];
  const models = liveModels?.length ? liveModels : provider?.models ?? [];
  const catalog = session.capabilityCatalogs[SMART_WORK_MODE_PROVIDER];
  const { refreshCapabilityCatalog } = session;
  useEffect(() => {
    if (provider && !catalog) void refreshCapabilityCatalog(SMART_WORK_MODE_PROVIDER);
  }, [catalog, provider, refreshCapabilityCatalog]);

  if (!provider) {
    return (
      <div className="flex flex-col gap-6">
        <p className="px-3 text-body-2-regular text-text-secondary">{t('smart.description')}</p>
        <SettingsCard>
          <SettingsNote role="status">{t('smart.unavailable')}</SettingsNote>
        </SettingsCard>
      </div>
    );
  }

  const skills = [...new Set((catalog?.skills?.skills ?? []).filter((item) => item.valid).map((item) => item.name))]
    .sort((a, b) => a.localeCompare(b));
  const configuredSkill = config.plan.skill;
  const skillListed = !configuredSkill || skills.includes(configuredSkill);
  const update = (next: SmartWorkModeConfig) => session.setSmartWorkMode(next);
  const disabled = !session.smartWorkModeHydrated;

  return (
    <div className="flex flex-col gap-6">
      <p className="px-3 text-body-2-regular text-text-secondary">{t('smart.description')}</p>
      <SettingsGroup label={t('smart.planStage')}>
        <SettingsCard>
          <SettingsRow label={t('smart.model')} description={t('smart.planModelHint')}>
            <StageModelPicker
              session={session}
              label={`${t('smart.planStage')} · ${t('smart.model')}`}
              stage={config.plan}
              models={models}
              isDisabled={disabled}
              onChange={(stage) => update({ ...config, plan: { ...config.plan, ...stage } })}
            />
          </SettingsRow>
          <SettingsRow label={t('smart.skill')} description={t('smart.skillHint')}>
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
              label={`${t('smart.executeStage')} · ${t('smart.model')}`}
              stage={config.execute}
              models={models}
              isDisabled={disabled}
              onChange={(stage) => update({ ...config, execute: stage })}
            />
          </SettingsRow>
          <SettingsRow label={t('smart.permission')} description={t('smart.permissionHint')}>
            <SettingsValueField className="w-auto pe-2">{t('smart.permissionAuto')}</SettingsValueField>
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
    </div>
  );
}

/** A stage's model and effort; an unlisted model shows (and runs) as the default. */
function StageModelPicker({ session, label, stage, models, isDisabled, onChange }: {
  session: SmartWorkModeSession;
  label: string;
  stage: SmartStage;
  models: ProviderModelDescriptor[];
  isDisabled: boolean;
  onChange: (stage: SmartStage) => void;
}) {
  const resolved = resolveSmartStage(stage, models);
  return (
    <ModelEffortPicker
      label={label}
      value={resolved}
      models={models}
      modelCatalog={session.modelCatalog}
      isDisabled={isDisabled}
      onChange={(next) => onChange({ model: next.model ?? resolved.model, reasoningEffort: next.reasoningEffort })}
    />
  );
}
