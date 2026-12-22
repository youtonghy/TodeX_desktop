import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Who may use web access. A browser signs in with the access code; the first
 * time, the user also has to allow it on this desktop (both sides show the
 * same match code). An allowed browser keeps a token, so once its sign-in
 * expires it needs only the access code again, until it is removed.
 */

export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const REQUEST_MS = 3 * 60 * 1000;
/** A waiting browser polls every few seconds; one that stopped has left. */
const REQUEST_IDLE_MS = 20 * 1000;
const MAX_REQUESTS = 5;
const MAX_BROWSERS = 50;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const SEEN_INTERVAL_MS = 60 * 1000;
/** No 0/O, 1/I/L: the code is read off one screen and typed on another. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Persisted; tokens only as hashes. */
export type BrowserRecord = {
  id: string;
  name: string;
  address: string;
  approvedAt: number;
  lastSeenAt: number;
  tokenHash: string;
  sessionHash: string;
  sessionExpiresAt: number;
};

export type LoginRequest = { id: string; matchCode: string; name: string; address: string; expiresAt: number };
type PendingRequest = LoginRequest & { secretHash: string; polledAt: number; state: 'pending' | 'approved' | 'rejected' };

export type SignIn = { browserId: string; browserToken: string; sessionToken: string };
export type LoginResult =
  | { status: 'ok'; signIn: SignIn }
  | { status: 'pending'; requestToken: string; matchCode: string; expiresAt: number }
  | { status: 'denied' }
  | { status: 'limited'; retryAfterMs: number }
  | { status: 'busy' };
export type PollResult = { status: 'pending' } | { status: 'ok'; signIn: SignIn } | { status: 'rejected' } | { status: 'expired' };

export type AuthOptions = {
  code: () => string;
  load: () => BrowserRecord[];
  save: (browsers: BrowserRecord[]) => void;
  /** The waiting requests changed. */
  onRequests: (requests: LoginRequest[]) => void;
  /** These browsers may no longer use what they have open. */
  onSignedOut: (browserId: string) => void;
  now?: () => number;
};

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const token = () => randomBytes(32).toString('base64url');

function sameText(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export function generateAccessCode(): string {
  const chars = Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}

const normalizeCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, '');

/** `<id>.<secret>` as the cookies carry it. */
function splitToken(value: string | undefined): [string, string] | null {
  const at = value?.indexOf('.') ?? -1;
  return value && at > 0 ? [value.slice(0, at), value.slice(at + 1)] : null;
}

export class WebAccessAuth {
  private readonly requests = new Map<string, PendingRequest>();
  private readonly failures = new Map<string, number[]>();
  private readonly options: AuthOptions;
  private readonly now: () => number;

