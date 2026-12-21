import type { V2ApiClient } from '@todex/protocol/v2';
import {
  REMOTE_TRANSFER_MAX_BYTES,
  REMOTE_UPLOAD_CHUNK_BYTES,
  remoteBaseName,
  remoteJoinPath,
  remoteParentPath,
  type RemoteConnection,
  type RemoteConnectionKind,
} from '@todex/protocol/ssh';
import { t } from '../i18n';

export type FileSourceEntry = { name: string; path: string; kind: 'directory' | 'file' | 'symlink' };

export type FileSourceFile = { name: string; path: string; mimeType: string; sizeBytes: number; text?: string; dataUrl?: string };

export type FileSourceReadOptions = { force?: boolean };

/** Short SWR TTL for directory listings and file reads within a FileSource. */
export const FILE_SOURCE_CACHE_TTL_MS = 20_000;
const FILE_SOURCE_MAX_ENTRIES = 128;

/**
 * A browsable file tree for the Files workbench pane. The workspace source
 * wraps the backend's workspace REST calls; the remote source wraps a
 * `/v2/remote/connections/{id}` SFTP/FTP session. Optional operations are
 * present only when the source supports them, and the pane shows the
 * matching toolbar actions only then.
 */
export type FileSource = {
  /** Stable identity; the pane resets its tree when it changes. */
  key: string;
  label: string;
  rootPath: string;
  /** "Add to chat" references only make sense for workspace files. */
  canAddReference: boolean;
  /** Open / Open With / Reveal act on this machine's filesystem. */
  canUseSystemShell: boolean;
  list: (directory: string, options?: FileSourceReadOptions) => Promise<FileSourceEntry[]>;
  /** Most entries one listing returns, when the source caps it. */
  listLimit?: number;
  read: (path: string, options?: FileSourceReadOptions) => Promise<FileSourceFile>;
  save: (path: string, text: string, expectedText: string) => Promise<{ saved: boolean }>;
  joinPath: (directory: string, name: string) => string;
  parentPath: (path: string) => string;
  invalidate?: (path?: string) => void;
  upload?: (directory: string, file: File, overwrite: boolean) => Promise<string>;
  download?: (path: string) => Promise<void>;
  mkdir?: (path: string) => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
  remove?: (path: string) => Promise<void>;
};

function absoluteEntryPath(cwd: string, relativePath: string): string {
  return `${cwd.replace(/[\\/]$/, '')}/${relativePath.replace(/^[/\\]+/, '').replace(/[/\\]+/g, '/')}`;
}

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Directories first, then natural name order (`file2` before `file10`). */
export function sortFileEntries<T extends FileSourceEntry>(entries: T[]): T[] {
  return [...entries].sort((left, right) => Number(right.kind === 'directory') - Number(left.kind === 'directory') || NAME_COLLATOR.compare(left.name, right.name));
}

/** Entries a remote (SSH) listing returns at most (the backend's cap). */
export const REMOTE_LIST_LIMIT = 5000;

/** Entries a workspace listing returns at most; a full page may be cut off. */
export const WORKSPACE_LIST_LIMIT = 100;

type CachedValue<T> = { value: T; fetchedAt: number };
type InFlightValue<T> = { promise: Promise<T>; invalidated: boolean };

function normalizeCachePath(path: string): string {
  const cleaned = path.replace(/[\\/]+/g, '/');
  return cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned;
}

function isSameOrChildPath(candidate: string, prefix: string): boolean {
  const normalizedCandidate = normalizeCachePath(candidate);
  const normalizedPrefix = normalizeCachePath(prefix);
  if (normalizedCandidate === normalizedPrefix) return true;
  const base = normalizedPrefix === '/' ? '/' : `${normalizedPrefix}/`;
  return normalizedCandidate.startsWith(base);
}

/**
 * Lightweight in-memory short-TTL + in-flight deduplication cache for
 * `FileSource` directory listings and file reads, with write invalidation.
 */
