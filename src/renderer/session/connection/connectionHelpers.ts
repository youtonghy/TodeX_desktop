import { normalizeBackendLabelColor, type BackendConnectionProfile } from '../backendColors';
import { isLoopbackUrl } from '@todex/protocol/mobileParity';
import type { ConnectionSettings } from '@todex/protocol/todex';
import { normalizeServerUrl } from '@todex/protocol/todex';
import { ConnectionError, ConnectionErrorType, type ConnectionFailureCode } from '@todex/protocol/connectionError';
import { deviceIdentityFromSecret, type DeviceIdentity } from '@todex/protocol/deviceAuth';
import {
  BackendUpgradeRequiredError,
  EncryptionRequiredError,
  InvalidPinnedKeyError,
  TransportPolicyError,
  TransportRepairRequiredError,
  cachedSecureTransport,
  toFetchResponse,
  type SecureRequest,
  type SecureSocket,
  type SecureTransport,
} from '@todex/protocol/secureTransport';
import { TransportCryptoError, TransportPayloadTooLargeError } from '@todex/protocol/secureChannel';
import { SocketVerificationError } from '@todex/protocol/socketVerification';
import { V2ApiClient, type V2ApiOptions } from '@todex/protocol/v2';
import { parseBackendDeployment, parsePathMappings, type BackendDeployment, type PathMapping } from '@todex/protocol/pathMapping';
import { t, type MessageKey } from '../../i18n';
import { defaultSettings } from '../persistence/storageHelpers';

export type ServerVersion = {
  name: string;
  version: string;
  data_dir: string;
  workspace_root: string;
  /** Parent of the None workspace's per-conversation folders; empty on
   * backends that predate it. */
  scratch_workspace_root: string;
  /** `1` when the backend serves end-to-end encrypted history. */
  historyEncryption?: number;
  /** `1` when the backend supports `history.keys.wrapsBatch`. */
  historyWrapsBatch?: number;
  /** `1` when the backend pushes `conversation.list.updated` over `/v2/ws`. */
  listEvents?: number;
  /** Where private conversations' temp folders live: `memory` (tmpfs) or
   * `disk` (no RAM-backed folder; files are deleted with the conversation).
   * Missing on backends without private conversations. */
  privateConversationStorage?: 'memory' | 'disk';
  /** `1` when terminal output carries `seq` and `terminal.attach` exists. */
  terminalReplay?: number;
  /** `1` when an attach that cannot continue sends a screen snapshot. */
  terminalSnapshot?: number;
  /** `1` when the backend takes `terminal.pause` and the `flow` field. */
  terminalFlow?: number;
  /** `1` when the backend can join device groups (docs/mesh-v1.md). */
  mesh?: number;
  /** `true` when, in a group, the backend can be a hub (docs/mesh-v1.md "Hub"). */
  meshHub?: boolean;
  /** `1` when conversations carry the owner's shared read position
   * (`readSequence`, TodeX_backend docs/API.md "已读位置"). */
  readSync?: number;
  /** `1` when the backend snapshots the workspace after each turn and can
   * roll it back (TodeX_backend docs/API.md "工作区检查点"). */
  checkpoints?: number;
  /** `1` when this client runs on the backend's machine, whatever address it
   * connects to, so the backend can read its files in place. */
  uploadLink?: number;
  /** `1` when the backend transcribes voice input (TodeX_backend
   * docs/API.md "语音输入转写"). */
  transcription?: number;
  /** Where the backend runs; `host` on backends that predate it. */
  deployment: BackendDeployment;
  /** Host ↔ backend folder pairs; empty when the backend publishes none. */
  pathMappings: PathMapping[];
};

/** `/v2/version`'s JSON with the container fields normalized (older
 * backends omit them: a host backend without mappings). */
export function normalizeServerVersion(json: Record<string, unknown>): ServerVersion {
  return {
    ...(json as Omit<ServerVersion, 'deployment' | 'pathMappings'>),
    deployment: parseBackendDeployment(json.deployment),
    pathMappings: parsePathMappings(json.pathMappings),
  };
}

