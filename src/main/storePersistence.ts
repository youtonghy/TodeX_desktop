import { readFileSync, renameSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export type StoreShape = Record<string, unknown>;

const STORE_WRITE_DEBOUNCE_MS = 300;
const RESERVED_STORE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type JsonStorePersistenceOptions = {
  storePath: () => string;
  mainOwnedKeys: ReadonlySet<string>;
  appIdentity: string;
  debounceMs?: number;
  logError?: (event: string, data: Record<string, unknown>) => void;
};

/**
 * Serialized, atomic JSON persistence for the Electron main-process settings
 * store. Debounced writes run asynchronously off the event loop with a unique
 * temporary file per write and fsync+rename atomicity; `writeKeyNow` shares the
 * exact same serial queue so critical writes (e.g. sealed history keys) never
 * race with background flushes and resolve only once durable on disk.
 */
export function createJsonStorePersistence(options: JsonStorePersistenceOptions) {
  const debounceMs = options.debounceMs ?? STORE_WRITE_DEBOUNCE_MS;
  let cache: StoreShape | null = null;
  let dirty = false;
  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  let inFlightCount = 0;
  let tmpSeq = 0;

  const emptyStore = (): StoreShape => Object.create(null) as StoreShape;

  function assertRendererStoreKey(key: unknown): asserts key is string {
    if (typeof key !== 'string' || !key) throw new TypeError('store key must be a non-empty string');
    if (RESERVED_STORE_KEYS.has(key)) throw new TypeError(`store key ${key} is reserved`);
    if (options.mainOwnedKeys.has(key) || key.startsWith('secure:')) {
      throw new Error(`store key ${key} is managed by the main process`);
    }
  }

  function read(): StoreShape {
    if (cache) return cache;
    const target = options.storePath();
    let raw: string;
    try {
      raw = readFileSync(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        options.logError?.('store.read.error', { error });
      }
      cache = emptyStore();
      return cache;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('the store is not a JSON object');
      }
      cache = Object.assign(emptyStore(), parsed);
    } catch (error) {
      const corrupt = `${target}.corrupt-${Date.now()}`;
      try {
        renameSync(target, corrupt);
        console.error(`[${options.appIdentity}] settings store was unreadable; moved it to ${corrupt}`);
      } catch (renameError) {
        options.logError?.('store.quarantine.error', { error: renameError });
      }
      options.logError?.('store.parse.error', { error, corrupt });
      cache = emptyStore();
    }
    return cache;
  }

  async function writeFileAtomic(target: string, contents: string): Promise<void> {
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

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    inFlightCount += 1;
    const run = writeChain.then(task, task);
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
    if (!dirty || !cache) return writeChain;
    dirty = false;
    const target = options.storePath();
    const snapshot = JSON.stringify(cache);
    return enqueueWrite(async () => {
      try {
        await writeFileAtomic(target, snapshot);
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
    cache = value;
    scheduleWrite();
  }

  /** Sets (or removes with `undefined`) `key` and resolves only once the
   * updated store file is durably on disk; rolls back `key` on failure. */
  async function writeKeyNow(key: string, value: unknown): Promise<void> {
    const store = read();
    const had = Object.hasOwn(store, key);
    const previous = store[key];
    if (value === undefined) delete store[key];
    else store[key] = value;
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    const target = options.storePath();
    const snapshot = JSON.stringify(store);
    try {
      await enqueueWrite(async () => {
        await writeFileAtomic(target, snapshot);
      });
      // Only clear dirty if no newer write happened while this write was in flight.
      if (JSON.stringify(cache) === snapshot) dirty = false;
    } catch (error) {
      if (had) store[key] = previous;
      else delete store[key];
      scheduleWrite();
      throw error;
    }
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
    write,
    writeKeyNow,
    flush,
    hasPendingWork,
    drain,
  };
}
