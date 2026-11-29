import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backendRemovalHeir,
  dropBackendRecords,
  ipcDaemonConflicts,
  isStandbyProfile,
  moveBackendRecords,
  moveProfileKeyedEntries,
  orphanedStandbyProfiles,
  ownerBackendId,
  resolveNoWorkspaceBackendId,
  reusableNativeProfile,
  sameDaemonProfiles,
  sshPasswordDonors,
  strandedProfileHeirs,
  tagLegacyBackendRecords,
} from '../src/renderer/session/backendRouting.ts';
import { needsSiblingGrant } from '../src/renderer/session/siblingHistoryGrants.ts';

const profiles = [
  { id: 'b2', createdAt: 20 },
  { id: 'b1', createdAt: 10 },
];

test('the no-workspace backend is the chosen one, else the first added', () => {
  assert.equal(resolveNoWorkspaceBackendId(profiles, 'b2'), 'b2');
  assert.equal(resolveNoWorkspaceBackendId(profiles, ''), 'b1');
  // A removed choice falls back to the first added backend.
  assert.equal(resolveNoWorkspaceBackendId(profiles, 'gone'), 'b1');
  assert.equal(resolveNoWorkspaceBackendId([], 'b1'), '');
});

test('the None row in view wins over the Settings default while it exists', () => {
  assert.equal(resolveNoWorkspaceBackendId(profiles, 'b1', 'b2'), 'b1');
  assert.equal(resolveNoWorkspaceBackendId(profiles, null, 'gone', 'b2'), 'b2');
  assert.equal(resolveNoWorkspaceBackendId(profiles, 'gone', ''), 'b1');
});

test('a conversation belongs to its own tag, then its workspace, then the no-workspace backend', () => {
  assert.equal(ownerBackendId({ workspaceId: 'w', backendConnectionId: 'b2' }, { id: 'w', backendConnectionId: 'b1' }, 'b9'), 'b2');
  assert.equal(ownerBackendId({ workspaceId: 'w' }, { id: 'w', backendConnectionId: 'b1' }, 'b9'), 'b1');
  assert.equal(ownerBackendId({ workspaceId: 'workspace-none' }, { id: 'workspace-none', backendConnectionId: null }, 'b9'), 'b9');
  assert.equal(ownerBackendId(undefined, undefined, 'b9'), 'b9');
});

test('legacy records are tagged with the backend that was active', () => {
  const none = { id: 'workspace-none', backendConnectionId: null };
  const tagged = { id: 'w1', backendConnectionId: 'b2' };
  const untagged = { id: 'w2' };
  const records = {
    workspaces: [tagged, untagged, none],
    conversations: [
      { workspaceId: 'w2', v2ConversationId: 'c1' },
      { workspaceId: 'workspace-none', v2ConversationId: 'c2' },
      { workspaceId: 'workspace-none' },
      { workspaceId: 'workspace-none', v2ConversationId: 'c3', backendConnectionId: 'b2' },
    ],
    tombstones: [{ backendConnectionId: null }, { backendConnectionId: 'b2' }],
  };
  const result = tagLegacyBackendRecords(records, 'b1');
  assert.deepEqual(result.workspaces.map((item) => item.backendConnectionId), ['b2', 'b1', null]);
  // Conversations in a workspace follow it; None-workspace conversations on
  // a backend get its tag; local None drafts stay untagged.
  assert.deepEqual(result.conversations.map((item) => item.backendConnectionId), [undefined, 'b1', undefined, 'b2']);
  assert.deepEqual(result.tombstones.map((item) => item.backendConnectionId), ['b1', 'b2']);
  assert.equal(result.workspaces[0], tagged);
});

test('tagging keeps the inputs when nothing is untagged', () => {
  const records = { workspaces: [{ id: 'w1', backendConnectionId: 'b1' }], conversations: [], tombstones: [] };
  const result = tagLegacyBackendRecords(records, 'b1');
  assert.equal(result.workspaces, records.workspaces);
  assert.equal(tagLegacyBackendRecords(records, '').workspaces, records.workspaces);
});


const isIpc = (url: string) => url.startsWith('todex-ipc://');
const daemonProfile = (id: string, serverUrl: string, key = '', extra: { disabled?: boolean } = {}) => ({
  id, serverUrl, createdAt: 0, encryptionPublicKey: key, transportVerified: Boolean(key), ...extra,
});