// Dev builds report "DEV0.0.0" (backend and clients) or a bare "0.0.0"; warning
// on those would fire on every development connection.
export function isDevVersion(version: string | null | undefined): boolean {
  const normalized = (version ?? '').trim().toLowerCase();
  return normalized === '' || /^(?:dev[-.]?)?0\.0\.0$/.test(normalized);
}

export function isVersionMismatch(appVersion: string, backendVersion: string | null | undefined): boolean {
  if (isDevVersion(appVersion) || isDevVersion(backendVersion)) return false;
  const normalize = (value: string) => value.trim().replace(/^v/i, '');
  return normalize(appVersion) !== normalize(backendVersion ?? '');
}

/** One opened (plaintext) JSON message from the secure socket. */
export type PendingSocketFrame = {
  data: string;
  /** Backend profile whose socket delivered the frame. */
  backendId: string;
  generation: number;
};

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

export type ConnectionHealth = {
  status: 'unknown' | 'checking' | 'online' | 'offline';
  latencyMs: number | null;
  lastCheckedAt: number | null;
  error: string;
  code?: ConnectionFailureCode | '';
};

export const CONNECTION_HEALTH_INTERVAL_MS = 5000;

export const CONNECTION_HEALTH_TIMEOUT_MS = 3500;

export const SOCKET_WATCHDOG_INTERVAL_MS = 15_000;

export const SOCKET_LIVENESS_TIMEOUT_MS = 15_000;

export const SOCKET_LIVENESS_MAX_FAILURES = 3;

/** How long a new encrypted socket may take to answer its verification ping. */
export const SOCKET_VERIFICATION_TIMEOUT_MS = 10_000;

/** A starting backend accepts connections but answers nothing until its
 * state (conversation recovery included) is loaded. The connect's first
 * request, the transport-policy read, waits this long for it. */
export const BACKEND_READY_TIMEOUT_MS = 120_000;

/** Shorter waits are not worth announcing. */
export const BACKEND_READY_NOTICE_DELAY_MS = 1500;

/** requestAnimationFrame stops firing while the window is hidden or occluded,
 * which freezes protocol frame processing even though the socket stays alive.
 * MessageChannel tasks are not throttled in background pages and still yield
 * to the event loop between batches. */
const messageTaskChannel = new MessageChannel();

const messageTaskQueue = new Map<number, () => void>();

let nextMessageTaskId = 0;

messageTaskChannel.port1.onmessage = () => {
  const first = messageTaskQueue.keys().next();
  if (first.done) return;
  const id = first.value;
  const run = messageTaskQueue.get(id);
  messageTaskQueue.delete(id);
  if (!run) return;
  try {
    run();
  } catch (error) {
    // Surface asynchronously so one failing task cannot wedge the queue.
    setTimeout(() => { throw error; });
  }
};

export function scheduleMessageTask(run: () => void): number {
  const id = ++nextMessageTaskId;
  messageTaskQueue.set(id, run);
  messageTaskChannel.port2.postMessage(null);
  return id;
}

export function cancelMessageTask(id: number): void {
  messageTaskQueue.delete(id);
}

const CONNECTION_FAILURE_LABELS: Record<ConnectionFailureCode, MessageKey> = {
  backend_unreachable: 'conn.failure.backend_unreachable',
  invalid_server_url: 'conn.failure.invalid_server_url',
  authentication_failed: 'conn.failure.authentication_failed',
  protocol_mismatch: 'conn.failure.protocol_mismatch',
  websocket_failed: 'conn.failure.websocket_failed',
  provider_unavailable: 'conn.failure.provider_unavailable',
  encryption_required: 'conn.failure.encryption_required',
  request_failed: 'conn.failure.request_failed',
};

/** Text for a ConnectionError: an authentication failure gets the localized
 * pairing message (the protocol's own text is a locale-neutral fallback);
 * everything else, including a 403 permission refusal, keeps the backend's
 * message. */
