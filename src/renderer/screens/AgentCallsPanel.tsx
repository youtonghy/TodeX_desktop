import { useMemo } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { IconTeamLine } from '@/components/foundations/icons/icons';
import { isActiveAgentCallStatus, type AgentCallSession, type AgentCallStatus } from '@todex/protocol/agentCalling';
import { providerDisplayName, type AgentPreset } from '@todex/protocol/v2';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { Badge } from '@/components/base/badges/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast-store';
import { cx } from '@/utils/cx';
import { ProviderIcon } from '../components/ProviderIcon';
import { presetAvatar } from '../session/agentPresetAvatar';
import type { TodeXSession } from '../session/useTodeXSession';
import { useT } from '../i18n';
import { AGENT_CALL_DOT_CLASS, AGENT_CALL_STATUS_LABELS } from './agentCallStatus';

type Props = {
  session: TodeXSession;
  /** Local id of the calling (parent) conversation. */
  conversationId?: string;
  /** Shows the child conversation beside the main one (a side chat tab). */
  onOpenConversation?: (conversationId: string) => void;
};

const NO_CALLS: AgentCallSession[] = [];

/** The model and effort of a call's latest turn, as its row's second line. */
function turnDetails(call: AgentCallSession): string {
  const latest = call.turns[call.turns.length - 1];
  return [latest?.model, latest?.reasoningEffort].filter(Boolean).join(' · ');
}

/** Calls still working first, then the newest, so the ones that need
 * attention stay in reach as the list grows. */
function orderedCalls(calls: readonly AgentCallSession[]): AgentCallSession[] {
  const started = (call: AgentCallSession) => Date.parse(call.turns[call.turns.length - 1]?.startedAt ?? '') || 0;
  return [...calls].sort((left, right) => Number(isActiveAgentCallStatus(right.status)) - Number(isActiveAgentCallStatus(left.status))
    || started(right) - started(left));
}

/** One agent a conversation called: its avatar, its name (the preset's when
 * it ran as one) and the model it works with. The whole row opens the
 * child's conversation in a side chat tab; the child's own chat carries the
 * stop button. */
function AgentCallRow({ call, name, preset, onOpen }: {
  call: AgentCallSession;
  name: string;
  preset: AgentPreset | undefined;
  onOpen: () => void;
}) {
  const t = useT();
  const details = turnDetails(call);
  const status: AgentCallStatus = call.status;
  const dot = AGENT_CALL_DOT_CLASS[status];
  return (
    <AriaButton
      className={cx(
        'flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-start',
        'outline-none transition-colors duration-150 ease hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring',
      )}
      onPress={onOpen}
    >
      <span className="relative flex size-8 shrink-0 items-center justify-center">
        {preset ? (
          // The preset's avatar; it moves only while the agent works.
          <AgentAvatar config={presetAvatar(preset)} size={32} paused={!isActiveAgentCallStatus(status)} label={name} />
        ) : (
          // The provider's own colors, like the sidebar's agent rows.
          <ProviderIcon provider={call.agent} className="size-6 text-foreground-icon-secondary" colored />
        )}
        {dot ? (
          <span
            aria-label={t(AGENT_CALL_STATUS_LABELS[status])}
            className={cx('absolute -end-0.5 -bottom-0.5 size-2 rounded-full', dot)}
          />
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-medium text-text-primary">{name}</span>
        <span className="truncate text-caption-1-regular text-text-tertiary">{details || t('agentCalls.defaultModel')}</span>
      </span>
    </AriaButton>
  );
}

/** Workbench tab: the agents a conversation's agent called through the
 * `todex_agents` MCP server (Agent Calling), running ones first. A row opens
 * the child's conversation beside the main one, without leaving it. */
export function AgentCallsPanel({ session, conversationId, onOpenConversation }: Props) {
  const t = useT();
  const calls = useMemo(
    () => orderedCalls(conversationId ? session.agentCallsByConversation[conversationId] ?? NO_CALLS : NO_CALLS),
    [conversationId, session.agentCallsByConversation],
  );
  const conversation = session.conversations.find(item => item.id === conversationId);
  const providers = session.v2ProvidersByBackend[conversation?.backendConnectionId ?? session.activeBackendConnectionId] ?? session.v2Providers;
  const agentName = (agent: string) => (agent
    ? providers.find(item => item.id === agent)?.displayName || providerDisplayName(agent)
    : t('agentCalls.unknownAgent'));
  const open = (call: AgentCallSession) => {
    if (!conversationId || !onOpenConversation) return;
    // The record is registered without taking the main view: the side chat
    // shows it and the conversation the call came from stays put.
    void session.openAgentCallConversation(conversationId, call.childConversationId, call.title, { select: false })
      .then(localId => onOpenConversation(localId))
      .catch((error: unknown) => toast.danger(t('agentCalls.openFailed'), { description: error instanceof Error ? error.message : undefined }));
  };
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-title-3-semibold text-text-primary">
          <IconTeamLine aria-hidden className="size-5 text-foreground-icon-secondary" />
          {t('agentCalls.title')}
        </h2>
        {calls.length ? <Badge>{calls.length}</Badge> : null}
      </div>
      <ScrollArea className="flex-1" contentClassName="flex flex-col gap-1" surface="secondary">
        {calls.length && conversationId ? (
          calls.map((call) => {
            const preset = call.presetId ? session.agentPresetsById[call.presetId] : undefined;
            return (
              <AgentCallRow
                key={call.childConversationId}
                call={call}
                name={call.presetName || agentName(call.agent)}
                preset={preset}
                onOpen={() => open(call)}
              />
            );
          })
        ) : (
          <p className="text-body-regular text-text-secondary">{t('agentCalls.empty')}</p>
        )}
      </ScrollArea>
    </div>
  );
}
