// Desktop implementation of the shared platform interface (./types.ts) over
// the preload bridge. Members read `window.todexDesktop` when used: the dev
// demo installs its browser stand-in after the modules load.
import { isContainerProfile, useContainerProfileIds } from '../session/containerProfileIds';
import { createIndexedDbHistoryCacheStore } from '../lib/historyCacheIdb';
import { isWebAccessPage, webAccessAllows, webAccessBackends, webAccessDeviceIds, webAccessProfiles } from '../lib/webAccess';
import type { Platform } from './types';

export type * from './types';

const bridge = () => window.todexDesktop;
const NO_CONTAINERS: ReadonlySet<string> = new Set();

function hostOs(): Platform['os'] {
  // Optional: shortcuts read it while modules load, before the demo bridge exists.
  const os = window.todexDesktop?.shell.platform;
  return os === 'darwin' || os === 'win32' || os === 'linux' ? os : 'other';
}

const desktopPlatform: Platform = {
  kind: 'desktop',
  productName: 'TodeX Desktop',
  storagePrefix: 'todex.desktop',
  get os() { return hostOs(); },
  get windowChrome() { return bridge().app.windowChrome; },
  reservedNewShortcuts: false,
  store: {
    get: (key) => bridge().store.get(key),
    set: (key, value) => bridge().store.set(key, value),
  },
  app: {
    focus: () => bridge().app.focus(),
    paste: () => bridge().app.paste(),
    // The main process forwards Cmd+W as a close request; unhandled, it
    // closes the window so the platform shortcut keeps working.
    onCloseShortcut: (handler) => bridge().app.onCloseRequest(() => {
      if (!handler()) bridge().app.closeWindow();
    }),
  },
  theme: {
    shouldUseDark: () => bridge().theme.shouldUseDark(),
    setSource: (source) => bridge().theme.setSource(source),
    onUpdated: (listener) => bridge().theme.onUpdated(listener),
  },
  backendUrlProblem: () => null,
  files: {
    pickDirectory: () => bridge().dialog.openDirectory(),
    openPath: (path) => bridge().shell.openPath(path),
    openWith: (path) => bridge().shell.openWith(path),
    reveal: (path) => bridge().shell.showItemInFolder(path),
    pathForFile: (file) => bridge().files.pathForFile(file) || null,
  },
  get preview() { return bridge().preview; },
  meshBeacons: () => bridge().mesh.beacons(),
  historyCache: createIndexedDbHistoryCacheStore(),
  get legacyAgentBrowser() { return bridge().legacyAgentBrowser; },
  containers: {
    useProfileIds: useContainerProfileIds,
    isContainerProfile,
  },
};

/** The same renderer in a browser on the LAN (lib/webAccess.ts): the serving
 * desktop pins the backends, and nothing here reaches this computer. */
const webAccessPlatform: Platform = {
  kind: 'web',
  productName: desktopPlatform.productName,
  storagePrefix: desktopPlatform.storagePrefix,
  os: navigator.userAgent.includes('Mac') ? 'darwin' : navigator.userAgent.includes('Win') ? 'win32' : 'other',
  windowChrome: 'native',
  // Browsers reserve Cmd+N and Cmd+Shift+T.
  reservedNewShortcuts: true,
  store: desktopPlatform.store,
  app: {
    focus: desktopPlatform.app.focus,
    paste: desktopPlatform.app.paste,
    // An unhandled Cmd+W is the browser's own.
    onCloseShortcut: (handler) => bridge().app.onCloseRequest(() => { handler(); }),
  },
  theme: desktopPlatform.theme,
  backendUrlProblem: () => null,
  deployment: {
    get backends() { return webAccessBackends(); },
    profiles: webAccessProfiles,
  },
  settingsAccess: webAccessAllows,
  deviceIds: webAccessDeviceIds,
  containers: {
    useProfileIds: () => NO_CONTAINERS,
    isContainerProfile: () => false,
  },
};

export const platform: Platform = isWebAccessPage ? webAccessPlatform : desktopPlatform;
