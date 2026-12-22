import { setIpcFetchImpl, setIpcWebSocketImpl } from '@todex/protocol/ipcServerUrl';
import type { BackendConnectionProfile } from '@todex/protocol/todex';
import type { TodeXDesktopApi } from '../../preload/index';
import type { WebAccessGrant } from '../../preload/webAccessTypes';
import { t } from '../i18n';

/**
 * This renderer as the page a TodeX desktop serves to a browser on the LAN
 * (Settings → Web access; main process: src/main/webAccess). The desktop
 * signs in to the backends itself: this page only knows their names, reaches
 * them through `/backend/<route>/…` on its own origin, and holds no device
 * key. The desktop refuses what its user has not opened; hiding those
 * settings here is only so nobody runs into the refusal.
 */

/** Set by the desktop in the page it serves; read while modules load. */
export const isWebAccessPage = typeof document !== 'undefined'
  && document.querySelector('meta[name="todex-web-access"]') !== null;

type WebAccessSession = {
  backends: { id: string; route: string; name: string; labelColor?: string; tenantId?: string; deviceId?: string }[];
  grants: WebAccessGrant[];
  preferences: Record<string, unknown>;
  browser: { name: string };
};

export type LoginAnswer =
  | { status: 'ok' | 'denied' | 'busy' | 'unreachable' }
  | { status: 'pending'; matchCode: string; expiresAt: number }
  | { status: 'limited'; retryAfterMs: number };
export type PollAnswer = { status: 'ok' | 'pending' | 'rejected' | 'expired' | 'unreachable' };

/** The sign-in calls, replaced by the demo preview. */
export type WebAccessLoginApi = {
  login: (code: string) => Promise<LoginAnswer>;
  poll: () => Promise<PollAnswer>;
  cancel: () => Promise<void>;
};

let session: WebAccessSession | null = null;

function api(path: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
}

export const webAccessLogin: WebAccessLoginApi = {
  login: async (code) => {
    try {
      return await (await api('/api/login', { code })).json() as LoginAnswer;
    } catch {
      return { status: 'unreachable' };
    }
  },
  poll: async () => {
    try {
      return await (await api('/api/login/poll', {})).json() as PollAnswer;
    } catch {
      return { status: 'unreachable' };
    }
  },
  cancel: async () => {
    await api('/api/login/cancel', {}).catch(() => undefined);
  },
};

/** Loads what this sign-in may use; false when it has to sign in (again). */
export async function openWebAccessSession(): Promise<boolean> {
  try {
    const response = await api('/api/session');
    if (!response.ok) return false;
    session = await response.json() as WebAccessSession;
    return true;
  } catch {
    return false;
  }
}

let leaving = false;
/** The desktop ended this sign-in: the reload shows the sign-in page. */
function signedOut(): void {
  if (leaving) return;
  leaving = true;
  window.location.reload();
}

export async function signOutOfWebAccess(): Promise<void> {
  await api('/api/logout', {});
  signedOut();
}

/** Forgets what this browser stored (layout, drafts, cached lists), keeping the sign-in. */
export function clearWebAccessData(): void {
  for (const key of Object.keys(window.localStorage)) {
    if (key.startsWith('todex.')) window.localStorage.removeItem(key);
  }
}

/** `todex-ipc://<route>/v2/…` → `/backend/<route>/v2/…` on this origin. */
function gatewayUrl(input: string | URL, protocol = window.location.protocol): string {
  const url = new URL(String(input));
  return `${protocol}//${window.location.host}/backend/${url.hostname}${url.pathname}${url.search}`;
}

/** Lets the shared transport reach the desktop's backends through this page's origin. */
export function installWebAccessTransport(): void {
  setIpcFetchImpl((async (input: string | URL, init?: RequestInit) => {
    const response = await fetch(gatewayUrl(input), { ...init, credentials: 'same-origin' });
    if (response.status === 401) {
      const { code } = await response.clone().json().catch(() => ({})) as { code?: string };
      if (code === 'SIGNED_OUT') signedOut();
    }
    return response;
  }) as typeof fetch);
  setIpcWebSocketImpl(class extends WebSocket {
    constructor(url: string | URL) {
      super(gatewayUrl(url, 'wss:'));
      this.addEventListener('close', (event) => { if (event.code === 4401) signedOut(); });
    }
  });
}

