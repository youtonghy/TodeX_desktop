import { readFileSync, renameSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export type StoreShape = Record<string, unknown>;
export type StoreLoadState =
  | 'uninitialized'
  | 'loaded'
  | 'missing'
  | 'read_failed'
  | 'corrupt_unquarantined';

const STORE_WRITE_DEBOUNCE_MS = 300;
const RESERVED_STORE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type StorePersistenceIo = {
  readFileSync?: typeof readFileSync;
  renameSync?: typeof renameSync;
  writeFileAtomic?: (target: string, contents: string) => Promise<void>;
};

export type JsonStorePersistenceOptions = {
  storePath: () => string;
  mainOwnedKeys: ReadonlySet<string>;
  appIdentity: string;
  debounceMs?: number;
  logError?: (event: string, data: Record<string, unknown>) => void;
  io?: StorePersistenceIo;
};

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null || typeof left !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameJsonValue(left[i], right[i])) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i++) {
    const key = leftKeys[i];
    if (!Object.hasOwn(rightObj, key) || !sameJsonValue(leftObj[key], rightObj[key])) return false;
  }
  return true;
}

/**
 * Serialized, atomic JSON persistence for the Electron main-process settings
 * store. Debounced writes run asynchronously off the event loop with a unique
 * temporary file per write and fsync+rename atomicity; `writeKeyNow` shares the
 * exact same serial queue so critical writes (e.g. sealed history keys) never
 * race with background flushes and resolve only once durable on disk.
 *
 * Non-ENOENT read errors (or a failed corrupt-file quarantine) keep the store
 * in a non-writable error state so transient I/O faults never overwrite the
 * existing store file with an empty or partial snapshot.
 */
