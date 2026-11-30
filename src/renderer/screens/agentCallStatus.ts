import type { AgentCallStatus } from '@todex/protocol/agentCalling';
import type { MessageKey } from '../i18n';

export const AGENT_CALL_STATUS_LABELS: Record<AgentCallStatus, MessageKey> = {
  running: 'agentCalls.statusRunning',
  waiting_permission: 'agentCalls.statusWaitingPermission',
  completed: 'agentCalls.statusCompleted',
  failed: 'agentCalls.statusFailed',
  cancelled: 'agentCalls.statusCancelled',
  interrupted: 'agentCalls.statusInterrupted',
};

/** The dot beside an agent call still working: green while it runs, amber
 * while it waits for approval; `undefined` once it finished. */
export const AGENT_CALL_DOT_CLASS: Partial<Record<AgentCallStatus, string>> = {
  running: 'bg-chart-7',
  waiting_permission: 'bg-chart-8',
};