test('an IPC profile takes over the TCP profiles of its daemon', () => {
  const profiles = [
    daemonProfile('http', 'http://127.0.0.1:7345', 'k1'),
    daemonProfile('remote', 'https://remote.example', 'k2'),
    daemonProfile('ipc', 'todex-ipc://local', 'k1'),
  ];
  assert.deepEqual(ipcDaemonConflicts(profiles, isIpc), [{ loserId: 'http', winnerId: 'ipc' }]);
  // A disabled side is no conflict, so a swap back to TCP sticks.
  assert.deepEqual(ipcDaemonConflicts([{ ...profiles[0] }, { ...profiles[2], disabled: true }], isIpc), []);
  // Before the IPC profile pins a key, only the daemon's own listener counts.
  const unpaired = [daemonProfile('http', 'http://127.0.0.1:7345'), daemonProfile('ipc', 'todex-ipc://local')];
  assert.deepEqual(ipcDaemonConflicts(unpaired, isIpc), []);
  assert.deepEqual(
    ipcDaemonConflicts(unpaired, isIpc, (_ipc, url) => url === 'http://127.0.0.1:7345'),
    [{ loserId: 'http', winnerId: 'ipc' }],
  );
});

test('moved records keep one copy of each id the daemon issued', () => {
  const moved = moveBackendRecords({
    workspaces: [
      { id: 'ws_a', backendConnectionId: 'http' },
      { id: 'ws_b', backendConnectionId: 'http' },
      { id: 'ws_a', backendConnectionId: 'ipc' },
      { id: 'ws_c', backendConnectionId: 'other' },
    ],
    conversations: [
      { id: 'c1', workspaceId: 'ws_a', backendConnectionId: 'http', v2ConversationId: 'v1' },
      { id: 'c2', workspaceId: 'ws_b', backendConnectionId: 'http', v2ConversationId: 'v2' },
      { id: 'c3', workspaceId: 'ws_a', backendConnectionId: 'ipc', v2ConversationId: 'v1' },
      { id: 'c4', workspaceId: 'ws_b' },
    ],
    tombstones: [{ backendConnectionId: 'http' }],
  }, 'http', 'ipc');
  assert.deepEqual(moved.workspaces, [
    { id: 'ws_b', backendConnectionId: 'ipc' },
    { id: 'ws_a', backendConnectionId: 'ipc' },
    { id: 'ws_c', backendConnectionId: 'other' },
  ]);
  assert.deepEqual(moved.conversations.map((item) => [item.id, item.backendConnectionId]), [
    ['c2', 'ipc'],
    ['c3', 'ipc'],
    ['c4', undefined],
  ]);
  assert.deepEqual([...moved.conversationIds], [['c1', 'c3']]);
  assert.deepEqual(moved.tombstones, [{ backendConnectionId: 'ipc' }]);
});

test('connecting the native daemon reuses its paired loopback profile', () => {
  const profile = (id: string, serverUrl: string, extra: Record<string, unknown> = {}) => ({
    id, serverUrl, createdAt: 1, updatedAt: 1, encryptionPublicKey: 'k', transportVerified: true, paired: true, ...extra,
  });
  const isIpc = (url: string) => url.startsWith('todex-ipc://');
  const reachesNative = (url: string) => url === 'http://127.0.0.1:7345';
  const isPaired = (item: { paired: boolean }) => item.paired;
  const pick = (items: ReturnType<typeof profile>[]) => reusableNativeProfile(items, isIpc, reachesNative, isPaired)?.id;

  assert.equal(pick([profile('remote', 'http://10.0.0.2:7345'), profile('ipc', 'todex-ipc://local')]), undefined);
  assert.equal(pick([profile('unpaired', 'http://127.0.0.1:7345', { paired: false })]), undefined);
  assert.equal(pick([profile('loop', 'http://127.0.0.1:7345')]), 'loop');
  // Enabled before disabled, then the most recently updated.
  assert.equal(pick([
    profile('old', 'http://127.0.0.1:7345', { updatedAt: 5 }),
    profile('off', 'http://127.0.0.1:7345', { updatedAt: 9, disabled: true }),
    profile('new', 'http://127.0.0.1:7345', { updatedAt: 7 }),
  ]), 'new');
  assert.equal(pick([profile('off', 'http://127.0.0.1:7345', { disabled: true })]), 'off');
});

