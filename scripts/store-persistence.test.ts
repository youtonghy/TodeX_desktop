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
