import type { AgentCallSession, AgentCallStatus } from '@todex/protocol/agentCalling';
import type { ConversationManifest } from '@todex/protocol/v2';

/** Agent rows shown under one conversation before the rest folds into a count. */
export const SIDEBAR_AGENT_CALL_LIMIT = 3;

/** An agent a conversation called, as the sidebar lists it under that conversation. */
export type SidebarAgentCall = {
  childConversationId: string;
  /** Provider id; '' when not known yet. */
  agent: string;
  /** The Agent preset the child was started from. */
  presetId?: string;
  presetName?: string;
  status: AgentCallStatus;
  /** Still working (running or waiting for a permission). */
  active: boolean;
};

function isActive(status: AgentCallStatus): boolean {
  return status === 'running' || status === 'waiting_permission';
}

/** A listed child's status; the list only tells whether it is still working. */
function manifestStatus(status: string): AgentCallStatus {
  if (status === 'running') return 'running';
  if (status === 'waitingPermission') return 'waiting_permission';
  return status === 'failed' ? 'failed' : 'completed';
}

/**
 * The agents `selected`-or-not conversation called. `live` is the parent's
 * own record of its calls (known once its history is loaded, updated as
 * events arrive); `children` its child conversations from the backend's list
 * (refreshed on a timer), which cover parents that are not open. Working
 * agents always show; finished ones only under the selected conversation.
 * Newest first, working ones ahead; `hidden` counts those past the limit.
 */
export function sidebarAgentCalls(input: {
  live?: readonly AgentCallSession[];
  children?: readonly ConversationManifest[];
  selected: boolean;
  limit?: number;
}): { items: SidebarAgentCall[]; hidden: number } {
  const calls = new Map<string, SidebarAgentCall & { order: number }>();
  for (const child of input.children ?? []) {
    const status = manifestStatus(child.status);
    calls.set(child.id, {
      childConversationId: child.id,
      agent: child.provider,
      ...(child.agentPreset ? { presetId: child.agentPreset.id, presetName: child.agentPreset.name } : {}),
      status,
      active: isActive(status),
      order: Date.parse(child.updatedAt) || 0,
    });
  }
  // The parent's journal is the fresher source for the children it knows.
  for (const call of input.live ?? []) {
    const listed = calls.get(call.childConversationId);
    calls.set(call.childConversationId, {
      childConversationId: call.childConversationId,
      agent: call.agent || listed?.agent || '',
      ...(call.presetId ?? listed?.presetId ? { presetId: call.presetId ?? listed?.presetId } : {}),
      ...(call.presetName ?? listed?.presetName ? { presetName: call.presetName ?? listed?.presetName } : {}),
      status: call.status,
      active: isActive(call.status),
      order: Math.max(listed?.order ?? 0, Date.parse(call.turns[call.turns.length - 1]?.startedAt ?? '') || 0),
    });
  }
  const visible = [...calls.values()]
    .filter((call) => call.active || input.selected)
    .sort((left, right) => Number(right.active) - Number(left.active) || right.order - left.order);
  const limit = input.limit ?? SIDEBAR_AGENT_CALL_LIMIT;
  return {
    items: visible.slice(0, limit).map(({ order: _order, ...call }) => call),
    hidden: Math.max(0, visible.length - limit),
  };
}

/** Child conversations grouped by their parent's backend conversation id. */
export function agentCallChildrenByParent(manifests: readonly ConversationManifest[]): Map<string, ConversationManifest[]> {
  const byParent = new Map<string, ConversationManifest[]>();
  for (const manifest of manifests) {
    if (!manifest.parentConversationId) continue;
    const list = byParent.get(manifest.parentConversationId);
    if (list) list.push(manifest);
    else byParent.set(manifest.parentConversationId, [manifest]);
  }
  return byParent;
}