test('a group node served over IPC loses to the IPC profile and becomes its standby', () => {
  const node = (id: string, nodeId: string, key = '', extra: { disabled?: boolean } = {}) => ({
    ...daemonProfile(id, `http://192.168.1.5:7345/${id}`, key, extra), mesh: { nodeId },
  });
  const ipc = daemonProfile('ipc', 'todex-ipc://local');
  // Matched by the node id the IPC daemon reported, even without a pinned key.
  const nodeOf = (id: string) => (id === 'ipc' ? 'node_local' : undefined);
  assert.deepEqual(ipcDaemonConflicts([ipc, node('local', 'node_local'), node('remote', 'node_remote')], isIpc, undefined, nodeOf), [
    { loserId: 'local', winnerId: 'ipc' },
  ]);
  // Or by the transport key, as any profile of the daemon.
  assert.deepEqual(ipcDaemonConflicts([daemonProfile('ipc', 'todex-ipc://local', 'k1'), node('local', 'node_x', 'k1')], isIpc), [
    { loserId: 'local', winnerId: 'ipc' },
  ]);
  assert.equal(isStandbyProfile(node('local', 'node_local', '', { disabled: true })), true);
  assert.equal(isStandbyProfile(daemonProfile('tcp', 'http://127.0.0.1:7345', '', { disabled: true })), false);
  assert.equal(isStandbyProfile(node('local', 'node_local')), false);
});

test('a loopback address on the daemon port does not make another backend this daemon', () => {
  // An SSH tunnel's local end: the address is this daemon's listener, the
  // pinned key and the node id are another backend's.
  const onPort = (_ipc: string, url: string) => url === 'http://127.0.0.1:7345';
  const ipc = daemonProfile('ipc', 'todex-ipc://local', 'k_local');
  const tunnelled = { ...daemonProfile('remote', 'http://127.0.0.1:7345', 'k_remote'), mesh: { nodeId: 'node_remote' } };
  const nodeOf = (id: string) => (id === 'ipc' ? 'node_local' : undefined);
  assert.deepEqual(ipcDaemonConflicts([ipc, tunnelled], isIpc, onPort, nodeOf), []);
  // Either sign is enough: the key alone, or the node id alone.
  assert.deepEqual(ipcDaemonConflicts([ipc, tunnelled], isIpc, onPort), []);
  assert.deepEqual(ipcDaemonConflicts([daemonProfile('ipc', 'todex-ipc://local'), tunnelled], isIpc, onPort, nodeOf), []);
  assert.deepEqual(ipcDaemonConflicts([ipc, daemonProfile('paired', 'http://127.0.0.1:7345', 'k_remote')], isIpc, onPort), []);
  // With nothing saying otherwise, the address still counts.
  assert.deepEqual(ipcDaemonConflicts([ipc, daemonProfile('unpaired', 'http://127.0.0.1:7345')], isIpc, onPort), [
    { loserId: 'unpaired', winnerId: 'ipc' },
  ]);
  assert.deepEqual(ipcDaemonConflicts([daemonProfile('ipc', 'todex-ipc://local'), tunnelled], isIpc, onPort), [
    { loserId: 'remote', winnerId: 'ipc' },
  ]);
  // A profile disabled as a conflict is never resumed as an orphan, which
  // would disable it again: whatever is known of the two profiles.
  for (const ipcKey of ['', 'k_local', 'k_remote']) {
    for (const node of [undefined, 'node_local', 'node_remote']) {
      const profiles = [daemonProfile('ipc', 'todex-ipc://local', ipcKey), tunnelled];
      const reported = (id: string) => (id === 'ipc' ? node : undefined);
      const losers = ipcDaemonConflicts(profiles, isIpc, onPort, reported).map((item) => item.loserId);
      const settled = profiles.map((profile) => (losers.includes(profile.id) ? { ...profile, disabled: true } : profile));
      assert.deepEqual(orphanedStandbyProfiles(settled, isIpc, reported), [], `key ${ipcKey || 'none'}, node ${node ?? 'unknown'}`);
    }
  }
});