export function webAccessBackends(): { id: string; name: string }[] {
  return (session?.backends ?? []).map(({ id, name }) => ({ id, name }));
}

/** This desktop's backends as profiles without addresses or keys. */
export function webAccessProfiles<Profile extends BackendConnectionProfile>(stored: Profile[], template: Profile): Profile[] {
  return (session?.backends ?? []).map((backend) => ({
    ...template,
    ...stored.find((profile) => profile.id === backend.id),
    id: backend.id,
    name: backend.name,
    labelColor: backend.labelColor,
    tenantId: backend.tenantId ?? template.tenantId,
    serverUrl: `todex-ipc://${backend.route}`,
    deviceSecret: '',
    // The hop from this page is HTTPS; the desktop encrypts to the backend.
    encryptionProtocol: 'none',
    encryptionPublicKey: '',
    transportVerified: false,
    disabled: false,
  }));
}

/** The desktop's device ids: its backends see this page's requests as theirs. */
export function webAccessDeviceIds(): string[] {
  return (session?.backends ?? []).flatMap(({ deviceId }) => (deviceId ? [deviceId] : []));
}

export function webAccessBrowserName(): string {
  return session?.browser.name ?? '';
}

const AREA_GRANTS: Record<string, WebAccessGrant | 'never'> = {
  connection: 'never',
  mesh: 'never',
  cli: 'cli',
  ssh: 'ssh',
  agent: 'agent-tools',
  'agent-calling': 'agent-calling',
  'agent-presets': 'agent-calling',
  'smart-work-mode': 'smart-voice',
  'voice-input': 'smart-voice',
  'history-cleanup': 'history-cleanup',
};

export function webAccessAllows(area: string): boolean {
  const needed = AREA_GRANTS[area];
  return !needed || (needed !== 'never' && Boolean(session?.grants.includes(needed)));
}

const SMART_MODE_KEY = 'todex.desktop.smartWorkMode.v1';
/** The tour shows a newcomer around; whoever serves this page is none. */
const TOUR_KEY = 'todex.desktop.tour.v1';
const HISTORY_SEED_PREFIX = 'todex.desktop.historySeed.v1.';

/** The browser bridge's stores for a page served by a desktop. */
export function webAccessStores(local: TodeXDesktopApi['store']): Pick<TodeXDesktopApi, 'store' | 'secureStore'> {
  return {
    store: {
      get: async (key) => {
        const shared = session?.preferences[key] ?? (key === TOUR_KEY ? { completedAt: 0 } : null);
        // Smart mode follows the desktop unless this browser may set its own.
        if (key === SMART_MODE_KEY && !webAccessAllows('smart-work-mode')) return shared;
        return await local.get(key) ?? shared;
      },
      set: async (key, value) => {
        try {
          await local.set(key, value);
        } catch (error) {
          window.dispatchEvent(new CustomEvent('todex-storage-error', { detail: { key } }));
          throw error;
        }
      },
    },
    secureStore: {
      // The desktop's history key, asked for each time: it stays in this
      // page's memory and is never stored in the browser.
      get: async (key) => {
        if (!key.startsWith(HISTORY_SEED_PREFIX)) return null;
        const response = await api(`/api/history-key?backend=${encodeURIComponent(key.slice(HISTORY_SEED_PREFIX.length))}`);
        if (response.status === 401) signedOut();
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(t('history.keyFailed'));
        return (await response.json() as { key: string | null }).key;
      },
      set: async (_key, value) => {
        if (value !== null) throw new Error(t('history.keyFailed'));
      },
      available: async () => false,
    },
  };
}
