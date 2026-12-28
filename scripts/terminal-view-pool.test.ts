import assert from 'node:assert/strict';
import test from 'node:test';
import type { TerminalStream } from '@todex/protocol/terminalStream';
import { TerminalViewPool } from '../src/renderer/session/terminal/terminalViewPool.ts';

const stream = () => ({}) as TerminalStream;
const view = () => {
  const created = { disposed: false, dispose: () => { created.disposed = true; } };
  return created;
};

test('a released view is parked and handed back', () => {
  const pool = new TerminalViewPool<ReturnType<typeof view>>();
  const key = stream();
  const owner = {};
  const first = pool.acquire(key, owner, view);
  pool.release(key, owner);
  assert.equal(first.disposed, false);
  assert.equal(pool.acquire(key, {}, view), first);
});

test('a late release leaves the view with its new owner', () => {
  const pool = new TerminalViewPool<ReturnType<typeof view>>(0);
  const key = stream();
  const old = {};
  const next = {};
  const shown = pool.acquire(key, old, view);
  pool.acquire(key, next, view);
  pool.release(key, old);
  assert.equal(pool.isOwner(key, next), true);
  assert.equal(shown.disposed, false);
});

test('closing drops a parked view now and a shown one on release', () => {
  const pool = new TerminalViewPool<ReturnType<typeof view>>();
  const key = stream();
  const owner = {};
  const shown = pool.acquire(key, owner, view);
  pool.close(key);
  assert.equal(shown.disposed, false);
  pool.release(key, owner);
  assert.equal(shown.disposed, true);

  const parked = pool.acquire(key, owner, view);
  pool.release(key, owner);
  pool.close(key);
  assert.equal(parked.disposed, true);
});

test('only the longest parked views over the limit are dropped', () => {
  const pool = new TerminalViewPool<ReturnType<typeof view>>(1);
  const owner = {};
  const keys = [stream(), stream(), stream()];
  const [shown, older, newer] = keys.map((key) => pool.acquire(key, owner, view));
  pool.release(keys[1], owner);
  pool.release(keys[2], owner);
  assert.deepEqual([shown.disposed, older.disposed, newer.disposed], [false, true, false]);
});

test('retain drops parked views of removed terminals, never shown ones', () => {
  const pool = new TerminalViewPool<ReturnType<typeof view>>();
  const owner = {};
  const keys = [stream(), stream(), stream()];
  const [shown, removed, kept] = keys.map((key) => pool.acquire(key, owner, view));
  pool.release(keys[1], owner);
  pool.release(keys[2], owner);
  pool.retain(new Set([keys[2]]));
  assert.deepEqual([shown.disposed, removed.disposed, kept.disposed], [false, true, false]);
});

test('peek and readText inspect shown and parked views without taking ownership', () => {
  const pool = new TerminalViewPool<{ disposed: boolean; dispose: () => void; readText: () => string }>();
  const key = stream();
  const owner = {};
  let buffer = '$ pnpm test\nPASS';
  const created = pool.acquire(key, owner, () => ({
    disposed: false,
    dispose() { this.disposed = true; },
    readText: () => buffer,
  }));
  assert.equal(pool.peek(key), created);
  assert.equal(pool.readText(key), '$ pnpm test\nPASS');
  assert.equal(pool.isOwner(key, owner), true);

  pool.release(key, owner);
  buffer = '$ pnpm test\nPASS\n$ git status';
  assert.equal(pool.peek(key), created);
  assert.equal(pool.readText(key), '$ pnpm test\nPASS\n$ git status');
  assert.equal(pool.isOwner(key, owner), false);
  assert.equal(pool.readText(stream()), null);
});
