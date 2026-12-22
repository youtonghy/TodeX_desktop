#!/usr/bin/env node
// Desktop and web share their renderer: every file under src/renderer that
// both clients have must be byte-identical, except the platform modules
// below. Compares against the sibling checkout (../TodeX_web from desktop,
// ../TodeX_desktop from web) and skips when it is not there.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Files each client implements for itself (see src/renderer/platform/types.ts). */
const PLATFORM_FILES = new Set([
  'main.tsx',
  'demo/index.ts',
  'platform/index.ts',
  'platform/slots.ts',
  'lib/storage.ts',
  'lib/historyKeyStore.ts',
  'lib/sshPasswordStore.ts',
  'lib/localApproval.ts',
  // Each catalog carries its own client's extra keys.
  'i18n/messages/en.ts',
  'i18n/messages/zh-CN.ts',
  'i18n/messages/ja.ts',
  'i18n/messages/ko.ts',
]);

/** Files that exist intentionally only in Desktop (Electron/container/updater). */
const DESKTOP_ONLY_FILES = new Set([
  'components/BrowserPane.tsx',
  'components/WindowControlBar.tsx',
  'components/container/ContainerConversationPrep.tsx',
  'components/container/ContainerFreezer.tsx',
  'components/container/ContainerLogsDialog.tsx',
  'components/container/ContainerMountCleanup.tsx',
  'components/container/CreateContainerDialog.tsx',
  'components/nativeViewHost.ts',
  'components/settings/ContainerSettings.tsx',
  'components/settings/LocalBackendSettings.tsx',
  'components/settings/UpdateSettings.tsx',
  'components/settings/dockerProblem.ts',
  'components/settings/useUpdateState.ts',
  'components/webAccess/WebAccessBrowserSettings.tsx',
  'components/webAccess/WebAccessLogin.tsx',
  'components/webAccess/WebAccessRequestDialog.tsx',
  'components/webAccess/WebAccessSettings.tsx',
  'components/webAccess/useWebAccessState.ts',
  'components/kindlePanel/KindlePanelSettings.tsx',
  'components/kindlePanel/useKindlePanelState.ts',
  'components/workspace/ContainerWorkspaceFlow.tsx',
  'components/workspace/useContainerWorkspaceFlow.tsx',
  'demo/container.ts',
  'demo/localBackend.ts',
  'demo/terminalBench.ts',
  'demo/webAccess.ts',
  'demo/kindlePanel.ts',
  'index.html',
  'lib/browserDesktop.ts',
  'lib/debugLogger.ts',
  'lib/ipcWebSocket.ts',
  'lib/logRedaction.ts',
  'lib/webAccess.ts',
  'platform/AppOverlays.tsx',
  'public/favicon.ico',
  'session/containerConnection.ts',
  'session/containerFreeze.ts',
  'session/containerIdle.ts',
  'session/containerPrefs.ts',
  'session/containerPrepare.ts',
  'session/containerProfileIds.ts',
  'session/containerSetup.ts',
  'session/localPairing.ts',
  'session/useIpcDaemonConflicts.ts',
  'session/useNativeIpcReminder.ts',
]);

/** Files or prefixes that exist intentionally only in Web (public site, browser demo driver). */
const WEB_ONLY_FILES = new Set([
  'AppRoot.tsx',
  'components/IosUnsupportedNotice.tsx',
  'demo/autoplay.ts',
  'demo/driver.ts',
  'demo/entry.tsx',
  'demo/isolate.ts',
  'demo/playback.ts',
  'demo/scenes.ts',
  'demo/walkthrough.ts',
  'jsqr.d.ts',
  'lib/webDeployment.ts',
  'lib/webPlatform.ts',
  'workbench.tsx',
]);

const isDesktopOnly = (path) => DESKTOP_ONLY_FILES.has(path);
const isWebOnly = (path) => WEB_ONLY_FILES.has(path) || path.startsWith('site/');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const name = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name;
const isWeb = name === 'todex-web';
const sibling = resolve(root, '..', isWeb ? 'TodeX_desktop' : 'TodeX_web');
const ours = join(root, 'src/renderer');
const theirs = join(sibling, 'src/renderer');

if (!existsSync(theirs)) {
  console.log(`check-shared-sync: ${relative(root, sibling) || sibling} not found, skipped`);
  process.exit(0);
}

function files(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const ourPaths = files(ours).map((path) => relative(ours, path).split('\\').join('/'));
const theirPaths = files(theirs).map((path) => relative(theirs, path).split('\\').join('/'));
const ourSet = new Set(ourPaths);
const theirSet = new Set(theirPaths);

const drifted = ourPaths
  .filter((path) => !PLATFORM_FILES.has(path) && theirSet.has(path))
  .filter((path) => !readFileSync(join(ours, path)).equals(readFileSync(join(theirs, path))));

const missingInSibling = ourPaths.filter((path) => (
  !PLATFORM_FILES.has(path) && !theirSet.has(path) && !(isWeb ? isWebOnly(path) : isDesktopOnly(path))
));
const extraInSibling = theirPaths.filter((path) => (
  !PLATFORM_FILES.has(path) && !ourSet.has(path) && !(isWeb ? isDesktopOnly(path) : isWebOnly(path))
));

if (drifted.length || missingInSibling.length || extraInSibling.length) {
  if (drifted.length) {
    console.error(`check-shared-sync: these shared renderer files differ from ${sibling}:`);
    for (const path of drifted) console.error(`  src/renderer/${path}`);
  }
  if (missingInSibling.length) {
    console.error(`check-shared-sync: shared renderer files missing in ${sibling}:`);
    for (const path of missingInSibling) console.error(`  src/renderer/${path}`);
  }
  if (extraInSibling.length) {
    console.error(`check-shared-sync: shared renderer files only in ${sibling}:`);
    for (const path of extraInSibling) console.error(`  src/renderer/${path}`);
  }
  console.error('Apply the change to both clients (platform differences belong in src/renderer/platform/).');
  process.exit(1);
}
console.log('check-shared-sync: shared renderer files match');
