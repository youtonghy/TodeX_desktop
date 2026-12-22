import type { KindlePanelState } from '../../preload/kindlePanelTypes';
import { mainT } from '../i18n';
import { lanAddresses } from '../webAccess/network.ts';
import { createHtmlPngCapture, type HtmlPngCapture } from './capture.ts';
import { KindleDataSource } from './dataSource.ts';
import { createKindlePanelServer, type KindlePanelServer } from './server.ts';

/** Main-owned: the renderer changes it only through `kindlePanel:*`. */
export const KINDLE_PANEL_STORE_KEY = 'todex.desktop.kindlePanel.v1';
const DEFAULT_PORT = 8765;
const SETTINGS_KEY = 'todex.desktop.settings.v1';

type Config = { enabled: boolean; port: number };
type Handle = (channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) => void;

export type KindlePanelHost = {
  defaultServerUrl: string;
  read: (key: string) => unknown;
  write: (key: string, value: unknown) => void;
  onState: (state: KindlePanelState) => void;
  log: (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) => void;
};

const validPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65_535;

export class KindlePanelManager {
  private readonly host: KindlePanelHost;
  private server: KindlePanelServer | null = null;
  private capture: HtmlPngCapture | null = null;
  private error: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(host: KindlePanelHost) {
    this.host = host;
  }

  register(handle: Handle): void {
    handle('kindlePanel:getState', () => this.state());
    handle('kindlePanel:setEnabled', (_event, enabled: unknown) => this.setEnabled(enabled === true));
    handle('kindlePanel:setPort', (_event, port: unknown) => this.setPort(port));
  }

  get running(): boolean {
    return this.server !== null;
  }

  resume(): void {
    if (this.config().enabled) void this.apply();
  }

  stop(): Promise<void> {
    const run = this.queue.then(async () => {
      const running = this.server;
      const cap = this.capture;
      this.server = null;
      this.capture = null;
      await running?.close();
      cap?.close();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private setEnabled(enabled: boolean): Promise<KindlePanelState> {
    this.patch({ enabled });
    return this.apply();
  }

  private setPort(port: unknown): Promise<KindlePanelState> {
    if (!validPort(port)) throw new Error(mainT('webAccess.portInvalid'));
    this.patch({ port });
    return this.apply();
  }

  private resolveHealthUrl(): string {
    const settings = this.host.read(SETTINGS_KEY);
    let raw = this.host.defaultServerUrl;
    if (settings && typeof settings === 'object' && typeof (settings as { serverUrl?: unknown }).serverUrl === 'string') {
      const candidate = (settings as { serverUrl: string }).serverUrl.trim();
      if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
        raw = candidate;
      }
    }
    return `${raw.replace(/\/+$/, '')}/health`;
  }

  private async checkBackendHealth(): Promise<{ ok: boolean; ms: number }> {
    const url = this.resolveHealthUrl();
    const t0 = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      return { ok: res.ok, ms: Math.max(1, Date.now() - t0) };
    } catch {
      return { ok: false, ms: 0 };
    }
  }

  private apply(): Promise<KindlePanelState> {
    const run = this.queue.then(async () => {
      const prevServer = this.server;
      const prevCapture = this.capture;
      this.server = null;
      this.capture = null;
      this.error = null;
      await prevServer?.close();
      prevCapture?.close();

      const { enabled, port } = this.config();
      if (enabled) {
        const capture = createHtmlPngCapture();
        const dataSource = new KindleDataSource({
          readStoreKey: (key) => this.host.read(key),
          checkHealth: () => this.checkBackendHealth(),
        });
        const server = createKindlePanelServer({
          dataSource,
          renderPng: (html) => capture.render(html),
          log: this.host.log,
        });
        try {
          await server.listen(port);
          this.capture = capture;
          this.server = server;
          this.host.log('info', 'kindlePanel.started', { port });
        } catch (error) {
          await server.close();
          capture.close();
          this.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
            ? mainT('webAccess.portInUse', { port: String(port) })
            : error instanceof Error ? error.message : String(error);
          this.host.log('warn', 'kindlePanel.startFailed', { port, error: this.error });
        }
      }
      return this.publish();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private state(): KindlePanelState {
    const config = this.config();
    const isRunning = this.server !== null;
    const names = lanAddresses();
    return {
      enabled: config.enabled,
      running: isRunning,
      error: this.error,
      port: config.port,
      urls: isRunning ? names.map((name) => `http://${name}:${config.port}`) : [],
      previewUrl: isRunning ? `http://127.0.0.1:${config.port}/preview` : null,
    };
  }

  private publish(): KindlePanelState {
    const next = this.state();
    this.host.onState(next);
    return next;
  }

  private config(): Config {
    const raw = this.host.read(KINDLE_PANEL_STORE_KEY);
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      enabled: obj.enabled === true,
      port: validPort(obj.port) ? obj.port : DEFAULT_PORT,
    };
  }

  private patch(change: Partial<Config>): void {
    this.host.write(KINDLE_PANEL_STORE_KEY, { ...this.config(), ...change });
  }
}
