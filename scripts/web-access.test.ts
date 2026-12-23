import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import type { SecureTransport } from '@todex/protocol/secureTransport';
import { REQUEST_MS, SESSION_MS, WebAccessAuth, type BrowserRecord, type LoginRequest, type LoginResult } from '../src/main/webAccess/auth.ts';
import { createTlsIdentity, isUsableTlsIdentity } from '../src/main/webAccess/certificate.ts';
import { isAllowedHost, isLocalNetworkAddress, lanAddresses } from '../src/main/webAccess/network.ts';
import { allowsCommand, allowsRequest, normalizeGrants, type WebGrant } from '../src/main/webAccess/policy.ts';
import { browserName, createWebAccessServer, type WebAccessServer } from '../src/main/webAccess/server.ts';

// ---- policy ---------------------------------------------------------------

test('without grants a browser can work but not change settings', () => {
  for (const [method, path] of [
    ['GET', '/health'], ['GET', '/v2/version'], ['GET', '/v2/providers'], ['GET', '/v2/ssh/hosts'],
    ['GET', '/v2/catalog/mcp'], ['POST', '/v2/conversations'], ['DELETE', '/v2/conversations/abc'], ['GET', '/v2/workspaces'],
    ['PUT', '/v2/uploads'], ['POST', '/v2/transcriptions'], ['PUT', '/v2/kanban/tasks'],
  ]) assert.ok(allowsRequest(method, path, []), `${method} ${path}`);
  for (const [method, path] of [
    ['POST', '/v2/uploads/link'], ['PUT', '/v2/transcription/settings'], ['POST', '/v2/ssh/hosts'], ['DELETE', '/v2/ssh/hosts/a'],
    ['PUT', '/v2/agent-calling'], ['GET', '/v2/api-keys'], ['GET', '/v2/agent-providers'], ['POST', '/v2/history/cleanup'],
    ['GET', '/v2/pairing'], ['POST', '/v2/transport/sealed'], ['GET', '/v2/local-admin/status'], ['POST', '/v2/browser/proxy'], ['GET', '/v2/made-up'],
    ['GET', '/v2/catalog/mcp/some-id'], ['POST', '/v2/catalog/mcp'],
  ]) assert.ok(!allowsRequest(method, path, []), `${method} ${path}`);
});

test('each grant opens its own settings only, and never the provider key export', () => {
  const all = normalizeGrants(['cli', 'ssh', 'agent-tools', 'agent-calling', 'smart-voice', 'history-cleanup', 'made-up']);
  assert.equal(all.length, 6);
  assert.ok(allowsRequest('POST', '/v2/ssh/hosts', ['ssh']));
  assert.ok(!allowsRequest('PUT', '/v2/agent-calling', ['ssh']));
  assert.ok(allowsRequest('PUT', '/v2/transcription/settings', ['smart-voice']));
  assert.ok(allowsRequest('GET', '/v2/agent-providers/x', ['cli']));
  for (const method of ['GET', 'POST']) assert.ok(!allowsRequest(method, '/v2/agent-providers/x/export', all));
  assert.ok(!allowsRequest('GET', '/v2/agent-providers/x/%65xport', all));
  assert.ok(!allowsRequest('POST', '/v2/pairing/requests', all));
});

test('paths another parser could read differently are refused', () => {
  for (const path of ['/v2/conversations/../ssh/hosts', '/v2/conversations/%2e%2e/ssh', '/v2/conversations//x', '/v2/conversations/a%2Fb', '/v2/conversations/a%5cb', '/v2/conversations/%00', '/v2/conversations/%zz', '/v2/%63onversations', 'v2/conversations', '/v2/conversations\\x']) {
    assert.ok(!allowsRequest('GET', path, []), path);
  }
});

test('commands that change who can read the history are refused', () => {
  for (const type of ['server.ping', 'conversation.prompt', 'terminal.start', 'history.encryption.get', 'history.keys.wraps']) assert.ok(allowsCommand(type), type);
  for (const type of ['history.recipient.register', 'history.recovery.set', 'history.grant.fulfill', 'mesh.node.get', 'device.revoke', undefined, 3]) assert.ok(!allowsCommand(type), String(type));
});

// ---- network --------------------------------------------------------------

