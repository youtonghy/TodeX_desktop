import { RequestCache } from './store/requestCache';

/** Default TTL for repeated model and command catalog refreshes per `(backendId, provider, workspacePath)`. */
export const COMPANION_CATALOG_TTL_MS = 60_000;

/**
 * In-memory TTL + in-flight deduplication cache for companion catalogs
 * (provider models and slash commands), supporting explicit invalidation.
 */
export class CompanionCatalogCache<T> extends RequestCache<T> {
  constructor(
    ttlMs = COMPANION_CATALOG_TTL_MS,
    maxEntries = 256,
    now: () => number = Date.now,
  ) {
    super(ttlMs, maxEntries, now);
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