export function connectionErrorText(error: ConnectionError): string {
  return error.code === 'authentication_failed' ? t('conn.failure.authentication_failed') : error.userMessage;
}

/** Short, localized label for a connection failure code; empty when unknown. */
export function connectionFailureLabel(code?: ConnectionFailureCode | ''): string {
  return code && Object.prototype.hasOwnProperty.call(CONNECTION_FAILURE_LABELS, code) ? t(CONNECTION_FAILURE_LABELS[code]) : '';
}

export function extractProtocolError(eventType: string, data: Record<string, unknown>): string {
  const rawError = data.error;
  if (typeof rawError === 'string' && rawError) {
    return rawError;
  }

  if (rawError && typeof rawError === 'object') {
    const errorData = rawError as Record<string, unknown>;
    const nestedMessage = errorData.message ?? errorData.error_message ?? errorData.reason;
    if (typeof nestedMessage === 'string' && nestedMessage) {
      return nestedMessage;
    }

    const nestedCode = errorData.code ?? errorData.error_code;
    if (typeof nestedCode === 'string' && nestedCode) {
      return nestedCode;
    }
  }

  const message = data.errorMessage ?? data.error_message ?? data.message;
  const code = data.errorCode ?? data.error_code ?? data.code;

  if (typeof message === 'string' && message) {
    return typeof code === 'string' && code ? `${code}: ${message}` : message;
  }

  if (typeof code === 'string' && code) {
    return code;
  }

  if (/error|failed/i.test(eventType)) {
    return eventType;
  }

  return '';
}

export const SOCKET_EVENT_BATCH_SIZE = 24;

export const SOCKET_FRAME_DECODE_BATCH_SIZE = 8;

export const SOCKET_FRAME_DECODE_BUDGET_MS = 10;

/** Opened socket messages waiting to be decoded or decrypted. A renderer
 * this far behind drops the backlog and reconnects; resubscribing replays
 * every conversation from its cursor, so memory stays bounded without
 * losing events. */
export const MAX_PENDING_SOCKET_FRAMES = 5000;

/** Characters of socket messages waiting for decryption (a wrap fetch or a
 * frame inflate) a backend may hold before its backlog is dropped likewise. */
export const MAX_PENDING_DECRYPT_CHARS = 32 * 1024 * 1024;

/** A backlog drop this soon after the previous one belongs to the same storm.
 * Every verified reconnect resets the normal attempt counter, so without this
 * a renderer that keeps falling behind would reconnect at the base delay
 * forever. */
export const SOCKET_BACKLOG_STREAK_RESET_MS = 5 * 60_000;

export type SocketBacklogStreak = { count: number; lastDropAt: number };

/** Records a backlog drop at `now`: consecutive drops grow the streak, one
 * after a quiet `SOCKET_BACKLOG_STREAK_RESET_MS` starts over. The reconnect
 * backs off by `count - 1` attempts. */
export function nextSocketBacklogStreak(previous: SocketBacklogStreak | null, now: number): SocketBacklogStreak {
  const continues = previous !== null && now - previous.lastDropAt < SOCKET_BACKLOG_STREAK_RESET_MS;
  return { count: continues ? previous.count + 1 : 1, lastDropAt: now };
}

export const RECONNECT_DELAY_MS = 2000;

export const RECONNECT_MAX_DELAY_MS = 30_000;

export const defaultConnectionHealth: ConnectionHealth = {
  status: 'unknown',
  latencyMs: null,
  lastCheckedAt: null,
  error: '',
  code: '',
};

/**
 * The credentials only device pairing may set. A changed server URL and a
 * newly added backend start from these: the device key and the transport pin
 * belong to one backend origin.
 */
export const UNPAIRED_TRANSPORT = {
  deviceSecret: '',
  encryptionProtocol: 'none',
  encryptionPublicKey: '',
  transportVerified: false,
} as const satisfies Pick<ConnectionSettings, 'deviceSecret' | 'encryptionProtocol' | 'encryptionPublicKey' | 'transportVerified'>;

