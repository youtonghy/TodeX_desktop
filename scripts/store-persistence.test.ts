import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJsonStorePersistence } from '../src/main/storePersistence.ts';

test('debounced async writes serialize cleanly and drain flushes pending data to disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-persist-'));
  try {
    const target = join(dir, 'store.json');
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(['main.only']),
      appIdentity: 'test',
      debounceMs: 25,
    });

    const data = store.read();
    data.a = 1;
    store.write(data);
    data.b = 2;
    store.write(data);
    assert.equal(store.hasPendingWork(), true);

    await store.drain();
    assert.equal(store.hasPendingWork(), false);
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { a: 1, b: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeKeyNow persists immediately in serial order with debounced writes and rejects reserved/main-owned keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-now-'));
  try {
    const target = join(dir, 'store.json');
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(['main.only']),
      appIdentity: 'test',
      debounceMs: 500,
    });

    assert.throws(() => store.assertRendererStoreKey('main.only'));
    assert.throws(() => store.assertRendererStoreKey('secure:secret'));
    assert.throws(() => store.assertRendererStoreKey('__proto__'));

    const data = store.read();
    data.pending = 'yes';
    store.write(data);
    await store.writeKeyNow('secure:token', 'sealed-value');
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { pending: 'yes', 'secure:token': 'sealed-value' });

    await store.writeKeyNow('secure:token', undefined);
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { pending: 'yes' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quarantines corrupt store files and recovers with an empty store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-corrupt-'));
  try {
    const target = join(dir, 'store.json');
    writeFileSync(target, '{bad json', 'utf8');
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
    });

    assert.deepEqual({ ...store.read() }, {});
    const files = readdirSync(dir);
    assert.ok(files.some((name) => name.startsWith('store.json.corrupt-')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-01: transient non-ENOENT read error never overwrites original file and recovers once readable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-transient-'));
  try {
    const target = join(dir, 'store.json');
    const original = { a: 1, b: 'keep', nested: { ok: true } };
    writeFileSync(target, JSON.stringify(original), 'utf8');

    let failReads = true;
    const errors: string[] = [];
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 10,
      logError: (event) => errors.push(event),
      io: {
        readFileSync: ((path, encoding) => {
          if (failReads) {
            const err = new Error('transient EIO') as NodeJS.ErrnoException;
            err.code = 'EIO';
            throw err;
          }
          return readFileSync(path, encoding as BufferEncoding);
        }) as typeof readFileSync,
      },
    });

    // First read fails transiently: fallback is empty, state is read_failed.
    const fallback = store.read();
    assert.equal(store.state(), 'read_failed');
    assert.deepEqual({ ...fallback }, {});

    // Writes while unreadable must be blocked and must not overwrite disk.
    fallback.theme = 'dark';
    store.write(fallback);
    assert.equal(store.setKey('theme', 'dark'), false);
    await assert.rejects(() => store.writeKeyNow('secure:k', 'v'));
    await store.drain();
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), original);
    assert.ok(errors.includes('store.write.blocked'));

    // Once reading recovers, original fields are loaded; stale fallback writes
    // are still refused, while new key updates preserve all original fields.
    failReads = false;
    assert.deepEqual({ ...store.read() }, original);
    assert.equal(store.state(), 'loaded');
    store.write(fallback); // detached fallback must not clobber loaded cache
    assert.equal(store.setKey('theme', 'dark'), true);
    await store.drain();
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { ...original, theme: 'dark' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-01: failed quarantine of corrupt store blocks overwriting original file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-quarantine-fail-'));
  try {
    const target = join(dir, 'store.json');
    writeFileSync(target, '{corrupt', 'utf8');
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 10,
      io: {
        renameSync: () => {
          const err = new Error('EPERM') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        },
      },
    });

    assert.deepEqual({ ...store.read() }, {});
    assert.equal(store.state(), 'corrupt_unquarantined');
    assert.equal(store.setKey('a', 1), false);
    await assert.rejects(() => store.writeKeyNow('a', 1));
    await store.drain();
    assert.equal(readFileSync(target, 'utf8'), '{corrupt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-09: setKey and writeKeyNow skip unchanged values and track concurrent mutations without double stringify', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-version-'));
  try {
    const target = join(dir, 'store.json');
    let writeCount = 0;

    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 50,
      io: {
        writeFileAtomic: async (path, contents) => {
          writeCount += 1;
          writeFileSync(path, contents, 'utf8');
        },
      },
    });

    assert.equal(store.setKey('sel', { workspaceId: 'w1', conversationId: 'c1' }), true);
    await store.drain();
    assert.equal(writeCount, 1);

    // Identical structural value skips scheduling any write.
    assert.equal(store.setKey('sel', { workspaceId: 'w1', conversationId: 'c1' }), true);
    assert.equal(store.hasPendingWork(), false);
    await store.writeKeyNow('sel', { workspaceId: 'w1', conversationId: 'c1' });
    assert.equal(writeCount, 1);

    // Concurrent mutation while writeKeyNow is in flight keeps dirty=true so drain flushes it.
    let release2: (() => void) | null = null;
    const gate2 = new Promise<void>((resolve) => { release2 = resolve; });
    const store2 = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 500,
      io: {
        writeFileAtomic: async (path, contents) => {
          if (contents.includes('"k1":"v1"') && !contents.includes('"k2":"v2"')) {
            await gate2;
          }
          writeFileSync(path, contents, 'utf8');
        },
      },
    });
    const inFlight = store2.writeKeyNow('k1', 'v1');
    store2.setKey('k2', 'v2');
    release2?.();
    await inFlight;
    assert.equal(store2.hasPendingWork(), true);
    await store2.drain();
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), {
      sel: { workspaceId: 'w1', conversationId: 'c1' },
      k1: 'v1',
      k2: 'v2',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-01: getKey throws when unreadable so IPC/renderer never confuses read failure with missing key, and recovery preserves original values', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-ipc-chain-'));
  try {
    const target = join(dir, 'store.json');
    const original = { settings: { serverUrl: 'https://real.example' }, workspaces: [{ id: 'w-real' }] };
    writeFileSync(target, JSON.stringify(original), 'utf8');

    let failReads = true;
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 10,
      io: {
        readFileSync: ((path, encoding) => {
          if (failReads) {
            const err = new Error('transient EIO') as NodeJS.ErrnoException;
            err.code = 'EIO';
            throw err;
          }
          return readFileSync(path, encoding as BufferEncoding);
        }) as typeof readFileSync,
      },
    });

    // Simulate IPC store:get & store:set while unreadable: both must fail observably.
    assert.throws(() => store.getKey('settings'), /unreadable/);
    assert.equal(store.setKey('settings', { serverUrl: 'http://default' }), false);

    // Once disk recovers, getKey loads original values; only then does a user edit persist on top.
    failReads = false;
    assert.deepEqual(store.getKey('settings'), original.settings);
    assert.equal(store.getKey('nonexistent'), null);
    assert.equal(store.setKey('theme', 'dark'), true);
    await store.drain();
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { ...original, theme: 'dark' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-09: writeKeyNow unchanged fast path propagates disk failure if prior mutation has not been persisted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-unchanged-fail-'));
  try {
    const target = join(dir, 'store.json');
    let failWrites = true;
    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 500,
      io: {
        writeFileAtomic: async (path, contents) => {
          if (failWrites) throw new Error('disk full');
          writeFileSync(path, contents, 'utf8');
        },
      },
    });

    // Key exists only in memory because disk writes are failing.
    assert.equal(store.setKey('token', 'v1'), true);
    await store.flush(); // debounced flush catches error and leaves dirty=true, persistedVersion=0
    // Calling writeKeyNow with the same in-memory value MUST reject while disk write fails.
    await assert.rejects(() => store.writeKeyNow('token', 'v1'), /disk full/);

    // Once disk recovers, writeKeyNow flushes durably and resolves.
    failWrites = false;
    await store.writeKeyNow('token', 'v1');
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { token: 'v1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('STORE-09: concurrent strict write B never snapshots or persists an uncommitted value from failing strict write A', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'todex-store-concurrent-rollback-'));
  try {
    const target = join(dir, 'store.json');
    writeFileSync(target, JSON.stringify({ keep: 'ok' }), 'utf8');

    let releaseA: (() => void) | null = null;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    const writtenSnapshots: string[] = [];

    const store = createJsonStorePersistence({
      storePath: () => target,
      mainOwnedKeys: new Set(),
      appIdentity: 'test',
      debounceMs: 500,
      io: {
        writeFileAtomic: async (path, contents) => {
          writtenSnapshots.push(contents);
          if (contents.includes('"secret":"bad"')) {
            await gateA;
            throw new Error('simulated A failure');
          }
          writeFileSync(path, contents, 'utf8');
        },
      },
    });

    // Strict write A mutates `secret` and blocks in writeFileAtomic before failing.
    const writeA = store.writeKeyNow('secret', 'bad');
    // Concurrently, B calls writeKeyNow with unchanged `keep: 'ok'` AND C writes `other: 'good'`.
    const writeB = store.writeKeyNow('keep', 'ok');
    const writeC = store.writeKeyNow('other', 'good');

    releaseA?.();
    await assert.rejects(() => writeA, /simulated A failure/);
    await writeB;
    await writeC;

    // Neither B nor C may ever snapshot or write A's rolled-back `secret: "bad"` to disk.
    assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { keep: 'ok', other: 'good' });
    assert.equal(writtenSnapshots.filter((s) => s.includes('"secret":"bad"')).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
