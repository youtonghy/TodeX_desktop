import { useEffect, useMemo } from 'react';
import { Autocomplete, Button as AriaButton, SearchField, useFilter } from 'react-aria-components';
import { IconAddLine, IconArrowDownSLine, IconChat3Line, IconCloseLine, IconLinkM, IconLinkUnlinkM, IconSearchLine } from '@/components/foundations/icons/icons';
import { Button } from '@/components/base/buttons/button';
import { InputBase } from '@/components/base/input/input';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { IconAction } from '@/components/ui/icon-action';
import { Menu, MenuItem, MenuPopover, MenuTrigger } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast-store';
import { cx } from '@/utils/cx';
import { useT } from '../i18n';
import { isListedConversation, isPrivateConversation, type ConversationRecord } from '../session/helpers';
import { useLiveTranscriptLink } from '../session/liveTranscripts';
import type { TodeXSession } from '../session/useTodeXSession';
import { ChatPanel } from './ChatPanel';

/** Side chats a workbench may hold at once: each keeps a live subscription
 * that is never evicted. */
export const MAX_SIDE_CHATS = 4;

const NEW_CHAT_KEY = '\u0000new';

/** Starts a side chat beside the main conversation: a fresh conversation in
 * its workspace (on its backend) that reads it through a live transcript.
 * The main view stays where it is. Returns the new conversation's id. */
export function createSideChat(session: TodeXSession): string | null {
  const main = session.activeConversation;
  const workspaceId = main?.workspaceId || session.activeWorkspaceId;
  if (!workspaceId) return null;
  const created = session.createConversation(workspaceId, {
    fresh: true,
    select: false,
    ...(main?.backendConnectionId ? { backendConnectionId: main.backendConnectionId } : {}),
  });
  if (!created) return null;
  // A private main conversation is not linked: its content never leaves it.
  if (main && main.id !== created.id && !isPrivateConversation(main)) session.liveTranscripts.link(created.id, main.id);
  return created.id;
}

type Props = {
  session: TodeXSession;
  conversationId?: string;
  /** The tab is the selected one and the panel is on screen. */
  visible: boolean;
  /** Shows another conversation in this tab (or a new one). */
  onPick: (conversationId: string) => void;
  onNew: () => void;
  onClose: () => void;
};

/** A workbench tab holding a second conversation beside the main one: a
 * header to pick which conversation it shows and whether it reads the main
 * one live, then the chat itself. */
export function SideChatPane({ session, conversationId, visible, onPick, onNew, onClose }: Props) {
  const t = useT();
  const conversation = conversationId ? session.conversations.find((item) => item.id === conversationId) : undefined;
  const available = conversation && conversation.archived !== true ? conversation : undefined;
  const inMainView = Boolean(available && available.id === session.activeConversation?.id);
  const { pinConversation } = session;

  // While the tab exists its conversation stays open and subscribed; while
  // it is on screen it is read and its notifications stay quiet.
  const pinnedId = available && !inMainView ? available.id : '';
  useEffect(() => (pinnedId ? pinConversation(pinnedId, visible) : undefined), [pinnedId, pinConversation, visible]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-separator-border px-2">
        <ConversationPicker session={session} current={conversation} onPick={onPick} onNew={onNew} />
        <span className="flex-1" />
        {available && !inMainView ? <LiveLinkControl session={session} conversation={available} /> : null}
      </div>
      <div className="min-h-0 flex-1">
        {!available ? (
          <EmptyState icon={IconChat3Line} title={t('sideChat.missingTitle')} description={t('sideChat.missingBody')} className="h-full px-6">
            <Button size="small" leadingIcon={IconAddLine} onClick={onNew}>{t('sideChat.newChat')}</Button>
            <Button size="small" variant="secondary" leadingIcon={IconCloseLine} onClick={onClose}>{t('sideChat.closeTab')}</Button>
          </EmptyState>
        ) : inMainView ? (
          <EmptyState icon={IconChat3Line} title={t('sideChat.inMainTitle')} description={t('sideChat.inMainBody')} className="h-full px-6">
            <Button size="small" leadingIcon={IconAddLine} onClick={onNew}>{t('sideChat.newChat')}</Button>
          </EmptyState>
        ) : (
          <ErrorBoundary
            label="side-chat"
            resetKey={available.id}
            fallback={(error) => (
              <EmptyState icon={IconChat3Line} title={t('app.panelFailed')} description={error instanceof Error ? error.message : String(error)} className="h-full px-6" />
            )}
          >
            <ChatPanel session={session} conversationId={available.id} variant="side" focused={visible} />
          </ErrorBoundary>
        )}
      </div>
    </div>
  );
}

/** The conversation title, which opens a searchable list of this
 * workspace's other conversations (and "New chat"). */