test('a standby carries the data again once no IPC profile serves its daemon', () => {
  const standby = { ...daemonProfile('local', 'http://192.168.1.5:7345', 'k1', { disabled: true }), mesh: { nodeId: 'node_local' } };
  const ids = (items: { id: string }[]) => items.map((item) => item.id);
  // Served by key, by node id, or by an IPC profile not connected yet: stays.
  assert.deepEqual(ids(orphanedStandbyProfiles([standby, daemonProfile('ipc', 'todex-ipc://local', 'k1')], isIpc, () => 'node_other')), []);
  assert.deepEqual(ids(orphanedStandbyProfiles([standby, daemonProfile('ipc', 'todex-ipc://local')], isIpc, () => 'node_local')), []);
  assert.deepEqual(ids(orphanedStandbyProfiles([standby, daemonProfile('ipc', 'todex-ipc://local')], isIpc)), []);
  // The IPC profile was removed, disabled, or serves another node.
  assert.deepEqual(ids(orphanedStandbyProfiles([standby], isIpc)), ['local']);
  assert.deepEqual(ids(orphanedStandbyProfiles([standby, daemonProfile('ipc', 'todex-ipc://local', 'k1', { disabled: true })], isIpc)), ['local']);
  assert.deepEqual(ids(orphanedStandbyProfiles([standby, daemonProfile('ipc', 'todex-ipc://box', 'k2')], isIpc, () => 'node_box')), ['local']);
});

test('the profiles of one daemon are the others that pinned its transport key', () => {
  const items = [
    daemonProfile('ipc', 'todex-ipc://local', 'k1'),
    { ...daemonProfile('standby', 'http://192.168.1.5:7345', 'k1', { disabled: true }), mesh: { nodeId: 'node_local' } },
    daemonProfile('remote', 'https://remote.example', 'k2'),
    daemonProfile('unpaired', 'http://127.0.0.1:7345'),
  ];
  const ids = (id: string) => sameDaemonProfiles(items, id).map((item) => item.id);
  assert.deepEqual(ids('ipc'), ['standby']);
  assert.deepEqual(ids('standby'), ['ipc']);
  assert.deepEqual(ids('remote'), []);
  // No pinned key, no daemon to compare.
  assert.deepEqual(ids('unpaired'), []);
  assert.deepEqual(ids('gone'), []);
});

test('a removed backend hands its records to another profile of its daemon, else none', () => {
  const items = [
    daemonProfile('ipc', 'todex-ipc://local', 'k1'),
    { ...daemonProfile('standby', 'http://192.168.1.5:7345', 'k1', { disabled: true }), mesh: { nodeId: 'node_local' } },
    daemonProfile('remote', 'https://remote.example', 'k2'),
  ];
  assert.equal(backendRemovalHeir(items, 'ipc')?.id, 'standby');
  assert.equal(backendRemovalHeir(items, 'standby')?.id, 'ipc');
  assert.equal(backendRemovalHeir(items, 'remote'), undefined);
});

test('the records of a removed backend leave this device; untagged ones stay', () => {
  const dropped = dropBackendRecords({
    workspaces: [
      { id: 'ws_a', backendConnectionId: 'gone' },
      { id: 'ws_a', backendConnectionId: 'kept' },
      { id: 'ws_b' },
    ],
    conversations: [
      { id: 'c1', workspaceId: 'ws_a', backendConnectionId: 'gone' },
      { id: 'c2', workspaceId: 'ws_a', backendConnectionId: 'kept' },
      { id: 'c3', workspaceId: 'ws_b' },
    ],
    tombstones: [{ backendConnectionId: 'gone' }, { backendConnectionId: 'kept' }],
  }, (backendId) => backendId === 'gone');
  assert.deepEqual(dropped.workspaces, [{ id: 'ws_a', backendConnectionId: 'kept' }, { id: 'ws_b' }]);
  assert.deepEqual(dropped.conversations.map((item) => item.id), ['c2', 'c3']);
  assert.deepEqual(dropped.tombstones, [{ backendConnectionId: 'kept' }]);
  assert.deepEqual([...dropped.conversationIds], ['c1']);
});

