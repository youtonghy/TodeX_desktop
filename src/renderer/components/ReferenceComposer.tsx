import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ComponentType } from 'react';
import {
  IconApps2Line,
  IconDoubleQuotesL,
  IconErrorWarningLine,
  IconFileTextLine,
  IconFolderLine,
  IconImageLine,
  IconLoader4Line,
  IconPlugLine,
  IconRobot2Line,
  IconServerLine,
  IconSparklingLine,
  IconTerminalBoxLine,
  IconText,
} from '@/components/foundations/icons/icons';
import {
  TokenInput,
  type Token,
  type TokenInputHandle,
  type TokenInputMatch,
  type TokenInputValue,
  type TokenTrigger,
  tokenChipClassName,
} from '@/components/base/token-input/token-input';
import { cx } from '@/utils/cx';
import { useT, type MessageKey } from '../i18n';
import {
  composerTokenCodec,
  customAgentLabel,
  formatComposerValue,
  parseComposerText,
  type ComposerTokenData,
} from '../session/composerTokens';
import type { ComposerAttachmentDraft } from '../session/helpers';

type TokenKind = ComposerAttachmentDraft['kind'];
type IconComponent = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;

export type ComposerTokenState = 'uploading' | 'failed';
export type { TokenInputMatch as ComposerMatch };

const ATTACHMENT_ICON: Record<TokenKind, IconComponent> = {
  reference: IconDoubleQuotesL,
  file: IconFileTextLine,
  text: IconText,
  image: IconImageLine,
};

const REFERENCE_ICON: Record<string, IconComponent> = {
  file: IconFileTextLine,
  folder: IconFolderLine,
  ssh: IconServerLine,
  app: IconApps2Line,
  agent: IconRobot2Line,
  skill: IconSparklingLine,
  mcp: IconPlugLine,
};

/* Attachment chips keep `composer-ref` as the hook tests and click handling
   look up; an upload in flight dims the chip, a failed one turns it red. */
const STATE_CLASS: Record<ComposerTokenState, string> = {
  uploading: 'text-text-tertiary',
  failed: 'bg-background-tertiary-error text-text-error-primary',
};

/** What screen readers hear after a chip's label. */
const TOKEN_DESCRIPTION: Record<string, MessageKey> = {
  attachment: 'composer.tokenAttachment',
  reference: 'composer.tokenReference',
  command: 'composer.tokenCommand',
  capability: 'composer.tokenCapability',
};

const dataOf = (token: Token) => (token.data ?? {}) as ComposerTokenData;

/** The icon of a chip that isn't an attachment. */
function tokenIcon(token: Token): IconComponent {
  if (token.type === 'command') return IconTerminalBoxLine;
  if (token.type === 'capability') return IconPlugLine;
  return REFERENCE_ICON[dataOf(token).referenceType ?? 'file'] ?? IconFileTextLine;
}

/** Names the model of a custom agent's chip; without it the chip shows the model's id. */
export const AgentModelNameContext = createContext<((agent: string, model: string) => string) | undefined>(undefined);

/** An `@` pick, command or `#` server chip's content: its icon and label. */
function TokenChipContent({ token }: { token: Token }) {
  const Icon = tokenIcon(token);
  const modelName = useContext(AgentModelNameContext);
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={token.value}>
      <Icon aria-hidden className="size-3.5 shrink-0 opacity-80" />
      <span className="truncate">{customAgentLabel(token.value, modelName) ?? token.label}</span>
    </span>
  );
}

/**
 * A sent message's text, with the chips the composer showed for it: capsule
 * tokens, `@` picks, slash commands and `#` servers. Read-only; selecting and
 * copying still gives the chips' labels.
 */
export function ComposerMessageText({ text, className }: { text: string; className?: string }) {
  const segments = useMemo(() => parseComposerText(text), [text]);
  return (
    <p className={className}>
      {segments.map((segment, index) => {
        if (typeof segment === 'string') return segment;
        const data = dataOf(segment);
        const kind = segment.type === 'attachment' ? data.attachmentKind : undefined;
        const AttachmentIcon = kind ? ATTACHMENT_ICON[kind] : undefined;
        return (
          <span
            key={index}
            className={cx(tokenChipClassName(data.tone), 'max-w-80 select-text', kind && `composer-ref composer-ref--${kind}`)}
          >
            {AttachmentIcon ? (
              <span className="inline-flex min-w-0 items-center gap-1" title={data.attachmentName}>
                <AttachmentIcon aria-hidden className={cx('size-3.5 shrink-0', kind === 'reference' ? 'opacity-80' : 'text-text-accent')} />
                <span className="truncate">{segment.label}</span>
              </span>
            ) : <TokenChipContent token={segment} />}
          </span>
        );
      })}
    </p>
  );
}

export type ReferenceComposerHandle = {
  /** Focuses the editor; the caret lands at `at` once the current value has rendered. */
  focus: (at?: 'start' | 'end') => void;
  /** Inserts draft text (capsule tokens become chips) at the caret, or at the end when unfocused. */
  insertText: (text: string) => void;
  /** Where a collapsed caret sits, or null when unfocused or selecting. */
  caretEdge: () => { atStart: boolean; atEnd: boolean } | null;
};

/**
 * The composer's editor: BoardUI's TokenInput with the TodeX chips. Its value
 * is the draft string (see composerTokens); chips render from it, and every
 * edit reports the string back.
 */