export function profileFromSettings(settings: ConnectionSettings, name = t('session.defaultBackend'), id = 'default-backend'): BackendConnectionProfile {
  const now = Date.now();
  return { id, name, serverUrl: normalizeServerUrl(settings.serverUrl), deviceSecret: settings.deviceSecret, tenantId: settings.tenantId, encryptionProtocol: settings.encryptionProtocol, encryptionPublicKey: settings.encryptionPublicKey, transportVerified: settings.transportVerified === true, createdAt: now, updatedAt: now };
}

export function settingsFromProfile(profile: BackendConnectionProfile, current: ConnectionSettings): ConnectionSettings {
  return { ...current, serverUrl: normalizeServerUrl(profile.serverUrl), deviceSecret: profile.deviceSecret, tenantId: profile.tenantId, encryptionProtocol: profile.encryptionProtocol, encryptionPublicKey: profile.encryptionPublicKey, transportVerified: profile.transportVerified === true };
}

function meshNodeOf(value: unknown): { groupId: string; nodeId: string; via?: string } | undefined {
  const raw = value as { groupId?: unknown; nodeId?: unknown; via?: unknown } | null;
  if (!raw || typeof raw.groupId !== 'string' || typeof raw.nodeId !== 'string') return undefined;
  return { groupId: raw.groupId, nodeId: raw.nodeId, ...(typeof raw.via === 'string' ? { via: raw.via } : {}) };
}

export function normalizeBackendConnectionProfile(value: unknown): BackendConnectionProfile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const serverUrl = typeof raw.serverUrl === 'string' ? raw.serverUrl.trim() : '';
  if (!id || !serverUrl) return null;
  const now = Date.now();
  return { id, labelColor: normalizeBackendLabelColor(raw.labelColor), name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : t('session.backend'), serverUrl: normalizeServerUrl(serverUrl), deviceSecret: typeof raw.deviceSecret === 'string' ? raw.deviceSecret : '', tenantId: typeof raw.tenantId === 'string' && raw.tenantId.trim() ? raw.tenantId.trim() : 'local', encryptionProtocol: raw.encryptionProtocol === 'x25519' || raw.encryptionProtocol === 'ml-kem-768' ? raw.encryptionProtocol : 'none', encryptionPublicKey: typeof raw.encryptionPublicKey === 'string' ? raw.encryptionPublicKey : '', transportVerified: raw.transportVerified === true, ...(raw.disabled === true ? { disabled: true } : {}), ...(meshNodeOf(raw.mesh) ? { mesh: meshNodeOf(raw.mesh) } : {}), createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now, updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now };
}

const DEVICE_IDENTITY_CACHE_LIMIT = 16;

const deviceIdentityCache = new Map<string, DeviceIdentity | null>();

/** `deviceIdentityFromSecret` derives the Ed25519 public key on every call;
 * request signing reuses the identity of each (few) device secrets. */
export function cachedDeviceIdentity(secret: string): DeviceIdentity | null {
  if (deviceIdentityCache.has(secret)) return deviceIdentityCache.get(secret) ?? null;
  const identity = deviceIdentityFromSecret(secret);
  if (deviceIdentityCache.size >= DEVICE_IDENTITY_CACHE_LIMIT) deviceIdentityCache.clear();
  deviceIdentityCache.set(secret, identity);
  return identity;
}

/** The parts of a backend profile the transport depends on. */
export type BackendTransportProfile = Pick<ConnectionSettings, 'serverUrl' | 'deviceSecret' | 'encryptionProtocol' | 'encryptionPublicKey' | 'transportVerified'>;

/**
 * The profile's transport v2 entry point (cached per profile): a key pinned
 * by device pairing sends every REST call through `POST /v2/sealed` and opens
 * `tv=2` sockets, an unverified pin or an unpaired remote host is refused, an
 * unpaired loopback host is plaintext.
 */
export function backendTransport(settings: BackendTransportProfile): SecureTransport {
  if (transportOverride) return typeof transportOverride === 'function' ? transportOverride(settings.serverUrl) : transportOverride;
  return withLocalizedRequestLimits(cachedSecureTransport(settings, cachedDeviceIdentity(settings.deviceSecret)));
}

