import type { WorkspaceRecord } from '@todex/protocol/todex';
import { t } from '../../i18n';
import type { ConversationRecord } from '../conversation/conversationHelpers';
import { sanitizeSlug } from '../workspace/workspaceHelpers';

export type TerminalLifecycleState = 'idle' | 'starting' | 'running' | 'stopping' | 'exited' | 'error';

/** What a terminal runs: a local shell in a conversation's workspace, or
 * `ssh -tt <host>` on the backend machine (`terminal.start` with `ssh`). */
export type TerminalTarget =
  | { kind: 'workspace'; workspace: WorkspaceRecord; conversation: ConversationRecord }
  /** SSH terminals run `ssh -tt <host>` on the backend picked in the SSH view. */
  | { kind: 'ssh'; host: string; backendConnectionId: string };

export type TerminalClientState = {
  terminalId: string;
  /** Set for SSH terminals; `workspaceId`/`conversationId`/`cwd` are empty then. */
  ssh?: { host: string };
  /** Backend profile running the terminal. */
  backendConnectionId?: string;
  workspaceId: string;
  conversationId: string;
  tenantId: string;
  cwd: string;
  shell: string;
  rows: number;
  cols: number;
  status: TerminalLifecycleState;
  error: string;
  /** Set when the exit was requested (terminal.stop from any client or an
   * observed terminal.stopping); suppresses the auto-restart, matching the
   * mobile client's `state == .stopping` check. Cleared on terminal.started. */
  stopRequested?: boolean;
  pid?: number | null;
  exitCode?: number | null;
  /** When an SSH terminal was started with a saved password; an early ssh
   * failure then retries without it so the user can sign in at the prompt. */
  sshPasswordAt?: number;
  updatedAt: number;
};

export type TerminalStartOptions = {
  cwd: string;
  shell: string;
  rows: number;
  cols: number;
  terminalId?: string;
  preserveOutput?: boolean;
  /** SSH only: skip the saved password and let ssh prompt in the terminal. */
  interactive?: boolean;
};

/** An unanswered `terminal.attach` is sent again after this long. */
export const TERMINAL_ATTACH_TIMEOUT_MS = 5000;

/** At most this many non-live terminal records are kept (LRU by updatedAt);
 * live PTYs are never evicted. Mirrors the mobile client's maxTerminals = 8. */
export const TERMINAL_MAX_CACHED_TERMINALS = 8;

const TERMINAL_LIVE_STATUSES: ReadonlySet<TerminalLifecycleState> = new Set(['starting', 'running', 'stopping']);

export const DEFAULT_TERMINAL_ROWS = 24;

export const DEFAULT_TERMINAL_COLS = 80;

export function terminalIdForConversation(conversationId: string, suffix = ''): string {
  const base = `term_${conversationId.replace(/[^a-zA-Z0-9_-]+/g, '_')}`;
  const normalizedSuffix = suffix.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return normalizedSuffix ? `${base}_${normalizedSuffix}` : base;
}

export function terminalStatusLabel(status: TerminalLifecycleState): string {
  switch (status) {
    case 'starting':
      return t('terminal.starting');
    case 'running':
      return t('terminal.running');
    case 'stopping':
      return t('terminal.stopping');
    case 'exited':
      return t('terminal.exited');
    case 'error':
      return t('terminal.error');
    case 'idle':
    default:
      return t('terminal.idle');
  }
}

/** Equal apart from `updatedAt`: storing the update would only re-render. */
export function sameTerminalState(a: TerminalClientState, b: TerminalClientState): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof TerminalClientState>);
  for (const key of keys) {
    if (key === 'updatedAt') continue;
    if (key === 'ssh' ? a.ssh?.host !== b.ssh?.host : a[key] !== b[key]) return false;
  }
  return true;
}

/** LRU-evicts terminal records past TERMINAL_MAX_CACHED_TERMINALS, skipping any
 * PTY that may still be alive so its state stays queryable. Returns the input
 * unchanged when nothing needs to go. */
export function evictIdleTerminalStates(current: Record<string, TerminalClientState>): Record<string, TerminalClientState> {
  const idle = Object.values(current)
    .filter((terminal) => !TERMINAL_LIVE_STATUSES.has(terminal.status))
    .sort((a, b) => a.updatedAt - b.updatedAt);
  if (idle.length <= TERMINAL_MAX_CACHED_TERMINALS) return current;
  const evicted = new Set(idle.slice(0, idle.length - TERMINAL_MAX_CACHED_TERMINALS).map((terminal) => terminal.terminalId));
  const next = { ...current };
  for (const terminalId of evicted) delete next[terminalId];
  return next;
}