export function createJsonStorePersistence(options: JsonStorePersistenceOptions) {
  const debounceMs = options.debounceMs ?? STORE_WRITE_DEBOUNCE_MS;
  const readSync = options.io?.readFileSync ?? readFileSync;
  const moveSync = options.io?.renameSync ?? renameSync;
  let loadState: StoreLoadState = 'uninitialized';
  let lastReadError: unknown = null;
  let cache: StoreShape | null = null;
  let dirty = false;
  let mutationVersion = 0;
  let persistedVersion = 0;
  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  let inFlightCount = 0;
  let tmpSeq = 0;

  const emptyStore = (): StoreShape => Object.create(null) as StoreShape;
  const detachedFallbacks = new WeakSet<StoreShape>();

  function assertRendererStoreKey(key: unknown): asserts key is string {
    if (typeof key !== 'string' || !key) throw new TypeError('store key must be a non-empty string');
    if (RESERVED_STORE_KEYS.has(key)) throw new TypeError(`store key ${key} is reserved`);
    if (options.mainOwnedKeys.has(key) || key.startsWith('secure:')) {
      throw new Error(`store key ${key} is managed by the main process`);
    }
  }

  function tryLoad(): boolean {
    if (cache && (loadState === 'loaded' || loadState === 'missing')) return true;
    const target = options.storePath();
    let raw: string;
    try {
      raw = readSync(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        loadState = 'missing';
        lastReadError = null;
        cache = emptyStore();
        return true;
      }
      loadState = 'read_failed';
      lastReadError = error;
      cache = null;
      options.logError?.('store.read.error', { error });
      return false;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('the store is not a JSON object');
      }
      cache = Object.assign(emptyStore(), parsed);
      loadState = 'loaded';
      lastReadError = null;
      return true;
    } catch (error) {
      const corrupt = `${target}.corrupt-${Date.now()}`;
      try {
        moveSync(target, corrupt);
        console.error(`[${options.appIdentity}] settings store was unreadable; moved it to ${corrupt}`);
        options.logError?.('store.parse.error', { error, corrupt });
        cache = emptyStore();
        loadState = 'missing';
        lastReadError = null;
        return true;
      } catch (renameError) {
        loadState = 'corrupt_unquarantined';
        lastReadError = renameError;
        cache = null;
        options.logError?.('store.quarantine.error', { error: renameError });
        options.logError?.('store.parse.error', { error, corrupt });
        return false;
      }
    }
  }

  function unreadableError(): Error {
    const cause = lastReadError instanceof Error ? lastReadError.message : String(lastReadError ?? loadState);
    return new Error(`settings store is unreadable (${loadState}): ${cause}`);
  }

  function read(): StoreShape {
    if (tryLoad() && cache) return cache;
    // Return an unattached empty object when disk cannot be read so callers
    // stay safe without caching or persisting an empty snapshot over the file.
    const fallback = emptyStore();
    detachedFallbacks.add(fallback);
    return fallback;
  }

  /** Strict single-key read for renderer IPC (`store:get`): throws when the
   * store file could not be loaded (`read_failed` / `corrupt_unquarantined`)
   * so callers distinguish an I/O failure from a genuinely missing key. */
  function getKey(key: string): unknown {
    if (!tryLoad() || !cache) throw unreadableError();
    return Object.hasOwn(cache, key) ? cache[key] ?? null : null;
  }

  async function defaultWriteFileAtomic(target: string, contents: string): Promise<void> {
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.${++tmpSeq}.tmp`;
    const handle = await open(temporary, 'w', 0o600);
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  const writeFileAtomic = options.io?.writeFileAtomic ?? defaultWriteFileAtomic;

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const startImmediately = inFlightCount === 0;
    inFlightCount += 1;
    const run = startImmediately
      ? (async () => await task())()
      : writeChain.then(task, task);
    writeChain = run.then(
      () => { inFlightCount = Math.max(0, inFlightCount - 1); },
      () => { inFlightCount = Math.max(0, inFlightCount - 1); },
    );
    return run;
  }

  function flush(): Promise<void> {
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    if (!dirty || !cache || (loadState !== 'loaded' && loadState !== 'missing')) return writeChain;
    return enqueueWrite(async () => {
      if (writeTimer) {
        clearTimeout(writeTimer);
        writeTimer = null;
      }
      if (!dirty || !cache || (loadState !== 'loaded' && loadState !== 'missing')) return;
      dirty = false;
      const target = options.storePath();
      const targetVersion = mutationVersion;
      const snapshot = JSON.stringify(cache);
      try {
        await writeFileAtomic(target, snapshot);
        loadState = 'loaded';
        if (targetVersion > persistedVersion) persistedVersion = targetVersion;
        if (mutationVersion > targetVersion) dirty = true;
      } catch (error) {
        dirty = true;
        options.logError?.('store.flush.error', { error });
      }
    });
  }

  function scheduleWrite(): void {
    dirty = true;
    if (writeTimer) return;
    writeTimer = setTimeout(() => { void flush(); }, debounceMs);
    writeTimer.unref?.();
  }

  function write(value: StoreShape): void {
    // Refuse to overwrite the file on disk if the store was never loaded
    // (transient read error or failed quarantine), or if the caller passed a
    // detached fallback object created while unreadable.
    if (!cache || (loadState !== 'loaded' && loadState !== 'missing') || detachedFallbacks.has(value)) {
      options.logError?.('store.write.blocked', { state: loadState });
      return;
    }
    if (value !== cache) {
      // Only allow replacing the cache with a fresh object when the store was
      // already cleanly loaded and has no risk of dropping unread disk keys.
      cache = Object.assign(emptyStore(), value);
    }
    mutationVersion += 1;
    scheduleWrite();
  }

  /** Sets (or deletes when `value === undefined`) a single key on a cleanly
   * loaded store, skipping disk writes when the value is unchanged. Returns
   * `false` without touching disk if the store could not be read. */
  function setKey(key: string, value: unknown): boolean {
    if (!tryLoad() || !cache) {
      options.logError?.('store.write.blocked', { key, state: loadState });
      return false;
    }
    const had = Object.hasOwn(cache, key);
    const previous = cache[key];
    if (value === undefined) {
      if (!had) return true;
      delete cache[key];
    } else {
      if (had && sameJsonValue(previous, value)) return true;
      cache[key] = value;
    }
    mutationVersion += 1;
    scheduleWrite();
    return true;
  }

  /** Sets (or removes with `undefined`) `key` and resolves only once the
   * updated store file is durably on disk; rolls back `key` on failure.
   * Mutation, snapshotting, write, and rollback all execute inside the shared
   * serial write queue so a concurrent caller never snapshots an uncommitted
   * value that the previous write is about to roll back. */
  async function writeKeyNow(key: string, value: unknown): Promise<void> {
    return enqueueWrite(async () => {
      if (!tryLoad() || !cache) {
        throw unreadableError();
      }
      if (writeTimer) {
        clearTimeout(writeTimer);
        writeTimer = null;
      }
      const store = cache;
      const had = Object.hasOwn(store, key);
      const previous = store[key];
      const unchanged = value === undefined ? !had : (had && sameJsonValue(previous, value));
      if (unchanged) {
        if (!dirty && persistedVersion >= mutationVersion) return;
        const target = options.storePath();
        const targetVersion = mutationVersion;
        const snapshot = JSON.stringify(store);
        dirty = false;
        try {
          await writeFileAtomic(target, snapshot);
          loadState = 'loaded';
          if (targetVersion > persistedVersion) persistedVersion = targetVersion;
          if (mutationVersion > targetVersion) dirty = true;
        } catch (error) {
          dirty = true;
          options.logError?.('store.flush.error', { error });
          throw error;
        }
        return;
      }
      const hadUnpersistedBefore = dirty || persistedVersion < mutationVersion;
      if (value === undefined) delete store[key];
      else store[key] = value;
      mutationVersion += 1;
      const targetVersion = mutationVersion;
      dirty = false;
      const target = options.storePath();
      const snapshot = JSON.stringify(store);
      try {
        await writeFileAtomic(target, snapshot);
        loadState = 'loaded';
        if (targetVersion > persistedVersion) persistedVersion = targetVersion;
        if (mutationVersion > targetVersion) dirty = true;
      } catch (error) {
        // Restore only if no newer synchronous `setKey` overwrote this key while in flight.
        const stillMatches = value === undefined
          ? !Object.hasOwn(store, key)
          : (Object.hasOwn(store, key) && sameJsonValue(store[key], value));
        if (stillMatches) {
          if (had) store[key] = previous;
          else delete store[key];
        }
        if (hadUnpersistedBefore || mutationVersion > targetVersion) {
          dirty = true;
          scheduleWrite();
        } else {
          persistedVersion = Math.max(persistedVersion, targetVersion);
          dirty = false;
        }
        options.logError?.('store.flush.error', { error });
        throw error;
      }
    });
  }

  function hasPendingWork(): boolean {
    return dirty || writeTimer !== null || inFlightCount > 0;
  }

  async function drain(): Promise<void> {
    while (dirty || writeTimer !== null || inFlightCount > 0) {
      await flush();
      await writeChain;
      // Avoid an infinite retry loop if disk writes are persistently failing on quit.
      if (dirty && inFlightCount === 0 && writeTimer === null) break;
    }
  }

  return {
    assertRendererStoreKey,
    read,
    getKey,
    write,
    setKey,
    writeKeyNow,
    flush,
    hasPendingWork,
    drain,
    state: () => loadState,
  };
}
