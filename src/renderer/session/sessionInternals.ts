import { createConcurrencyLimit } from '../lib/concurrencyLimit';
import type { FollowUpQueueState } from '@todex/protocol/conversationRuntime';
import type { SecureSocket } from '@todex/protocol/secureTransport';
import type { ProviderCommandDescriptor, ProviderDescriptor, ProviderKind, ProviderModelDescriptor } from '@todex/protocol/v2';
import type { OpenPanelOptions } from '../lib/panels';
import type { CatalogState } from '../screens/CapabilitiesPanel';
import type { ProtocolCommands } from './protocolCommands';
import {
  defaultConnectionHealth,
  SETTINGS_STORAGE_KEY,
  TIMELINE_STORAGE_KEY,
  type ComposerAttachmentDraft,
  type ConnectionHealth,
  type ConnectionState,
  type SelectedSkillAttachment,
  type ServerVersion,
  type SocketBacklogStreak,
} from './helpers';

export const SENT_ATTACHMENTS_STORAGE_KEY = `${TIMELINE_STORAGE_KEY}.attachments`;

// Live model discovery can outlast a request when a provider CLI is slow to
// start (Devin sweeps every model for its thinking levels); retry before
// falling back to descriptor models so the model picker is not left disabled.
export const MODEL_DISCOVERY_RETRY_DELAYS_MS = [2_000, 5_000];

// A workspace switch or reconnect asks every provider for models, commands,
// skills and MCP at once (~28 requests). Chromium allows six connections per
// host, so an unbounded burst queued `/health`, git status and conversation
// polls behind multi-second provider probes until they timed out. Discovery
// shares a few slots; each request's own timeout starts once it holds one.
export const discoveryLimit = createConcurrencyLimit(3);

export interface DiscoveryProgress {
  scope: string;
  loaded: Set<ProviderKind>;
  pending: Set<ProviderKind>;
}

export function emptyDiscoveryProgress(scope: string): DiscoveryProgress {
  return { scope, loaded: new Set(), pending: new Set() };
}

// The backend allows 128 conversation subscriptions per v2 socket. Keep a
// smaller client-side budget so explicit subscribes (activate/attach/create)
// still have headroom; least-recently-subscribed entries are unsubscribed
// to make room.
export const V2_WS_SUBSCRIPTION_BUDGET = 120;
// Events a subscription backfills over the socket; the rest pages over HTTP.
export const V2_SUBSCRIBE_BACKFILL_LIMIT = 500;

// Conversations whose projected history stays in memory after the user moves
// on. The next ones keep only their newest rows, so switching back shows
// them at once; older ones are released and reopen lazily from the journal
// tail (or the desktop history cache).
export const RETAINED_CONVERSATION_RUNTIMES = 8;
export const RETAINED_CONVERSATION_TAILS = 40;
export const RETAINED_TAIL_ROWS = 100;
// How long a failed prompt waits for the daemon's queue snapshot before the
// client asks for it (`conversation.queue.list`).
export const BACKEND_CONTINUATION_SETTLE_MS = 1_000;
/** Storage keys of the client-side candidate queue and rate-limit wait older
 * builds persisted; read once to migrate / delete them. */
export const LEGACY_QUEUED_FOLLOW_UPS_KEY = 'todex.queued-follow-ups.v1';
export const LEGACY_RATE_LIMITS_KEY = 'todex.rate-limits.v1';

