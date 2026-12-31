import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { appendFile, mkdir, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const DEBUG_BUILD_VERSION = 'DEV0.0.0';
export const DEBUG_LOG_PATH_KEY = 'todex.desktop.debug.logPath';
export const DEBUG_LOG_FILE_NAME = 'todex-desktop-debug.log';
export const CHROMIUM_LOG_FILE_NAME = 'todex-desktop-chromium.log';
const MAX_LOG_FILE_BYTES = 20 * 1024 * 1024;
/** Chromium's verbose log (`--v=1`, every process) grows without bound on
 * its own; it is rotated at startup like the debug log. */
const MAX_CHROMIUM_LOG_FILE_BYTES = 50 * 1024 * 1024;
const MAX_RECORD_BYTES = 8 * 1024;
const TRUNCATED_PREVIEW_BYTES = 1024;
const MAX_STRING_LENGTH = 16 * 1024;
const MAX_OBJECT_KEYS = 100;
const MAX_QUEUED_LINES = 4096;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
/** Additional headroom reserved exclusively for `error`/`fatal` entries so
 * bursts of verbose trace/debug logs can never drop critical diagnostics. */
const RESERVED_CRITICAL_BYTES = 512 * 1024;
const MAX_BATCH_BYTES = 256 * 1024;
const SENSITIVE_KEY = /(authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|password|passwd|secret|private[_-]?key|cookie|set-cookie|signature|verification[_-]?code|pairing[_-]?code)/i;
/** Keys ending in a `token` or `sig` word (`token`, `authToken`, `auth_sig`),
 * but not counters such as `inputTokens` or words such as `signal`. */
const SENSITIVE_KEY_WORD = /(?:^|_)(?:token|sig)$/i;
/** `key=value` / `key: value` pairs in free text whose value is dropped. */
const SENSITIVE_PAIR = /((?:authorization|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|api[_-]?key|password|passwd|secret|private[_-]?key|cookie|set-cookie|signature|auth[_-]?sig|client[_-]?key|verification[_-]?code)\s*[=:]\s*)((?!\[redacted\])[^,\s;&]+)/gi;
/** URLs with a query string inside free text (the query carries device auth). */
const URL_WITH_QUERY = /\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*)\?([^\s#"'<>]*)/gi;

export function isSensitiveLogKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || SENSITIVE_KEY_WORD.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}

/**
 * A URL's shape without its query values: device-auth signatures, device ids
 * and transport handshake keys (`client_key`) travel in the query string.
 * (Main-process copy of src/renderer/lib/logRedaction.ts.)
 */
export function redactUrlQuery(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    const queryStart = raw.indexOf('?');
    return queryStart < 0 ? raw : `${raw.slice(0, queryStart)}?[redacted]`;
  }
  url.hash = '';
  if (!url.search) return url.href;
  const names = [...new Set(url.searchParams.keys())];
  url.search = '';
  return `${url.href}?${names.map((name) => `${encodeURIComponent(name)}=[redacted]`).join('&')}`;
}

export type DebugLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export type DebugLogInfo = {
  enabled: boolean;
  buildVersion: string;
  configPath: string;
  logPath: string;
  chromiumLogPath: string;
};

export function isDebugBuild(buildVersion: string): boolean {
  return buildVersion === DEBUG_BUILD_VERSION;
}

export function normalizeConfiguredLogPath(raw: unknown, userDataPath: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return join(userDataPath, 'logs', DEBUG_LOG_FILE_NAME);
  const resolved = isAbsolute(value) ? value : resolve(userDataPath, value);
  return resolved.endsWith('/') || resolved.endsWith('\\')
    ? join(resolved, DEBUG_LOG_FILE_NAME)
    : resolved;
}

export function chromiumLogPath(logPath: string): string {
  return join(dirname(logPath), CHROMIUM_LOG_FILE_NAME);
}

function redactString(value: string): string {
  if (/^data:[^,]+,/i.test(value)) return `[data-url ${value.length} chars]`;
  const shortened = value.length > MAX_STRING_LENGTH
    ? `${value.slice(0, MAX_STRING_LENGTH)}… [truncated ${value.length - MAX_STRING_LENGTH} chars]`
    : value;
  return shortened
    .replace(URL_WITH_QUERY, (_match, base: string, query: string) => redactUrlQuery(`${base}?${query}`))
    .replace(SENSITIVE_PAIR, '$1[REDACTED]');
}

