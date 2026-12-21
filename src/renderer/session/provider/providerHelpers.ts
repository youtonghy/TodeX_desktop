import type { CodexModelCatalogItem } from '@todex/protocol/todex';
import {
  DEFAULT_REASONING_EFFORT_OPTIONS,
  FALLBACK_CODEX_MODELS,
  FAST_SERVICE_TIER,
  normalizeReasoningEffort,
} from '@todex/protocol/todex';
import type { PermissionMode, ProviderDescriptor, ProviderKind, ProviderModelDescriptor } from '@todex/protocol/v2';
import { t } from '../../i18n';
import { isPermissionMode } from '../permissions';
import type { ConversationRecord } from '../conversation/conversationHelpers';

export type ProviderModelPreference = {
  lastModel?: string;
  reasoningByModel: Record<string, string>;
  lastPermissionMode?: PermissionMode;
  lastWorkMode?: 'plan' | 'implement';
};

export type ProviderModelPreferences = Record<string, ProviderModelPreference>;

export function providerModelPreferenceKey(backendConnectionId: string | null | undefined, provider: string): string {
  return `${backendConnectionId?.trim() || 'default-backend'}::${provider.trim()}`;
}

export function normalizeProviderModelPreferences(value: unknown): ProviderModelPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, raw]) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const record = raw as Record<string, unknown>;
    const reasoning = record.reasoningByModel;
    const reasoningByModel = reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)
      ? Object.fromEntries(Object.entries(reasoning).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1].trim()),
      ))
      : {};
    const lastModel = typeof record.lastModel === 'string' && record.lastModel.trim() ? record.lastModel.trim() : undefined;
    const lastPermissionMode = isPermissionMode(record.lastPermissionMode) ? record.lastPermissionMode : undefined;
    const lastWorkMode = record.lastWorkMode === 'plan' || record.lastWorkMode === 'implement'
      ? record.lastWorkMode
      : undefined;
    return [[key, {
      ...(lastModel ? { lastModel } : {}),
      reasoningByModel,
      ...(lastPermissionMode ? { lastPermissionMode } : {}),
      ...(lastWorkMode ? { lastWorkMode } : {}),
    }]];
  }));
}

export function resolveProviderModel(
  models: ProviderModelDescriptor[],
  requestedModel?: string | null,
  preferredModel?: string | null,
): ProviderModelDescriptor | null {
  return models.find((item) => item.id === requestedModel)
    ?? models.find((item) => item.id === preferredModel)
    ?? models.find((item) => item.isDefault)
    ?? models[0]
    ?? null;
}

export function resolveProviderReasoningEffort(
  model: ProviderModelDescriptor | null,
  candidates: Array<string | null | undefined>,
): string | null {
  if (!model || model.supportedReasoningEfforts.length === 0) return null;
  return candidates.find((candidate): candidate is string => (
    typeof candidate === 'string' && model.supportedReasoningEfforts.includes(candidate)
  )) ?? (model.supportedReasoningEfforts.includes('medium') ? 'medium' : model.supportedReasoningEfforts[0] ?? null);
}

export type PermissionPresetId = 'read-only' | 'default' | 'auto-review' | 'full-access';

export type PermissionPreset = {
  id: PermissionPresetId;
  title: string;
  description: string;
  approvalPolicy: string;
  approvalsReviewer?: string | null;
  sandboxMode: string;
  profileId: string;
};

export const REASONING_EFFORT_LABELS: Record<string, string> = {
  none: 'off',
  off: 'off',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
  ultra: 'ultra',
  highest: 'ultra',
  ultracode: 'ultracode',
};

/** A model may name an effort TodeX does not know yet; it is shown as named. */
export function reasoningEffortLabel(value: string | null | undefined): string {
  const normalized = normalizeReasoningEffort(value);
  if (normalized) return REASONING_EFFORT_LABELS[normalized] ?? normalized;
  return value?.trim() || 'default';
}

export function modelDisplayLabel(model: string | null | undefined, catalog: CodexModelCatalogItem[]): string {
  const normalized = model?.trim() ?? '';
  if (!normalized) {
    return t('session.modelUnset');
  }
  return catalog.find((item) => item.model === normalized)?.displayName || normalized;
}

export function mergeModelCatalog(remoteModels: CodexModelCatalogItem[], currentModels: string[]): CodexModelCatalogItem[] {
  const byModel = new Map<string, CodexModelCatalogItem>();
  FALLBACK_CODEX_MODELS.forEach((item) => byModel.set(item.model, item));
  remoteModels.forEach((item) => byModel.set(item.model, item));
  currentModels
    .map((model) => model.trim())
    .filter(Boolean)
    .forEach((model) => {
      if (!byModel.has(model)) {
        byModel.set(model, {
          id: model,
          model,
          displayName: model,
          description: 'Custom model',
          hidden: false,
          isDefault: false,
          supportedReasoningEfforts: DEFAULT_REASONING_EFFORT_OPTIONS,
          defaultReasoningEffort: 'medium',
          serviceTiers: [FAST_SERVICE_TIER],
        });
      }
    });
  return [...byModel.values()].filter((item) => !item.hidden);
}

