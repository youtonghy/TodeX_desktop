import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { Socket } from 'node:net';
import { extname, join } from 'node:path';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import type { SecureSocket, SecureTransport } from '@todex/protocol/secureTransport';
import { REQUEST_MS, SESSION_MS, type BrowserRecord, type SignIn, type WebAccessAuth } from './auth.ts';
import { isAllowedHost, isLocalNetworkAddress } from './network.ts';
import { allowsCommand, allowsRequest, type WebGrant } from './policy.ts';

/** One backend as browsers see it: never its address or credentials. */
export type WebBackend = { id: string; route: string; name: string; labelColor?: string; tenantId?: string; deviceId?: string };

export type WebAccessServerOptions = {
  tls: { key: string; cert: string };
  /** The built renderer (`out/renderer`). */
  root: string;
  auth: WebAccessAuth;
  grants: () => readonly WebGrant[];
  backends: () => Promise<WebBackend[]>;
  /** The desktop's own signed (and encrypted) transport to a backend. */
  transport: (backendId: string) => Promise<SecureTransport>;
  /** This desktop's history key for a backend (base64url), if it has one. */
  historyKey: (backendId: string) => Promise<string | null>;
  /** Preferences a browser starts from. */
  preferences: () => Record<string, unknown>;
  log: (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) => void;
};

export type WebAccessServer = {
  listen: (port: number) => Promise<void>;
  close: () => Promise<void>;
  /** Cuts what a browser that was signed out still has open. */
  disconnect: (browserId: string) => void;
};

const SESSION_COOKIE = 'todex_web_session';
const BROWSER_COOKIE = 'todex_web_browser';
const REQUEST_COOKIE = 'todex_web_request';
const BROWSER_COOKIE_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_API_BODY = 4 * 1024;
/** The backend's own request limit. */
const MAX_REQUEST_BODY = 32 * 1024 * 1024;
/** The backend's WebSocket frame limit is 8 MiB. */
const MAX_FRAME = 9 * 1024 * 1024;
const MAX_QUEUED_FRAMES = 256;
/** A browser this far behind (a stalled phone) is cut; it reconnects and resumes. */
const MAX_BUFFERED = 32 * 1024 * 1024;
const HEARTBEAT_MS = 30_000;
/** Requests of all browsers waiting for one backend's answer at once: the
 * backend lets a device hold 8, and this desktop's own calls need some. */
const MAX_IN_FLIGHT = 4;

const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'if-match', 'if-none-match'];
/** Hop-by-hop, or no longer true once the transport opened the answer. */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'trailer', 'content-length', 'content-encoding',
  'set-cookie', 'content-security-policy', 'x-content-type-options', 'cache-control',
]);
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.wasm': 'application/wasm',
};
const COMPRESSED = new Set(['.html', '.js', '.css', '.json', '.svg']);
const gzipAsync = promisify(gzip);

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function cookies(request: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (request.headers.cookie ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0) out[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
  }
  return out;
}

function cookie(name: string, value: string, maxAgeMs: number): string {
  return `${name}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; Secure; SameSite=Strict`;
}

