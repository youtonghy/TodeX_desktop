import { useEffect, useState } from 'react';
import type { WebAccessState } from '../../../preload/webAccessTypes';

/** The main process's web access state, live; `null` until the first read. */
export function useWebAccessState(): WebAccessState | null {
  const [state, setState] = useState<WebAccessState | null>(null);
  useEffect(() => {
    let live = true;
    const unsubscribe = window.todexDesktop.webAccess.onState(setState);
    void window.todexDesktop.webAccess.getState().then((initial) => {
      if (live) setState((current) => current ?? initial);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return state;
}