function createFileSourceCache(parentPathOf: (path: string) => string, ttlMs = FILE_SOURCE_CACHE_TTL_MS) {
  const listCache = new Map<string, CachedValue<FileSourceEntry[]>>();
  const listInFlight = new Map<string, InFlightValue<FileSourceEntry[]>>();
  const readCache = new Map<string, CachedValue<FileSourceFile>>();
  const readInFlight = new Map<string, InFlightValue<FileSourceFile>>();

  const cap = <T>(map: Map<string, T>) => {
    while (map.size > FILE_SOURCE_MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const fetchWithCache = <T>(
    cache: Map<string, CachedValue<T>>,
    inFlight: Map<string, InFlightValue<T>>,
    key: string,
    loader: () => Promise<T>,
    options?: FileSourceReadOptions,
  ): Promise<T> => {
    const normalized = normalizeCachePath(key);
    if (!options?.force) {
      const cached = cache.get(normalized);
      if (cached && Date.now() - cached.fetchedAt < ttlMs) {
        return Promise.resolve(cached.value);
      }
      const running = inFlight.get(normalized);
      if (running && !running.invalidated) return running.promise;
    } else {
      cache.delete(normalized);
      const running = inFlight.get(normalized);
      if (running) {
        running.invalidated = true;
        inFlight.delete(normalized);
      }
    }
    const entry: InFlightValue<T> = {
      promise: Promise.resolve() as unknown as Promise<T>,
      invalidated: false,
    };
    entry.promise = loader().then((value) => {
      if (!entry.invalidated) {
        cache.delete(normalized);
        cache.set(normalized, { value, fetchedAt: Date.now() });
        cap(cache);
      }
      return value;
    }).finally(() => {
      if (inFlight.get(normalized) === entry) inFlight.delete(normalized);
    });
    inFlight.set(normalized, entry);
    return entry.promise;
  };

  const invalidateInFlight = <T>(map: Map<string, InFlightValue<T>>, key: string) => {
    const running = map.get(key);
    if (running) {
      running.invalidated = true;
      map.delete(key);
    }
  };

  const invalidateTree = (targetPath?: string) => {
    if (!targetPath) {
      listCache.clear();
      for (const entry of listInFlight.values()) entry.invalidated = true;
      listInFlight.clear();
      readCache.clear();
      for (const entry of readInFlight.values()) entry.invalidated = true;
      readInFlight.clear();
      return;
    }
    const parent = parentPathOf(targetPath);
    for (const key of [...listCache.keys()]) {
      if (isSameOrChildPath(key, targetPath) || normalizeCachePath(key) === normalizeCachePath(parent)) {
        listCache.delete(key);
      }
    }
    for (const key of [...listInFlight.keys()]) {
      if (isSameOrChildPath(key, targetPath) || normalizeCachePath(key) === normalizeCachePath(parent)) {
        invalidateInFlight(listInFlight, key);
      }
    }
    for (const key of [...readCache.keys()]) {
      if (isSameOrChildPath(key, targetPath)) readCache.delete(key);
    }
    for (const key of [...readInFlight.keys()]) {
      if (isSameOrChildPath(key, targetPath)) invalidateInFlight(readInFlight, key);
    }
  };

  return {
    list: (directory: string, loader: () => Promise<FileSourceEntry[]>, options?: FileSourceReadOptions) =>
      fetchWithCache(listCache, listInFlight, directory, loader, options),
    read: (path: string, loader: () => Promise<FileSourceFile>, options?: FileSourceReadOptions) =>
      fetchWithCache(readCache, readInFlight, path, loader, options),
    invalidate: invalidateTree,
  };
}

export function workspaceFileSource(api: () => V2ApiClient, rootPath: string, canUseSystemShell = false): FileSource {
  const parentPath = (path: string) => path.replace(/[\\/][^\\/]*[\\/]?$/, '') || path;
  const cache = createFileSourceCache(parentPath);
  return {
    key: `workspace:${rootPath}`,
    label: rootPath.split(/[/\\]/).filter(Boolean).pop() || rootPath || 'workspace',
    rootPath,
    canAddReference: true,
    listLimit: WORKSPACE_LIST_LIMIT,
    canUseSystemShell,
    list: (directory, options) => cache.list(directory, async () => {
      const snapshot = await api().listWorkspaceEntries(directory, '', WORKSPACE_LIST_LIMIT);
      return sortFileEntries(snapshot.entries.map((entry) => ({ ...entry, path: absoluteEntryPath(directory, entry.path) })));
    }, options),
    read: (path, options) => cache.read(path, () => api().readWorkspaceFile(path), options),
    save: async (path, text, expectedText) => {
      try {
        return await api().saveWorkspaceFile(path, text, expectedText);
      } finally {
        cache.invalidate(path);
      }
    },
    joinPath: absoluteEntryPath,
    parentPath,
    invalidate: cache.invalidate,
  };
}

/** A remote file tab's binding; enough to reopen the connection after the
 * backend dropped it (5 min idle timeout or daemon restart). */
export type RemoteFilesBinding = {
  connectionId: string;
  kind: RemoteConnectionKind;
  label: string;
  homeDirectory: string;
  /** SFTP: the SSH host alias. */
  host?: string;
  /** FTP: the site id. */
  siteId?: string;
};

export function remoteFilesBinding(connection: RemoteConnection): RemoteFilesBinding {
  return {
    connectionId: connection.id,
    kind: connection.kind,
    label: connection.label,
    homeDirectory: connection.homeDirectory || '/',
    ...(connection.host ? { host: connection.host } : {}),
    ...(connection.siteId ? { siteId: connection.siteId } : {}),
  };
}

export function normalizeRemoteFilesBinding(value: unknown): RemoteFilesBinding | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.connectionId !== 'string' || !source.connectionId) return undefined;
  if (source.kind !== 'sftp' && source.kind !== 'ftp') return undefined;
  return {
    connectionId: source.connectionId,
    kind: source.kind,
    label: typeof source.label === 'string' ? source.label : source.connectionId,
    homeDirectory: typeof source.homeDirectory === 'string' && source.homeDirectory ? source.homeDirectory : '/',
    ...(typeof source.host === 'string' && source.host ? { host: source.host } : {}),
    ...(typeof source.siteId === 'string' && source.siteId ? { siteId: source.siteId } : {}),
  };
}

