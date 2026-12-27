import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, request, test, type ElectronApplication, type Page } from '@playwright/test';

// Smoke tests of the desktop shell: the built main + preload (`electron-vite
// build`) with the renderer from the dev server Playwright starts. The app
// gets its own HOME and XDG_CONFIG_HOME and a backend URL nobody listens on,
// so it never reads or writes the real profile, ~/.todex-agent or a daemon.

const root = resolve(import.meta.dirname, '../..');
const rendererUrl = `http://127.0.0.1:${Number(process.env.TODEX_E2E_PORT) || 5299}/`;
// Port 9 (discard) is never served here: the app stays offline.
const OFFLINE_BACKEND = 'http://127.0.0.1:9';

let sandbox: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'todex-e2e-')));
  const configHome = join(sandbox, 'config');
  mkdirSync(join(configHome, 'todex-desktop'), { recursive: true });
  writeFileSync(
    join(configHome, 'todex-desktop', 'todex-desktop-store.json'),
    JSON.stringify({ 'todex.desktop.settings.v1': { serverUrl: OFFLINE_BACKEND } }),
  );
  await launch();
});

async function launch() {
  const configHome = join(sandbox, 'config');
  app = await electron.launch({
    cwd: root,
    // e.g. `--ozone-platform=wayland` on a Wayland desktop; CI runs under xvfb.
    // The labels below are Chinese; pin the UI language whatever the host's is.
    // `--user-data-dir` isolates macOS too (macOS ignores XDG_CONFIG_HOME).
    args: [
      ...(process.env.TODEX_E2E_ELECTRON_ARGS?.split(' ').filter(Boolean) ?? []),
      `--user-data-dir=${join(configHome, 'todex-desktop')}`,
      '--lang=zh-CN',
      '--use-fake-device-for-media-stream',
      '.',
    ],
    env: {
      ...process.env,
      LANG: 'zh_CN.UTF-8',
      LANGUAGE: 'zh_CN',
      HOME: join(sandbox, 'home'),
      XDG_CONFIG_HOME: configHome,
      ELECTRON_RENDERER_URL: rendererUrl,
    },
  });
  page = await app.firstWindow();
}

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  if (sandbox) rmSync(sandbox, { recursive: true, force: true });
});

test('opens the window with the renderer and an isolated profile', async () => {
  await expect(page).toHaveTitle(/TodeX/);
  // The app starts on its home page.
  await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 30_000 });
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  expect(userData.startsWith(sandbox)).toBe(true);
});

// The profile is new, so the first-run tour opens; skipping it is
// remembered in the store (and checked again after the restart below).
test('shows the first-run tour on a fresh profile and remembers a skip', async () => {
  const tour = page.getByRole('dialog', { name: '欢迎使用 TodeX' });
  await expect(tour).toBeVisible({ timeout: 30_000 });
  await tour.getByRole('button', { name: '跳过' }).click();
  await expect(tour).toBeHidden();
  const file = join(sandbox, 'config', 'todex-desktop', 'todex-desktop-store.json');
  await expect.poll(() => typeof JSON.parse(readFileSync(file, 'utf8'))['todex.desktop.tour.v1']?.completedAt).toBe('number');
});

test('the bridge tells where a picked file lives on disk, and nothing for an in-memory file', async () => {
  const onDisk = join(sandbox, 'attach me.txt');
  writeFileSync(onDisk, 'hello');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'e2e-file-path';
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator('#e2e-file-path').setInputFiles(onDisk);
  const paths = await page.evaluate(() => {
    const input = document.getElementById('e2e-file-path') as HTMLInputElement;
    const picked = input.files?.[0];
    input.remove();
    return {
      picked: picked ? window.todexDesktop.files.pathForFile(picked) : null,
      memory: window.todexDesktop.files.pathForFile(new File(['x'], 'pasted.png')),
    };
  });
  expect(paths.picked).toBe(onDisk);
  expect(paths.memory).toBe('');
});

test('a secureStore value is on disk when set resolves', async () => {
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  const result = await page.evaluate(async () => {
    const available = await window.todexDesktop.secureStore.available();
    try {
      await window.todexDesktop.secureStore.set('e2e.durable', 'sealed-value');
      return { available, stored: true };
    } catch {
      return { available, stored: false };
    }
  });
  // Read right away: no debounce window may pass before the file has it.
  const file = JSON.parse(readFileSync(join(userData, 'todex-desktop-store.json'), 'utf8')) as Record<string, unknown>;
  expect(result.stored).toBe(result.available);
  if (result.available) {
    expect(typeof file['secure:e2e.durable']).toBe('string');
    expect(JSON.stringify(file)).not.toContain('sealed-value');
    await page.evaluate(() => window.todexDesktop.secureStore.set('e2e.durable', null));
    const cleared = JSON.parse(readFileSync(join(userData, 'todex-desktop-store.json'), 'utf8')) as Record<string, unknown>;
    expect('secure:e2e.durable' in cleared).toBe(false);
  } else {
    expect('secure:e2e.durable' in file).toBe(false);
  }
});

