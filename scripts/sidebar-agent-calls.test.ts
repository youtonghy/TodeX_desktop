import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentCallSession } from '@todex/protocol/agentCalling';
import type { ConversationManifest } from '@todex/protocol/v2';
import { activeAgentCallsForConversation, hasActiveAgentCalls } from '../src/renderer/session/sidebarAgentCalls.ts';

function manifest(id: string, status: ConversationManifest['status'], overrides: Partial<ConversationManifest> = {}): ConversationManifest {
  return {
    schemaVersion: 2,
    id,
    provider: 'claude-code',
    workspaceId: 'ws-1',
    workspacePath: '/tmp/ws',
    title: 'Child call',
    status,
    lastSequence: 1,
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
    parentConversationId: 'parent-1',
    ...overrides,
  };
}

function call(childConversationId: string, status: AgentCallSession['status'], overrides: Partial<AgentCallSession> = {}): AgentCallSession {
  return {
    childConversationId,
    agent: 'claude-code',
    status,
    turns: [{
      childTurnId: `${childConversationId}-turn-1`,
      text: '制作两段 3D CG 演出',
      status,
      startedAt: '2026-12-22T10:01:00.000Z',
      background: true,
    }],
    updatedSequence: 5,
    ...overrides,
  };
}

test('activeAgentCallsForConversation surfaces running and waiting_permission calls newest first', () => {
  const result = activeAgentCallsForConversation({
    live: [
      call('c-old', 'running', {
        presetId: 'p-1',
        presetName: '克劳德傲珀斯',
        turns: [{ childTurnId: 't-old', text: '旧任务', status: 'running', startedAt: '2026-12-22T10:00:00.000Z', background: true }],
      }),
      call('c-new', 'waiting_permission', {
        agent: 'codex',
        turns: [{ childTurnId: 't-new', text: '新任务', status: 'waiting_permission', startedAt: '2026-12-22T10:05:00.000Z', background: true }],
      }),
      call('c-done', 'completed'),
    ],
  });
  assert.deepEqual(result.map((item) => ({
    id: item.childConversationId,
    status: item.status,
    presetName: item.presetName,
    childTurnId: item.childTurnId,
    task: item.task,
  })), [
    { id: 'c-new', status: 'waiting_permission', presetName: undefined, childTurnId: 't-new', task: '新任务' },
    { id: 'c-old', status: 'running', presetName: '克劳德傲珀斯', childTurnId: 't-old', task: '旧任务' },
  ]);
  assert.equal(hasActiveAgentCalls({ live: [call('c-done', 'completed')] }), false);
});

test('live journal overrides stale polled child manifests when a call settles', () => {
  const children = [
    manifest('c-1', 'running', { agentPreset: { id: 'p-1', name: '克劳德傲珀斯' }, updatedAt: '2026-12-22T10:02:00.000Z' }),
    manifest('c-2', 'waitingPermission', { provider: 'codex', updatedAt: '2026-12-22T10:03:00.000Z' }),
  ];
  // Before live history loads, both polled active children count.
  assert.deepEqual(
    activeAgentCallsForConversation({ children }).map((item) => [item.childConversationId, item.status, item.presetName]),
    [
      ['c-2', 'waiting_permission', undefined],
      ['c-1', 'running', '克劳德傲珀斯'],
    ],
  );
  // Once live history reports c-1 completed, only c-2 remains active.
  assert.deepEqual(
    activeAgentCallsForConversation({ live: [call('c-1', 'completed')], children }).map((item) => item.childConversationId),
    ['c-2'],
  );
  // Once both settle in live history, none remain active despite stale manifests.
  assert.equal(
    hasActiveAgentCalls({ live: [call('c-1', 'completed'), call('c-2', 'cancelled')], children }),
    false,
  );
});