let transportOverride: SecureTransport | ((serverUrl: string) => SecureTransport) | null = null;

/** Routes every backend call through `transport` (or the one it picks per
 * server URL) instead of the network; the dev-only demo preview (`?demo`)
 * uses it to serve fixtures. */
export function overrideBackendTransport(transport: SecureTransport | ((serverUrl: string) => SecureTransport) | null): void {
  transportOverride = transport;
}

/** The profile the Workbench browser forwards its loopback requests through;
 * null in the demo preview, whose backend is fixtures. */
export function previewBackendProfile(settings: BackendTransportProfile): BackendTransportProfile | null {
  if (transportOverride) return null;
  const { serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified } = settings;
  return { serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified };
}

const localizedTransports = new WeakMap<SecureTransport, SecureTransport>();

const MIB = 1024 * 1024;

/** Turns the transport's body-limit pre-check (nothing was sent) into a
 * localized, non-retryable `ConnectionError` for every REST caller. */
function withLocalizedRequestLimits(transport: SecureTransport): SecureTransport {
  const cached = localizedTransports.get(transport);
  if (cached) return cached;
  const localize = (error: unknown): never => {
    if (error instanceof TransportPayloadTooLargeError) {
      throw new ConnectionError(
        ConnectionErrorType.MESSAGE_TOO_LARGE,
        t('transport.requestTooLarge', { size: (Math.ceil((error.size / MIB) * 10) / 10).toFixed(1), limit: Math.round(error.limit / MIB) }),
        error.message,
        false,
        'request_failed',
      );
    }
    throw error;
  };
  const wrapped: SecureTransport = {
    ...transport,
    fetch: (request) => transport.fetch(request).catch(localize),
    fetchStream: (request) => transport.fetchStream(request).catch(localize),
  };
  localizedTransports.set(transport, wrapped);
  return wrapped;
}

/** How long a request without its own signal may take, as V2ApiClient allows. */
export const BACKEND_FETCH_TIMEOUT_MS = 30_000;

/** A signed backend request through the profile's transport, answered as a
 * standard `Response`. Without a caller signal it gives up after
 * `BACKEND_FETCH_TIMEOUT_MS`, so a stalled backend cannot hold a sync. */
export async function backendFetch(settings: BackendTransportProfile, request: SecureRequest): Promise<Response> {
  const signal = request.signal ?? AbortSignal.timeout(BACKEND_FETCH_TIMEOUT_MS);
  return toFetchResponse(await backendTransport(settings).fetch({ ...request, signal }));
}

/** A failed backend request: the server's `code` and message when it sent one. */
export class BackendRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'BackendRequestError';
  }

  /** 401 / UNAUTHENTICATED: the device is not (or no longer) paired. */
  get unauthenticated(): boolean {
    return this.status === 401 || this.code === 'UNAUTHENTICATED';
  }
}

/** Reads the backend's error body (`{ code, message }`, or local-admin's
 * `{ error: { code, message } }`) into a `BackendRequestError`; `fallback`
 * names the request when the body says nothing. */
export async function readBackendError(response: Response, fallback: string): Promise<BackendRequestError> {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  const error = body && typeof body.error === 'object' && body.error ? body.error as Record<string, unknown> : body;
  const message = typeof error?.message === 'string' && error.message.trim() ? error.message : '';
  const code = typeof error?.code === 'string' ? error.code : undefined;
  return new BackendRequestError(message ? `${fallback}: ${message}` : `${fallback} (HTTP ${response.status})`, response.status, code);
}

/**
 * Sends one JSON text message over the secure socket. The size check runs on
 * the plaintext before sealing (no counter is consumed) and surfaces as the
 * usual `ConnectionError`.
 */
export function sendSocketText(socket: SecureSocket, text: string): void {
  try {
    socket.send(text);
  } catch (error) {
    if (error instanceof TransportPayloadTooLargeError) throw ConnectionError.messageTooLarge(error.size, error.limit);
    throw error;
  }
}

