import { useState } from 'react';
import type { Key } from 'react-aria-components';
import { Input } from '@/components/base/input/input';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Select, SelectItem } from '@/components/base/select/select';
import { Switch } from '@/components/base/switch/switch';
import { ComboBox, ComboBoxItem } from '../ui/combo-box';
import { SettingsCard, SettingsGroup, SettingsRow } from './SettingsRows';
import {
  TERMINAL_FONT_SIZE_MAX,
  TERMINAL_FONT_SIZE_MIN,
  setTerminalPreferences,
  useTerminalPreferences,
  type TerminalCursorStyle,
} from '../../session/terminalPreferences';
import { listSystemFonts } from '../../lib/appearance';
import { useT } from '../../i18n';

const FONT_SIZES = Array.from({ length: TERMINAL_FONT_SIZE_MAX - TERMINAL_FONT_SIZE_MIN + 1 }, (_, index) => TERMINAL_FONT_SIZE_MIN + index);
const DEFAULT_FONT_KEY = '__default__';

/** The fixed-pitch families among `families`: narrow and wide glyphs measure
 * the same. A family the canvas cannot load falls back to sans-serif and so
 * drops out. When nothing passes (no canvas), every family is kept. */
function monospaceFamilies(families: string[]): string[] {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return families;
  const monospace = families.filter((family) => {
    context.font = `16px "${family.replace(/"/g, '')}", sans-serif`;
    const narrow = context.measureText('iiiiiiiiii').width;
    return narrow > 0 && Math.abs(narrow - context.measureText('WWWWWWWWWW').width) < 0.5;
  });
  return monospace.length > 0 ? monospace : families;
}

/** Terminal look and the shell integration switch; saved per device. */
export function TerminalSettings() {
  const t = useT();
  const preferences = useTerminalPreferences();
  // undefined: not requested yet; null: the platform cannot list fonts.
  const [fonts, setFonts] = useState<string[] | null | undefined>(undefined);
  const defaultLabel = t('settings.terminalFontDefault');
  const [typedFont, setTypedFont] = useState(preferences.fontFamily);

  const families = fonts ?? [];
  const items = [
    { id: DEFAULT_FONT_KEY, name: defaultLabel },
    ...(preferences.fontFamily && !families.includes(preferences.fontFamily) ? [{ id: preferences.fontFamily, name: preferences.fontFamily }] : []),
    ...families.map((family) => ({ id: family, name: family })),
  ];

  const selectFont = (key: Key | null) => {
    if (key === null) return;
    setTerminalPreferences({ fontFamily: key === DEFAULT_FONT_KEY ? '' : String(key) });
  };

  return (
    <SettingsGroup label={t('settings.terminal')}>
      <SettingsCard>
        <SettingsRow label={t('settings.terminalFontSize')}>
          <Select
            aria-label={t('settings.terminalFontSize')}
            selectedKey={String(preferences.fontSize)}
            triggerClassName="h-8 w-auto gap-1 rounded-lg px-2 py-1.5"
            onSelectionChange={(value) => setTerminalPreferences({ fontSize: Number(value) })}
          >
            {FONT_SIZES.map((size) => (
              <SelectItem key={size} id={String(size)} textValue={String(size)}>{size}</SelectItem>
            ))}
          </Select>
        </SettingsRow>
        <SettingsRow label={t('settings.terminalFont')} description={fonts === null ? t('settings.fontUnavailable') : t('settings.terminalFontHint')}>
          {fonts === null ? (
            // Without the Local Font Access API, any installed family is typed.
            <Input
              aria-label={t('settings.terminalFont')}
              size="small"
              className="w-56"
              placeholder={defaultLabel}
              value={typedFont}
              onChange={setTypedFont}
              onBlur={() => setTerminalPreferences({ fontFamily: typedFont.trim() })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setTerminalPreferences({ fontFamily: typedFont.trim() });
              }}
            />
          ) : (
            <ComboBox
              aria-label={t('settings.terminalFont')}
              className="w-56"
              // defaultItems lets the ComboBox filter by what is typed.
              defaultItems={items}
              selectedKey={preferences.fontFamily || DEFAULT_FONT_KEY}
              onSelectionChange={selectFont}
              // The first listing asks for permission, so it runs from the click.
              onOpenChange={(open) => {
                if (open && fonts === undefined) void listSystemFonts().then((list) => setFonts(list && monospaceFamilies(list)));
              }}
            >
              {(item: { id: string; name: string }) => (
                <ComboBoxItem id={item.id} textValue={item.name}>
                  <span className="truncate" style={item.id === DEFAULT_FONT_KEY ? undefined : { fontFamily: `"${item.name}"` }}>{item.name}</span>
                </ComboBoxItem>
              )}
            </ComboBox>
          )}
        </SettingsRow>
        <SettingsRow label={t('settings.terminalCursor')}>
          <SegmentedControl
            aria-label={t('settings.terminalCursor')}
            selectedKeys={[preferences.cursorStyle]}
            onSelectionChange={(keys) => {
              const [cursorStyle] = [...keys] as TerminalCursorStyle[];
              if (cursorStyle) setTerminalPreferences({ cursorStyle });
            }}
          >
            <SegmentedControlItem id="block">{t('settings.terminalCursorBlock')}</SegmentedControlItem>
            <SegmentedControlItem id="bar">{t('settings.terminalCursorBar')}</SegmentedControlItem>
            <SegmentedControlItem id="underline">{t('settings.terminalCursorUnderline')}</SegmentedControlItem>
          </SegmentedControl>
        </SettingsRow>
        <SettingsRow label={t('settings.terminalShellIntegration')} description={t('settings.terminalShellIntegrationHint')}>
          <Switch
            size="sm"
            aria-label={t('settings.terminalShellIntegration')}
            isSelected={preferences.shellIntegration}
            onChange={(shellIntegration) => setTerminalPreferences({ shellIntegration })}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsGroup>
  );
}
