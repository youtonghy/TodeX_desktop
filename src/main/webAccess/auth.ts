import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Who may use web access. A browser requests authorization from this desktop
 * and waits for the user to allow it (both sides display the same passive
 * match code). An approved browser receives a fixed 7-day session; once it
 * expires or is removed, the browser has to request authorization again.
 */

export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const REQUEST_MS = 3 * 60 * 1000;
/** A waiting browser polls every few seconds; one that stopped has left. */
const REQUEST_IDLE_MS = 20 * 1000;
const MAX_REQUESTS = 5;
const MAX_BROWSERS = 50;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_DENIALS = 3;
const MAX_REQUESTS_PER_IP = 5;
const SEEN_INTERVAL_MS = 60 * 1000;

/** Persisted; tokens only as hashes. */
export type BrowserRecord = {
  id: string;
  name: string;
  address: string;
  approvedAt: number;
  lastSeenAt: number;
  sessionHash: string;
  sessionExpiresAt: number;
};

export type LoginRequest = { id: string; matchCode: string; name: string; address: string; expiresAt: number };
type PendingRequest = LoginRequest & { secretHash: string; polledAt: number; state: 'pending' | 'approved' | 'rejected' };

export type SignIn = { browserId: string; sessionToken: string };
export type LoginResult =
  | { status: 'pending'; requestToken: string; matchCode: string; expiresAt: number }
  | { status: 'limited'; retryAfterMs: number }
  | { status: 'busy' };
export type PollResult = { status: 'pending' } | { status: 'ok'; signIn: SignIn } | { status: 'rejected' } | { status: 'expired' };

export type AuthOptions = {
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

function stripLegacy({ id, name, address, approvedAt, lastSeenAt, sessionHash, sessionExpiresAt }: BrowserRecord): BrowserRecord {
  return { id, name, address, approvedAt, lastSeenAt, sessionHash, sessionExpiresAt };
}

/** `<id>.<secret>` as the cookies carry it. */
function splitToken(value: string | undefined): [string, string] | null {
  const at = value?.indexOf('.') ?? -1;
  return value && at > 0 ? [value.slice(0, at), value.slice(at + 1)] : null;
}

export class WebAccessAuth {
  private readonly requests = new Map<string, PendingRequest>();
  private readonly denials = new Map<string, number[]>();
  private readonly attempts = new Map<string, number[]>();
  private readonly options: AuthOptions;
  private readonly now: () => number;

  constructor(options: AuthOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  requestAccess(input: { name: string; address: string }): LoginResult {
    this.sweep();
    const recentDenials = (this.denials.get(input.address) ?? []).filter((at) => this.now() - at < RATE_WINDOW_MS);
    if (recentDenials.length >= MAX_DENIALS) {
      return { status: 'limited', retryAfterMs: recentDenials[0] + RATE_WINDOW_MS - this.now() };
    }
    const recentAttempts = (this.attempts.get(input.address) ?? []).filter((at) => this.now() - at < RATE_WINDOW_MS);
    if (recentAttempts.length >= MAX_REQUESTS_PER_IP) {
      return { status: 'limited', retryAfterMs: recentAttempts[0] + RATE_WINDOW_MS - this.now() };
    }
    // Asking again from the same address replaces its earlier request.
    for (const [id, request] of this.requests) if (request.address === input.address) this.requests.delete(id);
    if (this.requests.size >= MAX_REQUESTS) return { status: 'busy' };
    this.attempts.set(input.address, [...recentAttempts, this.now()].slice(-MAX_REQUESTS_PER_IP));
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
    this.denials.delete(request.address);
    this.attempts.delete(request.address);
    const browserId = randomBytes(9).toString('base64url');
    const sessionSecret = token();
    const record: BrowserRecord = {
      id: browserId,
      name: request.name,
      address: request.address,
      approvedAt: this.now(),
      lastSeenAt: this.now(),
      sessionHash: hash(sessionSecret),
      sessionExpiresAt: this.now() + SESSION_MS,
    };
    const active = this.options.load().filter((item) => this.isActive(item)).map(stripLegacy);
    const browsers = [...active, record].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    for (const dropped of browsers.slice(MAX_BROWSERS)) this.options.onSignedOut(dropped.id);
    this.options.save(browsers.slice(0, MAX_BROWSERS));
    return { status: 'ok', signIn: { browserId, sessionToken: `${browserId}.${sessionSecret}` } };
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
    if (approved) {
      this.denials.delete(request.address);
      this.attempts.delete(request.address);
    } else {
      this.recordDenial(request.address);
    }
    this.announce();
    return true;
  }

  /** The signed-in browser a session cookie stands for. */
  session(sessionToken: string | undefined): BrowserRecord | null {
    const parts = splitToken(sessionToken);
    const record = parts ? this.options.load().find((item) => item.id === parts[0]) : undefined;
    if (!parts || !record || !this.isActive(record)) return null;
    if (!sameText(hash(parts[1]), record.sessionHash)) return null;
    if (this.now() - record.lastSeenAt > SEEN_INTERVAL_MS) this.update(record.id, { lastSeenAt: this.now() });
    return record;
  }

  /** Ends the sign-in and forgets the browser: it must be allowed again. */
  remove(browserId: string): void {
    this.options.save(this.options.load().filter((item) => item.id !== browserId).map(stripLegacy));
    this.options.onSignedOut(browserId);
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

  /** Drops requests that expired or whose browser left, stale rate-limit windows, and expired sessions. */
  sweep(announce = true): void {
    let dropped = false;
    for (const [id, request] of this.requests) {
      if (request.expiresAt > this.now() && this.now() - request.polledAt <= REQUEST_IDLE_MS) continue;
      this.requests.delete(id);
      dropped = true;
    }
    this.pruneMap(this.denials);
    this.pruneMap(this.attempts);
    const loaded = this.options.load();
    const expired = loaded.filter((item) => !this.isActive(item));
    if (expired.length) {
      this.options.save(loaded.filter((item) => this.isActive(item)).map(stripLegacy));
      for (const item of expired) this.options.onSignedOut(item.id);
    }
    if (dropped && announce) this.announce();
  }

  private isActive(record: BrowserRecord): boolean {
    return Boolean(record.sessionHash) && record.sessionExpiresAt > this.now();
  }

  private pruneMap(map: Map<string, number[]>): void {
    for (const [address, times] of map) {
      const kept = times.filter((at) => this.now() - at < RATE_WINDOW_MS);
      if (kept.length) map.set(address, kept);
      else map.delete(address);
    }
  }

  private update(id: string, patch: Partial<BrowserRecord>): void {
    this.options.save(this.options.load().map((item) => stripLegacy(item.id === id ? { ...item, ...patch } : item)));
  }

  private recordDenial(address: string): void {
    const recent = (this.denials.get(address) ?? []).filter((at) => this.now() - at < RATE_WINDOW_MS);
    this.denials.set(address, [...recent, this.now()].slice(-MAX_DENIALS));
  }

  private announce(): void {
    this.options.onRequests(this.pending());
  }
}
