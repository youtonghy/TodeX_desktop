import { useEffect, useState } from 'react';
import type { KindlePanelState } from '../../../preload/kindlePanelTypes';

/** The main process's Kindle panel server state, live; `null` until the first read. */
export function useKindlePanelState(): KindlePanelState | null {
  const [state, setState] = useState<KindlePanelState | null>(null);
  useEffect(() => {
    let live = true;
    const unsubscribe = window.todexDesktop.kindlePanel.onState(setState);
    void window.todexDesktop.kindlePanel.getState().then((initial) => {
      if (live) setState((current) => current ?? initial);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return state;
}
