import { normalizeUsageRecords as normalizeSharedUsageRecords } from '@todex/protocol/mobileParity';
import { normalizeReasoningEffort, type ConnectionSettings } from '@todex/protocol/todex';
import { platform } from '../../platform';
import { t } from '../../i18n';

export type ExperimentalFeatureId =
  | 'gitDiffViewer'
  | 'verboseRuntimeEvents'
  | 'composerFileMentions';

export type ExperimentalFeatureSettings = Record<ExperimentalFeatureId, boolean>;

export type ExperimentalFeatureDefinition = {
  id: ExperimentalFeatureId;
  title: string;
  description: string;
  scope: string;
};

export type PendingJsonSave = {
  timeoutId: ReturnType<typeof setTimeout>;
  value: unknown;
};

export type UsageRecord = import('@todex/protocol/mobileParity').UsageRecord;

export function normalizeUsageRecords(value: unknown): UsageRecord[] {
  return normalizeSharedUsageRecords(value, { limit: MAX_USAGE_RECORDS });
}

export function normalizeExperimentalFeatures(value: Partial<ExperimentalFeatureSettings> | null | undefined): ExperimentalFeatureSettings {
  return {
    ...EXPERIMENTAL_FEATURE_DEFAULTS,
    ...(value && typeof value === 'object' ? value : {}),
  };
}

export type PersistedSettings = Omit<ConnectionSettings, 'deviceSecret'>;

export const SETTINGS_STORAGE_KEY = `${platform.storagePrefix}.settings.v1`;

export const BACKEND_CONNECTIONS_STORAGE_KEY = `${platform.storagePrefix}.backendConnections.v1`;

export const WORKSPACES_STORAGE_KEY = `${platform.storagePrefix}.workspaces.v1`;

export const CONVERSATIONS_STORAGE_KEY = `${platform.storagePrefix}.conversations.v1`;

export const TIMELINE_STORAGE_KEY = `${platform.storagePrefix}.timeline.v1`;

export const ACTIVE_SELECTION_STORAGE_KEY = `${platform.storagePrefix}.activeSelection.v1`;

export const MENTION_HISTORY_STORAGE_KEY = `${platform.storagePrefix}.mentionHistory.v1`;

export const EXPERIMENTAL_FEATURES_STORAGE_KEY = `${platform.storagePrefix}.experimentalFeatures.v1`;

export const USAGE_RECORDS_STORAGE_KEY = `${platform.storagePrefix}.usageRecords.v1`;

export const PROVIDER_MODEL_PREFERENCES_STORAGE_KEY = `${platform.storagePrefix}.providerModelPreferences.v1`;

export const KANBAN_TASKS_STORAGE_KEY = `${platform.storagePrefix}.kanbanTasks.v1`;

export const DEVICE_SECRET_STORAGE_KEY = `${platform.storagePrefix}.deviceSecret.v1`;

export const DEVICE_ORIGIN_STORAGE_KEY = `${platform.storagePrefix}.deviceOrigin.v1`;

export const WORKSPACE_TOMBSTONES_STORAGE_KEY = `${platform.storagePrefix}.workspaceTombstones.v1`;

/** Config-sync baselines: content hashes per source → target pair, never values. */
export const CONFIG_SYNC_STORAGE_KEY = `${platform.storagePrefix}.configSync.v1`;

export const JSON_SAVE_DEBOUNCE_MS = 350;

export const WORKSPACE_SYNC_DEBOUNCE_MS = 900;

export const MAX_TRANSPORT_HELLO_SESSION_CURSORS = 12;

// Keep enough local history for completed execution traces to remain
// inspectable after a long Claude Code turn. The backend remains the source
// of truth for replay, while the desktop cache avoids silently evicting the
// context users are currently reviewing.
export const MAX_TIMELINE_ITEMS = 1000;

/** In-memory ceiling for timeline rows outside any conversation. Lazy
 * history loading keeps older pages mounted, so this is far above the
 * persisted slice. */
export const MAX_TIMELINE_ITEMS_LIVE = 5_000;

/** In-memory ceiling per conversation, so a busy background conversation
 * cannot evict the rows of another one. Earlier history stops paging in once
 * a conversation reaches it. */
export const MAX_CONVERSATION_TIMELINE_ITEMS = 5_000;

export const MAX_USAGE_RECORDS = 2_000;

export const MAX_WORKSPACE_TOMBSTONES = 100;

export const EXPERIMENTAL_FEATURE_DEFAULTS: ExperimentalFeatureSettings = {
  gitDiffViewer: false,
  verboseRuntimeEvents: false,
  composerFileMentions: false,
};

export const EXPERIMENTAL_FEATURES: ExperimentalFeatureDefinition[] = [
  {
    id: 'gitDiffViewer',
    title: t('exp.gitDiffViewerTitle'),
    description: t('exp.gitDiffViewerDesc'),
    scope: 'App UI',
  },
  {
    id: 'verboseRuntimeEvents',
    title: t('exp.verboseRuntimeEventsTitle'),
    description: t('exp.verboseRuntimeEventsDesc'),
    scope: 'Diagnostics',
  },
  {
    id: 'composerFileMentions',
    title: t('exp.composerFileMentionsTitle'),
    description: t('exp.composerFileMentionsDesc'),
    scope: 'Composer',
  },
];

export const defaultSettings: ConnectionSettings = {
  serverUrl: 'http://127.0.0.1:7345',
  deviceSecret: '',
  tenantId: 'local',
  encryptionProtocol: 'none',
  encryptionPublicKey: '',
  transportVerified: false,
  defaultWorkspacePath: '/home/dev/projects',
  defaultModel: 'gpt-5.5',
  defaultReasoningEffort: 'medium',
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
  sandboxMode: 'workspace-write',
};

export function toPersistedSettings(settings: ConnectionSettings): PersistedSettings {
  const { deviceSecret: _deviceSecret, ...rest } = settings;
  return rest;
}

export function fromPersistedSettings(raw: Partial<PersistedSettings> | null | undefined, deviceSecret: string): ConnectionSettings {
  const { defaultThreadId: _legacyDefaultThreadId, ...safeRaw } = (raw ?? {}) as Partial<PersistedSettings> & {
    defaultThreadId?: string;
  };
  return {
    ...defaultSettings,
    ...safeRaw,
    defaultReasoningEffort: normalizeReasoningEffort(safeRaw.defaultReasoningEffort) ?? defaultSettings.defaultReasoningEffort,
    // Settings saved before pairing bound the transport key decode unverified.
    transportVerified: safeRaw.transportVerified === true,
    deviceSecret,
  };
}