test('exposes a frozen preload bridge whose calls reach main', async () => {
  const bridge = await page.evaluate(async () => ({
    frozen: Object.isFrozen(window.todexDesktop),
    namespaces: Object.keys(window.todexDesktop).sort(),
    windowState: await window.todexDesktop.app.windowState(),
  }));
  expect(bridge.frozen).toBe(true);
  expect(bridge.namespaces).toEqual(expect.arrayContaining(['app', 'dialog', 'secureStore', 'store', 'theme']));
  expect(bridge.windowState).toEqual({ maximized: expect.any(Boolean), fullScreen: false });
});

test('lets the page record the microphone but never the camera', async () => {
  // macOS would show its own permission prompt for the real app bundle.
  test.skip(process.platform === 'darwin', 'needs the macOS microphone prompt answered');
  const ask = (constraints: MediaStreamConstraints) => page.evaluate(async (wanted) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(wanted);
      const kinds = stream.getTracks().map((track) => track.kind);
      stream.getTracks().forEach((track) => track.stop());
      return kinds.join();
    } catch (error) {
      return (error as DOMException).name;
    }
  }, constraints);
  expect(await ask({ audio: true })).toBe('audio');
  expect(await ask({ video: true })).toBe('NotAllowedError');
  expect(await ask({ audio: true, video: true })).toBe('NotAllowedError');
});

test('persists renderer store writes in the sandboxed profile', async () => {
  await page.evaluate(() => window.todexDesktop.store.set('todex.e2e.probe', { ok: true }));
  expect(await page.evaluate(() => window.todexDesktop.store.get('todex.e2e.probe'))).toEqual({ ok: true });
  const file = join(sandbox, 'config', 'todex-desktop', 'todex-desktop-store.json');
  // Main debounces the write to disk.
  await expect.poll(() => JSON.parse(readFileSync(file, 'utf8'))['todex.e2e.probe']).toEqual({ ok: true });
});

test('rejects main-owned store keys with a TodexIpcError', async () => {
  const failure = await page.evaluate(() => window.todexDesktop.store.set('secure:probe', 'x').then(
    () => null,
    (error: Error) => ({ name: error.name, message: error.message }),
  ));
  expect(failure).toEqual({ name: 'TodexIpcError', message: expect.stringContaining('managed by the main process') });
});

test('picks a local folder for a new workspace through the native dialog', async () => {
  const picked = join(sandbox, 'picked-folder');
  // Replace the native dialog in main; a real one would block the run.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
  }, picked);
  await page.getByRole('button', { name: '新建工作区' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '本机选择' }).click();
  await expect(dialog.getByRole('textbox', { name: '目录' })).toHaveValue(picked);
  await page.keyboard.press('Escape');
});

test('serves browsers only while web access is on and each one was allowed', async () => {
  const webAccess = () => page.evaluate(() => window.todexDesktop.webAccess.getState());
  expect(await webAccess()).toMatchObject({ enabled: false, running: false, grants: [], browsers: [] });
  await expect(page.evaluate(() => window.todexDesktop.store.set('todex.desktop.webAccess.v1', { enabled: true })))
    .rejects.toThrow('managed by the main process');

  const probe = createServer();
  await new Promise<void>((done) => { probe.listen(0, '0.0.0.0', done); });
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => { probe.close(done); });
  await page.evaluate((value) => window.todexDesktop.webAccess.setPort(value), port);
  const origin = `https://127.0.0.1:${port}`;
  const browser = await request.newContext({ baseURL: origin, ignoreHTTPSErrors: true, extraHTTPHeaders: { origin } });
  await expect(browser.get('/')).rejects.toThrow('ECONNREFUSED');

  await page.evaluate(() => window.todexDesktop.webAccess.setEnabled(true));
  expect(await (await browser.get('/')).text()).toContain('name="todex-web-access"');
  expect((await browser.get('/api/session')).status()).toBe(401);
  // Requesting access does not let a new browser in until allowed on the desktop.
  const login = await (await browser.post('/api/login', { data: {} })).json();
  expect(login).toMatchObject({ status: 'pending' });
  expect((await browser.get('/api/session')).status()).toBe(401);

  const dialog = page.getByRole('dialog').filter({ hasText: `${login.matchCode.slice(0, 3)} ${login.matchCode.slice(3)}` });
  await dialog.getByRole('button', { name: '允许', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await (await browser.post('/api/login/poll', { data: {} })).json()).toEqual({ status: 'ok' });
  const session = await (await browser.get('/api/session')).json();
  expect(session).toMatchObject({ grants: [], backends: [{ route: expect.stringMatching(/^web-/) }] });
  expect(JSON.stringify(session)).not.toContain(OFFLINE_BACKEND);
  expect((await browser.put(`/backend/${session.backends[0].route}/v2/agent-calling`, { data: {} })).status()).toBe(403);

  await page.evaluate(() => window.todexDesktop.webAccess.setEnabled(false));
  await expect(browser.get('/api/session')).rejects.toThrow('ECONNREFUSED');
  await browser.dispose();
});