export function redactForLog(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return `${value}n`;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), stack: value.stack ? redactString(value.stack) : undefined };
  }
  if (depth >= 6) return '[max-depth]';
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (value instanceof Uint8Array) return `[binary ${value.byteLength} bytes]`;
  if (Array.isArray(value)) return value.slice(0, MAX_OBJECT_KEYS).map((item) => redactForLog(item, depth + 1, seen));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_OBJECT_KEYS)) {
    output[key] = isSensitiveLogKey(key) ? '[REDACTED]' : redactForLog(item, depth + 1, seen);
  }
  return output;
}

function serializeRedacted(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return '[unserializable]';
  }
}

/** Moves `path` to `<path>.previous` (replacing the older one) once it
 * exceeds `maxBytes`. */
function rotateLogFile(path: string, maxBytes: number): void {
  if (existsSync(path) && statSync(path).size > maxBytes) renameSync(path, `${path}.previous`);
}

export class DebugLogger {
  readonly info: DebugLogInfo;
  private sequence = 0;
  private bytesWritten = 0;
  private dirReady = false;
  private pendingLines: string[] = [];
  private pendingBytes = 0;
  private inFlightBytes = 0;
  private droppedCount = 0;
  private scheduled = false;
  private writing = false;
  private syncDrained = false;
  private flushWaiters: Array<() => void> = [];

  constructor(info: DebugLogInfo) {
    this.info = info;
  }

  start(): void {
    if (!this.info.enabled) return;
    try {
      mkdirSync(dirname(this.info.logPath), { recursive: true });
      this.dirReady = true;
      rotateLogFile(this.info.logPath, MAX_LOG_FILE_BYTES);
      // Before any child process opens it: the switches are added after start().
      if (this.info.chromiumLogPath) rotateLogFile(this.info.chromiumLogPath, MAX_CHROMIUM_LOG_FILE_BYTES);
      this.bytesWritten = existsSync(this.info.logPath) ? statSync(this.info.logPath).size : 0;
      this.write('info', 'debug.logger.started', { configPath: this.info.configPath, logPath: this.info.logPath, chromiumLogPath: this.info.chromiumLogPath });
    } catch {
      // Diagnostics must never prevent the application from starting.
    }
  }

  private formatLine(level: DebugLogLevel, event: string, data?: unknown): string {
    const record = {
      timestamp: new Date().toISOString(),
      sequence: ++this.sequence,
      pid: process.pid,
      level,
      event: redactString(event),
      ...(data === undefined ? {} : { data: redactForLog(data) }),
    };
    let line = serializeRedacted(record);
    if (line.length > MAX_RECORD_BYTES) {
      // Large payloads (IPC arguments, websocket frames) must not be
      // mirrored verbatim: a busy session writes them faster than the disk
      // budget allows. Keep a short preview instead.
      line = serializeRedacted({
        ...record,
        data: `[truncated ${line.length} chars] ${line.slice(0, TRUNCATED_PREVIEW_BYTES)}…`,
      });
    }
    return `${line}\n`;
  }

  write(level: DebugLogLevel, event: string, data?: unknown): void {
    if (!this.info.enabled) return;
    const entry = this.formatLine(level, event, data);
    const entryBytes = Buffer.byteLength(entry);
    const critical = level === 'error' || level === 'fatal';
    const totalBytes = this.pendingBytes + this.inFlightBytes;
    const byteCap = critical ? MAX_QUEUED_BYTES + RESERVED_CRITICAL_BYTES : MAX_QUEUED_BYTES;
    const lineCap = critical ? MAX_QUEUED_LINES + 512 : MAX_QUEUED_LINES;
    if (this.pendingLines.length >= lineCap || totalBytes + entryBytes > byteCap) {
      this.droppedCount += 1;
      return;
    }
    this.pendingLines.push(entry);
    this.pendingBytes += entryBytes;
    this.scheduleWrite();
  }

  hasPendingWork(): boolean {
    return this.info.enabled && (this.writing || this.pendingLines.length > 0 || this.droppedCount > 0);
  }

  /** Flushes all queued and in-flight log lines asynchronously (used on clean shutdown and tests). */
  async flush(): Promise<void> {
    if (!this.info.enabled) return;
    if (!this.writing && (this.pendingLines.length > 0 || this.droppedCount > 0)) {
      this.startWriter();
    }
    if (!this.writing) return;
    await new Promise<void>((resolve) => {
      this.flushWaiters.push(resolve);
    });
  }