test('only LAN and loopback peers and hosts count', () => {
  for (const address of ['127.0.0.1', '10.0.0.4', '172.16.0.1', '172.31.255.1', '192.168.1.2', '::ffff:192.168.1.2', '169.254.1.1']) assert.ok(isLocalNetworkAddress(address), address);
  for (const address of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.64.0.1', '1.2.3', '', undefined, '2001:db8::1', '192.168.1.999']) assert.ok(!isLocalNetworkAddress(address), String(address));
  for (const host of ['192.168.1.2:7360', 'localhost', 'my-mac.local:7360']) assert.ok(isAllowedHost(host), host);
  for (const host of ['evil.example:7360', '192.168.1.2.evil.example', 'a.b.local', '', undefined, 'user@192.168.1.2']) assert.ok(!isAllowedHost(host), String(host));
});

test('physical interfaces are offered before virtual ones', () => {
  const item = (address: string) => ({ address, family: 'IPv4' as const, internal: false, netmask: '', mac: '', cidr: null });
  assert.deepEqual(lanAddresses({ docker0: [item('172.17.0.1')], en0: [item('192.168.1.5')], en1: [item('8.8.8.8')], en2: [item('169.254.3.3')] }), ['192.168.1.5', '172.17.0.1']);
});

// ---- auth -----------------------------------------------------------------

function authFixture() {
  let now = 1_000_000;
  let browsers: BrowserRecord[] = [];
  let requests: LoginRequest[] = [];
  const signedOut: string[] = [];
  const auth = new WebAccessAuth({
    load: () => browsers,
    save: (next) => { browsers = next; },
    onRequests: (next) => { requests = next; },
    onSignedOut: (id) => signedOut.push(id),
    now: () => now,
  });
  const requestAccess = (over: Partial<Parameters<WebAccessAuth['requestAccess']>[0]> = {}) =>
    auth.requestAccess({ name: 'Safari · iPhone', address: '192.168.1.9', ...over });
  return {
    auth,
    requestAccess,
    signedOut,
    requests: () => requests,
    browsers: () => browsers,
    setBrowsers: (next: BrowserRecord[]) => { browsers = next; },
    advance: (ms: number) => { now += ms; },
  };
}
const pending = (result: LoginResult) => {
  assert.equal(result.status, 'pending');
  return result as Extract<LoginResult, { status: 'pending' }>;
};
function approve(fixture: ReturnType<typeof authFixture>, over: Partial<Parameters<WebAccessAuth['requestAccess']>[0]> = {}) {
  const { requestToken } = pending(fixture.requestAccess(over));
  assert.equal(fixture.auth.decide(fixture.requests()[0].id, true), true);
  const result = fixture.auth.poll(requestToken);
  assert.equal(result.status, 'ok');
  return (result as Extract<typeof result, { status: 'ok' }>).signIn;
}

test('a new browser is let in only after the user allows it', () => {
  const fixture = authFixture();
  const request = pending(fixture.requestAccess());
  assert.equal(fixture.requests()[0].matchCode, request.matchCode);
  assert.equal(fixture.auth.poll(request.requestToken).status, 'pending');
  assert.equal(fixture.auth.poll(`${request.requestToken}x`).status, 'expired');
  assert.equal(fixture.browsers().length, 0);
  fixture.auth.decide(fixture.requests()[0].id, true);
  const result = fixture.auth.poll(request.requestToken);
  assert.equal(result.status, 'ok');
  assert.equal(fixture.auth.poll(request.requestToken).status, 'expired', 'the answer is given once');
  assert.ok(!JSON.stringify(fixture.browsers()).includes((result as { signIn: { sessionToken: string } }).signIn.sessionToken.split('.')[1]), 'only hashes are kept');
});

test('a denied, cancelled, expired or abandoned request lets nobody in', () => {
  const fixture = authFixture();
  const denied = pending(fixture.requestAccess());
  fixture.auth.decide(fixture.requests()[0].id, false);
  assert.equal(fixture.auth.poll(denied.requestToken).status, 'rejected');
  const cancelled = pending(fixture.requestAccess());
  fixture.auth.cancel(cancelled.requestToken);
  assert.equal(fixture.requests().length, 0);
  const expired = pending(fixture.requestAccess());
  const { id } = fixture.requests()[0];
  for (let waited = 0; waited < REQUEST_MS; waited += 10_000) {
    fixture.auth.poll(expired.requestToken);
    fixture.advance(10_000);
  }
  assert.equal(fixture.auth.decide(id, true), false);
  assert.equal(fixture.auth.poll(expired.requestToken).status, 'expired');
  const abandoned = pending(fixture.requestAccess());
  fixture.advance(21_000);
  fixture.auth.sweep();
  assert.equal(fixture.requests().length, 0);
  assert.equal(fixture.auth.poll(abandoned.requestToken).status, 'expired');
  assert.equal(fixture.browsers().length, 0);
});

test('an approved browser expires after 7 fixed days, is pruned, and must request approval again', () => {
  const fixture = authFixture();
  const signIn = approve(fixture);
  assert.ok(fixture.auth.session(signIn.sessionToken));
  fixture.advance(SESSION_MS - 1_000);
  assert.ok(fixture.auth.session(signIn.sessionToken));
  fixture.advance(2_000);
  assert.equal(fixture.auth.session(signIn.sessionToken), null);
  fixture.auth.sweep();
  assert.equal(fixture.browsers().length, 0);
  assert.deepEqual(fixture.signedOut, [signIn.browserId]);
  assert.equal(fixture.requestAccess().status, 'pending');
  const second = approve(fixture);
  fixture.auth.remove(second.browserId);
  assert.deepEqual(fixture.signedOut, [signIn.browserId, second.browserId]);
  assert.equal(fixture.auth.session(second.sessionToken), null);
});

test('legacy tokenHash is stripped when saving browsers', () => {
  const fixture = authFixture();
  const legacy = {
    id: 'old',
    name: 'Legacy',
    address: '192.168.1.50',
    approvedAt: 1_000_000,
    lastSeenAt: 1_000_000,
    tokenHash: 'legacy-hash',
    sessionHash: 'session-hash',
    sessionExpiresAt: 1_000_000 + SESSION_MS,
  } as BrowserRecord & { tokenHash: string };
  fixture.setBrowsers([legacy]);
  approve(fixture);
  assert.equal(fixture.browsers().length, 2);
  assert.ok(!('tokenHash' in fixture.browsers().find((item) => item.id === 'old')!));
});

test('denials and repeated requests are rate limited per address and cleared on approval', () => {
  const fixture = authFixture();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const req = pending(fixture.requestAccess());
    assert.equal(fixture.auth.decide(fixture.requests()[0].id, false), true);
    assert.equal(fixture.auth.poll(req.requestToken).status, 'rejected');
  }
  assert.equal(fixture.requestAccess().status, 'limited');
  assert.equal(fixture.requestAccess({ address: '192.168.1.10' }).status, 'pending');
  fixture.advance(10 * 60_000);
  assert.equal(fixture.requestAccess().status, 'pending');
  fixture.auth.clearRequests();

  // Request + cancel spam is capped at 5 attempts per 10 minutes per IP.
  const spammer = '192.168.1.20';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const req = pending(fixture.requestAccess({ address: spammer }));
    fixture.auth.cancel(req.requestToken);
  }
  assert.equal(fixture.requestAccess({ address: spammer }).status, 'limited');
  fixture.advance(10 * 60_000);

  // Two denials then an approval resets the counters for that address.
  const forgiving = '192.168.1.21';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const req = pending(fixture.requestAccess({ address: forgiving }));
    fixture.auth.decide(fixture.requests()[0].id, false);
    fixture.auth.poll(req.requestToken);
  }
  approve(fixture, { address: forgiving });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const req = pending(fixture.requestAccess({ address: forgiving }));
    fixture.auth.cancel(req.requestToken);
  }
  assert.equal(fixture.requestAccess({ address: forgiving }).status, 'limited');
});

