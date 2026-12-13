import { useCallback, useState } from 'react';
import type { Key } from 'react-aria-components';
import { applyAccent } from '@/components/application/theme/accent';
import { GlossSwatch, RainbowGlossWell, type GlossHue } from '@/components/application/theme/accent-gloss';
import { useAccentSelection } from '@/components/application/theme/use-accent-selection';
import { TemplateCopyProvider } from '@/components/foundations/template-copy/template-copy';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Slider } from '@/components/base/slider/slider';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Switch } from '@/components/base/switch/switch';
import { ComboBox, ComboBoxItem } from './ui/combo-box';
import { SettingsCard, SettingsNote, SettingsRow } from './settings/SettingsRows';
import {
  APPEARANCE_SCALE_MAX,
  APPEARANCE_SCALE_MIN,
  DEFAULT_APPEARANCE,
  listSystemFonts,
  updateAppearance,
  useAppearance,
  type ThemeSource,
} from '../lib/appearance';
import {
  setAppIconStyle,
  setSidebarIconMotion,
  setSidebarLayout,
  setSidebarPaging,
  useAppIconStyle,
  useSidebarIconMotion,
  useSidebarLayout,
  useSidebarPaging,
  type IconStyle,
  type SidebarIconMotion,
  type SidebarLayout,
  type SidebarPaging,
} from '../session/sidebarLayout';
import { setWorkbenchTabAxis, useWorkbenchTabAxis, type WorkbenchTabAxis } from '../session/workbenchTabAxis';
import { useT, type MessageKey } from '../i18n';

const DEFAULT_FONT_KEY = '__default__';

/** BoardUI's Color page palette: eight preset accents, then a custom color. */
const ACCENT_HUES = ['blue', 'violet', 'pink', 'red', 'amber', 'emerald', 'cyan', 'indigo'] as const satisfies readonly GlossHue[];

/** The accent row: BoardUI's glossy swatches re-tint every interactive
 * surface through the accent engine, which keeps the choice in localStorage
 * (main.tsx re-applies it before the first render). */
function AccentPicker() {
  const t = useT();
  const selection = useAccentSelection();
  const activeHue = selection === null ? 'blue' : selection.kind === 'preset' ? selection.hue : null;
  // The custom color well and its picker render BoardUI's English copy.
  const translate = useCallback((text: string) => {
    const copy: Record<string, string> = {
      'Custom color': t('settings.accentCustom'),
      'Custom accent color': t('settings.accentCustom'),
      'Saturation and brightness': t('agentCreator.saturation'),
      Hue: t('agentCreator.hue'),
      'Hex color': t('agentCreator.hex'),
    };
    return copy[text] ?? text;
  }, [t]);

  return (
    <TemplateCopyProvider translate={translate}>
      <div role="group" aria-label={t('settings.accent')} className="flex flex-wrap items-center justify-end gap-2">
        {ACCENT_HUES.map((hue) => (
          <GlossSwatch
            key={hue}
            hue={hue}
            cellClassName="size-6"
            active={hue === activeHue}
            label={t(`settings.accent.${hue}` as MessageKey)}
          />
        ))}
        <RainbowGlossWell cellClassName="size-6" placement="bottom end" active={selection?.kind === 'custom'} />
      </div>
    </TemplateCopyProvider>
  );
}

