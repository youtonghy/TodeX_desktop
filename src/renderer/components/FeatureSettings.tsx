import { IconCalendarTodoLine, IconTerminalLine, IconTimeLine, IconTimerLine } from '@/components/foundations/icons/icons';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Switch } from '@/components/base/switch/switch';
import { SettingsCard, SettingsGroup, SettingsRow } from './settings/SettingsRows';
import { FEATURE_REQUIRES, setFeatureMode, useFeatureModes, type FeatureId, type FeatureMode } from '../session/featureToggles';
import { useT, type MessageKey } from '../i18n';

/** `toggle` features live in the composer, not the sidebar: they are only on or off. */
const FEATURES: Array<{ id: FeatureId; label: MessageKey; hint: MessageKey; icon: typeof IconTimerLine; toggle?: boolean }> = [
  { id: 'scheduledConversations', label: 'schedule.feature', hint: 'settings.featureScheduleHint', icon: IconTimerLine, toggle: true },
  { id: 'terminal', label: 'sidebar.terminal', hint: 'settings.featureTerminalHint', icon: IconTerminalLine },
  { id: 'kanban', label: 'sidebar.kanban', hint: 'settings.featureKanbanHint', icon: IconCalendarTodoLine },
  { id: 'arrange', label: 'sidebar.arrange', hint: 'settings.featureArrangeHint', icon: IconTimeLine },
];

/** Shows each optional sidebar feature, folds it under "More", or turns it off. */
export function FeatureSettings() {
  const t = useT();
  const modes = useFeatureModes();
  const needsOff = (id: FeatureId) => {
    const needs = FEATURE_REQUIRES[id];
    return Boolean(needs && modes[needs] === 'off');
  };
  return (
    <SettingsGroup description={t('settings.featuresNote')}>
      <SettingsCard>
        {FEATURES.map(({ id, label, hint, icon, toggle }) => (
          // A feature built on one that is off has nothing to set.
          needsOff(id) ? null : (
          <SettingsRow key={id} icon={icon} label={t(label)} description={t(hint)}>
            {toggle ? (
              <Switch
                size="sm"
                aria-label={t(label)}
                isSelected={modes[id] !== 'off'}
                onChange={(on) => setFeatureMode(id, on ? 'shown' : 'off')}
              />
            ) : (
              <SegmentedControl
                aria-label={t(label)}
                selectedKeys={[modes[id]]}
                onSelectionChange={(keys) => {
                  const [mode] = [...keys] as FeatureMode[];
                  if (mode) setFeatureMode(id, mode);
                }}
              >
                <SegmentedControlItem id="shown">{t('settings.featureShown')}</SegmentedControlItem>
                <SegmentedControlItem id="folded">{t('settings.featureFolded')}</SegmentedControlItem>
                <SegmentedControlItem id="off">{t('settings.featureOff')}</SegmentedControlItem>
              </SegmentedControl>
            )}
          </SettingsRow>
          )
        ))}
      </SettingsCard>
    </SettingsGroup>
  );
}
