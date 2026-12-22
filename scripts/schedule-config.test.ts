import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderDescriptor } from '@todex/protocol/v2';
import { resolveScheduleAgentConfig } from '../src/renderer/session/scheduleConfig.ts';

function makeProvider(
  id: ProviderDescriptor['id'],
  options: { available?: boolean; scheduled?: boolean; supportsPlan?: boolean; modes?: ('ask' | 'accept-edits' | 'auto' | 'full-access')[] } = {},
): ProviderDescriptor {
  return {
    id,
    displayName: id,
    available: options.available ?? true,
    profiles: ['default'],
    capabilities: {
      nativeResume: true,
      cancel: true,
      permissions: true,
      toolEvents: true,
      nativeSkills: true,
      nativeMcp: true,
      managedMcp: true,
      modelSelection: true,
      scheduledConversations: options.scheduled ?? true,
      permissionConfig: {
        modes: options.modes ?? ['ask', 'auto', 'full-access'],
        defaultMode: 'auto',
        supportsPlan: options.supportsPlan ?? true,
      },
    },
    models: [
      { id: `${id}-default`, displayName: `${id} Default`, description: '', hidden: false, isDefault: true, supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium', serviceTiers: [] },
      { id: `${id}-fast`, displayName: `${id} Fast`, description: '', hidden: false, isDefault: false, supportedReasoningEfforts: [], defaultReasoningEffort: null, serviceTiers: [] },
    ],
  };
}

/** Stands in for `smartWorkModeAvailable`, which pulls in the platform layer. */
const smartAvailable: Parameters<typeof resolveScheduleAgentConfig>[0]['smartAvailable'] = (provider, config) => (
  (provider === 'claude-code' || provider === 'pi') && config?.supportsPlan === true
);

test('resolveScheduleAgentConfig inherits active conversation agent, model, effort, and modes on the same backend', () => {
  const providers = [makeProvider('codex'), makeProvider('claude-code')];
  const result = resolveScheduleAgentConfig({
    smartAvailable,
    backendConnectionId: 'b1',
    workspaceId: 'w1',
    providers,
    activeConversationId: 'c-active',
    conversations: [
      {
        id: 'c-active',
        workspaceId: 'w1',
        backendConnectionId: 'b1',
        provider: 'claude-code',
        model: 'claude-code-default',
        reasoningEffort: 'high',
        permissionMode: 'full-access',
        mode: 'smart',
        updatedAt: 100,
      },
      {
        id: 'c-other',
        workspaceId: 'w1',
        backendConnectionId: 'b1',
        provider: 'codex',
        updatedAt: 200,
      },
    ],
  });
  assert.deepEqual(result, {
    provider: 'claude-code',
    providerProfile: 'default',
    model: 'claude-code-default',
    reasoningEffort: 'high',
    permissionMode: 'full-access',
    mode: 'smart',
  });
});

test('resolveScheduleAgentConfig falls back to workspace recent -> backend recent -> first schedulable provider', () => {
  const providers = [
    makeProvider('pi', { scheduled: false }),
    makeProvider('codex'),
    makeProvider('claude-code'),
  ];
  const result = resolveScheduleAgentConfig({
    smartAvailable,
    backendConnectionId: 'b1',
    workspaceId: 'w1',
    providers,
    activeConversationId: 'c-other-backend',
    conversations: [
      { id: 'c-other-backend', workspaceId: 'w1', backendConnectionId: 'b2', provider: 'claude-code', updatedAt: 999 },
      { id: 'c-ws-non-sched', workspaceId: 'w1', backendConnectionId: 'b1', provider: 'pi', updatedAt: 500 },
      { id: 'c-ws2', workspaceId: 'w2', backendConnectionId: 'b1', provider: 'claude-code', updatedAt: 400 },
      { id: 'c-ws1', workspaceId: 'w1', backendConnectionId: 'b1', provider: 'codex', model: 'stale-model', updatedAt: 100 },
    ],
    preferenceOf: (provider) => provider === 'codex'
      ? { lastModel: 'codex-default', reasoningByModel: { 'codex-default': 'low' }, lastPermissionMode: 'ask', lastWorkMode: 'plan' }
      : undefined,
  });
  assert.deepEqual(result, {
    provider: 'codex',
    providerProfile: 'default',
    model: 'codex-default',
    reasoningEffort: 'low',
    permissionMode: 'ask',
    mode: 'plan',
  });

  const noConvs = resolveScheduleAgentConfig({
    smartAvailable,
    backendConnectionId: 'b1',
    providers,
    conversations: [],
  });
  assert.equal(noConvs?.provider, 'codex');
});

test('resolveScheduleAgentConfig downgrades unsupported smart mode and respects providerOverride', () => {
  const providers = [
    makeProvider('codex', { supportsPlan: true }),
    makeProvider('claude-code', { supportsPlan: true, modes: ['ask'] }),
  ];
  const downgraded = resolveScheduleAgentConfig({
    smartAvailable,
    backendConnectionId: 'b1',
    providers,
    activeConversationId: 'c1',
    conversations: [
      { id: 'c1', workspaceId: 'w1', backendConnectionId: 'b1', provider: 'codex', mode: 'smart', updatedAt: 10 },
    ],
  });
  assert.equal(downgraded?.mode, 'implement');

  const overridden = resolveScheduleAgentConfig({
    smartAvailable,
    backendConnectionId: 'b1',
    providerOverride: 'claude-code',
    providers,
    activeConversationId: 'c1',
    conversations: [
      { id: 'c1', workspaceId: 'w1', backendConnectionId: 'b1', provider: 'codex', mode: 'plan', updatedAt: 10 },
    ],
  });
  assert.equal(overridden?.provider, 'claude-code');
  assert.equal(overridden?.permissionMode, 'ask');
});

test('resolveScheduleAgentConfig keeps smart mode for every agent that offers it', () => {
  const input = {
    backendConnectionId: 'b1',
    activeConversationId: 'c1',
    conversations: [
      { id: 'c1', workspaceId: 'w1', backendConnectionId: 'b1', provider: 'pi', mode: 'smart' as const, updatedAt: 10 },
    ],
    smartAvailable,
  };
  const modeWith = (supportsPlan: boolean) => resolveScheduleAgentConfig({
    ...input, providers: [makeProvider('pi', { supportsPlan, modes: ['full-access'] })],
  })?.mode;
  assert.equal(modeWith(true), 'smart');
  assert.equal(modeWith(false), 'implement');
});