export function AppearanceSettings() {
  const t = useT();
  const appearance = useAppearance();
  const sidebarLayout = useSidebarLayout();
  const iconStyle = useAppIconStyle();
  const sidebarIconMotion = useSidebarIconMotion();
  const sidebarPaging = useSidebarPaging();
  const workbenchTabAxis = useWorkbenchTabAxis();
  // undefined: not requested yet; null: the platform cannot list fonts.
  const [fonts, setFonts] = useState<string[] | null | undefined>(undefined);
  const defaultLabel = t('settings.fontDefault');
  const [typedFont, setTypedFont] = useState(appearance.fontFamily ?? '');
  const [scale, setScale] = useState(Math.round(appearance.scale * 100));

  const families = fonts ?? [];
  const items = [
    { id: DEFAULT_FONT_KEY, name: defaultLabel },
    ...(appearance.fontFamily && !families.includes(appearance.fontFamily) ? [{ id: appearance.fontFamily, name: appearance.fontFamily }] : []),
    ...families.map((family) => ({ id: family, name: family })),
  ];

  const selectFont = (key: Key | null) => {
    if (key === null) return;
    updateAppearance({ fontFamily: key === DEFAULT_FONT_KEY ? null : String(key) });
  };

  const reset = () => {
    updateAppearance(DEFAULT_APPEARANCE);
    applyAccent(null);
    setTypedFont('');
    setScale(100);
  };

  return (
    <>
      <SettingsCard>
        <SettingsRow label={t('settings.theme')} description={t('settings.themeHint')}>
          <SegmentedControl
            aria-label={t('settings.theme')}
            selectedKeys={[appearance.theme]}
            onSelectionChange={(keys) => {
              const [theme] = [...keys] as ThemeSource[];
              if (theme) updateAppearance({ theme });
            }}
          >
            <SegmentedControlItem id="system">{t('settings.themeSystem')}</SegmentedControlItem>
            <SegmentedControlItem id="light">{t('settings.themeLight')}</SegmentedControlItem>
            <SegmentedControlItem id="dark">{t('settings.themeDark')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.accent')} description={t('settings.accentHint')}>
          <AccentPicker />
        </SettingsRow>
        <SettingsRow label={t('settings.sidebarLayout')} description={t('settings.sidebarLayoutHint')}>
          <SegmentedControl
            aria-label={t('settings.sidebarLayout')}
            selectedKeys={[sidebarLayout]}
            onSelectionChange={(keys) => {
              const [next] = [...keys] as SidebarLayout[];
              if (next) setSidebarLayout(next);
            }}
          >
            <SegmentedControlItem id="split">{t('settings.sidebarLayoutSplit')}</SegmentedControlItem>
            <SegmentedControlItem id="unified">{t('settings.sidebarLayoutUnified')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.sidebarPaging')} description={t('settings.sidebarPagingHint')}>
          <SegmentedControl
            aria-label={t('settings.sidebarPaging')}
            selectedKeys={[sidebarPaging]}
            onSelectionChange={(keys) => {
              const [next] = [...keys] as SidebarPaging[];
              if (next) setSidebarPaging(next);
            }}
          >
            <SegmentedControlItem id="pages">{t('settings.sidebarPagingPages')}</SegmentedControlItem>
            <SegmentedControlItem id="more">{t('settings.sidebarPagingMore')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.workbenchTabs')} description={t('settings.workbenchTabsHint')}>
          <SegmentedControl
            aria-label={t('settings.workbenchTabs')}
            selectedKeys={[workbenchTabAxis]}
            onSelectionChange={(keys) => {
              const [next] = [...keys] as WorkbenchTabAxis[];
              if (next) setWorkbenchTabAxis(next);
            }}
          >
            <SegmentedControlItem id="vertical">{t('settings.workbenchTabsVertical')}</SegmentedControlItem>
            <SegmentedControlItem id="horizontal">{t('settings.workbenchTabsHorizontal')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.iconStyle')} description={t('settings.iconStyleHint')}>
          <SegmentedControl
            aria-label={t('settings.iconStyle')}
            selectedKeys={[iconStyle]}
            onSelectionChange={(keys) => {
              const [next] = [...keys] as IconStyle[];
              if (next) setAppIconStyle(next);
            }}
          >
            <SegmentedControlItem id="remix">{t('settings.iconStyleRemix')}</SegmentedControlItem>
            <SegmentedControlItem id="stroke">{t('settings.iconStyleStroke')}</SegmentedControlItem>
            <SegmentedControlItem id="solid">{t('settings.iconStyleSolid')}</SegmentedControlItem>
            <SegmentedControlItem id="bulk">{t('settings.iconStyleBulk')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.sidebarIconMotion')} description={t('settings.sidebarIconMotionHint')}>
          <SegmentedControl
            aria-label={t('settings.sidebarIconMotion')}
            selectedKeys={[sidebarIconMotion]}
            onSelectionChange={(keys) => {
              const [next] = [...keys] as SidebarIconMotion[];
              if (next) setSidebarIconMotion(next);
            }}
          >
            <SegmentedControlItem id="static">{t('settings.sidebarIconMotionStatic')}</SegmentedControlItem>
            <SegmentedControlItem id="animated">{t('settings.sidebarIconMotionAnimated')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
      </SettingsCard>
      <SettingsCard>
        <SettingsRow label={t('settings.font')} description={fonts === null ? t('settings.fontUnavailable') : t('settings.fontHint')}>
          {fonts === null ? (
            // Without the Local Font Access API, any installed family is typed.
            <Input
              aria-label={t('settings.font')}
              size="small"
              className="w-56"
              placeholder={defaultLabel}
              value={typedFont}
              onChange={setTypedFont}
              onBlur={() => updateAppearance({ fontFamily: typedFont.trim() || null })}
            />
          ) : (
            <ComboBox
              aria-label={t('settings.font')}
              className="w-56"
              // defaultItems lets the ComboBox filter by what is typed.
              defaultItems={items}
              selectedKey={appearance.fontFamily ?? DEFAULT_FONT_KEY}
              onSelectionChange={selectFont}
              // The first listing asks for permission, so it runs from the click.
              onOpenChange={(open) => { if (open && fonts === undefined) void listSystemFonts().then(setFonts); }}
            >
              {(item: { id: string; name: string }) => (
                <ComboBoxItem id={item.id} textValue={item.name}>
                  <span className="truncate" style={item.id === DEFAULT_FONT_KEY ? undefined : { fontFamily: `"${item.name}"` }}>{item.name}</span>
                </ComboBoxItem>
              )}
            </ComboBox>
          )}
        </SettingsRow>
        <SettingsRow label={t('settings.boldText')} description={t('settings.boldTextHint')}>
          <Switch size="sm" aria-label={t('settings.boldText')} isSelected={appearance.boldText} onChange={(boldText) => updateAppearance({ boldText })} />
        </SettingsRow>
      </SettingsCard>
      <SettingsCard>
        <SettingsNote className="flex flex-col gap-1 py-3">
          <Slider
            label={t('settings.scale')}
            thumbLabel={t('settings.scale')}
            minValue={APPEARANCE_SCALE_MIN * 100}
            maxValue={APPEARANCE_SCALE_MAX * 100}
            step={5}
            value={scale}
            onChange={setScale}
            // Applied on release: resizing the page under the thumb mid-drag
            // would move the slider away from the pointer.
            onChangeEnd={(value) => updateAppearance({ scale: value / 100 })}
            formatOptions={{ style: 'unit', unit: 'percent', maximumFractionDigits: 0 }}
          />
          <p>{t('settings.scaleHint')}</p>
        </SettingsNote>
      </SettingsCard>
      <div>
        <Button size="small" variant="secondary" onClick={reset}>{t('settings.appearanceReset')}</Button>
      </div>
    </>
  );
}
