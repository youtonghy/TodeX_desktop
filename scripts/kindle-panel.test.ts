import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import {
  KindleDataSource,
  conversationAttention,
  formatTokens,
  hasUnseenEvents,
  usageTotalTokens,
} from '../src/main/kindlePanel/dataSource.ts';
import { KindleDashboardModel } from '../src/main/kindlePanel/layout.ts';
import { createKindlePanelServer } from '../src/main/kindlePanel/server.ts';

function fetchLocal(port: number, path: string, method = 'GET'): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('conversationAttention matches TodeX Desktop seen/unseen rules', () => {
  // Already-read failed conversation with readSequence == lastSequence must NOT show as waiting.
  assert.equal(conversationAttention({ nativeStatus: 'failed', lastSequence: 120, readSequence: 120 }), null);
  // Unread failed conversation shows as issue.
  assert.equal(conversationAttention({ nativeStatus: 'failed', lastSequence: 121, readSequence: 120 }), 'issue');
  // Unread idle conversation shows as unread.
  assert.equal(conversationAttention({ nativeStatus: 'idle', lastSequence: 15, readSequence: 10 }), 'unread');
  // Without readSequence, lastReadAt decides.
  assert.equal(conversationAttention({ nativeStatus: 'failed', updatedAt: 1000, lastReadAt: 2000 }), null);
  assert.equal(conversationAttention({ nativeStatus: 'failed', updatedAt: 3000, lastReadAt: 2000 }), 'issue');
  assert.equal(conversationAttention({ nativeStatus: 'idle', lastCompletedAt: 3000, lastReadAt: 2000 }), 'unread');
  assert.equal(hasUnseenEvents(5, 4), true);
  assert.equal(hasUnseenEvents(4, 4), false);
});

test('usageTotalTokens respects totalTokens and cacheSemantics', () => {
  assert.equal(usageTotalTokens({ totalTokens: 500, inputTokens: 100, outputTokens: 200 }), 500);
  assert.equal(usageTotalTokens({ inputTokens: 100, outputTokens: 50, cachedInputTokens: 200, cacheWriteTokens: 10, cacheSemantics: 'included' }), 150);
  assert.equal(usageTotalTokens({ inputTokens: 100, outputTokens: 50, cachedInputTokens: 200, cacheWriteTokens: 10, cacheSemantics: 'additional' }), 360);
  assert.equal(formatTokens(119_000_000), '1.19亿');
  assert.equal(formatTokens(110_000), '11.0万');
  assert.equal(formatTokens(9_876), '9,876');
});

test('KindleDataSource separates running, waiting, and seen failed conversations accurately', async () => {
  const now = new Date('2026-12-22T21:20:00Z');
  const nowMs = now.getTime();
  const store: Record<string, unknown> = {
    'todex.desktop.workspaces.v1': [
      { id: 'ws-1', name: '/Volumes/HUGE_DISK/github/Game', path: '/Volumes/HUGE_DISK/github/Game' },
    ],
    'todex.desktop.conversations.v1': [
      { id: 'c-run', workspaceId: 'ws-1', title: 'Active task', nativeStatus: 'running', provider: 'antigravity', model: 'gemini-4', updatedAt: nowMs - 1000, lastSequence: 10, readSequence: 10 },
      { id: 'c-seen-fail', workspaceId: 'ws-1', title: 'Old seen failure', nativeStatus: 'failed', provider: 'pi', updatedAt: nowMs - 5000, lastSequence: 20, readSequence: 20 },
      { id: 'c-perm', workspaceId: 'ws-1', title: 'Needs approval', nativeStatus: 'waiting_permission', provider: 'claude-code', updatedAt: nowMs - 2000, lastSequence: 30, readSequence: 30 },
      { id: 'c-child', workspaceId: 'ws-1', title: 'Child', parentConversationId: 'c-run', nativeStatus: 'running', updatedAt: nowMs },
      { id: 'c-arch', workspaceId: 'ws-1', title: 'Archived', archived: true, nativeStatus: 'running', updatedAt: nowMs },
    ],
    'todex.desktop.usageRecords.v1': [
      { id: 'u1', conversationId: 'c-run', turnId: 't1', provider: 'antigravity', model: 'gemini-4', totalTokens: 12000, updatedAt: nowMs - 500 },
    ],
  };
  const ds = new KindleDataSource({
    readStoreKey: (key) => store[key],
    checkHealth: async () => ({ ok: true, ms: 3 }),
    agentDataDir: '/nonexistent-kindle-test-dir',
    now: () => now,
  });
  const snap = await ds.snapshot();
  assert.equal(snap.backendOk, true);
  assert.equal(snap.backendMs, 3);
  assert.equal(snap.running.length, 1);
  assert.equal(snap.running[0].workspace, 'Game');
  assert.equal(snap.waiting.length, 1);
  assert.equal(snap.waiting[0].id, 'c-perm');
  assert.equal(snap.waiting[0].statusLabel, '等待授权');
  assert.equal(snap.todayTokens, 12000);
});

