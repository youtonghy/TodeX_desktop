import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  conversationAttention,
  usesSharedReadPosition,
  watchedReadConversationIds,
} from '../src/renderer/session/conversationAttention.ts';

const idle = { nativeStatus: 'idle', updatedAt: 100, lastCompletedAt: 100, lastReadAt: 50 };
const failed = { ...idle, nativeStatus: 'failed' };
const reply = { at: 100, kind: 'incoming' as const, title: 'done' };

test('without shared read positions this device\'s read time decides', () => {
  assert.equal(conversationAttention(idle, reply, 100), 'unread');
  assert.equal(conversationAttention({ ...idle, lastReadAt: 200 }, reply, 100), null);
  assert.equal(conversationAttention(failed, undefined, undefined), 'issue');
});

test('a shared read position overrides this device\'s read time', () => {
  // Seen on another device: nothing waits here, though this device never looked.
  assert.equal(conversationAttention(idle, reply, 100, false), null);
  assert.equal(conversationAttention(failed, undefined, undefined, false), null);
  // Unseen anywhere: waits here even when this device looked earlier.
  assert.equal(conversationAttention({ ...idle, lastReadAt: 500 }, reply, 100, true), 'unread');
  assert.equal(conversationAttention(failed, undefined, undefined, true), 'issue');
  assert.equal(conversationAttention(idle, { at: 1, kind: 'incoming', title: 'x', marker: 'error' }, 1, true), 'issue');
});

test('usesSharedReadPosition applies to readSync backends except private conversations', () => {
  const readSync = { b1: true };
  assert.equal(usesSharedReadPosition({ backendConnectionId: 'b1' }, readSync), true);
  assert.equal(usesSharedReadPosition({ backendConnectionId: 'b2', readSequence: 4 }, readSync), true);
  assert.equal(usesSharedReadPosition({ backendConnectionId: 'b2' }, readSync), false);
  // Private (ephemeral) conversations never report shared read positions.
  assert.equal(usesSharedReadPosition({ backendConnectionId: 'b1', ephemeral: true }, readSync), false);
  assert.equal(usesSharedReadPosition({ backendConnectionId: 'b1', ephemeral: true, readSequence: 2 }, readSync), false);
});

test('watchedReadConversationIds omits activeConversationId while main chat is hidden', () => {
  // On Home, Kanban, Arrange, Profile, SSH, Settings, or collapsed chat:
  // activeConversationId must not be auto-marked read.
  assert.deepEqual(watchedReadConversationIds('c1', false, []), []);
  assert.deepEqual(watchedReadConversationIds('c1', false, ['c2']), ['c2']);
  // While the main chat is visible, both active and visible side chats are watched (deduped).
  assert.deepEqual(watchedReadConversationIds('c1', true, []), ['c1']);
  assert.deepEqual(watchedReadConversationIds('c1', true, ['c1', 'c2']), ['c1', 'c2']);
});
