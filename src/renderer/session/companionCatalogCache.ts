/** Default TTL for repeated model and command catalog refreshes per `(backendId, provider, workspacePath)`. */
export const COMPANION_CATALOG_TTL_MS = 60_000;

type CachedEntry<T> = {
  value: T;
  fetchedAt: number;
};

type InFlightEntry<T> = {
  promise: Promise<T>;
  invalidated: boolean;
};

/**
 * In-memory TTL + in-flight deduplication cache for companion catalogs
 * (provider models and slash commands), supporting explicit invalidation.
 */
export class CompanionCatalogCache<T> {
  private readonly values = new Map<string, CachedEntry<T>>();
  private readonly inFlight = new Map<string, InFlightEntry<T>>();

  constructor(
    private readonly ttlMs = COMPANION_CATALOG_TTL_MS,
    private readonly maxEntries = 256,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): T | undefined {
    const entry = this.values.get(key);
    if (!entry) return undefined;
    if (this.now() - entry.fetchedAt >= this.ttlMs) {
      this.values.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    this.values.delete(key);
    this.values.set(key, { value, fetchedAt: this.now() });
    while (this.values.size > this.maxEntries) {
      const oldest = this.values.keys().next().value;
      if (oldest === undefined) break;
      this.values.delete(oldest);
    }
  }

  getOrFetch(key: string, loader: () => Promise<T>, options?: { force?: boolean }): Promise<T> {
    if (!options?.force) {
      const cached = this.get(key);
      if (cached !== undefined) return Promise.resolve(cached);
      const running = this.inFlight.get(key);
      if (running) return running.promise;
    } else {
      this.invalidateKey(key);
    }

    const entry: InFlightEntry<T> = {
      promise: Promise.resolve() as unknown as Promise<T>,
      invalidated: false,
    };
    entry.promise = loader().then((value) => {
      if (!entry.invalidated) this.set(key, value);
      return value;
    }).finally(() => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    });
    this.inFlight.set(key, entry);
    return entry.promise;
  }

  invalidateKey(key: string): void {
    this.values.delete(key);
    const running = this.inFlight.get(key);
    if (running) {
      running.invalidated = true;
      this.inFlight.delete(key);
    }
  }

  invalidateWhere(predicate: (key: string) => boolean): void {
    for (const key of [...this.values.keys()]) {
      if (predicate(key)) this.values.delete(key);
    }
    for (const [key, entry] of [...this.inFlight.entries()]) {
      if (predicate(key)) {
        entry.invalidated = true;
        this.inFlight.delete(key);
      }
    }
  }

  clear(): void {
    this.values.clear();
    for (const entry of this.inFlight.values()) entry.invalidated = true;
    this.inFlight.clear();
  }
}

export function modelCatalogCacheKey(
  backendId: string,
  provider: string,
  workspacePath: string,
  serverUrl: string,
  deviceSecret: string,
): string {
  return JSON.stringify([backendId, provider, workspacePath, serverUrl, deviceSecret]);
}

export function commandCatalogCacheKey(
  backendId: string,
  provider: string,
  workspacePath: string,
  conversationId: string,
  runtimeId: string,
  commandEpoch: number | undefined,
  serverUrl: string,
  deviceSecret: string,
): string {
  return JSON.stringify([backendId, provider, workspacePath, conversationId, runtimeId, commandEpoch ?? '', serverUrl, deviceSecret]);
}
