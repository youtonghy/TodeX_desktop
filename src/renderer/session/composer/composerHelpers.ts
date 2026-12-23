import { createRequestId } from '@todex/protocol/todex';
import type { ProviderKind } from '@todex/protocol/v2';
import { t } from '../../i18n';

export type ComposerSelection = { start: number; end: number };

export const DEFAULT_COMPOSER_SELECTION: ComposerSelection = { start: 0, end: 0 };

export type ComposerAttachmentDraft = {
  id: string;
  /** `text` is a pasted-text capsule: its `textContent` goes back into the
   * message where the capsule sits. */
  kind: 'image' | 'file' | 'reference' | 'text';
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  dataUrl: string;
  /** Downscaled local image preview when `dataUrl` is omitted (e.g. images
   * above `MAX_COMPOSER_IMAGE_BYTES` or formats outside the inline allowlist).
   * Used only for UI previews and sent-message thumbnails, never sent inline. */
  previewUrl?: string;
  textContent?: string;
  source: 'clipboard' | 'library' | 'file' | 'preview' | 'message';
  path?: string;
  lineStart?: number;
  lineEnd?: number;
  messageId?: string;
  /** Where `PUT /v2/uploads` stored the file on the backend's machine; the
   * prompt names this path instead of carrying the content. */
  uploadedPath?: string;
  /** `uploadedPath` is the original file, which a backend on this machine
   * reads in place (`POST /v2/uploads/link`), not a copy. */
  linked?: boolean;
  /** Set while the upload runs and after it failed; absent once uploaded
   * (or for attachments that never upload). */
  uploadState?: 'uploading' | 'failed';
  uploadError?: string;
};

/** A message headed for the backend follow-up queue (`conversation.queue.add`).
 * The id is the queue item id and the prompt's clientRequestId. */
export type QueuedChatSubmission = {
  id: string;
  text: string;
  attachments: ComposerAttachmentDraft[];
  skills: SelectedSkillAttachment[];
};

export type SelectedSkillAttachment = {
  name: string;
  path: string;
  displayName: string;
  resourceId?: string;
  provider?: ProviderKind | string;
};

export const MAX_COMPOSER_ATTACHMENTS = 8;

export const MAX_IMAGE_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export const MAX_FILE_ATTACHMENT_BYTES = 512 * 1024;

export function attachmentId(): string {
  return createRequestId('att');
}