export type TransportFailure = { message: string; retryable: boolean; code: ConnectionFailureCode };

/**
 * Localized message, retry policy and health code for a transport v2
 * failure, or null when `error` is not one. Pairing problems (no key for a
 * remote host, a changed or invalid key) and an outdated backend (no
 * transport v2 or no sealed REST revision 2) stop the automatic reconnect;
 * crypto failures (`4400`, `TRANSPORT_CRYPTO_FAILED`) and an unreachable
 * policy check keep retrying.
 */
export function describeTransportFailure(error: unknown): TransportFailure | null {
  if (error instanceof EncryptionRequiredError) {
    return { message: t('transport.encryptionRequired'), retryable: false, code: 'encryption_required' };
  }
  if (error instanceof InvalidPinnedKeyError) {
    return { message: t('transport.invalidKey'), retryable: false, code: 'encryption_required' };
  }
  if (error instanceof TransportRepairRequiredError) {
    return {
      message: error.required === null ? t('transport.unverifiedPin') : t('transport.repairRequired', { protocol: error.required }),
      retryable: false,
      code: 'encryption_required',
    };
  }
  if (error instanceof BackendUpgradeRequiredError) {
    return { message: t('transport.backendUpgradeRequired'), retryable: false, code: 'protocol_mismatch' };
  }
  if (error instanceof TransportPolicyError) {
    switch (error.reason) {
      case 'outdated':
        return { message: t('transport.backendOutdated'), retryable: false, code: 'protocol_mismatch' };
      case 'invalid':
        return { message: t('transport.invalidPolicy'), retryable: false, code: 'protocol_mismatch' };
      case 'timeout':
        return { message: t('sess.backendStartTimeout'), retryable: true, code: 'backend_unreachable' };
      case 'unreachable':
        return { message: t('transport.policyUnreachable'), retryable: true, code: 'backend_unreachable' };
      default:
        return { message: t('transport.cannotConfirmPolicy'), retryable: error.retryable, code: 'backend_unreachable' };
    }
  }
  if (error instanceof TransportCryptoError
    || (error instanceof ConnectionError && error.backendCode === 'TRANSPORT_CRYPTO_FAILED')) {
    return { message: t('transport.cryptoFailed'), retryable: true, code: 'protocol_mismatch' };
  }
  if (error instanceof ConnectionError && error.backendCode === 'PROTOCOL_UPGRADE_REQUIRED') {
    return { message: t('transport.upgradeRequired'), retryable: false, code: 'encryption_required' };
  }
  if (error instanceof SocketVerificationError) {
    return { message: t('transport.notVerified'), retryable: error.retryable, code: 'protocol_mismatch' };
  }
  return null;
}

export function backendApi(
  settings: BackendTransportProfile,
  options: Pick<V2ApiOptions, 'historyEncryption' | 'timeout'> = {},
): V2ApiClient {
  return new V2ApiClient({ ...options, serverUrl: settings.serverUrl, transport: backendTransport(settings) });
}

export function connectionStateLabel(state: ConnectionState): string {
  switch (state) {
    case 'open':
      return t('conn.open');
    case 'connecting':
      return t('conn.connecting');
    case 'closed':
      return t('conn.closed');
    case 'error':
      return t('conn.error');
    case 'idle':
    default:
      return t('conn.idle');
  }
}

export function latencyLabelOf(latencyMs: number | null): string {
  return latencyMs === null ? t('conn.notMeasured') : `${latencyMs} ms`;
}

export function healthLabelOf(health: ConnectionHealth): string {
  switch (health.status) {
    case 'online':
      return t('conn.online', { latency: latencyLabelOf(health.latencyMs) });
    case 'checking':
      return health.latencyMs === null ? t('conn.checking') : t('conn.checkingWithLatency', { latency: latencyLabelOf(health.latencyMs) });
    case 'offline':
      if (health.error) {
        return health.error;
      }
      return t('conn.unreachable');
    case 'unknown':
    default:
      return t('conn.waiting');
  }
}