test('global pending queue is capped at 5 concurrent requests', () => {
  const fixture = authFixture();
  for (let i = 0; i < 5; i += 1) {
    assert.equal(fixture.requestAccess({ address: `192.168.1.${30 + i}` }).status, 'pending');
  }
  assert.equal(fixture.requestAccess({ address: '192.168.1.99' }).status, 'busy');
  // Replacing an existing pending request from the same address still succeeds.
  assert.equal(fixture.requestAccess({ address: '192.168.1.30' }).status, 'pending');
});

// ---- server ---------------------------------------------------------------

const root = mkdtempSync(join(tmpdir(), 'todex-web-access-'));
const seen: { method: string; path: string; query?: string; headers: Record<string, string>; body: string }[] = [];
const upstreamFrames: string[] = [];
let grants: WebGrant[] = [];
let browsers: BrowserRecord[] = [];
let requests: LoginRequest[] = [];
let server: WebAccessServer;
let port = 0;

const transport = {
  fetchStream: async (request: { method: string; path: string; query?: string; headers: Record<string, string>; body: Uint8Array }) => {
    seen.push({ method: request.method, path: request.path, query: request.query, headers: request.headers, body: Buffer.from(request.body).toString() });
    return {
      status: 200,
      headers: { 'content-type': 'text/html', 'set-cookie': 'x=1', 'access-control-allow-origin': '*', etag: '"1"' },
      body: (async function* () { yield Buffer.from('<b>'); yield Buffer.from('hi'); })(),
    };
  },
  openSocket: (handlers: { onOpen: () => void; onMessage: (text: string) => void; onClose: (event: { code: number; reason: string }) => void }) => {
    setTimeout(handlers.onOpen, 20);
    return {
      send: (text: string) => { upstreamFrames.push(text); handlers.onMessage(`echo ${text}`); },
      close: () => undefined,
    };
  },
} as unknown as SecureTransport;

