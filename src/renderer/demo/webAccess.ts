// Web access fixtures: the desktop's settings page and the sign-in page.
import type { TodeXDesktopApi } from '../../preload/index';
import type { WebAccessState } from '../../preload/webAccessTypes';
import type { WebAccessLoginApi } from '../lib/webAccess';

export function demoWebAccess(withRequest: boolean): TodeXDesktopApi['webAccess'] {
  const now = Date.now();
  let state: WebAccessState = {
    enabled: true,
    running: true,
    error: null,
    port: 7360,
    accessCode: 'K7MPX-4RTQH',
    urls: ['https://192.168.1.20:7360/'],
    fingerprint: Array.from({ length: 32 }, (_, index) => ((index * 37 + 11) % 256).toString(16).padStart(2, '0').toUpperCase()).join(':'),
    grants: ['ssh'],
    browsers: [
      { id: 'demo-phone', name: 'Safari · iPhone', address: '192.168.1.31', approvedAt: now - 86_400_000, lastSeenAt: now - 300_000, signedIn: true },
      { id: 'demo-tablet', name: 'Chrome · Android', address: '192.168.1.42', approvedAt: now - 20 * 86_400_000, lastSeenAt: now - 9 * 86_400_000, signedIn: false },
    ],
    requests: withRequest ? [{ id: 'demo-request', matchCode: '482913', name: 'Edge · Windows', address: '192.168.1.57', expiresAt: now + 180_000 }] : [],
  };
  const listeners = new Set<(next: WebAccessState) => void>();
  const patch = async (change: Partial<WebAccessState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener(state);
    return state;
  };
  return {
    available: true,
    getState: async () => state,
    setEnabled: (enabled) => patch({ enabled, running: enabled }),
    setPort: (port) => patch({ port, urls: [`https://192.168.1.20:${port}/`] }),
    setGrants: (grants) => patch({ grants }),
    regenerateCode: () => patch({ accessCode: 'W3NDJ-8YFBC', browsers: state.browsers.map((browser) => ({ ...browser, signedIn: false })) }),
    removeBrowser: (id) => patch({ browsers: state.browsers.filter((browser) => browser.id !== id) }),
    decide: (id) => patch({ requests: state.requests.filter((request) => request.id !== id) }),
    onState: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** `?demo&webAccess=login`: any code but `wrong` leads to the waiting screen. */
export function demoWebAccessLogin(): WebAccessLoginApi | null {
  if (new URLSearchParams(window.location.search).get('webAccess') !== 'login') return null;
  return {
    login: async (code) => (code === 'wrong' ? { status: 'denied' } : { status: 'pending', matchCode: '482913', expiresAt: Date.now() + 180_000 }),
    poll: async () => ({ status: 'pending' }),
    cancel: async () => undefined,
  };
}