test('serves the Kindle e-ink panel only while enabled and captures 600x800 PNG frames', async () => {
  const kindlePanel = () => page.evaluate(() => window.todexDesktop.kindlePanel.getState());
  expect(await kindlePanel()).toMatchObject({ enabled: false, running: false, port: 8765 });
  await expect(page.evaluate(() => window.todexDesktop.store.set('todex.desktop.kindlePanel.v1', { enabled: true })))
    .rejects.toThrow('managed by the main process');

  const probe = createServer();
  await new Promise<void>((done) => { probe.listen(0, '0.0.0.0', done); });
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => { probe.close(done); });
  await page.evaluate((value) => window.todexDesktop.kindlePanel.setPort(value), port);
  const client = await request.newContext({ baseURL: `http://127.0.0.1:${port}` });
  await expect(client.get('/ping')).rejects.toThrow('ECONNREFUSED');

  const started = await page.evaluate(() => window.todexDesktop.kindlePanel.setEnabled(true));
  expect(started).toMatchObject({ enabled: true, running: true, port, refreshIntervalSec: 5, previewUrl: `http://127.0.0.1:${port}/preview` });
  expect(await (await client.get('/ping')).text()).toBe('ok\n');

  const updatedInterval = await page.evaluate(() => window.todexDesktop.kindlePanel.setRefreshInterval(60));
  expect(updatedInterval.refreshIntervalSec).toBe(60);

  const frame = await client.get('/frame?bat=85&chg=1');
  expect(frame.status()).toBe(200);
  expect(frame.headers()['content-type']).toBe('image/png');
  expect(frame.headers()['x-poll-interval']).toBe('60');
  const etag = frame.headers()['x-etag'];
  expect(etag).toBeTruthy();
  const png = await frame.body();
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(png.readUInt32BE(16)).toBe(600);
  expect(png.readUInt32BE(20)).toBe(800);

  expect((await client.get(`/frame?etag=${etag}&bat=85&chg=1`)).status()).toBe(304);
  const exitRes = await client.get('/tap?x=550&y=770');
  expect(exitRes.status()).toBe(200);
  expect(exitRes.headers()['x-action']).toBe('exit');

  await page.evaluate(() => window.todexDesktop.kindlePanel.setEnabled(false));
  await expect(client.get('/ping')).rejects.toThrow('ECONNREFUSED');
  await client.dispose();
});