const auth = new WebAccessAuth({
  load: () => browsers,
  save: (next) => { browsers = next; },
  onRequests: (next) => { requests = next; },
  onSignedOut: (id) => server.disconnect(id),
});

before(async () => {
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<html><head></head></html>');
  writeFileSync(join(root, 'assets', 'app-1.js'), 'export {}');
  writeFileSync(join(root, '..', 'todex-web-access-secret.txt'), 'secret');
  port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const found = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(found));
    });
  });
  const tls = await createTlsIdentity(['192.168.1.5'], 'My-Mac.local');
  assert.ok(isUsableTlsIdentity(tls));
  server = createWebAccessServer({
    tls, root, auth, grants: () => grants,
    backends: async () => [{ id: 'default-backend', route: 'web-1', name: 'Mac' }],
    transport: async () => transport,
    historyKey: async () => 'seed',
    preferences: () => ({ theme: 1 }),
    log: () => undefined,
  });
  await server.listen(port);
});
after(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(join(root, '..', 'todex-web-access-secret.txt'), { force: true });
});

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: any };
function call(method: string, path: string, { body, cookie, headers = {} }: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = httpsRequest({
      host: '127.0.0.1', port, method, path, rejectUnauthorized: false, agent: false,
      headers: { origin: `https://127.0.0.1:${port}`, ...(cookie ? { cookie } : {}), ...headers },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json: unknown = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: response.statusCode!, headers: response.headers, text, json });
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const jar = (answer: Answer) => (answer.headers['set-cookie'] as string[]).map((item) => item.split(';')[0]).filter((item) => !item.endsWith('=')).join('; ');
async function signIn(): Promise<string> {
  const waiting = await call('POST', '/api/login', { body: {} });
  assert.equal(waiting.json.status, 'pending');
  auth.decide(requests[0].id, true);
  const done = await call('POST', '/api/login/poll', { body: {}, cookie: jar(waiting) });
  assert.equal(done.json.status, 'ok');
  const setCookies = done.headers['set-cookie'] as string[];
  for (const item of setCookies) assert.match(item, /HttpOnly; Secure; SameSite=Strict/);
  assert.ok(setCookies.some((item) => item.startsWith('todex_web_session=') && !item.startsWith('todex_web_session=;')));
  assert.ok(setCookies.some((item) => item.startsWith('todex_web_browser=;') && /Max-Age=0/.test(item)));
  assert.ok(setCookies.some((item) => item.startsWith('todex_web_request=;') && /Max-Age=0/.test(item)));
  return jar(done);
}

test('the page is served marked, and nothing outside the build is', async () => {
  const page = await call('GET', '/');
  assert.match(page.text, /<meta name="todex-web-access"/);
  assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal((await call('GET', '/assets/app-1.js')).status, 200);
  for (const path of ['/../todex-web-access-secret.txt', '/%2e%2e/todex-web-access-secret.txt', '/assets/../../todex-web-access-secret.txt', '/assets/..%2f..%2ftodex-web-access-secret.txt', '/missing.js']) {
    assert.equal((await call('GET', path)).status, 404, path);
  }
  assert.equal((await call('GET', '/', { headers: { host: 'evil.example' } })).status, 421);
});

test('nothing but the sign-in answers without a session', async () => {
  for (const [method, path] of [['GET', '/api/session'], ['GET', '/api/history-key?backend=default-backend'], ['GET', '/backend/web-1/v2/version'], ['GET', '/backend/web-1/v2/transport-policy']]) {
    assert.equal((await call(method, path)).status, 401, path);
  }
  assert.equal((await call('POST', '/api/login', { body: {}, headers: { origin: 'https://127.0.0.1:1' } })).status, 403);
  assert.equal(seen.length, 0);
});

test('a signed-in browser requesting access again succeeds immediately without prompting', async () => {
  const cookie = await signIn();
  const before = requests.length;
  const repeat = await call('POST', '/api/login', { body: {}, cookie });
  assert.equal(repeat.status, 200);
  assert.deepEqual(repeat.json, { status: 'ok' });
  assert.equal(requests.length, before);
  for (const browser of [...browsers]) auth.remove(browser.id);
});

test('a signed-in browser reaches what is allowed, stripped of its cookies', async () => {
  const cookie = await signIn();
  const session = await call('GET', '/api/session', { cookie });
  assert.deepEqual(session.json.backends, [{ id: 'default-backend', route: 'web-1', name: 'Mac' }]);
  assert.equal((await call('GET', '/api/history-key?backend=default-backend', { cookie })).json.key, 'seed');
  assert.equal((await call('GET', '/api/history-key?backend=other', { cookie })).status, 404);

  const answer = await call('PUT', '/backend/web-1/v2/uploads?name=a%20b', { cookie, body: { a: 1 }, headers: { 'content-type': 'application/json', 'x-todex-device': 'forged', authorization: 'x' } });
  assert.equal(answer.text, '<b>hi');
  assert.match(String(answer.headers['content-security-policy']), /sandbox/);
  assert.equal(answer.headers['set-cookie'], undefined);
  assert.equal(answer.headers['access-control-allow-origin'], undefined);
  assert.deepEqual(seen.at(-1), { method: 'PUT', path: '/v2/uploads', query: 'name=a%20b', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });

  const before = seen.length;
  const refused = await call('PUT', '/backend/web-1/v2/agent-calling', { cookie, body: {} });
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, 'WEB_ACCESS_DENIED');
  assert.equal((await call('GET', '/backend/web-2/v2/version', { cookie })).status, 404);
  assert.equal((await call('POST', '/backend/web-1/v2/conversations', { cookie, body: {}, headers: { origin: 'https://127.0.0.1:1' } })).status, 403);
  assert.equal((await call('GET', '/backend/web-1/v2/version', { cookie, headers: { 'sec-fetch-site': 'same-site' } })).status, 403);
  assert.equal(seen.length, before);
  grants = ['agent-calling'];
  assert.equal((await call('PUT', '/backend/web-1/v2/agent-calling', { cookie, body: {} })).status, 200);
  grants = [];
  assert.equal((await call('PUT', '/backend/web-1/v2/agent-calling', { cookie, body: {} })).status, 403);
});

