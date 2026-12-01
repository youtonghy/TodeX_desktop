import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ContainerPrepareError,
  configSyncPairKey,
  installableAgents,
  pickPrepareSource,
  prepareContainerAgent,
  type ContainerPrepareEngine,
  type ContainerPrepareInput,
  type ContainerPrepareProgress,
} from '../src/renderer/session/containerPrepare.ts';

type Item = { key: string; kind: string; label: string; category: string; warnings: string[]; hash: string };

/** An engine whose snapshots and write results the test sets; it records what it was asked. */
function fakeEngine({ source = [] as Item[], target = [] as Item[], failKeys = [] as string[], accountReadError = false } = {}) {
  const calls: { collect: unknown[]; applied: string[] } = { collect: [], applied: [] };
  const snapshot = (items: Item[], errors: unknown[] = []) => ({ categories: [], items, errors });
  const engine: ContainerPrepareEngine = {
    collect: async (backend, categories, scope) => {
      calls.collect.push({ backend: (backend as unknown as { name: string }).name, categories, scope });
      const side = (backend as unknown as { name: string }).name;
      if (side === 'source') return snapshot(source, accountReadError ? [{ category: 'accounts', scope: 'claude-code', message: 'denied' }] : []) as never;
      return snapshot(target) as never;
    },
    plan: (from, to) => from.items.map((item) => {
      const other = to.items.find((candidate) => candidate.key === item.key);
      const status = !other ? 'new' : other.hash === item.hash ? 'same' : other.hash === 'edited' ? 'targetChanged' : 'update';
      return { ...item, status, source: item, warnings: item.warnings, selected: status === 'new' || status === 'update' } as never;
    }),
    apply: async (_target, entries, onProgress) => entries.map((entry, index) => {
      calls.applied.push(entry.key);
      onProgress?.(index + 1, entries.length);
      return failKeys.includes(entry.key) ? { key: entry.key, ok: false, error: 'boom' } : { key: entry.key, ok: true };
    }),
    nextBaseline: (previous, entries) => ({ ...previous, ...Object.fromEntries(entries.map((entry) => [entry.key, { source: 'h', target: 'h' }])) }),
  };
  return { engine, calls };
}

function cliApi(clis: unknown[], operations: Array<{ status: string; error?: string }> = [{ status: 'succeeded' }]) {
  const log: string[] = [];
  let step = 0;
  return {
    log,
    api: {
      listCliVersions: async () => ({ clis }) as never,
      installCli: async (provider: string) => { log.push(`install ${provider}`); return { id: 'op', provider, status: operations.length > 1 ? 'running' : operations[0].status, error: operations[0].error, startedAt: '' } as never; },
      getCliUpgrade: async () => { step += 1; log.push('poll'); return { id: 'op', status: operations[Math.min(step, operations.length - 1)].status, startedAt: '' } as never; },
    },
  };
}

const item = (key: string, kind = 'cliSetting', extra: Partial<Item> = {}): Item => ({ key, kind, label: key, category: 'settings', warnings: [], hash: key, ...extra });

function input(overrides: Partial<ContainerPrepareInput> & { engine: ContainerPrepareEngine }) {
  const progress: ContainerPrepareProgress[] = [];
  const saved = new Map<string, unknown>();
  const base: ContainerPrepareInput = {
    provider: 'claude-code',
    target: { id: 'box', backend: { name: 'target' } as never, cli: cliApi([]).api },
    source: { id: 'host', backend: { name: 'source' } as never },
    loadBaseline: async () => ({}),
    saveBaseline: async (pair, baseline) => { saved.set(pair, baseline); },
    onProgress: (value) => progress.push(value),
    sleep: async () => undefined,
    ...overrides,
  };
  return { value: base, progress, saved };
}

test('a missing installable CLI is installed before the sync, polling until it finishes', async () => {
  const cli = cliApi([{ id: 'claude-code', kind: 'managed', name: 'Claude Code', installed: false, installSupported: true }], [{ status: 'running' }, { status: 'running' }, { status: 'succeeded' }]);
  const { engine } = fakeEngine();
  const run = input({ engine, target: { id: 'box', backend: { name: 'target' } as never, cli: cli.api } });
  const outcome = await prepareContainerAgent(run.value);
  assert.equal(outcome.installed, true);
  assert.deepEqual(cli.log, ['install claude-code', 'poll', 'poll']);
  assert.deepEqual(run.progress.map((p) => p.stage), ['install', 'sync']);
});

test('an install that fails holds the send', async () => {
  const cli = cliApi([{ id: 'claude-code', kind: 'managed', name: 'Claude Code', installed: false, installSupported: true }], [{ status: 'failed', error: 'npm exploded' }]);
  const { engine, calls } = fakeEngine();
  await assert.rejects(
    prepareContainerAgent(input({ engine, target: { id: 'box', backend: { name: 'target' } as never, cli: cli.api } }).value),
    (error) => error instanceof ContainerPrepareError && error.stage === 'install' && /npm exploded/.test(error.message),
  );
  assert.equal(calls.collect.length, 0, 'nothing is synced');
});

