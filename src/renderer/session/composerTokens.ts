import { providerDisplayName } from '@todex/protocol/v2';
import { parseCustomAgentMention } from '@todex/protocol/referenceMenu';
import type { Token, TokenCodec, TokenInputValue } from '@/components/base/token-input/token-input';
import { COMPOSER_TOKEN_SOURCE, composerTokenKindFromLabel, reasoningEffortLabel, type ComposerAttachmentDraft } from './helpers';

/**
 * The composer's chips (BoardUI TokenInput) and the draft text they stand
 * for. A draft stays a plain string everywhere else (stores, history,
 * sending): each chip is written as the exact text the composer used to
 * insert, so the backend sees the same prompt as before.
 *
 * - `attachment`: a capsule token like `[文件:notes.md]`.
 * - `reference`: an `@` pick like `@src/app.ts`, `@ssh:gs-dev`.
 * - `command`: a leading slash command like `/review` or `/todex compact`.
 * - `capability`: a `#` MCP server like `#github`.
 */
export type ComposerTokenType = 'attachment' | 'reference' | 'command' | 'capability';

export type ComposerTokenData = {
  /** The attachment kind behind an `attachment` chip. */
  attachmentKind?: ComposerAttachmentDraft['kind'];
  /** The attachment name, as written in its capsule token. */
  attachmentName?: string;
  /** The `@type:` an `reference` chip names (`file`, `folder`, `ssh`, …). */
  referenceType?: string;
  tone?: 'neutral' | 'accent';
};

const ATTACHMENT = COMPOSER_TOKEN_SOURCE;
// A slash command opens the draft; `/todex <command>` is one Pi command.
const COMMAND = '^/todex [^\\s/]+(?=\\s|$)|^/[^\\s/]+(?=\\s|$)';
// `@` after whitespace, an opening bracket or quote, like the `@` trigger.
const REFERENCE = '(?<=^|[\\s(\\[{"\'])@(?:[a-z]+:"[^"\\n]*"|[^\\s@]+)';
// `#name` after whitespace; a bare number (`#123`) stays text.
const CAPABILITY = '(?<=^|\\s)#(?!\\d+(?:\\s|$))[^\\s#@]+';
// The capsule source's own groups become non-capturing, so the four alternatives are groups 1-4.
const TOKEN_TEXT = new RegExp(`(${ATTACHMENT.replace(/\((?!\?)/g, '(?:')})|(${COMMAND})|(${REFERENCE})|(${CAPABILITY})`, 'g');

const unquote = (text: string) => text.replace(/^"(.*)"$/, '$1');

/** The chip for a capsule token's text, or null when it isn't one. */
export function attachmentChip(text: string): Omit<Token, 'id'> | null {
  const match = new RegExp(`^${ATTACHMENT}$`).exec(text);
  const kind = match ? composerTokenKindFromLabel(match[1]) : undefined;
  if (!match || !kind) return null;
  const data: ComposerTokenData = { attachmentKind: kind, attachmentName: match[2], tone: kind === 'reference' ? 'accent' : 'neutral' };
  return { type: 'attachment', value: text, label: match[2], data };
}

/** `Codex · GPT-6 Astra · high` for a custom agent mention, null for other
 * text. Without `modelName` the model shows its id. */
export function customAgentLabel(text: string, modelName?: (agent: string, model: string) => string): string | null {
  const custom = parseCustomAgentMention(text);
  if (!custom) return null;
  return [
    providerDisplayName(custom.agent),
    custom.model ? modelName?.(custom.agent, custom.model) ?? custom.model : null,
    custom.reasoningEffort ? reasoningEffortLabel(custom.reasoningEffort) : null,
  ].filter(Boolean).join(' · ');
}

/** The chip an `@` pick becomes, from the text it inserts (`@src/a.ts`, `@ssh:host`). */
export function referenceChip(text: string): Omit<Token, 'id'> {
  const value = text.trim();
  const body = value.replace(/^@/, '');
  const typed = /^([a-z]+):(.+)$/.exec(body);
  let referenceType: string;
  let label: string;
  if (typed) {
    referenceType = typed[1];
    label = customAgentLabel(value) ?? unquote(typed[2]);
  } else {
    referenceType = body.endsWith('/') ? 'folder' : 'file';
    label = body;
  }
  // A path shows its last segment (a folder keeps its slash).
  if (referenceType === 'file' || referenceType === 'folder') {
    const trimmed = label.replace(/\/+$/, '');
    const name = trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
    label = label.endsWith('/') ? `${name}/` : name;
  }
  const data: ComposerTokenData = { referenceType, tone: 'neutral' };
  return { type: 'reference', value, label: label || value, data };
}

/** The chip a slash command becomes. */
export function commandChip(command: string): Omit<Token, 'id'> {
  const value = command.trim();
  const data: ComposerTokenData = { tone: 'accent' };
  return { type: 'command', value, label: value, data };
}

/** The chip a `#` MCP server becomes. */
export function capabilityChip(text: string): Omit<Token, 'id'> {
  const value = text.trim();
  const data: ComposerTokenData = { tone: 'neutral' };
  return { type: 'capability', value, label: value, data };
}

/** Draft text into chips and text. */
export function parseComposerText(text: string): TokenInputValue {
  const value: TokenInputValue = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN_TEXT)) {
    const [whole, attachment, command, reference] = match;
    const chip = attachment ? attachmentChip(whole)
      : command ? commandChip(whole)
        : reference ? referenceChip(whole)
          : capabilityChip(whole);
    if (!chip) continue;
    if (match.index > last) value.push(text.slice(last, match.index));
    value.push(chip as Token);
    last = match.index + whole.length;
  }
  if (last < text.length) value.push(text.slice(last));
  return value;
}

/** Chips back into the draft text they stand for. */
export function formatComposerValue(value: TokenInputValue): string {
  return value.map((segment) => (typeof segment === 'string' ? segment : segment.value)).join('');
}

export const composerTokenCodec: TokenCodec = {
  format: (token) => token.value,
  parse: parseComposerText,
};
