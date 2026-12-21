/** Shapes of the `localBackend` bridge (main: src/main/localBackend). */

export type LocalSocketEvent =
  | { id: number; type: 'open' }
  | { id: number; type: 'message'; text?: string; binary?: Uint8Array }
  | { id: number; type: 'error'; message: string }
  | { id: number; type: 'close'; code: number; reason: string };

export type PairingEncryption = 'none' | 'x25519' | 'ml-kem-768';

/** `GET /v2/local-admin/status` (TodeX_backend docs/API.md). */
export type LocalAdminStatus = {
  version: string;
  deployment: 'host' | 'container';
  dataDir: string;
  pid: number;
  startedAt: string;
  listen: { host: string; port: number };
  /** False: clients connect over IPC only; `listen` is configured but unbound,
   * `connectUrls` is empty and `pairingLink` is "". Absent from older daemons. */
  networkEnabled?: boolean;
  connectUrls: Array<{ url: string; interface: string | null }>;
  advertiseUrl: string | null;
  pairingLink: string;
  transportFingerprint: string;
  pairingEncryption: PairingEncryption;
  authEnabled: boolean;
  deviceCount: number;
  pendingPairingCount: number;
  api: { enabled: boolean; host: string; port: number; listening: string | null };
  workspaceRoots: string[];
  ipcPath: string;
  autoUpdate: boolean;
  configEditable: boolean;
};

export type LocalBackendConfigPatch = {
  host: string;
  port: number;
  /** Absent from older daemons, which cannot turn the network listener off. */
  networkEnabled?: boolean;
  pairingEncryption: PairingEncryption;
  workspaceRoots: string[];
  autoUpdate: boolean;
  /** Stop idle system sleep on AC power while listening (macOS). Absent from older daemons. */
  keepAwake?: boolean;
};
export type LocalBackendConfig = LocalBackendConfigPatch & {
  editable: boolean;
  restartRequired: boolean;
  /** Whether this daemon can keep its host awake (macOS, not a container). Absent from older daemons. */
  keepAwakeSupported?: boolean;
};

export type LocalPairingRequest = {
  requestId: string;
  verificationCode: string;
  deviceName: string;
  deviceId: string | null;
  expiresAt: number;
  peerAddress: string;
  transportFingerprint: string | null;
};

export type LocalPairedDevice = { deviceId: string; name: string; publicKey: string; pairedAt: number; lastSeenAt: number | null };

export type LocalDaemonStatus = {
  running: boolean;
  pid: number | null;
  host: string | null;
  port: number | null;
  /** False: `host:port` only serves agent tools; null when unknown (older daemons). */
  networkEnabled: boolean | null;
  startedAt: string | null;
  executable: string | null;
  ipcPath: string | null;
  outdated: boolean;
  apiListen: string | null;
};

/** Mirror of the main process's NativeEndpoint: where the native daemon listens. */
export type LocalNativeEndpoint = { running: boolean; port: number | null; ipcPath: string | null };

/** Mirror of the main process's DiscoverResult (src/main/localBackend/index.ts). */
export type LocalBackendDiscovery = {
  desktopVersion: string;
  native: {
    dataDir: string;
    platformSupported: boolean;
    expectedVersion: string | null;
    binary: { path: string; version: string | null; managed: boolean } | null;
    managedVersions: string[];
    daemon: LocalDaemonStatus | null;
    /** False when the binary predates the IPC listener (no `daemon status --format json`). */
    ipcSupported: boolean;
    /** Why `daemon status --format json` failed, else null. */
    statusError: string | null;
    ipcPath: string | null;
    admin: LocalAdminStatus | null;
    adminError: string | null;
    autostart: boolean | null;
  };
  containers: Array<{
    id: string;
    name: string;
    socketPath: string | null;
    container: string | null;
    admin: LocalAdminStatus | null;
    adminError: string | null;
  }>;
};

/** A running TodeX container (`io.todex.instance` label); `ports` is `docker ps`'s Ports column. */
export type LocalDockerContainer = {
  container: string;
  instance: string;
  ports: string;
  /** Frozen (`docker pause`, e.g. idle freezing): its socket stays but does not answer. */
  paused: boolean;
};
