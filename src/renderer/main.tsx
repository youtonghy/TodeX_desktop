import { StrictMode, useCallback, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { applyAccent, readStoredAccent } from '@/components/application/theme/accent';
import { DirectionProvider } from '@/components/foundations/direction/direction';
import { IconStyleProvider } from '@/components/foundations/icons/icon-style';
import { TemplateCopyProvider } from '@/components/foundations/template-copy/template-copy';
import { App } from './App';
import { WebAccessLogin } from './components/webAccess/WebAccessLogin';
import { WindowControlBar } from './components/WindowControlBar';
import { installBrowserDesktopBridge } from './lib/browserDesktop';
import { installWebAccessTransport, isWebAccessPage, openWebAccessSession, webAccessLogin, type WebAccessLoginApi } from './lib/webAccess';
import { installIpcWebSocket } from './lib/ipcWebSocket';
import { installRendererDebugLogging } from './lib/debugLogger';
import { getLocale, subscribeLocale, t } from './i18n';
import { applyAppearance } from './lib/appearance';
import { useAppIconStyle } from './session/sidebarLayout';
import '@fontsource-variable/inter';
import './styles/global.css';

/** Built-in English copy of BoardUI components (e.g. the date picker's
 * footer) mapped to the app's own strings; anything else passes through. */
const TEMPLATE_COPY = {
  'Select date': 'common.selectDate',
  Cancel: 'common.cancel',
  Apply: 'common.apply',
  Date: 'common.date',
  'Start date': 'common.startDate',
  'End date': 'common.endDate',
} as const;

/** Keeps BoardUI's text direction, React Aria locale, portalled menus and
 * built-in copy in step with the in-app language, and every icon in the
 * chosen icon style. `login` shows web access's sign-in page instead of the
 * app. */
function Root({ login }: { login: WebAccessLoginApi | null }) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale);
  // Re-created per locale so translated copy re-renders on a language switch.
  const translate = useCallback((text: string) => {
    const key = TEMPLATE_COPY[text as keyof typeof TEMPLATE_COPY];
    return key ? t(key) : text;
  }, [locale]);
  const iconStyle = useAppIconStyle();
  return (
    <DirectionProvider locale={locale}>
      <IconStyleProvider value={iconStyle}>
        <TemplateCopyProvider translate={translate}>
          {login ? (
            <WebAccessLogin api={login} onSignedIn={() => window.location.reload()} />
          ) : window.todexDesktop.app.windowChrome === 'custom' ? (
            // Frameless Linux window: the app draws its own title bar above.
            <div className="flex h-full flex-col bg-background-full">
              <WindowControlBar />
              <div className="min-h-0 flex-1"><App /></div>
            </div>
          ) : <App />}
        </TemplateCopyProvider>
      </IconStyleProvider>
    </DirectionProvider>
  );
}

async function boot() {
  let login: WebAccessLoginApi | null = null;
  // Dev-only demo preview: `?demo` serves fixture data instead of a backend.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo')) {
    const { installDemoMode, demoWebAccessLogin } = await import('./demo');
    installDemoMode();
    login = demoWebAccessLogin();
  }

  installBrowserDesktopBridge();
  installIpcWebSocket();
  if (isWebAccessPage) {
    installWebAccessTransport();
    if (!(await openWebAccessSession())) login = webAccessLogin;
  }
  installRendererDebugLogging();
  applyAppearance();
  // The accent engine stores the chosen palette; re-tint before first paint.
  applyAccent(readStoredAccent());

  // Expose the window chrome so CSS can reserve space for overlaid window
  // controls (macOS traffic lights) and mark drag regions.
  document.documentElement.dataset.windowChrome = window.todexDesktop.app.windowChrome;

  // Push the renderer locale to the main process so dialogs and the update
  // menu follow the in-app language choice.
  window.todexDesktop.locale.set(getLocale());
  subscribeLocale(() => window.todexDesktop.locale.set(getLocale()));

  const root = document.getElementById('root');
  if (!root) {
    throw new Error('root element missing');
  }

  const reactRoot = createRoot(root);
  // A hot update that cannot Fast Refresh re-runs this module: unmount the
  // previous app first, or it keeps running unseen with its own state,
  // backend sockets and store writes beside the new one.
  import.meta.hot?.dispose(() => reactRoot.unmount());
  reactRoot.render(
    <StrictMode>
      <Root login={login} />
    </StrictMode>,
  );
}

void boot();