function signInCookies(signIn: SignIn): string[] {
  return [
    cookie(SESSION_COOKIE, signIn.sessionToken, SESSION_MS),
    cookie(BROWSER_COOKIE, signIn.browserToken, BROWSER_COOKIE_MS),
    cookie(REQUEST_COOKIE, '', 0),
  ];
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'The request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** "Safari · iPhone", from the user agent; what the user is asked to allow. */
export function browserName(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux|X11/.test(ua) ? 'Linux' : '';
  return system ? `${browser} · ${system}` : browser;
}

/** `/backend/<route>/<path>?<query>`. */
function backendTarget(url: string): { route: string; path: string; query: string } | null {
  const match = url.match(/^\/backend\/([a-z0-9-]+)(\/[^?]*)(?:\?(.*))?$/);
  return match ? { route: match[1], path: match[2], query: match[3] ?? '' } : null;
}

/** A close code the `ws` API accepts for the given one. */
function sendableCloseCode(code: number): number {
  return (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999) ? code : 1011;
}

/** A command frame; null (refused like an unknown command) when it is none. */
function parseFrame(text: string): { id?: unknown; type?: unknown } | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

class Slots {
  private free: number;
  private readonly waiting: (() => void)[] = [];
  constructor(count: number) {
    this.free = count;
  }
  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free -= 1;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

export function createWebAccessServer(options: WebAccessServerOptions): WebAccessServer {
  const { auth, log } = options;
  const server: Server = createServer({ ...options.tls, minVersion: 'TLSv1.2' });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const slots = new Map<string, Slots>();
  /** Everything a browser has open, to cut when it is signed out. */
  const open = new Map<string, Set<() => void>>();
  const assets = new Map<string, Promise<{ body: Buffer; compressed: Buffer | null }>>();

  const track = (browserId: string, cut: () => void): (() => void) => {
    const set = open.get(browserId) ?? new Set();
    set.add(cut);
    open.set(browserId, set);
    return () => {
      set.delete(cut);
      if (!set.size && open.get(browserId) === set) open.delete(browserId);
    };
  };
  const disconnect = (browserId: string) => {
    for (const cut of [...(open.get(browserId) ?? [])]) cut();
  };

  const signedIn = (request: IncomingMessage): BrowserRecord | null => auth.session(cookies(request)[SESSION_COOKIE]);

  /** Only this page may act with its cookies. Every page on this host shares
   * them (cookies ignore ports), so the origin is checked, not just the site. */
  const sameOrigin = (request: IncomingMessage): boolean => {
    const site = request.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return false;
    const { origin } = request.headers;
    if (origin !== undefined) return origin === `https://${request.headers.host}`;
    return request.method === 'GET' || request.method === 'HEAD';
  };

  const backendByRoute = async (route: string): Promise<WebBackend> => {
    const backend = (await options.backends()).find((item) => item.route === route);
    if (!backend) throw new HttpError(404, 'BACKEND_NOT_FOUND', 'This desktop has no such backend.');
    return backend;
  };

  async function handleApi(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const route = `${request.method} ${url.pathname}`;
    const jar = cookies(request);
    if (route === 'POST /api/login') {
      let code: unknown;
      try {
        code = (JSON.parse((await readBody(request, MAX_API_BODY)).toString('utf8')) as { code?: unknown }).code;
      } catch (error) {
        if (error instanceof HttpError) throw error;
      }
      const result = auth.login({
        code: typeof code === 'string' ? code : '',
        browserToken: jar[BROWSER_COOKIE],
        name: browserName(request.headers['user-agent']),
        address: (request.socket.remoteAddress ?? '').replace(/^::ffff:/i, ''),
      });
      if (result.status === 'ok') json(response, 200, { status: 'ok' }, { 'set-cookie': signInCookies(result.signIn) });
      else if (result.status === 'pending') {
        json(response, 200, { status: 'pending', matchCode: result.matchCode, expiresAt: result.expiresAt }, {
          'set-cookie': [cookie(REQUEST_COOKIE, result.requestToken, REQUEST_MS)],
        });
      } else if (result.status === 'limited') {
        json(response, 429, { status: 'limited', retryAfterMs: result.retryAfterMs });
      } else json(response, result.status === 'busy' ? 503 : 403, { status: result.status });
      return;
    }
    if (route === 'POST /api/login/poll') {
      const result = auth.poll(jar[REQUEST_COOKIE]);
      json(response, 200, { status: result.status }, result.status === 'ok' ? { 'set-cookie': signInCookies(result.signIn) } : {});
      return;
    }
    if (route === 'POST /api/login/cancel') {
      auth.cancel(jar[REQUEST_COOKIE]);
      json(response, 200, { status: 'ok' }, { 'set-cookie': [cookie(REQUEST_COOKIE, '', 0)] });
      return;
    }
    const browser = signedIn(request);
    if (!browser) throw new HttpError(401, 'SIGNED_OUT', 'Sign in to web access first.');
    if (route === 'GET /api/session') {
      json(response, 200, { backends: await options.backends(), grants: options.grants(), preferences: options.preferences(), browser: { name: browser.name } });
      return;
    }
    if (route === 'GET /api/history-key') {
      const backend = (await options.backends()).find((item) => item.id === url.searchParams.get('backend'));
      if (!backend) throw new HttpError(404, 'BACKEND_NOT_FOUND', 'This desktop has no such backend.');
      json(response, 200, { key: await options.historyKey(backend.id) });
      return;
    }
    if (route === 'POST /api/logout') {
      auth.remove(browser.id);
      json(response, 200, { status: 'ok' }, {
        'set-cookie': [cookie(SESSION_COOKIE, '', 0), cookie(BROWSER_COOKIE, '', 0)],
      });
      return;
    }
    throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  }

  async function handleBackend(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const browser = signedIn(request);
    if (!browser) throw new HttpError(401, 'SIGNED_OUT', 'Sign in to web access first.');
    const target = backendTarget(request.url ?? '');
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    const backend = await backendByRoute(target.route);
    const method = request.method ?? 'GET';
    if (method === 'GET' && target.path === '/v2/transport-policy') {
      // The page's hop is this HTTPS connection; the desktop checks the
      // backend's real policy when it connects.
      json(response, 200, { requiredProtocol: 'none', transportVersion: 2, sealedRevision: 2 });
      return;
    }
    if (!allowsRequest(method, target.path, options.grants())) {
      throw new HttpError(403, 'WEB_ACCESS_DENIED', 'This setting is not open to browsers. Allow it in TodeX Desktop under Settings > Web access.');
    }
    const gone = new AbortController();
    response.once('close', () => gone.abort());
    const release = track(browser.id, () => response.destroy());
    response.once('close', release);
    const body = await readBody(request, MAX_REQUEST_BODY);
    if (gone.signal.aborted) return;
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const slot = slots.get(backend.id) ?? new Slots(MAX_IN_FLIGHT);
    slots.set(backend.id, slot);
    let answer: Awaited<ReturnType<SecureTransport['fetchStream']>>;
    try {
      answer = await slot.use(async () => {
        gone.signal.throwIfAborted();
        const transport = await options.transport(backend.id);
        return transport.fetchStream({ method, path: target.path, query: target.query, headers, body: new Uint8Array(body), signal: gone.signal });
      });
    } catch (error) {
      if (gone.signal.aborted) return;
      log('warn', 'webAccess.request.failed', { path: target.path, error: error instanceof Error ? error.message : String(error) });
      throw new HttpError(502, 'BACKEND_UNREACHABLE', error instanceof Error ? error.message : 'The backend did not answer.');
    }
    const answerHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(answer.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name) && !name.startsWith('access-control-')) answerHeaders[name] = value;
    }
    response.writeHead(answer.status, {
      ...answerHeaders,
      'cache-control': 'no-store',
      // Files and proxied content are data here, never pages of this origin.
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
    });
    await pipeline(Readable.from(answer.body, { objectMode: false }), response).catch((error: unknown) => {
      if (!gone.signal.aborted) log('warn', 'webAccess.response.failed', { path: target.path, error: error instanceof Error ? error.message : String(error) });
    });
  }

  async function handlePage(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Not allowed.');
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    // The build is flat: `index.html`, `favicon.ico`, `assets/<name>`.
    if (!/^(assets\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(file)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    const extension = extname(file);
    let asset = assets.get(file);
    if (!asset) {
      asset = readFile(join(options.root, file)).then(async (content) => {
        const body = file === 'index.html'
          ? Buffer.from(content.toString('utf8').replace('<head>', '<head>\n    <meta name="todex-web-access" content="1" />'))
          : content;
        return { body, compressed: COMPRESSED.has(extension) ? await gzipAsync(body) : null };
      });
      assets.set(file, asset);
      asset.catch(() => assets.delete(file));
    }
    let loaded: { body: Buffer; compressed: Buffer | null };
    try {
      loaded = await asset;
    } catch {
      throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    }
    const zipped = loaded.compressed && /\bgzip\b/.test(String(request.headers['accept-encoding'] ?? '')) ? loaded.compressed : null;
    const body = zipped ?? loaded.body;
    response.writeHead(200, {
      'content-type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
      'content-length': body.length,
      ...(zipped ? { 'content-encoding': 'gzip' } : {}),
      vary: 'accept-encoding',
      // Build output carries its hash in the name.
      'cache-control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
      'content-security-policy': [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        // Older Safari does not count wss: as 'self'.
        `connect-src 'self' data: blob: wss://${request.headers.host}`,
        "media-src 'self' data: blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-src 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!isAllowedHost(request.headers.host)) throw new HttpError(421, 'UNKNOWN_HOST', 'Open TodeX by the address its settings show.');
    const url = new URL(request.url ?? '/', 'https://localhost');
    const api = url.pathname.startsWith('/api/');
    if (!api && !url.pathname.startsWith('/backend/')) return handlePage(request, response, url);
    if (!sameOrigin(request)) throw new HttpError(403, 'FOREIGN_ORIGIN', 'Requests from other pages are refused.');
    return api ? handleApi(request, response, url) : handleBackend(request, response);
  }

  const connections = new Set<Socket>();
  server.maxConnections = 256;
  server.on('connection', (socket: Socket) => {
    if (!isLocalNetworkAddress(socket.remoteAddress)) {
      socket.destroy();
      return;
    }
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  // A browser that does not trust the certificate yet ends the handshake.
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('request', (request, response) => {
    handle(request, response).catch((error: unknown) => {
      // The browser left, or was cut, before there was an answer.
      if (response.destroyed) return;
      const known = error instanceof HttpError ? error : null;
      if (!known) log('error', 'webAccess.request.error', { error: error instanceof Error ? error.message : String(error) });
      if (response.headersSent) {
        response.destroy();
        return;
      }
      // What is left of an unread upload would be taken for the next request.
      if (!request.complete) response.setHeader('connection', 'close');
      json(response, known?.status ?? 500, { code: known?.code ?? 'WEB_ACCESS_ERROR', message: known?.message ?? 'Unexpected error.' });
    });
  });

  const refuseUpgrade = (socket: Duplex, status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  server.on('upgrade', (request, socket, head) => {
    const ignore = () => undefined;
    socket.on('error', ignore);
    void (async () => {
      const browser = signedIn(request);
      const target = backendTarget(request.url ?? '');
      if (!isAllowedHost(request.headers.host) || request.headers.origin !== `https://${request.headers.host}`) return refuseUpgrade(socket, '403 Forbidden');
      if (!browser) return refuseUpgrade(socket, '401 Unauthorized');
      if (target?.path !== '/v2/ws') return refuseUpgrade(socket, '404 Not Found');
      const backend = await backendByRoute(target.route);
      if (socket.destroyed) return;
      socket.off('error', ignore);
      sockets.handleUpgrade(request, socket, head, (client) => relay(client, browser.id, backend.id, new URLSearchParams(target.query), () => signedIn(request) !== null));
    })().catch((error: unknown) => {
      if (error instanceof HttpError) refuseUpgrade(socket, `${error.status} Refused`);
      else {
        log('error', 'webAccess.upgrade.error', { error: error instanceof Error ? error.message : String(error) });
        socket.destroy();
      }
    });
  });

  function relay(client: WebSocket, browserId: string, backendId: string, query: URLSearchParams, stillSignedIn: () => boolean): void {
    let upstream: SecureSocket | null = null;
    let queued: string[] | null = [];
    let ended = false;
    let alive = true;
    const end = (code: number, reason: string) => {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      release();
      upstream?.close(1000);
      client.close(sendableCloseCode(code), Buffer.byteLength(reason) <= 120 ? reason : '');
      // One that never answers the close handshake is cut.
      setTimeout(() => client.terminate(), 5_000).unref();
    };
    const release = track(browserId, () => {
      end(4401, 'signed out');
      client.terminate();
    });
    const heartbeat = setInterval(() => {
      if (!alive) {
        end(1001, '');
        client.terminate();
      } else if (!stillSignedIn()) end(4401, 'signed out');
      else {
        alive = false;
        client.ping();
      }
    }, HEARTBEAT_MS);
    heartbeat.unref();
    const forward = (text: string) => {
      try {
        upstream!.send(text);
      } catch (error) {
        log('warn', 'webAccess.socket.sendFailed', { error: error instanceof Error ? error.message : String(error) });
        end(1011, '');
      }
    };
    client.on('pong', () => { alive = true; });
    client.on('error', () => end(1011, ''));
    client.on('close', () => end(1000, ''));
    client.on('message', (data, isBinary) => {
      if (ended) return;
      alive = true;
      if (isBinary) return end(1003, 'text only');
      const frame = parseFrame(data.toString());
      if (!frame || !allowsCommand(frame.type)) {
        client.send(JSON.stringify({
          ...(typeof frame?.id === 'string' ? { id: frame.id } : {}),
          type: 'server.error',
          payload: { code: 'WEB_ACCESS_DENIED', message: 'This command is not open to browsers.' },
        }));
        return;
      }
      // Re-serialized, so the backend reads exactly what was checked (a
      // duplicated "type" key could mean something else to its parser).
      const checked = JSON.stringify(frame);
      if (!queued) forward(checked);
      else if (queued.length < MAX_QUEUED_FRAMES) queued.push(checked);
      else end(1013, 'backend is not ready');
    });
    options.transport(backendId).then((transport) => {
      // Signed out while the upgrade was being answered.
      if (!stillSignedIn()) end(4401, 'signed out');
      if (ended) return;
      const historyEncryption = query.get('historyEncryption');
      upstream = transport.openSocket({
        query: historyEncryption ? { historyEncryption } : {},
        onOpen: () => {
          const waiting = queued ?? [];
          queued = null;
          for (const text of waiting) if (!ended) forward(text);
        },
        onMessage: (text) => {
          if (ended) return;
          client.send(text);
          if (client.bufferedAmount > MAX_BUFFERED) {
            end(1013, 'too slow');
            client.terminate();
          }
        },
        onError: (error) => log('warn', 'webAccess.socket.error', { error: error instanceof Error ? error.message : String(error) }),
        onClose: ({ code, reason }) => end(code, reason),
      });
    }).catch((error: unknown) => {
      log('warn', 'webAccess.socket.failed', { error: error instanceof Error ? error.message : String(error) });
      end(1011, 'backend is not reachable');
    });
  }

  const sweeper = setInterval(() => auth.sweep(), 5_000);
  sweeper.unref();

  return {
    disconnect,
    listen: (port) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject);
        server.on('error', (error) => log('error', 'webAccess.server.error', { error: error.message }));
        resolve();
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(sweeper);
      for (const browserId of [...open.keys()]) disconnect(browserId);
      sockets.close();
      server.close(() => resolve());
      for (const socket of connections) socket.destroy();
    }),
  };
}
