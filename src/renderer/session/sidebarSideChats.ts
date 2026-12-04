import type { LiveTranscriptLink } from '@todex/protocol/liveTranscript';
import { SIDEBAR_AGENT_CALL_LIMIT } from './sidebarAgentCalls';

/**
 * Side chats of one sidebar list, nested under the conversation each reads
 * live (its live transcript link). A conversation nests only when its source
 * is in the same list and does not nest itself, so the tree is one level
 * deep and a pair reading each other stays at the top. `top` keeps the
 * list's order; each parent's children keep it too.
 */
export function nestSideChats<T extends { id: string }>(
  conversations: readonly T[],
  links: Readonly<Record<string, LiveTranscriptLink>>,
): { top: T[]; childrenOf: Map<string, T[]> } {
  const listed = new Set(conversations.map((conversation) => conversation.id));
  const sourceOf = (id: string) => {
    const source = links[id]?.sourceConversationId;
    return source && source !== id && listed.has(source) ? source : undefined;
  };
  const top: T[] = [];
  const childrenOf = new Map<string, T[]>();
  for (const conversation of conversations) {
    const source = sourceOf(conversation.id);
    if (!source || sourceOf(source)) {
      top.push(conversation);
      continue;
    }
    const list = childrenOf.get(source);
    if (list) list.push(conversation);
    else childrenOf.set(source, [conversation]);
  }
  return { top, childrenOf };
}

/**
 * The side chats shown under a parent, like its agent calls: working ones
 * always, the rest only while the parent (or that side chat) is selected.
 * Working ones first; `hidden` counts those past the limit.
 */
export function visibleSideChats<T extends { id: string }>(input: {
  children: readonly T[];
  parentSelected: boolean;
  selectedId?: string;
  isActive: (conversation: T) => boolean;
  limit?: number;
}): { items: T[]; hidden: number } {
  const visible = input.children
    .map((conversation) => ({ conversation, active: input.isActive(conversation) }))
    .filter(({ conversation, active }) => active || input.parentSelected || conversation.id === input.selectedId)
    .sort((left, right) => Number(right.active) - Number(left.active))
    .map(({ conversation }) => conversation);
  const limit = input.limit ?? SIDEBAR_AGENT_CALL_LIMIT;
  // The selected side chat always shows, even past the limit.
  const items = visible.slice(0, limit);
  const selected = visible.slice(limit).find((conversation) => conversation.id === input.selectedId);
  if (selected) items.push(selected);
  return { items, hidden: Math.max(0, visible.length - items.length) };
}
