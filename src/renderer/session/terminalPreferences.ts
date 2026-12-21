import { createStoredPreferences } from './store/storedPreferences';

export type TerminalCursorStyle = 'block' | 'bar' | 'underline';

/** Per-device terminal preferences; never synced to the backend. */
export type TerminalPreferences = {
  fontSize: number;
  /** Empty for the built-in monospace stack. */
  fontFamily: string;
  cursorStyle: TerminalCursorStyle;
  /** Load the TodeX bash/zsh/fish integration into new local shells. */
  shellIntegration: boolean;
};

export const TERMINAL_FONT_SIZE_MIN = 11;
export const TERMINAL_FONT_SIZE_MAX = 20;
export const DEFAULT_TERMINAL_FONT_FAMILY = '"SFMono-Regular", "Cascadia Code", "Liberation Mono", Menlo, monospace';

const store = createStoredPreferences<TerminalPreferences>({
  storageKey: 'todex.terminal.v1',
  defaults: { fontSize: 13, fontFamily: '', cursorStyle: 'block', shellIntegration: true },
  parse: (record, defaults) => {
    const fontSize = typeof record.fontSize === 'number' && Number.isFinite(record.fontSize)
      ? Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(record.fontSize)))
      : defaults.fontSize;
    const cursorStyle = record.cursorStyle === 'bar' || record.cursorStyle === 'underline' || record.cursorStyle === 'block'
      ? record.cursorStyle
      : defaults.cursorStyle;
    return {
      fontSize,
      fontFamily: typeof record.fontFamily === 'string' ? record.fontFamily.slice(0, 200) : defaults.fontFamily,
      cursorStyle,
      shellIntegration: typeof record.shellIntegration === 'boolean' ? record.shellIntegration : defaults.shellIntegration,
    };
  },
});

export const getTerminalPreferences = store.get;
export const setTerminalPreferences = store.set;
export const useTerminalPreferences = store.use;

/** The font stack a terminal uses: the chosen family first, then the default stack. */
export function terminalFontFamily(family: string): string {
  const chosen = family.trim();
  return chosen ? `${/[\s,"']/.test(chosen) && !chosen.includes(',') ? `"${chosen.replace(/"/g, '')}"` : chosen}, ${DEFAULT_TERMINAL_FONT_FAMILY}` : DEFAULT_TERMINAL_FONT_FAMILY;
}