test('reopens the main window from background even with Kindle capture active, and quits cleanly on non-macOS', async () => {
  const probe = createServer();
  await new Promise<void>((done) => { probe.listen(0, '0.0.0.0', done); });
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => { probe.close(done); });
  await page.evaluate((value) => window.todexDesktop.kindlePanel.setPort(value), port);
  await page.evaluate(() => window.todexDesktop.kindlePanel.setEnabled(true));

  const client = await request.newContext({ baseURL: `http://127.0.0.1:${port}` });
  expect((await client.get('/frame?bat=85&chg=1')).status()).toBe(200);
  // Both the main window and the hidden offscreen Kindle capture window exist.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);

  // Hiding the main window and firing second-instance reveals it without opening a duplicate.
  await app.evaluate(({ BrowserWindow }) => {
    const visible = BrowserWindow.getAllWindows().find((win) => win.isVisible());
    visible?.hide();
  });
  await app.evaluate(({ app }) => {
    app.emit('second-instance', {} as Electron.Event, [], process.cwd(), {});
  });
  expect(await app.evaluate(({ BrowserWindow }) => ({
    total: BrowserWindow.getAllWindows().length,
    visible: BrowserWindow.getAllWindows().filter((win) => win.isVisible()).length,
  }))).toEqual({ total: 2, visible: 1 });

  if (process.platform === 'darwin') {
    await page.close();
    // Hidden offscreen Kindle capture window keeps getAllWindows() non-empty.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    const reopenedViaActivate = app.waitForEvent('window');
    await app.evaluate(({ app }) => {
      app.emit('activate', {} as Electron.Event, false);
    });
    page = await reopenedViaActivate;
    await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 30_000 });

    await page.close();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    const reopenedViaSecondInstance = app.waitForEvent('window');
    await app.evaluate(({ app }) => {
      app.emit('second-instance', {} as Electron.Event, [], process.cwd(), {});
    });
    page = await reopenedViaSecondInstance;
    await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 30_000 });
  } else {
    // Closing the main window on Linux/Windows quits cleanly instead of lingering
    // invisibly because of the hidden offscreen Kindle capture window.
    const exited = app.waitForEvent('close');
    await page.close();
    await exited;
    await launch();
    await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 30_000 });
  }

  await page.evaluate(() => window.todexDesktop.kindlePanel.setEnabled(false));
  await expect(client.get('/ping')).rejects.toThrow('ECONNREFUSED');
  await client.dispose();
});

test('keeps the on-device history cache across a restart', async () => {
  // The renderer's IndexedDB (session/historyCache.ts) lives in the profile.
  const write = () => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('todex-history-cache', 1);
    open.onupgradeneeded = () => {
      for (const name of ['tails', 'tailMeta', 'wraps']) open.result.createObjectStore(name, { keyPath: 'key' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('wraps', 'readwrite');
      tx.objectStore('wraps').put({ key: 'e2e\u0000probe', wrap: { rid: 'r', kemCt: 'k', wrapped: 'w' } });
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });
  await page.evaluate(write);
  await app.close();
  await launch();
  const stored = await page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open('todex-history-cache', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction('wraps').objectStore('wraps').get('e2e\u0000probe');
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    };
  }));
  expect(stored).toEqual({ key: 'e2e\u0000probe', wrap: { rid: 'r', kemCt: 'k', wrapped: 'w' } });
  // The tour skipped above stays closed.
  await expect(page.getByRole('button', { name: '自定义布局' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: '欢迎使用 TodeX' })).toBeHidden();
});

test('exits on the first app.quit() both with stopOnQuit off and on', async () => {
  // Flush any debounced startup store write before testing an idle quit;
  // otherwise quitCoordinator legitimately defers before-quit to drain it.
  await page.evaluate(() => window.todexDesktop.secureStore.set('e2e.quit-flush', null));
  const defaultLog = join(sandbox, 'quit-default.txt');
  const closedDefault = app.waitForEvent('close');
  await app.evaluate(({ app }, target) => {
    const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs');
    app.on('before-quit', (event) => {
      fs.appendFileSync(target, `${event.defaultPrevented}\n`);
    });
    setImmediate(() => app.quit());
  }, defaultLog);
  await closedDefault;
  expect(readFileSync(defaultLog, 'utf8').trim().split('\n')).toEqual(['false']);

  // With stopOnQuit enabled, before-quit defers to stopForQuit() and resumes
  // in a macrotask instead of re-entering app.quit() in a microtask.
  await launch();
  await page.evaluate(() => window.todexDesktop.store.set('todex.desktop.localBackend.v1', { stopOnQuit: true }));
  const storeFile = join(sandbox, 'config', 'todex-desktop', 'todex-desktop-store.json');
  await expect.poll(() => (JSON.parse(readFileSync(storeFile, 'utf8'))['todex.desktop.localBackend.v1'] as { stopOnQuit?: boolean } | undefined)?.stopOnQuit).toBe(true);
  const stopOnQuitLog = join(sandbox, 'quit-stop-on-quit.txt');
  const closedStopOnQuit = app.waitForEvent('close');
  await app.evaluate(({ app }, target) => {
    const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs');
    app.on('before-quit', (event) => {
      fs.appendFileSync(target, `${event.defaultPrevented}\n`);
    });
    setImmediate(() => app.quit());
  }, stopOnQuitLog);
  await closedStopOnQuit;
  expect(readFileSync(stopOnQuitLog, 'utf8').trim().split('\n')).toEqual(['true', 'false']);
});
