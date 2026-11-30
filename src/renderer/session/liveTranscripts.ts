import { useSyncExternalStore } from 'react';
import {
  LIVE_TRANSCRIPT_MAX_BYTES,
  liveTranscriptFileName,
  liveTranscriptPromptContent,
  liveTranscriptStale,
  parseLiveTranscriptLinks,
  type LiveTranscriptLink,
  type LiveTranscriptUpload,
} from '@todex/protocol/liveTranscript';
import type { PromptUploadChunkResult } from '@todex/protocol/promptUploads';
import type { PromptContentRef } from '@todex/protocol/v2';
import type { ConversationRecord } from './helpers';

/** A source that moved on is re-exported after this much quiet, so a
 * streaming turn is rendered once it pauses or ends, not per delta. */
export const LIVE_TRANSCRIPT_REFRESH_DELAY_MS = 2000;

export type LiveTranscriptRefusal = 'missing' | 'self' | 'private' | 'backend';

export type LiveTranscriptDeps = {
  conversation: (conversationId: string) => ConversationRecord | undefined;
  backendId: (conversationId: string) => string;
  isPrivate: (conversation: ConversationRecord) => boolean;
  /** The source rendered as Markdown within `maxBytes`. */
  exportMarkdown: (conversationId: string, maxBytes: number) => Promise<string>;
  /** A new upload on the backend of `conversationId`. */
  upload: (conversationId: string, name: string, blob: Blob) => Promise<PromptUploadChunkResult>;
  /** Replaces an upload in place; rejects on backends without `uploadReplace`. */
  replace: (conversationId: string, upload: LiveTranscriptUpload, bytes: Uint8Array) => Promise<PromptUploadChunkResult>;
  /** Side conversations whose file is kept current in the background:
   * the ones on screen or still working. */
  refreshable: (sideId: string) => boolean;
  save: (links: Record<string, LiveTranscriptLink>) => void;
};

/**
 * Live transcript links of side conversations (see
 * `@todex/protocol/liveTranscript`): which conversation each side
 * conversation reads, where its file is on the backend, and whether the
 * side agent was told about it. The file is refreshed before every send and,
 * for side chats on screen or working, shortly after the source moves on.
 */
export class LiveTranscripts {
  private links: Record<string, LiveTranscriptLink> = {};
  private readonly listeners = new Set<() => void>();
  private readonly inflight = new Map<string, Promise<LiveTranscriptLink | undefined>>();
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private deps: LiveTranscriptDeps | undefined;

  setDeps(deps: LiveTranscriptDeps) {
    this.deps = deps;
  }