function connect(cookie: string, origin = `https://127.0.0.1:${port}`): WebSocket {
  return new WebSocket(`wss://127.0.0.1:${port}/backend/web-1/v2/ws`, { rejectUnauthorized: false, origin, headers: cookie ? { cookie } : {} });
}
const failure = (socket: WebSocket) => new Promise<string>((resolve) => socket.on('error', (error) => resolve(error.message)));

test('the socket relays allowed commands, refuses others, and is cut on removal', async () => {
  const cookie = await signIn();
  assert.match(await failure(connect('')), /401/);
  assert.match(await failure(connect(cookie, 'https://evil.example')), /403/);
  const socket = connect(cookie);
  const messages: string[] = [];
  socket.on('message', (data) => messages.push(data.toString()));
  await new Promise((resolve) => socket.on('open', resolve));
  // Sent before the backend's side is open: queued, in order.
  socket.send('{"id":"1","type":"mesh.node.get","type":"server.ping"}');
  socket.send('{"id":"2","type":"server.ping","type":"history.recipient.register"}');
  socket.send('{"id":"3","type":"conversation.prompt"}');
  await new Promise<void>((resolve) => { const wait = () => (messages.length >= 3 ? resolve() : setTimeout(wait, 10)); wait(); });
  assert.deepEqual(upstreamFrames, ['{"id":"1","type":"server.ping"}', '{"id":"3","type":"conversation.prompt"}']);
  assert.equal(JSON.parse(messages[0]).payload.code, 'WEB_ACCESS_DENIED');
  assert.equal(JSON.parse(messages[0]).id, '2');
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  auth.remove(browsers.at(-1)!.id);
  for (const browser of [...browsers]) auth.remove(browser.id);
  assert.ok([4401, 1006].includes(await closed));
  assert.equal((await call('GET', '/api/session', { cookie })).status, 401);
});

test('a busy port is an error, not another port', async () => {
  const other = createWebAccessServer({
    tls: await createTlsIdentity([], 'x'), root, auth, grants: () => [], backends: async () => [], transport: async () => transport,
    historyKey: async () => null, preferences: () => ({}), log: () => undefined,
  });
  await assert.rejects(other.listen(port), { code: 'EADDRINUSE' });
  await other.close();
});

test('browser names come from the user agent', () => {
  assert.equal(browserName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari · iPhone');
  assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537 Edg/140.0'), 'Edge · Windows');
  assert.equal(browserName(undefined), 'Browser');
});
