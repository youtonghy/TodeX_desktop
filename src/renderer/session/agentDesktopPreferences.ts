import { createStoredPreferences } from './store/storedPreferences';

/** Where a live view of the agent's desktop tools shows: a Workbench tab in
 * the side panel, or a card pinned above the composer. */
export type LiveViewPlacement = 'sidebar' | 'composer';

/** Per-device placement of the agent browser and Computer Use live views;
 * never synced to the backend. */
export type AgentDesktopPreferences = {
  browserPlacement: LiveViewPlacement;
  computerPlacement: LiveViewPlacement;
};

const placement = (value: unknown, fallback: LiveViewPlacement): LiveViewPlacement =>
  value === 'sidebar' || value === 'composer' ? value : fallback;

const store = createStoredPreferences<AgentDesktopPreferences>({
  storageKey: 'todex.agentDesktop.v1',
  defaults: { browserPlacement: 'sidebar', computerPlacement: 'sidebar' },
  parse: (record, defaults) => ({
    browserPlacement: placement(record.browserPlacement, defaults.browserPlacement),
    computerPlacement: placement(record.computerPlacement, defaults.computerPlacement),
  }),
});

export const getAgentDesktopPreferences = store.get;
export const setAgentDesktopPreferences = store.set;
export const useAgentDesktopPreferences = store.use;
