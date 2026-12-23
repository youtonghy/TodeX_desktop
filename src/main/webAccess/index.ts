import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import WebSocket from 'ws';
import { deviceIdentityFromSecret } from '@todex/protocol/deviceAuth';
import { ipcServerInstance } from '@todex/protocol/ipcServerUrl';
import { createSecureTransport, deviceRequestSigner, type SecureTransport, type SecureTransportProfile } from '@todex/protocol/secureTransport';
import type { WebAccessState } from '../../preload/webAccessTypes';
import { mainT } from '../i18n';
import { WebAccessAuth, type BrowserRecord, type LoginRequest } from './auth.ts';
import { certificateFingerprint, createTlsIdentity, isUsableTlsIdentity, type TlsIdentity } from './certificate.ts';
import { lanAddresses } from './network.ts';
import { normalizeGrants, type WebGrant } from './policy.ts';
import { createWebAccessServer, type WebAccessServer, type WebBackend } from './server.ts';

/** Main-owned: the renderer changes it only through `webAccess:*`. */
export const WEB_ACCESS_STORE_KEY = 'todex.desktop.webAccess.v1';
const DEFAULT_PORT = 7360;

// Renderer store keys (session/persistence/storageHelpers.ts and friends).
const PROFILES_KEY = 'todex.desktop.backendConnections.v1';
const SETTINGS_KEY = 'todex.desktop.settings.v1';
const DEVICE_SECRET_KEY = 'todex.desktop.deviceSecret.v1';
const HISTORY_SEED_KEY = 'todex.desktop.historySeed.v1';
const DEFAULT_PROFILE_ID = 'default-backend';
/** Preferences browsers take over from this desktop. */
const SHARED_PREFERENCE_KEYS = ['todex.desktop.smartWorkMode.v1', 'todex.desktop.providerModelPreferences.v1'];

type Config = { enabled: boolean; port: number; grants: WebGrant[]; browsers: BrowserRecord[]; tls: TlsIdentity | null };
type Profile = SecureTransportProfile & { id: string; name: string; labelColor?: string; tenantId?: string };

export type WebAccessHost = {
  /** The built renderer to serve. */
  root: string;
  /** Origin this app presents to backends. */
  appOrigin: string;
  defaultServerUrl: string;
  read: (key: string) => unknown;
  write: (key: string, value: unknown) => void;
  readSecret: (key: string) => Promise<string | null>;
  /** Local IPC backends (`todex-ipc://…`). */
  prepareIpcSocket: (instance: string) => Promise<void>;
  openIpcSocket: (url: string) => WebSocket;
  onState: (state: WebAccessState) => void;
  /** A browser started waiting for the user's answer. */
  onRequest: () => void;
  log: (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) => void;
};

type Handle = (channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) => void;

const validPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65_535;

export class WebAccessManager {
  private readonly auth: WebAccessAuth;
  private server: WebAccessServer | null = null;
  private error: string | null = null;
  private requests: LoginRequest[] = [];
  /** Starts, stops and port changes, one after the other. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly transports = new Map<string, { key: string; transport: SecureTransport }>();

  constructor(private readonly host: WebAccessHost) {
    this.auth = new WebAccessAuth({
      load: () => this.config().browsers,
      save: (browsers) => {
        this.patch({ browsers });
        this.publish();
      },
      onRequests: (requests) => {
        const added = requests.some((request) => !this.requests.some((known) => known.id === request.id));
        this.requests = requests;
        this.publish();
        if (added) this.host.onRequest();
      },
      onSignedOut: (browserId) => this.server?.disconnect(browserId),
    });
  }

  register(handle: Handle): void {
    handle('webAccess:getState', () => this.state());
    handle('webAccess:setEnabled', (_event, enabled: unknown) => this.setEnabled(enabled === true));
    handle('webAccess:setPort', (_event, port: unknown) => this.setPort(port));
    handle('webAccess:setGrants', (_event, grants: unknown) => {
      this.patch({ grants: normalizeGrants(grants) });
      return this.publish();
    });
    handle('webAccess:removeBrowser', (_event, id: unknown) => {
      this.auth.remove(String(id));
      return this.publish();
    });
    handle('webAccess:decide', (_event, requestId: unknown, approved: unknown) => {
      this.auth.decide(String(requestId), approved === true);
      return this.publish();
    });
  }

  get running(): boolean {
    return this.server !== null;
  }

  stop(): Promise<void> {
    const run = this.queue.then(async () => {
      const running = this.server;
      this.server = null;
      await running?.close();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Listens again when web access was on when the app last ran. */
  resume(): void {
    if (this.config().enabled) void this.apply();
  }

