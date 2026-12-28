import type { TerminalStream } from '@todex/protocol/terminalStream';

/** Views kept while off screen; the longest hidden ones go first. A dropped
 * view is rebuilt from the backend's screen snapshot when shown again. */
export const TERMINAL_MAX_PARKED_VIEWS = 16;

type PooledView = { dispose: () => void; readText?: () => string };
type Entry<V> = { view: V; owner: object | null; closed: boolean };

/**
 * Terminal views that outlive the component showing them. Switching pages or
 * conversations parks a view instead of destroying it: it keeps following its
 * stream at the PTY's size, so nothing is replayed at another width later.
 */
export class TerminalViewPool<V extends PooledView> {
  /** Ordered by when a view was last released. */
  private entries = new Map<TerminalStream, Entry<V>>();
  private readonly maxParked: number;

  constructor(maxParked = TERMINAL_MAX_PARKED_VIEWS) {
    this.maxParked = maxParked;
  }

  /** The stream's view, created on first use, now shown by `owner`. */
  acquire(stream: TerminalStream, owner: object, create: () => V): V {
    let entry = this.entries.get(stream);
    if (!entry) {
      entry = { view: create(), owner, closed: false };
      this.entries.set(stream, entry);
    }
    entry.owner = owner;
    return entry.view;
  }

  /** The view currently held for `stream` (shown or parked), without taking
   * ownership or changing park order. */
  peek(stream: TerminalStream): V | undefined {
    return this.entries.get(stream)?.view;
  }

  /** Reads rendered text from `stream`'s live or parked view, or null when no
   * view exists (or it does not expose text). */
  readText(stream: TerminalStream): string | null {
    const view = this.entries.get(stream)?.view;
    return view?.readText ? view.readText() : null;
  }

  /** False once another owner has taken the view over. */
  isOwner(stream: TerminalStream, owner: object): boolean {
    return this.entries.get(stream)?.owner === owner;
  }

  /** Parks the view, unless another owner has taken it over since. */
  release(stream: TerminalStream, owner: object) {
    const entry = this.entries.get(stream);
    if (!entry || entry.owner !== owner) return;
    entry.owner = null;
    this.entries.delete(stream);
    if (entry.closed) {
      entry.view.dispose();
      return;
    }
    this.entries.set(stream, entry);
    const parked = [...this.entries].filter(([, item]) => !item.owner);
    for (const [key] of parked.slice(0, Math.max(0, parked.length - this.maxParked))) this.drop(key);
  }

  /** The terminal's tab closed: drop the view now, or once it is released. */
  close(stream: TerminalStream) {
    const entry = this.entries.get(stream);
    if (!entry) return;
    if (entry.owner) entry.closed = true;
    else this.drop(stream);
  }

  /** Drops parked views of terminals that no longer exist. */
  retain(streams: ReadonlySet<TerminalStream>) {
    for (const [stream, entry] of [...this.entries]) {
      if (!entry.owner && !streams.has(stream)) this.drop(stream);
    }
  }

  private drop(stream: TerminalStream) {
    const entry = this.entries.get(stream);
    this.entries.delete(stream);
    entry?.view.dispose();
  }
}

/** Every terminal view of this window. */
export const terminalViews = new TerminalViewPool<PooledView>();