test('an enabled profile takes saved SSH passwords from its daemon\'s disabled profiles, newest first', () => {
  const items = [
    { ...daemonProfile('old', 'http://127.0.0.1:7345', 'k1', { disabled: true }), createdAt: 1 },
    { ...daemonProfile('loopback', 'http://127.0.0.1:7345', 'k1', { disabled: true }), createdAt: 2 },
    { ...daemonProfile('ipc', 'todex-ipc://local', 'k1'), createdAt: 3 },
    { ...daemonProfile('lan', 'http://192.168.1.5:7345', 'k1'), createdAt: 4 },
    { ...daemonProfile('remote', 'https://remote.example', 'k2', { disabled: true }), createdAt: 5 },
  ];
  const ids = (id: string) => sshPasswordDonors(items, id).map((item) => item.id);
  assert.deepEqual(ids('ipc'), ['loopback', 'old']);
  // A disabled profile gives, it does not take.
  assert.deepEqual(ids('old'), []);
  // Another daemon's profiles never give.
  assert.deepEqual(ids('remote'), []);
});

test('provider preferences follow their records to the other profile', () => {
  const entries = { 'ipc::codex': 1, 'ipc::pi': 2, 'standby::pi': 3, 'other::codex': 4 };
  assert.deepEqual(moveProfileKeyedEntries(entries, 'ipc', 'standby'), { 'standby::pi': 3, 'other::codex': 4, 'standby::codex': 1 });
  assert.equal(moveProfileKeyedEntries(entries, 'none', 'standby'), entries);
});

test('a profile asks its siblings for history once, while one can grant it', () => {
  const ready = (localRid: string, grants: { rid: string }[] = [], extra: Record<string, unknown> = {}) => ({
    status: 'ready', localRid, state: { grants, myAccess: 'active' }, ...extra,
  });
  const holder = ready('r_old');
  assert.equal(needsSiblingGrant(ready('r_new'), [holder]), true);
  // Asked before, in any state (a dismissed grant is not asked again).
  assert.equal(needsSiblingGrant(ready('r_new', [{ rid: 'r_new' }]), [holder]), false);
  // Another device's grant does not count as this one's.
  assert.equal(needsSiblingGrant(ready('r_new', [{ rid: 'r_web' }]), [holder]), true);
  // Nobody to fulfil it: no sibling, one not ready, the same key, or revoked.
  assert.equal(needsSiblingGrant(ready('r_new'), []), false);
  assert.equal(needsSiblingGrant(ready('r_new'), [undefined, { status: 'loading' }]), false);
  assert.equal(needsSiblingGrant(ready('r_new'), [ready('r_new')]), false);
  assert.equal(needsSiblingGrant(ready('r_new'), [ready('r_old', [], { accessRevoked: true })]), false);
  // This profile is not ready to ask.
  assert.equal(needsSiblingGrant({ status: 'loading' }, [holder]), false);
  assert.equal(needsSiblingGrant(ready('r_new', [], { accessRevoked: true }), [holder]), false);
  assert.equal(needsSiblingGrant({ ...ready('r_new'), state: { grants: [], myAccess: 'revoked' } }, [holder]), false);
});

test('records of a disabled profile go to the enabled profile of its daemon, IPC first', () => {
  const isIpc = (url: string) => url.startsWith('todex-ipc:');
  const items = [
    { ...daemonProfile('old', 'http://127.0.0.1:7345', 'k1', { disabled: true }), createdAt: 1 },
    { ...daemonProfile('lan', 'http://192.168.1.5:7345', 'k1'), createdAt: 2 },
    { ...daemonProfile('ipc', 'todex-ipc://local', 'k1'), createdAt: 3 },
    { ...daemonProfile('standby', 'http://10.0.0.2:7345', 'k1', { disabled: true }), mesh: { nodeId: 'node_local' }, createdAt: 4 },
    // Disabled with no enabled profile of its daemon: it keeps its records.
    { ...daemonProfile('remote', 'https://remote.example', 'k2', { disabled: true }), createdAt: 5 },
    daemonProfile('unpaired', 'http://127.0.0.1:7346', '', { disabled: true }),
  ];
  assert.deepEqual(strandedProfileHeirs(items, isIpc), [
    { fromId: 'old', toId: 'ipc' },
    { fromId: 'standby', toId: 'ipc' },
  ]);
  assert.deepEqual(strandedProfileHeirs(items.filter((item) => item.id !== 'ipc'), isIpc), [
    { fromId: 'old', toId: 'lan' },
    { fromId: 'standby', toId: 'lan' },
  ]);
});