  constructor(options: AuthOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  login(input: { code: string; browserToken?: string; name: string; address: string }): LoginResult {
    this.sweep();
    const recent = (this.failures.get(input.address) ?? []).filter((at) => this.now() - at < FAILURE_WINDOW_MS);
    if (recent.length >= MAX_FAILURES) return { status: 'limited', retryAfterMs: recent[0] + FAILURE_WINDOW_MS - this.now() };
    const expected = normalizeCode(this.options.code());
    if (!expected || !sameText(normalizeCode(input.code), expected)) {
      this.fail(input.address);
      return { status: 'denied' };
    }
    const known = this.browserFor(input.browserToken);
    if (known) {
      this.failures.delete(input.address);
      const sessionToken = token();
      this.update(known.id, {
        address: input.address, name: input.name, lastSeenAt: this.now(),
        sessionHash: hash(sessionToken), sessionExpiresAt: this.now() + SESSION_MS,
      });
      return { status: 'ok', signIn: { browserId: known.id, browserToken: input.browserToken!, sessionToken: `${known.id}.${sessionToken}` } };
    }
    // Asking again from the same address replaces its earlier request.
    for (const [id, request] of this.requests) if (request.address === input.address) this.requests.delete(id);
    if (this.requests.size >= MAX_REQUESTS) return { status: 'busy' };
    const id = randomBytes(9).toString('base64url');
    const secret = token();
    const request: PendingRequest = {
      id,
      matchCode: String(randomInt(1_000_000)).padStart(6, '0'),
      name: input.name,
      address: input.address,
      expiresAt: this.now() + REQUEST_MS,
      secretHash: hash(secret),
      polledAt: this.now(),
      state: 'pending',
    };
    this.requests.set(id, request);
    this.announce();
    return { status: 'pending', requestToken: `${id}.${secret}`, matchCode: request.matchCode, expiresAt: request.expiresAt };
  }

  /** The waiting browser asks whether the user has answered. */
  poll(requestToken: string | undefined): PollResult {
    this.sweep();
    const parts = splitToken(requestToken);
    const request = parts ? this.requests.get(parts[0]) : undefined;
    if (!parts || !request || !sameText(hash(parts[1]), request.secretHash)) return { status: 'expired' };
    request.polledAt = this.now();
    if (request.state === 'pending') return { status: 'pending' };
    this.requests.delete(request.id);
    if (request.state === 'rejected') return { status: 'rejected' };
    this.failures.delete(request.address);
    const browserId = randomBytes(9).toString('base64url');
    const browserSecret = token();
    const sessionSecret = token();
    const record: BrowserRecord = {
      id: browserId,
      name: request.name,
      address: request.address,
      approvedAt: this.now(),
      lastSeenAt: this.now(),
      tokenHash: hash(browserSecret),
      sessionHash: hash(sessionSecret),
      sessionExpiresAt: this.now() + SESSION_MS,
    };
    const browsers = [...this.options.load(), record].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    for (const dropped of browsers.slice(MAX_BROWSERS)) this.options.onSignedOut(dropped.id);
    this.options.save(browsers.slice(0, MAX_BROWSERS));
    return { status: 'ok', signIn: { browserId, browserToken: `${browserId}.${browserSecret}`, sessionToken: `${browserId}.${sessionSecret}` } };
  }

  cancel(requestToken: string | undefined): void {
    const parts = splitToken(requestToken);
    const request = parts ? this.requests.get(parts[0]) : undefined;
    if (!parts || !request || !sameText(hash(parts[1]), request.secretHash)) return;
    this.requests.delete(request.id);
    this.announce();
  }

  /** The user's answer on this desktop. False when the request is gone. */
  decide(requestId: string, approved: boolean): boolean {
    this.sweep();
    const request = this.requests.get(requestId);
    if (!request || request.state !== 'pending') return false;
    request.state = approved ? 'approved' : 'rejected';
    if (!approved) this.fail(request.address);
    this.announce();
    return true;
  }

  /** The signed-in browser a session cookie stands for. */
  session(sessionToken: string | undefined): BrowserRecord | null {
    const parts = splitToken(sessionToken);
    const record = parts ? this.options.load().find((item) => item.id === parts[0]) : undefined;
    if (!parts || !record?.sessionHash || record.sessionExpiresAt <= this.now()) return null;
    if (!sameText(hash(parts[1]), record.sessionHash)) return null;
    if (this.now() - record.lastSeenAt > SEEN_INTERVAL_MS) this.update(record.id, { lastSeenAt: this.now() });
    return record;
  }

  /** Ends the sign-in and forgets the browser: it must be allowed again. */
  remove(browserId: string): void {
    this.options.save(this.options.load().filter((item) => item.id !== browserId));
    this.options.onSignedOut(browserId);
  }

  /** Ends every sign-in (the access code changed); browsers stay allowed. */
  signOutAll(): void {
    const browsers = this.options.load();
    this.options.save(browsers.map((item) => ({ ...item, sessionHash: '', sessionExpiresAt: 0 })));
    for (const item of browsers) this.options.onSignedOut(item.id);
  }

  pending(): LoginRequest[] {
    this.sweep(false);
    return [...this.requests.values()].filter((item) => item.state === 'pending')
      .map(({ id, matchCode, name, address, expiresAt }) => ({ id, matchCode, name, address, expiresAt }));
  }

  clearRequests(): void {
    if (!this.requests.size) return;
    this.requests.clear();
    this.announce();
  }

  /** Drops requests that expired or whose browser left. */
  sweep(announce = true): void {
    let dropped = false;
    for (const [id, request] of this.requests) {
      if (request.expiresAt > this.now() && this.now() - request.polledAt <= REQUEST_IDLE_MS) continue;
      this.requests.delete(id);
      dropped = true;
    }
    for (const [address, times] of this.failures) {
      if (times.every((at) => this.now() - at >= FAILURE_WINDOW_MS)) this.failures.delete(address);
    }
    if (dropped && announce) this.announce();
  }

  private browserFor(browserToken: string | undefined): BrowserRecord | null {
    const parts = splitToken(browserToken);
    const record = parts ? this.options.load().find((item) => item.id === parts[0]) : undefined;
    return parts && record && sameText(hash(parts[1]), record.tokenHash) ? record : null;
  }

  private update(id: string, patch: Partial<BrowserRecord>): void {
    this.options.save(this.options.load().map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  private fail(address: string): void {
    this.failures.set(address, [...(this.failures.get(address) ?? []), this.now()].slice(-MAX_FAILURES));
  }

  private announce(): void {
    this.options.onRequests(this.pending());
  }
}