export const PERMISSION_PRESETS: PermissionPreset[] = [
  {
    id: 'default',
    title: 'Ask for approval',
    description: 'Codex can read and edit files in the current workspace. Approval is required for network or outside edits.',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandboxMode: 'workspace-write',
    profileId: ':workspace',
  },
  {
    id: 'auto-review',
    title: 'Approve for me',
    description: 'Route approval requests to Codex auto-review before asking you.',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'auto_review',
    sandboxMode: 'workspace-write',
    profileId: ':workspace',
  },
  {
    id: 'full-access',
    title: 'Full Access',
    description: 'Codex can edit files outside this workspace and access the internet without asking.',
    approvalPolicy: 'never',
    approvalsReviewer: 'user',
    sandboxMode: 'danger-full-access',
    profileId: ':danger-full-access',
  },
];

export { conversationPermissionCapabilities, conversationPermissionMode, isPermissionMode, PERMISSION_MODES, rememberedRunModes } from '../permissions';

export function permissionPresetForProfile(
  profileId: string | null | undefined,
  approvalsReviewer?: string | null,
): PermissionPreset | null {
  if (!profileId) {
    return null;
  }
  const normalizedReviewer = approvalsReviewer || null;
  return (
    PERMISSION_PRESETS.find((preset) =>
      (preset.profileId === profileId || preset.id === profileId) &&
      (!normalizedReviewer || preset.approvalsReviewer === normalizedReviewer)
    ) ??
    PERMISSION_PRESETS.find((preset) =>
      (preset.profileId === profileId || preset.id === profileId) &&
      preset.approvalsReviewer !== 'auto_review'
    ) ??
    null
  );
}

/** The connected backend holds queued follow-ups for this provider
 * (`conversation.queue.*`). It is the only place queued messages live. */
export function providerHasBackendQueue(providers: readonly ProviderDescriptor[], providerId: string | undefined): boolean {
  return Boolean(providerId && providers.find((provider) => provider.id === providerId)?.capabilities.backendQueue === true);
}

/** The backend can also pause the queue by user request, hand an item back
 * (`conversation.queue.pause|take`) and add one already paused. */
export function providerHasBackendQueueControl(providers: readonly ProviderDescriptor[], providerId: string | undefined): boolean {
  return providerHasBackendQueue(providers, providerId)
    && providers.find((provider) => provider.id === providerId)?.capabilities.backendQueueControl === true;
}

/** The backend can hold the queue until a set time (`conversation.schedule`). */
export function providerSupportsScheduledConversations(providers: readonly ProviderDescriptor[], providerId: string | undefined): boolean {
  return providerHasBackendQueue(providers, providerId)
    && providers.find((provider) => provider.id === providerId)?.capabilities.scheduledConversations === true;
}

export function hasBackendQueue(providers: readonly ProviderDescriptor[], conversation: ConversationRecord | null | undefined): boolean {
  return Boolean(conversation?.v2ConversationId && providerHasBackendQueue(providers, conversation.provider));
}

export function resolveCreateConversationAgent(input: {
  requestedProvider?: string;
  requestedProfile?: string;
  providers: ProviderDescriptor[];
  conversations: ConversationRecord[];
  activeConversationId: string;
  workspaceId: string;
}): { provider: ProviderKind; providerProfile?: string } | null {
  const available = input.providers.filter((item) => item.available);
  const match = (provider?: string, profile?: string) => {
    if (!provider) {
      return null;
    }
    const descriptor = available.find((item) => item.id === provider);
    if (!descriptor) {
      return null;
    }
    const nextProfile = profile && descriptor.profiles.includes(profile)
      ? profile
      : descriptor.profiles[0];
    return { provider: descriptor.id, providerProfile: nextProfile };
  };

  if (input.requestedProvider) {
    return match(input.requestedProvider, input.requestedProfile);
  }

  const candidates = [
    input.conversations.find((item) => item.id === input.activeConversationId),
    ...input.conversations
      .filter((item) => item.workspaceId === input.workspaceId && !item.archived)
      .sort((left, right) => right.updatedAt - left.updatedAt),
    ...input.conversations
      .filter((item) => !item.archived)
      .sort((left, right) => right.updatedAt - left.updatedAt),
  ];
  for (const conversation of candidates) {
    const found = match(conversation?.provider, conversation?.providerProfile);
    if (found) {
      return found;
    }
  }

  const first = available[0];
  return first ? match(first.id) : null;
}