function ConversationPicker({ session, current, onPick, onNew }: {
  session: TodeXSession;
  current: ConversationRecord | undefined;
  onPick: (conversationId: string) => void;
  onNew: () => void;
}) {
  const t = useT();
  const { contains } = useFilter({ sensitivity: 'base' });
  const workspaceId = current?.workspaceId || session.activeConversation?.workspaceId || session.activeWorkspaceId;
  const mainId = session.activeConversation?.id;
  const candidates = useMemo(() => session.conversations
    .filter((item) => (
      item.workspaceId === workspaceId
      && item.id !== mainId
      && item.id !== current?.id
      && item.archived !== true
      && isListedConversation(item)
      && !isPrivateConversation(item)
      // Unsent drafts have nothing to show yet.
      && Boolean(item.v2ConversationId || item.preview?.trim())
    ))
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0)), [current?.id, mainId, session.conversations, workspaceId]);
  const title = current?.title?.trim() || t('chat.newConversation');

  return (
    <MenuTrigger>
      <AriaButton
        aria-label={t('sideChat.pickConversation')}
        className={cx(
          'flex min-w-0 cursor-pointer items-center gap-1 rounded-xl px-2 py-1 text-start text-body-medium text-text-primary',
          'outline-none transition-colors duration-150 ease hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring',
        )}
      >
        <span className="truncate">{title}</span>
        <IconArrowDownSLine aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
      </AriaButton>
      <MenuPopover placement="bottom start" className="flex w-72 max-w-[min(18rem,calc(100vw-32px))] flex-col">
        <Autocomplete filter={contains}>
          <SearchField aria-label={t('sideChat.search')} autoFocus className="mb-1 shrink-0">
            <InputBase leadingIcon={IconSearchLine} placeholder={t('sideChat.search')} className="[&::-webkit-search-cancel-button]:appearance-none" />
          </SearchField>
          <Menu
            aria-label={t('sideChat.pickConversation')}
            className="max-h-72 overflow-y-auto"
            onAction={(key) => {
              if (key === NEW_CHAT_KEY) onNew();
              else onPick(String(key));
            }}
            renderEmptyState={() => <p className="px-2 py-6 text-center text-body-regular text-text-tertiary">{t('sideChat.noMatch')}</p>}
          >
            <MenuItem id={NEW_CHAT_KEY} icon={IconAddLine} textValue={t('sideChat.newChat')}>{t('sideChat.newChat')}</MenuItem>
            {candidates.map((item) => {
              const label = item.title?.trim() || t('chat.newConversation');
              const preview = (item.preview ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
              return (
                <MenuItem key={item.id} id={item.id} icon={IconChat3Line} textValue={label} description={preview || undefined}>
                  {label}
                </MenuItem>
              );
            })}
          </Menu>
        </Autocomplete>
      </MenuPopover>
    </MenuTrigger>
  );
}

/** Whether the side conversation reads another one through a live
 * transcript, and the actions to link, relink or unlink it. */
function LiveLinkControl({ session, conversation }: { session: TodeXSession; conversation: ConversationRecord }) {
  const t = useT();
  const link = useLiveTranscriptLink(session.liveTranscripts, conversation.id);
  const main = session.activeConversation;
  const linkable = main && main.id !== conversation.id && !isPrivateConversation(main) && !isPrivateConversation(conversation) ? main : undefined;
  const linkTo = (sourceId: string) => {
    if (session.liveTranscripts.link(conversation.id, sourceId)) toast.warning(t('sideChat.linkRefused'));
  };

  if (!link) {
    return linkable ? (
      <IconAction icon={IconLinkM} aria-label={t('sideChat.link')} tooltip tooltipPlacement="bottom" onClick={() => linkTo(linkable.id)} />
    ) : null;
  }
  const source = session.conversations.find((item) => item.id === link.sourceConversationId);
  const sourceTitle = source?.title?.trim() || link.sourceTitle || t('chat.newConversation');
  return (
    <MenuTrigger>
      <AriaButton
        aria-label={t('sideChat.linked', { title: sourceTitle })}
        className={cx(
          'flex min-w-0 max-w-44 cursor-pointer items-center gap-1 rounded-full bg-background-tertiary-default px-2 py-1 text-caption-1-medium text-text-primary',
          'outline-none transition-colors duration-150 ease hover:bg-background-tertiary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring',
        )}
      >
        <IconLinkM aria-hidden className="size-3.5 shrink-0 text-accent-500" />
        <span className="truncate">{sourceTitle}</span>
      </AriaButton>
      <MenuPopover placement="bottom end" className="w-64">
        <p className="px-2 pt-1 pb-2 text-caption-1-regular text-text-secondary">{t('sideChat.linkedHint', { title: sourceTitle })}</p>
        <Menu
          aria-label={t('sideChat.linked', { title: sourceTitle })}
          onAction={(key) => {
            if (key === 'unlink') session.liveTranscripts.unlink(conversation.id);
            else if (key === 'relink' && linkable) linkTo(linkable.id);
          }}
        >
          {linkable && linkable.id !== link.sourceConversationId ? (
            <MenuItem id="relink" icon={IconLinkM} textValue={t('sideChat.relink')}>{t('sideChat.relink')}</MenuItem>
          ) : null}
          <MenuItem id="unlink" icon={IconLinkUnlinkM} textValue={t('sideChat.unlink')}>{t('sideChat.unlink')}</MenuItem>
        </Menu>
      </MenuPopover>
    </MenuTrigger>
  );
}