test('KindlePanelServer serves /ping, /preview, /frame ETag 304, and /tap interactions', async () => {
  const now = new Date('2026-12-22T21:20:00Z');
  const ds = new KindleDataSource({
    readStoreKey: () => [],
    checkHealth: async () => ({ ok: true, ms: 2 }),
    agentDataDir: '/nonexistent-kindle-test-dir',
    now: () => now,
  });
  let renderCalls = 0;
  let intervalSec = 30;
  const fakePng = Buffer.from('\x89PNG\r\n\x1a\nfake-png-payload');
  const server = createKindlePanelServer({
    dataSource: ds,
    renderPng: async () => {
      renderCalls += 1;
      return fakePng;
    },
    getRefreshIntervalSec: () => intervalSec,
    onSetRefreshIntervalSec: (seconds) => { intervalSec = seconds; },
    log: () => undefined,
  });
  await server.listen(0);
  try {
    const port = server.port();

    const ping = await fetchLocal(port, '/ping');
    assert.equal(ping.status, 200);
    assert.equal(ping.body.toString('utf8'), 'ok\n');

    const preview = await fetchLocal(port, '/preview');
    assert.equal(preview.status, 200);
    assert.match(preview.body.toString('utf8'), /TodeX Kindle/);
    assert.match(preview.body.toString('utf8'), /30000/);

    const f1 = await fetchLocal(port, '/frame?bat=88&chg=1');
    assert.equal(f1.status, 200);
    const etag = String(f1.headers['x-etag'] ?? '');
    assert.ok(etag.length > 0);
    assert.equal(f1.headers['x-full-refresh'], '1');
    assert.equal(f1.headers['x-poll-interval'], '30');
    assert.equal(renderCalls, 1);

    // Same ETag returns 304 without calling renderPng again, still carrying X-Poll-Interval.
    const f2 = await fetchLocal(port, `/frame?etag=${etag}&bat=88&chg=1`);
    assert.equal(f2.status, 304);
    assert.equal(f2.headers['x-poll-interval'], '30');
    assert.equal(renderCalls, 1);

    // Switch to Tasks tab and tap the 120s refresh interval pill on the Kindle screen.
    const tasksTab = await fetchLocal(port, '/tap?x=340&y=770');
    assert.equal(tasksTab.status, 200);
    const pick120 = await fetchLocal(port, '/tap?x=475&y=175');
    assert.equal(pick120.status, 200);
    assert.equal(intervalSec, 120);
    assert.equal(pick120.headers['x-poll-interval'], '120');

    // Tap top-left "[T] TodeX" logo returns X-Action: config to edit server address on Kindle.
    const cfgRes = await fetchLocal(port, '/tap?x=30&y=26');
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.headers['x-action'], 'config');

    // Tap bottom-right "退出" button returns X-Action: exit.
    const exitRes = await fetchLocal(port, '/tap?x=550&y=770');
    assert.equal(exitRes.status, 200);
    assert.equal(exitRes.headers['x-action'], 'exit');
  } finally {
    await server.close();
  }
});

test('KindleDashboardModel landscape touch mapping and orientation toggle', async () => {
  const model = new KindleDashboardModel();
  const ds = new KindleDataSource({
    readStoreKey: () => [],
    checkHealth: async () => ({ ok: true, ms: 1 }),
    agentDataDir: '/nonexistent-kindle-test-dir',
    now: () => new Date('2026-12-22T21:20:00Z'),
  });
  const snap = await ds.snapshot();
  const doc = model.build(snap);
  const oriHit = doc.hitboxes.find((h) => h.action === 'toggle_orient');
  assert.ok(oriHit);
  assert.equal(model.landscape, false);
  model.applyTap(Math.round((oriHit.x1 + oriHit.x2) / 2), Math.round((oriHit.y1 + oriHit.y2) / 2));
  assert.equal(model.landscape, true);
  assert.deepEqual(model.mapTouch(599, 0), { x: 0, y: 0 });
  assert.deepEqual(model.mapTouch(0, 799), { x: 799, y: 599 });
});
