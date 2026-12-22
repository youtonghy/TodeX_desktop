// Kindle panel demo fixture for `?demo&kindlePanel=1`.
import type { TodeXDesktopApi } from '../../preload/index';
import type { KindlePanelState } from '../../preload/kindlePanelTypes';

export function demoKindlePanel(): TodeXDesktopApi['kindlePanel'] {
  let state: KindlePanelState = {
    enabled: true,
    running: true,
    error: null,
    port: 8765,
    refreshIntervalSec: 10,
    urls: ['http://192.168.1.20:8765'],
    previewUrl: 'http://127.0.0.1:8765/preview',
  };
  const listeners = new Set<(next: KindlePanelState) => void>();
  const patch = async (change: Partial<KindlePanelState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener(state);
    return state;
  };
  return {
    available: true,
    getState: async () => state,
    setEnabled: (enabled) => patch({
      enabled,
      running: enabled,
      urls: enabled ? [`http://192.168.1.20:${state.port}`] : [],
      previewUrl: enabled ? `http://127.0.0.1:${state.port}/preview` : null,
    }),
    setPort: (port) => patch({
      port,
      urls: state.enabled ? [`http://192.168.1.20:${port}`] : [],
      previewUrl: state.enabled ? `http://127.0.0.1:${port}/preview` : null,
    }),
    setRefreshInterval: (refreshIntervalSec) => patch({ refreshIntervalSec }),
    onState: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
