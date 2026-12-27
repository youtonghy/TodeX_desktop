import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMainWindowLifecycle, type ManagedWindow } from '../src/main/windowLifecycle.ts';

class FakeWindow implements ManagedWindow {
  destroyed = false;
  minimized = false;
  visible = true;
  restoreCount = 0;
  showCount = 0;
  focusCount = 0;
  private readonly closedListeners: Array<() => void> = [];

  isDestroyed(): boolean { return this.destroyed; }
  isMinimized(): boolean { return this.minimized; }
  restore(): void { this.minimized = false; this.restoreCount += 1; }
  show(): void { this.visible = true; this.showCount += 1; }
  focus(): void { this.focusCount += 1; }
  on(_event: 'closed', listener: () => void): void { this.closedListeners.push(listener); }

  close(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const listener of this.closedListeners) listener();
  }
}

test('macOS reopens a closed main window on activate and second-instance without relying on getAllWindows', () => {
  const created: FakeWindow[] = [];
  let closedCalls = 0;
  let quitCalls = 0;
  const lifecycle = createMainWindowLifecycle({
    platform: 'darwin',
    createWindow: () => {
      const win = new FakeWindow();
      created.push(win);
      return win;
    },
    isQuitting: () => false,
    quit: () => { quitCalls += 1; },
    onClosed: () => { closedCalls += 1; },
  });

  // second-instance before app ready does not create a premature window.
  assert.equal(lifecycle.handleSecondInstance(), null);
  assert.equal(created.length, 0);

  const first = lifecycle.markReady();
  assert.equal(created.length, 1);
  assert.equal(lifecycle.liveWindow(), first);

  // Closing the main window on macOS keeps the app alive in the background.
  first.close();
  lifecycle.handleWindowAllClosed();
  assert.equal(closedCalls, 1);
  assert.equal(quitCalls, 0);
  assert.equal(lifecycle.liveWindow(), null);

  // Clicking the Dock icon (activate) reopens the main window even if another
  // hidden offscreen BrowserWindow still exists.
  const second = lifecycle.handleActivate();
  assert.ok(second);
  assert.notEqual(second, first);
  assert.equal(created.length, 2);
  assert.equal(second.showCount, 1);
  assert.equal(second.focusCount, 1);

  // Closing again and relaunching (second-instance) also reopens the window.
  second.close();
  assert.equal(lifecycle.liveWindow(), null);
  const third = lifecycle.handleSecondInstance();
  assert.ok(third);
  assert.notEqual(third, second);
  assert.equal(created.length, 3);
  assert.equal(third.showCount, 1);
  assert.equal(third.focusCount, 1);
});

test('activate and second-instance restore and focus an existing minimized or hidden window instead of opening another', () => {
  const created: FakeWindow[] = [];
  const lifecycle = createMainWindowLifecycle({
    platform: 'darwin',
    createWindow: () => {
      const win = new FakeWindow();
      created.push(win);
      return win;
    },
    isQuitting: () => false,
    quit: () => undefined,
  });

  const win = lifecycle.markReady();
  win.minimized = true;
  win.visible = false;

  assert.equal(lifecycle.handleActivate(), win);
  assert.equal(created.length, 1);
  assert.equal(win.minimized, false);
  assert.equal(win.restoreCount, 1);
  assert.equal(win.showCount, 1);
  assert.equal(win.focusCount, 1);

  win.visible = false;
  assert.equal(lifecycle.handleSecondInstance(), win);
  assert.equal(created.length, 1);
  assert.equal(win.restoreCount, 1);
  assert.equal(win.showCount, 2);
  assert.equal(win.focusCount, 2);
});

test('does not reopen a window once shutdown has started', () => {
  let quitting = false;
  const created: FakeWindow[] = [];
  const lifecycle = createMainWindowLifecycle({
    platform: 'darwin',
    createWindow: () => {
      const win = new FakeWindow();
      created.push(win);
      return win;
    },
    isQuitting: () => quitting,
    quit: () => undefined,
  });

  const first = lifecycle.markReady();
  first.close();
  quitting = true;

  assert.equal(lifecycle.handleActivate(), null);
  assert.equal(lifecycle.handleSecondInstance(), null);
  assert.equal(lifecycle.showOrOpenMainWindow(), null);
  assert.equal(created.length, 1);
});

test('non-macOS quits once when the main window closes even if a hidden window prevents window-all-closed', () => {
  let quitting = false;
  let quitCalls = 0;
  const lifecycle = createMainWindowLifecycle({
    platform: 'linux',
    createWindow: () => new FakeWindow(),
    isQuitting: () => quitting,
    quit: () => {
      quitCalls += 1;
      // Electron synchronously runs before-quit inside app.quit().
      quitting = true;
    },
  });

  const win = lifecycle.markReady();
  win.close();
  assert.equal(quitCalls, 1);

  // Follow-up window-all-closed does not call app.quit() a second time.
  lifecycle.handleWindowAllClosed();
  assert.equal(quitCalls, 1);
});

test('non-macOS does not call app.quit() again when shutdown already started before the window closed', () => {
  let quitting = false;
  let quitCalls = 0;
  const lifecycle = createMainWindowLifecycle({
    platform: 'win32',
    createWindow: () => new FakeWindow(),
    isQuitting: () => quitting,
    quit: () => { quitCalls += 1; },
  });

  const win = lifecycle.markReady();
  quitting = true;
  win.close();
  lifecycle.handleWindowAllClosed();
  assert.equal(quitCalls, 0);
});