export const ReferenceComposer = forwardRef<ReferenceComposerHandle, {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  isDisabled?: boolean;
  /** Capsule label override, e.g. the first line of a quoted excerpt. */
  resolveTokenLabel?: (kind: TokenKind, name: string) => string | undefined;
  onTokenClick?: (kind: TokenKind, name: string) => void;
  /** Upload state and tooltip per capsule token (a tooltip alone, without a
   * state, keeps the capsule's normal look). */
  tokenStates?: Readonly<Record<string, { state?: ComposerTokenState; title?: string }>>;
  /** The `@`, `/` and `#` suggestion menus. */
  triggers?: TokenTrigger[];
  onMatchChange?: (match: TokenInputMatch | null) => void;
}>(function ReferenceComposer({
  value,
  onChange,
  onSubmit,
  placeholder,
  isDisabled,
  resolveTokenLabel,
  onTokenClick,
  tokenStates,
  triggers,
  onMatchChange,
}, forwardedRef) {
  const t = useT();
  const inputRef = useRef<TokenInputHandle>(null);
  // The chips for the draft text. Text the editor reported back is not parsed
  // again, so a typed `@foo` stays text until a menu pick makes it a chip.
  const [state, setState] = useState(() => ({ text: value, tokens: parseComposerText(value) }));
  let current = state;
  if (value !== state.text) {
    current = { text: value, tokens: parseComposerText(value) };
    setState(current);
  }
  const stateRef = useRef(current);
  stateRef.current = current;

  const commit = useCallback((tokens: TokenInputValue) => {
    const text = formatComposerValue(tokens);
    const changed = text !== stateRef.current.text;
    stateRef.current = { text, tokens };
    setState(stateRef.current);
    if (changed) onChange(text);
  }, [onChange]);

  // A caret requested before the new value rendered lands after it has.
  const pendingFocusRef = useRef<'start' | 'end' | null>(null);
  useLayoutEffect(() => {
    const at = pendingFocusRef.current;
    if (!at) return;
    pendingFocusRef.current = null;
    inputRef.current?.focus({ at });
  });

  useImperativeHandle(forwardedRef, () => ({
    focus(at = 'end') {
      pendingFocusRef.current = at;
      inputRef.current?.focus({ at });
    },
    insertText(text) {
      const content = parseComposerText(text);
      if (content.length) inputRef.current?.insert(content.length === 1 ? content[0] : content);
    },
    caretEdge() {
      const element = inputRef.current?.element;
      const selection = window.getSelection();
      if (!element || !selection?.rangeCount || !selection.isCollapsed || !element.contains(selection.anchorNode)) return null;
      const caret = selection.getRangeAt(0);
      const before = document.createRange();
      before.selectNodeContents(element);
      before.setEnd(caret.startContainer, caret.startOffset);
      const after = document.createRange();
      after.selectNodeContents(element);
      after.setStart(caret.endContainer, caret.endOffset);
      const hasContent = (range: Range) => {
        const fragment = range.cloneContents();
        return Boolean(fragment.textContent || fragment.querySelector('[data-token-id]'));
      };
      return { atStart: !hasContent(before), atEnd: !hasContent(after) };
    },
  }), []);

  // Stable while the states are, so typing never restyles every chip.
  const statesKey = JSON.stringify(tokenStates ?? {});
  const tokenClassName = useMemo(() => {
    const states: Record<string, { state?: ComposerTokenState }> = JSON.parse(statesKey);
    return (token: Token) => {
      if (token.type !== 'attachment') return undefined;
      const tokenState = states[token.value]?.state;
      return cx('composer-ref max-w-80', `composer-ref--${dataOf(token).attachmentKind}`, tokenState && STATE_CLASS[tokenState]);
    };
  }, [statesKey]);

  const removeToken = (id: string | undefined) => {
    if (!id) return;
    commit(stateRef.current.tokens.filter((segment) => typeof segment === 'string' || segment.id !== id));
  };

  const renderToken = (token: Token) => {
    const data = dataOf(token);
    if (token.type === 'attachment' && data.attachmentKind && data.attachmentName !== undefined) {
      const kind = data.attachmentKind;
      const name = data.attachmentName;
      const entry = tokenStates?.[token.value];
      const Icon = entry?.state === 'uploading' ? IconLoader4Line : entry?.state === 'failed' ? IconErrorWarningLine : ATTACHMENT_ICON[kind];
      return (
        <span
          className="inline-flex min-w-0 cursor-pointer items-center gap-1"
          title={entry?.title ?? name}
          aria-busy={entry?.state === 'uploading' || undefined}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).closest('.composer-ref__remove')) {
              event.preventDefault();
              removeToken(token.id);
              return;
            }
            onTokenClick?.(kind, name);
          }}
        >
          <Icon
            aria-hidden
            className={cx(
              'composer-ref__icon size-3.5 shrink-0',
              entry?.state ? 'text-current' : kind === 'reference' ? 'opacity-80' : 'text-text-accent',
              entry?.state === 'uploading' && 'motion-safe:animate-spin',
            )}
          />
          <span className="composer-ref__label truncate">{resolveTokenLabel?.(kind, name) || name}</span>
          <span aria-hidden className="composer-ref__remove ms-0.5 cursor-pointer opacity-55 transition-opacity duration-150 hover:opacity-100">×</span>
        </span>
      );
    }
    return <TokenChipContent token={token} />;
  };

  return (
    <TokenInput
      ref={inputRef}
      aria-label={t('composer.messageInput')}
      placeholder={placeholder}
      isDisabled={isDisabled}
      value={current.tokens}
      onValueChange={commit}
      onSubmit={onSubmit ? () => onSubmit() : undefined}
      codec={composerTokenCodec}
      triggers={triggers}
      onMatchChange={onMatchChange}
      renderToken={renderToken}
      tokenClassName={tokenClassName}
      getTokenDescription={(token) => t(TOKEN_DESCRIPTION[token.type] ?? 'composer.tokenReference')}
      className="max-h-60 min-h-10"
      menuClassName="w-[min(30rem,calc(100vw-2rem))]"
    />
  );
});