  private setEnabled(enabled: boolean): Promise<WebAccessState> {
    this.patch({ enabled });
    return this.apply();
  }

  private setPort(port: unknown): Promise<WebAccessState> {
    if (!validPort(port)) throw new Error(mainT('webAccess.portInvalid'));
    this.patch({ port });
    return this.apply();
  }

  /** Makes the server match the config. */
  private apply(): Promise<WebAccessState> {
    const run = this.queue.then(async () => {
      const running = this.server;
      this.server = null;
      this.error = null;
      await running?.close();
      this.auth.clearRequests();
      const { enabled, port } = this.config();
      if (enabled) {
        try {
          const server = createWebAccessServer({
            tls: await this.tls(),
            root: this.host.root,
            auth: this.auth,
            grants: () => this.config().grants,
            backends: () => this.backends(),
            transport: (id) => this.transport(id),
            historyKey: (id) => this.host.readSecret(`${HISTORY_SEED_KEY}.${id}`),
            preferences: () => Object.fromEntries(SHARED_PREFERENCE_KEYS
              .map((key) => [key, this.host.read(key)]).filter(([, value]) => value != null)),
            log: this.host.log,
          });
          try {
            await server.listen(port);
          } catch (error) {
            await server.close();
            throw error;
          }
          this.server = server;
          this.host.log('info', 'webAccess.started', { port });
        } catch (error) {
          this.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
            ? mainT('webAccess.portInUse', { port: String(port) })
            : error instanceof Error ? error.message : String(error);
          this.host.log('warn', 'webAccess.startFailed', { port, error: this.error });
        }
      }
      return this.publish();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private state(): WebAccessState {
    const config = this.config();
    const now = Date.now();
    const names = lanAddresses();
    return {
      enabled: config.enabled,
      running: this.server !== null,
      error: this.error,
      port: config.port,
      urls: names.map((name) => `https://${name}:${config.port}/`),
      fingerprint: config.tls ? certificateFingerprint(config.tls) : null,
      grants: config.grants,
      browsers: config.browsers
        .filter((item) => Boolean(item.sessionHash) && item.sessionExpiresAt > now)
        .map(({ id, name, address, approvedAt, lastSeenAt }) => ({ id, name, address, approvedAt, lastSeenAt })),
      requests: this.requests,
    };
  }

  private publish(): WebAccessState {
    const state = this.state();
    this.host.onState(state);
    return state;
  }

  private config(): Config {
    const raw = this.host.read(WEB_ACCESS_STORE_KEY) as Partial<Config> | null | undefined;
    const browsers = Array.isArray(raw?.browsers)
      ? raw.browsers.flatMap((entry): BrowserRecord[] => {
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as Partial<BrowserRecord>;
        if (typeof item.id !== 'string' || !item.id || typeof item.sessionHash !== 'string' || typeof item.sessionExpiresAt !== 'number') {
          return [];
        }
        return [{
          id: item.id,
          name: typeof item.name === 'string' ? item.name : '',
          address: typeof item.address === 'string' ? item.address : '',
          approvedAt: typeof item.approvedAt === 'number' ? item.approvedAt : 0,
          lastSeenAt: typeof item.lastSeenAt === 'number' ? item.lastSeenAt : 0,
          sessionHash: item.sessionHash,
          sessionExpiresAt: item.sessionExpiresAt,
        }];
      })
      : [];
    return {
      enabled: raw?.enabled === true,
      port: validPort(raw?.port) ? raw.port : DEFAULT_PORT,
      grants: normalizeGrants(raw?.grants),
      browsers,
      tls: raw?.tls ?? null,
    };
  }

  private patch(change: Partial<Config>): void {
    this.host.write(WEB_ACCESS_STORE_KEY, { ...this.config(), ...change });
  }

  private async tls(): Promise<TlsIdentity> {
    const { tls } = this.config();
    if (isUsableTlsIdentity(tls)) return tls;
    const created = await createTlsIdentity(lanAddresses(), hostname());
    this.patch({ tls: created });
    return created;
  }

  // ---- backends -----------------------------------------------------------

  /** The connection profiles the renderer saved; the implicit one before any was. */
  private profiles(): Profile[] {
    const stored = this.host.read(PROFILES_KEY);
    const profiles = (Array.isArray(stored) ? stored : []).filter((item): item is Profile & { disabled?: boolean } => (
      typeof item?.id === 'string' && Boolean(item.id) && typeof item.serverUrl === 'string' && Boolean(item.serverUrl)
    ));
    const enabled = profiles.filter((item) => !(item as { disabled?: boolean }).disabled);
    if (profiles.length) return enabled.length ? enabled : profiles;
    const settings = (this.host.read(SETTINGS_KEY) ?? {}) as Partial<SecureTransportProfile>;
    return [{
      id: DEFAULT_PROFILE_ID,
      name: 'TodeX',
      serverUrl: settings.serverUrl || this.host.defaultServerUrl,
      encryptionProtocol: settings.encryptionProtocol ?? 'none',
      encryptionPublicKey: settings.encryptionPublicKey ?? '',
      transportVerified: settings.transportVerified === true,
    }];
  }

  private async deviceSecret(id: string): Promise<string> {
    const own = await this.host.readSecret(`${DEVICE_SECRET_KEY}.${id}`);
    return own || (id === DEFAULT_PROFILE_ID ? await this.host.readSecret(DEVICE_SECRET_KEY) : null) || '';
  }

  private async backends(): Promise<WebBackend[]> {
    return Promise.all(this.profiles().map(async ({ id, name, labelColor, tenantId }) => ({
      id,
      route: `web-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`,
      name: typeof name === 'string' ? name : '',
      ...(typeof labelColor === 'string' ? { labelColor } : {}),
      ...(typeof tenantId === 'string' ? { tenantId } : {}),
      // An unreadable secret fails the requests to this backend, not the list.
      deviceId: deviceIdentityFromSecret(await this.deviceSecret(id).catch(() => ''))?.deviceId,
    })));
  }

  private async transport(id: string): Promise<SecureTransport> {
    const profile = this.profiles().find((item) => item.id === id);
    if (!profile) throw new Error('unknown backend');
    const instance = ipcServerInstance(profile.serverUrl);
    if (instance) await this.host.prepareIpcSocket(instance);
    const device = deviceIdentityFromSecret(await this.deviceSecret(id));
    const normalized: SecureTransportProfile = {
      serverUrl: profile.serverUrl,
      encryptionProtocol: profile.encryptionProtocol,
      encryptionPublicKey: (profile.encryptionPublicKey ?? '').trim(),
      transportVerified: profile.transportVerified === true,
    };
    const key = JSON.stringify([normalized, device?.deviceId ?? '']);
    const cached = this.transports.get(id);
    if (cached?.key === key) return cached.transport;
    const { appOrigin, openIpcSocket } = this.host;
    const open = instance
      ? openIpcSocket
      : (url: string) => new WebSocket(url, { origin: appOrigin, perMessageDeflate: false, handshakeTimeout: 15_000 });
    const transport = createSecureTransport({
      profile: normalized,
      signer: device ? deviceRequestSigner(device) : null,
      // `new` on a function that returns an object yields that object.
      WebSocketImpl: function Socket(url: string) { return open(url); } as unknown as typeof globalThis.WebSocket,
    });
    this.transports.set(id, { key, transport });
    return transport;
  }
}