export function formatResetInstant(until: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(until));
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) {
    return 'unknown';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 102.4) / 10} KB`;
  }
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

export function inferMimeType(name: string, fallback = 'application/octet-stream'): string {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  switch (extension) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'avif':
      return 'image/avif';
    case 'bmp':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'svg':
      return 'image/svg+xml';
    case 'txt':
      return 'text/plain';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    case 'json':
      return 'application/json';
    case 'csv':
      return 'text/csv';
    case 'pdf':
      return 'application/pdf';
    default:
      return fallback;
  }
}

export function isImageMimeType(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith('image/');
}

export function attachmentPrompt(attachments: ComposerAttachmentDraft[]): string {
  if (attachments.length === 0) {
    return '';
  }
  const imageCount = attachments.filter((item) => item.kind === 'image').length;
  const referenceCount = attachments.filter((item) => item.kind === 'reference').length;
  const fileCount = attachments.length - imageCount - referenceCount;
  if (imageCount === 0 && fileCount === 0) {
    return referenceCount === 1 ? t('session.viewReferenceSingle') : t('session.viewReferences', { count: referenceCount });
  }
  if (imageCount > 0 && fileCount > 0) {
    return t('session.viewAttachments', { count: attachments.length });
  }
  if (imageCount > 0) {
    return imageCount === 1 ? t('session.viewImage') : t('session.viewImages', { count: imageCount });
  }
  return fileCount === 1 ? t('session.viewFile') : t('session.viewFiles', { count: fileCount });
}

export function attachmentTextBlock(attachment: ComposerAttachmentDraft): string {
  if (attachment.kind === 'reference') {
    const lines = attachment.lineStart
      ? `:${attachment.lineStart}${attachment.lineEnd && attachment.lineEnd !== attachment.lineStart ? `-${attachment.lineEnd}` : ''}`
      : '';
    const location = attachment.path ? `${attachment.path}${lines}` : attachment.name;
    const parts = [`[引用: ${location}]`];
    if (attachment.textContent) parts.push(`Content:\n${attachment.textContent}`);
    return parts.join('\n');
  }
  const header = [
    `[附件: ${attachment.name}]`,
    `MIME: ${attachment.mimeType}`,
    `Size: ${formatBytes(attachment.sizeBytes)}`,
  ].join('\n');
  if (attachment.textContent) {
    return `${header}\nContent:\n${attachment.textContent}`;
  }
  return `${header}\nData URL:\n${attachment.dataUrl}`;
}

/**
 * Inline composer capsules. Every attachment that the user picked or quoted
 * lives in the draft as one of these tokens, which the editor renders as an
 * atomic pill and the payload builder resolves back to the attachment.
 */
export const COMPOSER_TOKEN_SOURCE = '\\[(引用|文件|文本|图片):([^\\]\n]+)\\]';

const TOKEN_LABEL_BY_KIND: Record<ComposerAttachmentDraft['kind'], string> = {
  reference: '引用',
  file: '文件',
  text: '文本',
  image: '图片',
};

const TOKEN_KIND_BY_LABEL: Record<string, ComposerAttachmentDraft['kind']> = {
  引用: 'reference',
  文件: 'file',
  文本: 'text',
  图片: 'image',
};

export function composerTokenPattern(flags = 'g'): RegExp {
  return new RegExp(COMPOSER_TOKEN_SOURCE, flags);
}

export function composerTokenKindFromLabel(label: string): ComposerAttachmentDraft['kind'] | undefined {
  return TOKEN_KIND_BY_LABEL[label];
}

/** A `]` or newline inside a name would terminate the token early. */
export function tokenSafeName(name: string): string {
  return name.replace(/[\][\r\n]/g, '');
}

export function composerToken(kind: ComposerAttachmentDraft['kind'], name: string): string {
  return `[${TOKEN_LABEL_BY_KIND[kind]}:${tokenSafeName(name)}]`;
}

export function attachmentToken(attachment: Pick<ComposerAttachmentDraft, 'kind' | 'name'>): string {
  return composerToken(attachment.kind, attachment.name);
}

export function referenceToken(name: string): string {
  return composerToken('reference', name);
}

export type ComposerTokenRef = {
  kind: ComposerAttachmentDraft['kind'];
  name: string;
  token: string;
  start: number;
};

export function composerTokensInText(text: string): ComposerTokenRef[] {
  const refs: ComposerTokenRef[] = [];
  for (const match of text.matchAll(composerTokenPattern())) {
    const kind = TOKEN_KIND_BY_LABEL[match[1]];
    if (!kind) continue;
    refs.push({ kind, name: match[2], token: match[0], start: match.index });
  }
  return refs;
}

/** Names used by any capsule token in the draft, regardless of kind. */
export function composerTokenNamesInText(text: string): string[] {
  return composerTokensInText(text).map((item) => item.name);
}

/** Short excerpt preview used as the capsule label (first line, ≤ max chars). */
export function referencePreview(excerpt: string | undefined, max = 10): string {
  if (!excerpt) return '';
  const line = excerpt.split('\n').find((part) => part.trim())?.replace(/\s+/g, ' ').trim() ?? '';
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : line;
}

export function referenceNamesInText(text: string): string[] {
  return composerTokensInText(text).filter((item) => item.kind === 'reference').map((item) => item.name);
}

/** Keep every capsule name distinct so its token maps to exactly one attachment.
 * The counter goes before the extension (`image 2.png`): the name is also the
 * uploaded file's name, and the backend picks an image's type by extension. */
export function uniqueAttachmentName(
  base: string,
  attachments: readonly ComposerAttachmentDraft[],
  draftText: string,
): string {
  const taken = new Set([
    ...attachments.map((item) => item.name),
    ...composerTokenNamesInText(draftText),
  ]);
  const dot = base.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
  let name = base;
  let index = 2;
  while (taken.has(name)) {
    name = `${stem} ${index}${extension}`;
    index += 1;
  }
  return name;
}

export function uniqueReferenceName(
  base: string,
  attachments: readonly ComposerAttachmentDraft[],
  draftText: string,
): string {
  return uniqueAttachmentName(base, attachments, draftText);
}

/** Puts each pasted-text capsule's text back where its token sits, so the
 * agent (and the sent message) reads it as part of the message. Returns the
 * remaining attachments. */
export function expandTextCapsules(
  text: string,
  attachments: readonly ComposerAttachmentDraft[],
): { text: string; attachments: ComposerAttachmentDraft[] } {
  const capsules = new Map(attachments
    .filter((item) => item.kind === 'text')
    .map((item) => [attachmentToken(item), item.textContent ?? ''] as const));
  if (!capsules.size) return { text, attachments: [...attachments] };
  const expanded = text.replace(composerTokenPattern(), (token) => capsules.get(token) ?? token);
  return { text: expanded, attachments: attachments.filter((item) => item.kind !== 'text') };
}

/** Attachments only count while their capsule token still lives in the draft text. */
export function liveComposerAttachments(
  text: string,
  attachments: readonly ComposerAttachmentDraft[],
): ComposerAttachmentDraft[] {
  const live = new Set(composerTokensInText(text).map((item) => item.token));
  return attachments.filter((item) => live.has(attachmentToken(item)));
}

export function attachmentSummary(attachments: ComposerAttachmentDraft[]): string {
  return attachments
    .map((item) => `${item.kind === 'image' ? t('session.kindImage') : item.kind === 'reference' ? t('session.kindReference') : t('session.kindFile')} ${item.name} (${formatBytes(item.sizeBytes)})`)
    .join('\n');
}

export function selectedSkillSummary(skills: SelectedSkillAttachment[]): string {
  return skills.map((item) => `${item.displayName || item.name} (${item.name})`).join('\n');
}

export type SlashCommand = {
  command: string;
  title: string;
  description: string;
  category: SlashCommandCategory;
};

export type SlashCommandCategory = 'core' | 'thread' | 'context' | 'runtime' | 'settings' | 'debug';

export type MentionTrigger = {
  start: number;
  end: number;
  query: string;
};

export type MentionReference = {
  kind: 'file' | 'workspace' | 'conversation' | 'request' | 'ssh' | 'app';
  value: string;
};

export type WorkspaceMentionHistory = {
  workspaceId: string;
  files: string[];
  updatedAt: number;
};

/** TodeX's own commands, offered when the agent publishes no catalog of its
 * own (agent commands come from `providerCommands`). */
export const SLASH_COMMANDS: SlashCommand[] = [
  { command: '/permissions', title: 'Permissions', description: 'choose what the agent is allowed to do', category: 'settings' },
  { command: '/experimental', title: 'Experimental', description: 'toggle experimental features', category: 'settings' },
  { command: '/approve', title: 'Approve', description: 'answer the open permission request', category: 'runtime' },
  { command: '/memories', title: 'Memories', description: 'configure memory use and generation', category: 'settings' },
  { command: '/rename', title: 'Rename', description: 'rename the current conversation', category: 'thread' },
  { command: '/new', title: 'New', description: 'start a new conversation', category: 'thread' },
  { command: '/archive', title: 'Archive', description: 'archive this conversation', category: 'thread' },
  { command: '/resume', title: 'Resume', description: 'resume the agent session', category: 'thread' },
  { command: '/fork', title: 'Fork', description: 'fork the current conversation', category: 'thread' },
  { command: '/plan', title: 'Plan', description: 'switch to Plan mode', category: 'core' },
  { command: '/copy', title: 'Copy', description: 'copy last response as markdown', category: 'context' },
  { command: '/diff', title: 'Diff', description: 'show git diff including untracked files', category: 'context' },
  { command: '/mention', title: 'Mention', description: 'mention a file', category: 'context' },
  { command: '/clear', title: 'Clear', description: 'start a new conversation', category: 'thread' },
];

export const SLASH_COMMAND_CATEGORY_ORDER: SlashCommandCategory[] = ['core', 'thread', 'context', 'runtime', 'settings', 'debug'];

export const SLASH_COMMAND_CATEGORY_LABELS: Record<SlashCommandCategory, string> = {
  get core() { return t('slashCat.core'); },
  thread: 'Thread',
  get context() { return t('slashCat.context'); },
  get runtime() { return t('slashCat.runtime'); },
  get settings() { return t('slashCat.settings'); },
  get debug() { return t('slashCat.debug'); },
};

export function canonicalSlashCommand(command: string): string {
  const normalized = command.trim().toLowerCase();
  if (normalized === '/clean') {
    return '/stop';
  }
  if (normalized === '/btw') {
    return '/side';
  }
  if (normalized === '/hook') {
    return '/hooks';
  }
  if (normalized === '/plugin') {
    return '/plugins';
  }
  return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

export function findMentionTrigger(text: string, cursor: number): MentionTrigger | null {
  const end = Math.max(0, Math.min(cursor, text.length));
  const beforeCursor = text.slice(0, end);
  const atIndex = beforeCursor.lastIndexOf('@');
  if (atIndex < 0) {
    return null;
  }

  const prefix = beforeCursor.slice(0, atIndex);
  if (prefix && !/\s$/.test(prefix)) {
    return null;
  }

  const query = beforeCursor.slice(atIndex + 1);
  if (/[^\s@]*\s/.test(query) || query.includes('@')) {
    return null;
  }

  return {
    start: atIndex,
    end,
    query,
  };
}

export function insertMention(text: string, trigger: MentionTrigger, insertText: string): string {
  return `${text.slice(0, trigger.start)}${insertText}${text.slice(trigger.end)}`;
}

export function parseMentionReferences(text: string): MentionReference[] {
  const references = new Map<string, MentionReference>();
  const mentionPattern = /(?:^|\s)@([^\s@]+)/g;
  let match: RegExpExecArray | null;

  while ((match = mentionPattern.exec(text)) !== null) {
    const raw = (match[1] ?? '').replace(/[.,;:!?，。；：！？]+$/g, '');
    if (!raw) {
      continue;
    }

    const [prefix, ...rest] = raw.split(':');
    const value = rest.join(':').trim();
    const kind =
      prefix === 'workspace' || prefix === 'conversation' || prefix === 'request' || prefix === 'ssh' || prefix === 'app'
        ? prefix
        : 'file';
    const resolvedValue = kind === 'file' ? raw : value;
    if (!resolvedValue) {
      continue;
    }
    references.set(`${kind}:${resolvedValue}`, { kind, value: resolvedValue });
  }

  return [...references.values()];
}

export function summarizeMentionReferences(references: MentionReference[]): string {
  const files = references.filter((item) => item.kind === 'file');
  if (!files.length) {
    return '';
  }
  return files.map((item) => item.value).join(', ');
}