export type SubmissionDraft = { text: string; skills: SelectedSkillAttachment[]; attachments: ComposerAttachmentDraft[] };
export type BackendContinuation = {
  conversationId: string;
  decided: Promise<boolean>;
  decide: (queue: FollowUpQueueState | undefined) => void;
  done: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/** One backend profile's `/v2/ws` connection. Every profile with a server
 * URL keeps its own, so conversations on all backends stay live at once. */
export type BackendLink = {
  socket: SecureSocket | null;
  attempt: AbortController | null;
  /** The encrypted handshake (or plaintext open) finished. */
  verified: boolean;
  /** A definitive transport failure: health probes stop overwriting it. */
  transportFailure: boolean;
  /** Bumped when the socket closes; frames of older sockets are dropped. */
  generation: number;
  commands: ProtocolCommands;
  /** v2 ids subscribed on this socket, in request order (eviction order). */
  subscriptions: Set<string>;
  /** subscribe requestId -> v2 id, so a rejected subscribe frees its slot. */
  pendingSubscribes: Map<string, string>;
  reconnectAttempt: number;
  backlogStreak: SocketBacklogStreak | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  watchdogFailures: number;
  /** The user disconnected it: no automatic reconnect until Connect. */
  manualDisconnect: boolean;
  lastFailureRetryable: boolean;
  /** The connect attempt waiting for a starting backend to answer; health
   * probes would only time out against it meanwhile. */
  readyWait: AbortController | null;
  healthProbeSeq: number;
  /** Its workspaces were pulled since the socket opened; local edits may be
   * pushed back. */
  workspaceReady: boolean;
  workspaceSyncTimer: ReturnType<typeof setTimeout> | null;
  /** Frames of this socket still waiting in the shared decode queue. */
  pendingFrames: number;
};

/** What the UI shows about one backend's connection. */
export type BackendLinkStatus = {
  state: ConnectionState;
  /** Bumped each time the socket opens; discovery retries failed providers. */
  epoch: number;
  health: ConnectionHealth;
  serverVersion: ServerVersion | null;
  /** Waiting for a starting backend to finish loading. */
  starting: boolean;
  /** Last connection failure of this backend ('' once it connects). */
  error: string;
  /** When the socket last opened (ms, this session); 0 before that. */
  openedAt: number;
};

export const IDLE_BACKEND_LINK: BackendLinkStatus = { state: 'idle', epoch: 0, health: defaultConnectionHealth, serverVersion: null, starting: false, error: '', openedAt: 0 };

export type ProviderModelCatalog = Partial<Record<ProviderKind, ProviderModelDescriptor[]>>;
export const EMPTY_PROVIDERS: ProviderDescriptor[] = [];
/** Conversations pinned beside the main one; see `pinConversation`. */
export type PinnedConversations = { ids: string[]; visibleIds: string[] };
export const NO_PINNED_CONVERSATIONS: PinnedConversations = { ids: [], visibleIds: [] };
export const LIVE_TRANSCRIPTS_STORAGE_KEY = `${SETTINGS_STORAGE_KEY}.liveTranscripts.v1`;
export const sameIdList = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);
export type ProviderModelCatalogMeta = {
  hasMore: boolean;
  loadingMore: boolean;
};
export type ProviderModelMetaCatalog = Partial<Record<ProviderKind, ProviderModelCatalogMeta>>;
export const EMPTY_PROVIDER_MODELS: ProviderModelCatalog = {};
export const EMPTY_PROVIDER_MODELS_META: ProviderModelMetaCatalog = {};
export const EMPTY_PROVIDER_COMMANDS: Partial<Record<ProviderKind, ProviderCommandDescriptor[]>> = {};
/** Fallback conversation list poll when the backend does not push `conversation.list.updated` or the socket is closed. */
export const CONVERSATION_LIST_POLL_MS = 15_000;
/** Relaxed background safety poll when `version.listEvents === 1` and the socket is open. */
export const CONVERSATION_LIST_IDLE_POLL_MS = 300_000;
/** Debounce bursty `conversation.list.updated` frames into one conditional refresh. */
export const CONVERSATION_LIST_UPDATE_DEBOUNCE_MS = 300;

export type OpenPanelFn = (name: string, params?: OpenPanelOptions) => void;

export type LiveConversationControl =
  | { action: 'steer'; text: string }
  | { action: 'configure'; model?: string; reasoningEffort?: string }
  | { action: 'queueAdd'; itemId: string; text: string }
  | { action: 'queueRemove'; itemId: string }
  | { action: 'queueList' | 'queueClear' };

/** How a composer's next message goes, picked on the send button's wheel:
 * at a time (`at`, an ISO instant) or as a new private conversation. */
export type ComposerSendMode = { kind: 'schedule'; at: string } | { kind: 'private' };

export type { CatalogState };
/** Lets the desktop wake a backend it froze (see setBackendWakeGate). */
export type BackendWakeGate = {
  isFrozen: (backendId: string) => boolean;
  /** Resolves once the backend is reachable again; the held action then runs. */
  wake: (backendId: string) => Promise<void>;
};

/** What getting a backend ready for a conversation's first send is doing (see setBackendPrepareGate). */
export type BackendPrepareProgress = { stage: 'install' | 'sync'; done?: number; total?: number };
/** Lets the desktop get a backend (a TodeX container) ready before a conversation's first send. */
export type BackendPrepareGate = {
  /** Null when `backendId` needs nothing; `installed` when the agent's CLI was installed just now.
   * Throws to hold the send (the draft is restored). */
  prepare: (
    backendId: string,
    provider: ProviderKind,
    onProgress: (progress: BackendPrepareProgress) => void,
  ) => Promise<{ installed: boolean } | null>;
};

/** How often a streaming conversation's record takes its new high-water mark. */
export const LAST_SEQUENCE_WRITE_MS = 2000;
/** Prompt labels per turns page, and pages read per outline load. */
export const TURN_OUTLINE_PAGE_LIMIT = 100;
export const TURN_OUTLINE_MAX_PAGES = 20;
/** Jumping to an unloaded turn pages backwards at most this many events
 * per page (the backend's cap) and this many pages, keeping a few events
 * before the prompt for context. */
export const TURN_REVEAL_PAGE_LIMIT = 1000;
export const TURN_REVEAL_MAX_PAGES = 50;
export const TURN_REVEAL_CONTEXT_EVENTS = 20;
/** How often rows streaming into the open conversation re-mark it read. */
export const READ_MARK_INTERVAL_MS = 1000;

/** How long an opened socket may take to become ready (hello, or open over IPC). */
export const SOCKET_OPEN_TIMEOUT_MS = 20_000;

/** `record` with `key` set to `value`; the same object when nothing changes,
 * so per-event status writes skip the re-render. */
export function withEntry<Value>(record: Record<string, Value>, key: string, value: Value): Record<string, Value> {
  return record[key] === value ? record : { ...record, [key]: value };
}

export const NO_DEVICES: ReadonlyMap<string, string> = new Map();