  /** Synchronous last-resort flush before `process.exit` on fatal crashes. */
  flushSync(): void {
    if (!this.info.enabled) return;
    // Prevent any pending async rotation from racing with the synchronous crash write.
    this.syncDrained = true;
    const batch = this.takeBatch(Number.MAX_SAFE_INTEGER);
    if (!batch) return;
    try {
      if (!this.dirReady) {
        mkdirSync(dirname(this.info.logPath), { recursive: true });
        this.dirReady = true;
      }
      appendFileSync(this.info.logPath, batch.chunk, 'utf8');
      this.bytesWritten += batch.bytes;
    } catch {
      // Do not recurse through console logging when the log file is unavailable.
    }
  }

  private scheduleWrite(): void {
    if (this.scheduled || this.writing || this.syncDrained) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (!this.syncDrained) this.startWriter();
    });
  }

  private takeBatch(maxBytes = MAX_BATCH_BYTES): { chunk: string; bytes: number } | null {
    if (this.pendingLines.length === 0 && this.droppedCount === 0) return null;
    const taken: string[] = [];
    let bytes = 0;
    while (this.pendingLines.length > 0) {
      const next = this.pendingLines[0];
      const nextBytes = Buffer.byteLength(next);
      if (taken.length > 0 && bytes + nextBytes > maxBytes) break;
      this.pendingLines.shift();
      this.pendingBytes = Math.max(0, this.pendingBytes - nextBytes);
      taken.push(next);
      bytes += nextBytes;
    }
    if (this.droppedCount > 0 && this.pendingLines.length === 0) {
      const notice = this.formatLine('warn', 'debug.logger.dropped', { dropped: this.droppedCount });
      this.droppedCount = 0;
      taken.push(notice);
      bytes += Buffer.byteLength(notice);
    }
    return taken.length > 0 ? { chunk: taken.join(''), bytes } : null;
  }

  private startWriter(): void {
    if (this.writing || this.syncDrained) return;
    this.writing = true;
    void (async () => {
      try {
        while (!this.syncDrained) {
          const batch = this.takeBatch();
          if (!batch) break;
          this.inFlightBytes = batch.bytes;
          try {
            if (!this.dirReady) {
              await mkdir(dirname(this.info.logPath), { recursive: true });
              this.dirReady = true;
            }
            await appendFile(this.info.logPath, batch.chunk, 'utf8');
            this.bytesWritten += batch.bytes;
            if (!this.syncDrained && this.bytesWritten > MAX_LOG_FILE_BYTES) {
              await this.rotateAsync();
            }
          } catch {
            this.dirReady = false;
            // Do not recurse through console logging when the log file is unavailable.
          } finally {
            this.inFlightBytes = 0;
          }
        }
      } finally {
        this.writing = false;
        const waiters = this.flushWaiters;
        this.flushWaiters = [];
        for (const resolve of waiters) resolve();
        if (!this.syncDrained && (this.pendingLines.length > 0 || this.droppedCount > 0)) {
          this.scheduleWrite();
        }
      }
    })();
  }

  private async rotateAsync(): Promise<void> {
    // Rotation previously only ran at start(), so a single long session could
    // grow the file without bound. Rotate as soon as the cap is crossed.
    try {
      await rename(this.info.logPath, `${this.info.logPath}.previous`);
    } catch {
      // If the file vanished between writes the next append recreates it.
    }
    this.bytesWritten = 0;
    const notice = this.formatLine('info', 'debug.logger.rotated', { maxBytes: MAX_LOG_FILE_BYTES });
    try {
      await appendFile(this.info.logPath, notice, 'utf8');
      this.bytesWritten += Buffer.byteLength(notice);
    } catch {
      // Best effort.
    }
  }
}

export function installConsoleCapture(logger: DebugLogger, source: string): () => void {
  const methods: Array<Exclude<DebugLogLevel, 'fatal'>> = ['trace', 'debug', 'info', 'warn', 'error'];
  const originals = new Map<Exclude<DebugLogLevel, 'fatal'>, (...args: unknown[]) => void>();
  for (const level of methods) {
    const original = console[level] as (...args: unknown[]) => void;
    originals.set(level, original);
    console[level] = (...args: unknown[]) => {
      original(...args);
      logger.write(level, 'console', { source, args });
    };
  }
  return () => {
    for (const [level, original] of originals) console[level] = original;
  };
}