  hydrate(raw: unknown) {
    this.links = { ...parseLiveTranscriptLinks(raw), ...this.links };
    this.emit();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get(sideId: string): LiveTranscriptLink | undefined {
    return this.links[sideId];
  }

  snapshot = () => this.links;

  /** Links `sideId` to read `sourceId`. Refused when the source is gone, is
   * the side conversation itself, either one is private (its content never
   * leaves it), or they live on different backends (the file must be on the
   * side agent's machine). */
  link(sideId: string, sourceId: string): LiveTranscriptRefusal | null {
    const deps = this.requireDeps();
    if (sideId === sourceId) return 'self';
    const source = deps.conversation(sourceId);
    const side = deps.conversation(sideId);
    if (!source || !side) return 'missing';
    if (deps.isPrivate(source) || deps.isPrivate(side)) return 'private';
    if (deps.backendId(sourceId) !== deps.backendId(sideId)) return 'backend';
    const current = this.links[sideId];
    if (current?.sourceConversationId === sourceId) return null;
    // A new source starts a new file: the side agent must not read the old
    // conversation under a path it was told is another.
    this.update(sideId, { sourceConversationId: sourceId, sourceTitle: source.title });
    return null;
  }

  unlink(sideId: string) {
    if (!(sideId in this.links)) return;
    const { [sideId]: _removed, ...rest } = this.links;
    this.links = rest;
    this.persist();
  }

  /** Drops links of side conversations that no longer exist. */
  prune(existingIds: ReadonlySet<string>) {
    const stale = Object.keys(this.links).filter((id) => !existingIds.has(id));
    if (!stale.length) return;
    this.links = Object.fromEntries(Object.entries(this.links).filter(([id]) => existingIds.has(id)));
    this.persist();
  }

  /** Brings the file of `sideId` up to date with its source (a no-op when
   * it already is). Resolves the link, or undefined without one; rejects
   * when the source cannot be exported or uploaded. One sync per side
   * conversation runs at a time; a caller during one waits for it and then
   * checks again. */
  async sync(sideId: string): Promise<LiveTranscriptLink | undefined> {
    const running = this.inflight.get(sideId);
    if (running) await running.catch(() => undefined);
    const next = this.syncOnce(sideId).finally(() => {
      if (this.inflight.get(sideId) === next) this.inflight.delete(sideId);
    });
    this.inflight.set(sideId, next);
    return next;
  }

  /** Prompt items announcing the file to `sideId`'s agent, if it was not
   * told about this path yet. */
  promptContent(sideId: string): PromptContentRef[] {
    return liveTranscriptPromptContent(this.links[sideId]);
  }

  /** Records that the prompt naming `path` reached `sideId`'s backend. */
  announced(sideId: string, path: string) {
    const link = this.links[sideId];
    if (!link || link.announcedPath === path) return;
    this.update(sideId, { ...link, announcedPath: path });
  }

  /** Refreshes, after {@link LIVE_TRANSCRIPT_REFRESH_DELAY_MS} of quiet, the
   * stale files of side conversations that are on screen or working. */
  scheduleRefresh() {
    if (!Object.keys(this.links).length) return;
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.refreshNow();
    }, LIVE_TRANSCRIPT_REFRESH_DELAY_MS);
  }

  dispose() {
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  private refreshNow() {
    const deps = this.deps;
    if (!deps) return;
    for (const [sideId, link] of Object.entries(this.links)) {
      // Only a file the side agent may already read needs to follow; the
      // first send uploads it anyway.
      if (!link.upload || !deps.refreshable(sideId)) continue;
      const source = deps.conversation(link.sourceConversationId);
      if (!source || !liveTranscriptStale(link, source.lastSequence)) continue;
      void this.sync(sideId).catch((error: unknown) => {
        console.warn('live transcript refresh failed', error instanceof Error ? error.message : error);
      });
    }
  }

  private async syncOnce(sideId: string): Promise<LiveTranscriptLink | undefined> {
    const deps = this.requireDeps();
    const link = this.links[sideId];
    if (!link) return undefined;
    const source = deps.conversation(link.sourceConversationId);
    // The source was deleted: the file keeps its last content.
    if (!source) return link;
    const backendId = deps.backendId(sideId);
    const sequence = source.lastSequence ?? 0;
    if (!liveTranscriptStale(link, sequence) && link.upload?.backendId === backendId) return link;
    const markdown = await deps.exportMarkdown(source.id, LIVE_TRANSCRIPT_MAX_BYTES);
    const bytes = new TextEncoder().encode(markdown);
    let stored: PromptUploadChunkResult | undefined;
    if (link.upload && link.upload.backendId === backendId) {
      // Older backends (no `uploadReplace`) or an expired upload: start a
      // new file, which the next prompt announces.
      stored = await deps.replace(sideId, link.upload, bytes).catch(() => undefined);
    }
    stored ??= await deps.upload(sideId, liveTranscriptFileName(source.title), new Blob([bytes], { type: 'text/markdown' }));
    const current = this.links[sideId];
    // Unlinked or pointed elsewhere while the export ran.
    if (!current || current.sourceConversationId !== link.sourceConversationId) return current;
    const next: LiveTranscriptLink = {
      ...current,
      sourceTitle: source.title,
      upload: { backendId, uploadId: stored.uploadId, path: stored.path, name: stored.name },
      syncedSequence: sequence,
    };
    this.update(sideId, next);
    return next;
  }

  private update(sideId: string, link: LiveTranscriptLink) {
    this.links = { ...this.links, [sideId]: link };
    this.persist();
  }

  private persist() {
    this.deps?.save(this.links);
    this.emit();
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private requireDeps(): LiveTranscriptDeps {
    if (!this.deps) throw new Error('live transcripts are not ready');
    return this.deps;
  }
}

/** The live transcript link of `sideId`, re-rendering when it changes. */
export function useLiveTranscriptLink(transcripts: LiveTranscripts, sideId: string | undefined): LiveTranscriptLink | undefined {
  const links = useSyncExternalStore(transcripts.subscribe, transcripts.snapshot);
  return sideId ? links[sideId] : undefined;
}
