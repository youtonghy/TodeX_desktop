export type ManagedWindow = {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  on(event: 'closed', listener: () => void): unknown;
};

export type MainWindowLifecycleOptions<TWindow extends ManagedWindow> = {
  platform: NodeJS.Platform;
  createWindow: () => TWindow;
  isQuitting: () => boolean;
  quit: () => void;
  onClosed?: () => void;
};

/**
 * Tracks the single user-facing main window separately from hidden auxiliary
 * `BrowserWindow`s (such as the offscreen Kindle panel PNG renderer).
 *
 * - On macOS (`darwin`), closing the main window leaves the app running in the
 *   background; `activate` (Dock / Spotlight / `open -a`) and `second-instance`
 *   reopen it even when a hidden offscreen window is still alive.
 * - On non-macOS, closing the main window quits once even if a hidden offscreen
 *   window prevents Electron's `window-all-closed` event from firing.
 */
export function createMainWindowLifecycle<TWindow extends ManagedWindow>(
  options: MainWindowLifecycleOptions<TWindow>,
) {
  let mainWindow: TWindow | null = null;
  let ready = false;

  const liveWindow = (): TWindow | null => (
    mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  );

  const openMainWindow = (): TWindow => {
    const window = options.createWindow();
    mainWindow = window;
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = null;
      options.onClosed?.();
      if (options.platform !== 'darwin' && !options.isQuitting()) {
        options.quit();
      }
    });
    return window;
  };

  const reveal = (window: TWindow): TWindow => {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return window;
  };

  /** Brings the live main window to the front, or opens a fresh one if closed.
   * Returns null before the app is ready or while a quit is already underway. */
  const showOrOpenMainWindow = (): TWindow | null => {
    if (!ready || options.isQuitting()) return null;
    const existing = liveWindow();
    if (existing) return reveal(existing);
    return reveal(openMainWindow());
  };

  const markReady = (): TWindow => {
    ready = true;
    return liveWindow() ?? openMainWindow();
  };

  const handleActivate = (): TWindow | null => showOrOpenMainWindow();

  const handleSecondInstance = (): TWindow | null => showOrOpenMainWindow();

  const handleWindowAllClosed = (): void => {
    if (options.platform !== 'darwin' && !options.isQuitting()) {
      options.quit();
    }
  };

  return {
    liveWindow,
    openMainWindow,
    showOrOpenMainWindow,
    markReady,
    handleActivate,
    handleSecondInstance,
    handleWindowAllClosed,
  };
}