test('an installed or uninstallable CLI is left alone', async () => {
  for (const cli of [
    { id: 'claude-code', kind: 'managed', name: 'Claude Code', installed: true, installSupported: true },
    { id: 'claude-code', kind: 'managed', name: 'Claude Code', installed: false, installSupported: false },
  ]) {
    const api = cliApi([cli]);
    const { engine } = fakeEngine();
    const outcome = await prepareContainerAgent(input({ engine, target: { id: 'box', backend: { name: 'target' } as never, cli: api.api } }).value);
    assert.equal(outcome.installed, false);
    assert.deepEqual(api.log, []);
  }
});

test('the sync is scoped to the agent, writes new and updated items, and leaves container edits alone', async () => {
  const { engine, calls } = fakeEngine({
    source: [item('a'), item('b'), item('c'), item('d', 'mcpServer', { warnings: ['absolutePath'] })],
    target: [item('b'), { ...item('c'), hash: 'edited' }],
  });
  const run = input({ engine });
  const outcome = await prepareContainerAgent(run.value);
  assert.deepEqual((calls.collect[0] as { scope: unknown }).scope, { agents: ['claude-code'] });
  assert.deepEqual((calls.collect[0] as { categories: unknown }).categories, ['accounts', 'settings', 'mcp', 'skills']);
  assert.deepEqual(calls.applied, ['a', 'd']);
  assert.equal(outcome.written, 2);
  assert.deepEqual(outcome.skipped.map((entry) => entry.key), ['c']);
  assert.deepEqual(outcome.homePaths, ['d']);
  assert.ok(run.saved.has(configSyncPairKey('host', 'box')), 'the shared baseline is updated');
  assert.deepEqual(run.progress.at(-1), { stage: 'sync', done: 2, total: 2 });
});

test('failed MCP or skill writes do not hold the send; failed account writes do', async () => {
  const soft = fakeEngine({ source: [item('mcp:x', 'mcpServer')], failKeys: ['mcp:x'] });
  const outcome = await prepareContainerAgent(input({ engine: soft.engine }).value);
  assert.deepEqual(outcome.failed.map((result) => result.key), ['mcp:x']);

  const hard = fakeEngine({ source: [item('accounts:claude-code:a', 'agentProvider')], failKeys: ['accounts:claude-code:a'] });
  const run = input({ engine: hard.engine });
  await assert.rejects(prepareContainerAgent(run.value), (error) => error instanceof ContainerPrepareError && error.stage === 'sync');
  assert.ok(run.saved.size === 1, 'the baseline still records what was written');
});

test('an account read error holds the send', async () => {
  const { engine } = fakeEngine({ source: [item('a')], accountReadError: true });
  await assert.rejects(prepareContainerAgent(input({ engine }).value), /denied/);
});

test('no host backend, or a recent sync, installs only', async () => {
  for (const overrides of [{ source: null }, { skipSync: true }]) {
    const { engine, calls } = fakeEngine({ source: [item('a')] });
    const outcome = await prepareContainerAgent(input({ engine, ...overrides }).value);
    assert.equal(outcome.synced, false);
    assert.equal(calls.collect.length, 0);
  }
});

test('the host backend is this computer\'s own when connected, else the latest connected non-container one', () => {
  const profiles = [
    { id: 'box', serverUrl: 'todex-ipc://container-box', deviceSecret: 's' },
    { id: 'remote', serverUrl: 'https://remote', deviceSecret: 's' },
    { id: 'native', serverUrl: 'todex-ipc://local', deviceSecret: 's' },
    { id: 'other-box', serverUrl: 'http://127.0.0.1:17346', deviceSecret: 's' },
    { id: 'unpaired', serverUrl: 'https://x', deviceSecret: '' },
  ];
  const isContainer = (profile: { id: string }) => profile.id.endsWith('box');
  const opened: Record<string, number> = { remote: 5, native: 1, 'other-box': 9, unpaired: 10 };
  const pick = (links: Record<string, number>) => pickPrepareSource(profiles, 'box', {
    isContainer, openedAt: (id) => links[id], nativeUrl: 'todex-ipc://local',
  })?.id ?? null;
  assert.equal(pick(opened), 'native');
  assert.equal(pick({ remote: 5, 'other-box': 9 }), 'remote', 'containers never act as the host');
  assert.equal(pick({ 'other-box': 9 }), null);
});

test('installable agents are the managed CLIs a container lacks and can install', () => {
  assert.deepEqual(installableAgents([
    { id: 'codex', kind: 'managed', installed: true, installSupported: true },
    { id: 'claude-code', kind: 'managed', installed: false, installSupported: true },
    { id: 'devin', kind: 'managed', installed: false, installSupported: false },
    { id: 'git', kind: 'external', installed: false },
  ] as never), ['claude-code']);
});