function saveBlobAs(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Revoke after the click has handed the blob to the download manager.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Uploads one local file to `path` on the remote connection in raw
 * chunks; the wire format lives only here. */
export async function uploadRemoteFile(api: V2ApiClient, connectionId: string, path: string, file: File, overwrite = false): Promise<void> {
  if (file.size > REMOTE_TRANSFER_MAX_BYTES) throw new Error(t('ssh.files.tooLarge', { name: file.name }));
  let offset = 0;
  do {
    const end = Math.min(offset + REMOTE_UPLOAD_CHUNK_BYTES, file.size);
    const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    // Only the first chunk creates (or replaces) the file; the rest append.
    try {
      await api.uploadRemoteChunk(connectionId, path, offset, bytes, offset === 0 && overwrite);
    } catch (reason) {
      // A first-chunk 409 means "file exists" and callers may retry with
      // overwrite; any later failure leaves a truncated remote file instead.
      if (offset === 0) throw reason;
      const detail = reason instanceof Error ? reason.message : String(reason);
      throw new Error(t('ssh.files.uploadIncomplete', { name: file.name, sent: String(offset), detail }), { cause: reason });
    }
    offset = end;
  } while (offset < file.size);
}

/** Downloads `path` from the remote connection and hands it to the
 * browser/Electron download manager. */
export async function downloadRemoteFile(api: V2ApiClient, connectionId: string, path: string): Promise<void> {
  const bytes = await api.downloadRemoteFile(connectionId, path);
  saveBlobAs(remoteBaseName(path), new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
}

export function remoteFileSource(api: () => V2ApiClient, binding: RemoteFilesBinding): FileSource {
  const id = binding.connectionId;
  const cache = createFileSourceCache(remoteParentPath);
  return {
    key: `remote:${id}`,
    label: binding.label,
    rootPath: binding.homeDirectory || '/',
    canAddReference: false,
    canUseSystemShell: false,
    // The backend lists at most this many entries (then flags `truncated`),
    // so a full listing gets the tree's "more not shown" note.
    listLimit: REMOTE_LIST_LIMIT,
    list: (directory, options) => cache.list(directory, async () => (await api().listRemoteEntries(id, directory)).entries, options),
    read: (path, options) => cache.read(path, () => api().readRemoteFile(id, path), options),
    save: async (path, text, expectedText) => {
      try {
        return await api().saveRemoteFile(id, path, text, expectedText);
      } finally {
        cache.invalidate(path);
      }
    },
    joinPath: remoteJoinPath,
    parentPath: remoteParentPath,
    invalidate: cache.invalidate,
    upload: async (directory, file, overwrite) => {
      const path = remoteJoinPath(directory, file.name);
      try {
        await uploadRemoteFile(api(), id, path, file, overwrite);
        return path;
      } finally {
        cache.invalidate(path);
        cache.invalidate(directory);
      }
    },
    download: (path) => downloadRemoteFile(api(), id, path),
    mkdir: async (path) => {
      try {
        await api().createRemoteDirectory(id, path);
      } finally {
        cache.invalidate(path);
      }
    },
    rename: async (from, to) => {
      try {
        await api().renameRemoteEntry(id, from, to);
      } finally {
        cache.invalidate(from);
        cache.invalidate(to);
      }
    },
    remove: async (path) => {
      try {
        await api().deleteRemoteEntry(id, path);
      } finally {
        cache.invalidate(path);
      }
    },
  };
}
