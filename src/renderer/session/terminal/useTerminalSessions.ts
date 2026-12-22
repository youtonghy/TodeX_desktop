import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createRequestId, type ConnectionSettings, type ServerEvent } from '@todex/protocol/todex';
import { isLocalTerminalHost } from '@todex/protocol/ssh';
import { t } from '../../i18n';
import { loadSshPassword } from '../../lib/sshPasswordStore';
import { ownerBackendId } from '../backendRouting';
import type { ConversationStores } from '../conversationStore';
import { getTerminalPreferences } from '../terminalPreferences';
import { TerminalStreamStore } from '@todex/protocol/terminalStream';
import { terminalViews } from './terminalViewPool';
import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
  TERMINAL_ATTACH_TIMEOUT_MS,
  evictIdleTerminalStates,
  sameTerminalState,
  terminalIdForConversation,
  type TerminalClientState,
  type TerminalLifecycleState,
  type TerminalStartOptions,
  type TerminalTarget,
} from './terminalHelpers';
import type { BackendWakeGate } from '../sessionInternals';
import type { TimelineTarget } from '../conversation/conversationHelpers';

const SSH_PASSWORD_FALLBACK_WINDOW_MS = 30_000;

export type SendProtocolMessageFn = (
  type: string,
  payload: Record<string, unknown>,
  requestId?: string,
  target?: TimelineTarget,
  backendId?: string,
) => boolean;

export type UseTerminalSessionsDeps = {
  stores: ConversationStores;
  settings: ConnectionSettings;
  settingsForBackend: (backendId: string) => ConnectionSettings;
  activeBackendConnectionIdRef: MutableRefObject<string>;
  noWorkspaceBackendIdRef: MutableRefObject<string>;
  activeWorkspaceRef: MutableRefObject<string>;
  activeConversationRef: MutableRefObject<string>;
  backendWakeGateRef: MutableRefObject<BackendWakeGate | null>;
  sendProtocolMessageRef: MutableRefObject<SendProtocolMessageFn>;
  setLastError: (value: string | ((current: string) => string)) => void;
};

/**
 * Manages terminal PTY lifecycle, replay/snapshot reattachment, SSH password
 * fallback, and off-React terminal output streams.
 */
export function useTerminalSessions(deps: UseTerminalSessionsDeps) {
  const {
    stores,
    settings,
    settingsForBackend,
    activeBackendConnectionIdRef,
    noWorkspaceBackendIdRef,
    activeWorkspaceRef,
    activeConversationRef,
    backendWakeGateRef,
    sendProtocolMessageRef,
    setLastError,
  } = deps;

  const [terminalById, setTerminalById] = useState<Record<string, TerminalClientState>>({});
  const terminalByIdRef = useRef<Record<string, TerminalClientState>>({});
  /** Terminal output, kept out of React state: views subscribe to it. */
  const terminalStreamsRef = useRef(new TerminalStreamStore());
  /** Whether each backend replays terminal output (`terminalReplay` in /v2/version). */
  const terminalReplayRef = useRef(new Map<string, boolean>());
  /** Whether each backend answers a fresh attach with a screen snapshot. */
  const terminalSnapshotRef = useRef(new Map<string, boolean>());
  /** Whether each backend takes `terminal.pause` and `flow: 1`. */
  const terminalFlowRef = useRef(new Map<string, boolean>());
  /** `flow: 1` declares this client follows flow control: the backend then
   * skips `terminal.input.accepted`, which nothing here reads. */
  const flowFields = (backendId: string) => (terminalFlowRef.current.get(backendId) ? { flow: 1 } : {});
  /** Terminal opens waiting for their backend's version. */
  const pendingTerminalOpensRef = useRef(new Map<string, () => void>());
  /** Starts to send when `terminal.attached` reports no running terminal. */
  const startOnMissingRef = useRef(new Map<string, () => void>());
  /** When each terminal's attach went out; one at a time per terminal. */
  const attachSentAtRef = useRef(new Map<string, number>());

  const attachTerminalRef = useRef<(terminalId: string, fresh?: boolean) => boolean>(() => false);
  const reattachTerminalsRef = useRef<(backendId?: string) => void>(() => {});
  const requestTerminalStatusRef = useRef<(target: TerminalTarget, terminalId?: string) => boolean>(() => false);
  const startTerminalSessionRef = useRef<((target: TerminalTarget, options: TerminalStartOptions) => boolean) | null>(null);

  useEffect(() => {
    terminalByIdRef.current = terminalById;
    const streams = terminalStreamsRef.current;
    const ids = Object.keys(terminalById);
    // Views first: a parked view still follows (and so holds) its stream.
    terminalViews.retain(new Set(ids.flatMap((id) => streams.peek(id) ?? [])));
    streams.retain(ids);
  }, [terminalById]);

  const terminalBackendId = useCallback((target: TerminalTarget) => (
    target.kind === 'ssh'
      ? (target.backendConnectionId || activeBackendConnectionIdRef.current)
      : ownerBackendId(target.conversation, target.workspace, noWorkspaceBackendIdRef.current)
  ), [activeBackendConnectionIdRef, noWorkspaceBackendIdRef]);

  const terminalTenantId = useCallback((target: TerminalTarget) => (
    (target.kind === 'workspace' && target.workspace.tenantId)
    || settingsForBackend(terminalBackendId(target)).tenantId
  ), [settingsForBackend, terminalBackendId]);

  /** Shows an error inside the terminal, in red, like the backend's own errors. */
  const appendTerminalError = useCallback((terminalId: string, text: string) => {
    terminalStreamsRef.current.get(terminalId).append(`\r\n\x1b[31m${text.replace(/\r?\n/g, '\r\n')}\x1b[0m\r\n`);
  }, []);

  const handleTerminalEvent = useCallback((event: ServerEvent, data: Record<string, unknown>) => {
    if (event.type === 'error') {
      if (data.code === 'EVENT_STREAM_LAGGED') {
        reattachTerminalsRef.current();
        return false;
      }
      const failedTerminalId = typeof data.terminalId === 'string' ? data.terminalId : '';
      if (!failedTerminalId || !terminalByIdRef.current[failedTerminalId]) {
        return false;
      }
      const message = typeof data.message === 'string' ? data.message : 'terminal error';
      if (/is not running/.test(message)) {
        setTerminalById((current) => {
          const existing = current[failedTerminalId];
          if (!existing || (existing.status !== 'running' && existing.status !== 'stopping')) return current;
          return { ...current, [failedTerminalId]: { ...existing, status: 'exited', exitCode: null, updatedAt: Date.now() } };
        });
      } else {
        appendTerminalError(failedTerminalId, message);
        setTerminalById((current) => {
          const existing = current[failedTerminalId];
          if (!existing || existing.status !== 'starting') return current;
          return { ...current, [failedTerminalId]: { ...existing, status: 'error', error: message, updatedAt: Date.now() } };
        });
      }
      return true;
    }
    if (!event.type.startsWith('terminal.')) {
      return false;
    }
    if (event.type === 'terminal.audit') {
      return true;
    }

    const rawTerminalId = data.terminalId ?? data.terminal_id ?? event.pane_id;
    const terminalId = typeof rawTerminalId === 'string' ? rawTerminalId : '';
    if (!terminalId && event.type !== 'terminal.status') {
      return true;
    }

    if (event.type === 'terminal.output') {
      const text = typeof data.data === 'string' ? data.data : '';
      const seq = typeof data.seq === 'number' ? data.seq : undefined;
      if (text && terminalStreamsRef.current.get(terminalId).applyOutput(text, seq) === 'gap') {
        attachTerminalRef.current(terminalId);
      }
      return true;
    }
    if (event.type === 'terminal.input.accepted') {
      return true;
    }
    if (event.type === 'terminal.cleared') {
      terminalStreamsRef.current.get(terminalId).clear();
      return true;
    }
    if (event.type === 'terminal.attached') {
      attachSentAtRef.current.delete(terminalId);
    }
    if (event.type === 'terminal.attached' && data.running !== true) {
      const start = startOnMissingRef.current.get(terminalId);
      startOnMissingRef.current.delete(terminalId);
      if (start) {
        start();
        return true;
      }
      setTerminalById((current) => {
        const existing = current[terminalId];
        if (!existing || (existing.status !== 'running' && existing.status !== 'stopping')) return current;
        return { ...current, [terminalId]: { ...existing, status: 'exited', exitCode: null, updatedAt: Date.now() } };
      });
      return true;
    }
    if (event.type === 'terminal.attached') {
      startOnMissingRef.current.delete(terminalId);
      terminalStreamsRef.current.get(terminalId).applyAttached({
        reset: data.reset === true,
        data: typeof data.data === 'string' ? data.data : '',
        seq: typeof data.seq === 'number' ? data.seq : 0,
      });
    }

    if (event.type === 'terminal.status') {
      const terminals = Array.isArray(data.terminals) ? data.terminals : [];
      const requestedId = typeof data.terminalId === 'string' ? data.terminalId : '';
      setTerminalById((current) => {
        let next = current;
        const requested = requestedId ? current[requestedId] : undefined;
        if (
          requested
          && (requested.status === 'running' || requested.status === 'stopping')
          && !terminals.some((item) => item && typeof item === 'object' && (item as Record<string, unknown>).terminalId === requestedId)
        ) {
          next = { ...current, [requestedId]: { ...requested, status: 'exited', exitCode: null, updatedAt: Date.now() } };
        }
        terminals.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const record = item as Record<string, unknown>;
          const statusTerminalId = typeof record.terminalId === 'string' ? record.terminalId : '';
          const existing = statusTerminalId ? current[statusTerminalId] : null;
          if (!statusTerminalId || !existing) return;
          const updated: TerminalClientState = {
            ...existing,
            status: 'running',
            cwd: typeof record.cwd === 'string' ? record.cwd : existing.cwd,
            shell: typeof record.shell === 'string' ? record.shell : existing.shell,
            rows: typeof record.rows === 'number' ? record.rows : existing.rows,
            cols: typeof record.cols === 'number' ? record.cols : existing.cols,
            pid: typeof record.pid === 'number' ? record.pid : existing.pid,
            error: '',
            stopRequested: false,
            updatedAt: Date.now(),
          };
          if (sameTerminalState(existing, updated)) return;
          if (next === current) next = { ...current };
          next[statusTerminalId] = updated;
        });
        return evictIdleTerminalStates(next);
      });
      return true;
    }

    const rawWorkspaceId = data.workspaceId ?? data.workspace_id ?? event.workspace_id;
    const workspaceId = typeof rawWorkspaceId === 'string' ? rawWorkspaceId : '';
    const rawTenantId = data.tenantId ?? data.tenant_id;
    const tenantId = typeof rawTenantId === 'string' ? rawTenantId : '';
    const rawCwd = data.cwd;
    const cwd = typeof rawCwd === 'string' ? rawCwd : '';
    const rawShell = data.shell;
    const shell = typeof rawShell === 'string' ? rawShell : '';
    const conversation = stores.conversations.get().find((item) => terminalIdForConversation(item.id) === terminalId);
    const conversationId = conversation?.id ?? activeConversationRef.current;

    const known = terminalByIdRef.current[terminalId];
    if (
      event.type === 'terminal.exited'
      && data.exitCode === 255
      && known?.ssh
      && known.sshPasswordAt !== undefined
      && Date.now() - known.sshPasswordAt < SSH_PASSWORD_FALLBACK_WINDOW_MS
      && !known.stopRequested
      && known.status !== 'stopping'
    ) {
      const host = known.ssh.host;
      window.setTimeout(() => {
        startTerminalSessionRef.current?.({ kind: 'ssh', host, backendConnectionId: known.backendConnectionId ?? '' }, {
          terminalId, cwd: '', shell: '', rows: known.rows, cols: known.cols, preserveOutput: true, interactive: true,
        });
      }, 0);
    }

    setTerminalById((current) => {
      const existing = current[terminalId];
      const base: TerminalClientState = existing ?? {
        terminalId,
        workspaceId: workspaceId || conversation?.workspaceId || activeWorkspaceRef.current,
        conversationId,
        tenantId: tenantId || settings.tenantId,
        cwd: cwd || (conversation
          ? stores.workspaces.get().find((workspace) => workspace.id === conversation.workspaceId)?.path ?? ''
          : ''),
        shell,
        rows: DEFAULT_TERMINAL_ROWS,
        cols: DEFAULT_TERMINAL_COLS,
        status: 'idle',
        error: '',
        pid: null,
        exitCode: null,
        updatedAt: Date.now(),
      };
      let status: TerminalLifecycleState = base.status;
      let error = base.error;
      let exitCode = base.exitCode;
      let stopRequested = base.stopRequested ?? false;
      let sshHost = base.ssh?.host;

      if (event.type === 'terminal.started' || event.type === 'terminal.attached') {
        status = 'running';
        const payloadSsh = data.ssh && typeof data.ssh === 'object' ? (data.ssh as Record<string, unknown>).host : undefined;
        if (typeof payloadSsh === 'string' && payloadSsh) sshHost = payloadSsh;
        error = '';
        stopRequested = false;
      } else if (event.type === 'terminal.stopping') {
        status = 'stopping';
        stopRequested = true;
      } else if (event.type === 'terminal.exited') {
        status = 'exited';
        exitCode = typeof data.exitCode === 'number' ? data.exitCode : null;
        stopRequested = stopRequested || base.status === 'stopping' || data.stoppedByRequest === true;
      } else if (event.type === 'terminal.error') {
        status = 'error';
        error = typeof data.error === 'string' ? data.error : 'terminal error';
      }

      const updated: TerminalClientState = {
        ...base,
        ...(sshHost ? { ssh: { host: sshHost } } : {}),
          workspaceId: workspaceId || base.workspaceId,
          conversationId: base.conversationId || conversationId,
          tenantId: tenantId || base.tenantId,
          cwd: cwd || base.cwd,
          shell: shell || base.shell,
          rows: typeof data.rows === 'number' ? data.rows : base.rows,
          cols: typeof data.cols === 'number' ? data.cols : base.cols,
        pid: typeof data.pid === 'number' ? data.pid : base.pid,
        exitCode,
        status,
        error,
        stopRequested,
        updatedAt: Date.now(),
      };
      // Attaches and resizes mostly confirm what is known already.
      if (existing && sameTerminalState(existing, updated)) return current;
      return evictIdleTerminalStates({ ...current, [terminalId]: updated });
    });

    if (event.type === 'terminal.error') {
      appendTerminalError(terminalId, typeof data.error === 'string' ? data.error : 'terminal error');
    }
    return true;
  }, [activeConversationRef, activeWorkspaceRef, appendTerminalError, settings.tenantId, stores]);

  const seedTerminalState = useCallback((target: TerminalTarget, patch: Partial<TerminalClientState> = {}) => {
    const workspace = target.kind === 'workspace' ? target.workspace : null;
    const terminalId = patch.terminalId?.trim() || terminalIdForConversation(
      target.kind === 'workspace' ? target.conversation.id : `ssh_${target.host}`,
    );
    setTerminalById((current) => {
      const existing = current[terminalId];
      const base: TerminalClientState = {
        terminalId,
        ...(target.kind === 'ssh' ? { ssh: { host: target.host } } : {}),
        workspaceId: workspace?.id ?? '',
        conversationId: target.kind === 'workspace' ? target.conversation.id : '',
        backendConnectionId: terminalBackendId(target),
        tenantId: terminalTenantId(target),
        cwd: workspace?.path ?? '',
        shell: '',
        rows: DEFAULT_TERMINAL_ROWS,
        cols: DEFAULT_TERMINAL_COLS,
        status: 'idle',
        error: '',
        pid: null,
        exitCode: null,
        updatedAt: Date.now(),
      };
      const merged: TerminalClientState = { ...base, ...existing, ...patch };
      return evictIdleTerminalStates({
        ...current,
        [terminalId]: merged,
      });
    });
    return terminalId;
  }, [terminalBackendId, terminalTenantId]);

  const sendTerminalStart = useCallback((
    target: TerminalTarget,
    terminalId: string,
    { cwd, shell, rows, cols }: { cwd: string; shell: string; rows: number; cols: number },
    password?: string,
  ) => {
    const backendId = terminalBackendId(target);
    const sent = sendProtocolMessageRef.current('terminal.start', target.kind === 'ssh' ? {
      ...flowFields(backendId),
      terminalId,
      tenantId: terminalTenantId(target),
      cwd: '',
      ssh: { host: target.host, ...(password ? { password } : {}) },
      rows,
      cols,
      ...(isLocalTerminalHost(target.host) ? { shellIntegration: getTerminalPreferences().shellIntegration } : {}),
    } : {
      ...flowFields(backendId),
      terminalId,
      tenantId: target.workspace.tenantId || settings.tenantId,
      workspaceId: target.workspace.id,
      cwd,
      shell: shell || undefined,
      rows,
      cols,
      shellIntegration: getTerminalPreferences().shellIntegration,
    }, createRequestId('terminal-start'), undefined, backendId);
    if (!sent) {
      setTerminalById((current) => {
        const existing = current[terminalId];
        if (!existing) return current;
        return {
          ...current,
          [terminalId]: {
            ...existing,
            status: 'error',
            error: t('sess.connectBackendFirst'),
            updatedAt: Date.now(),
          },
        };
      });
      appendTerminalError(terminalId, t('sess.connectBackendFirst'));
      return false;
    }
    return true;
  }, [appendTerminalError, sendProtocolMessageRef, settings.tenantId, terminalBackendId, terminalTenantId]);

  const startTerminalSession = useCallback((target: TerminalTarget, options: TerminalStartOptions) => {
    const workspace = target.kind === 'workspace' ? target.workspace : null;
    const cwd = workspace ? options.cwd.trim() || workspace.path : '';
    const shell = options.shell.trim();
    const rows = Number.isFinite(options.rows) ? Math.round(options.rows) : DEFAULT_TERMINAL_ROWS;
    const cols = Number.isFinite(options.cols) ? Math.round(options.cols) : DEFAULT_TERMINAL_COLS;
    const terminalId = seedTerminalState(target, {
      terminalId: options.terminalId,
      cwd,
      shell,
      rows,
      cols,
      status: 'starting',
      error: '',
      exitCode: null,
      stopRequested: false,
      sshPasswordAt: undefined,
    });
    const stream = terminalStreamsRef.current.get(terminalId);
    stream.restart();
    if (!options.preserveOutput) stream.clear();
    startOnMissingRef.current.delete(terminalId);
    if (target.kind === 'ssh' && !options.interactive) {
      void loadSshPassword(terminalBackendId(target), target.host).then((password) => {
        if (password) {
          setTerminalById((current) => {
            const existing = current[terminalId];
            return existing ? { ...current, [terminalId]: { ...existing, sshPasswordAt: Date.now() } } : current;
          });
        }
        sendTerminalStart(target, terminalId, { cwd, shell, rows, cols }, password ?? undefined);
      });
      return true;
    }
    return sendTerminalStart(target, terminalId, { cwd, shell, rows, cols });
  }, [seedTerminalState, sendTerminalStart, terminalBackendId]);
  startTerminalSessionRef.current = startTerminalSession;

  const sendTerminalInput = useCallback((terminalId: string, tenantId: string, data: string) => {
    const sent = sendProtocolMessageRef.current('terminal.input', {
      terminalId,
      tenantId,
      data,
    }, createRequestId('terminal-input'));
    if (sent) return true;
    if (terminalByIdRef.current[terminalId]) {
      appendTerminalError(terminalId, t('sess.connectBackendFirst'));
    }
    return false;
  }, [appendTerminalError, sendProtocolMessageRef]);

  const stopTerminalSession = useCallback((terminalId: string, tenantId: string, force = false) => {
    setTerminalById((current) => {
      const existing = current[terminalId];
      if (!existing) return current;
      return {
        ...current,
        [terminalId]: {
          ...existing,
          status: 'stopping',
          stopRequested: true,
          updatedAt: Date.now(),
        },
      };
    });
    return sendProtocolMessageRef.current('terminal.stop', {
      terminalId,
      tenantId,
      force,
    }, createRequestId('terminal-stop'));
  }, [sendProtocolMessageRef]);

  const resizeTerminalSession = useCallback((terminalId: string, tenantId: string, rows: number, cols: number) => {
    const nextRows = Number.isFinite(rows) ? Math.round(rows) : DEFAULT_TERMINAL_ROWS;
    const nextCols = Number.isFinite(cols) ? Math.round(cols) : DEFAULT_TERMINAL_COLS;
    setTerminalById((current) => {
      const existing = current[terminalId];
      if (!existing || (existing.rows === nextRows && existing.cols === nextCols)) return current;
      return {
        ...current,
        [terminalId]: {
          ...existing,
          rows: nextRows,
          cols: nextCols,
          updatedAt: Date.now(),
        },
      };
    });
    return sendProtocolMessageRef.current('terminal.resize', {
      terminalId,
      tenantId,
      rows: nextRows,
      cols: nextCols,
    }, createRequestId('terminal-resize'));
  }, [sendProtocolMessageRef]);

  const requestTerminalStatus = useCallback((target: TerminalTarget, terminalId?: string) => {
    const resolvedTerminalId = seedTerminalState(target, { terminalId });
    return sendProtocolMessageRef.current('terminal.status', target.kind === 'ssh' ? {
      tenantId: terminalTenantId(target),
      terminalId: resolvedTerminalId,
    } : {
      tenantId: target.workspace.tenantId || settings.tenantId,
      workspaceId: target.workspace.id,
      terminalId: resolvedTerminalId,
    }, createRequestId('terminal-status'), undefined, terminalBackendId(target));
  }, [seedTerminalState, sendProtocolMessageRef, settings.tenantId, terminalBackendId, terminalTenantId]);
  requestTerminalStatusRef.current = requestTerminalStatus;

  const terminalReplayFor = (backendId: string) => terminalReplayRef.current.get(backendId);

  const attachTerminal = useCallback((terminalId: string, fresh = false) => {
    const terminal = terminalByIdRef.current[terminalId];
    if (!terminal) return false;
    const backendId = terminal.backendConnectionId || activeBackendConnectionIdRef.current;
    if (!terminalReplayFor(backendId)) {
      return sendProtocolMessageRef.current('terminal.status', { tenantId: terminal.tenantId, terminalId }, createRequestId('terminal-status'), undefined, backendId);
    }
    const sentAt = attachSentAtRef.current.get(terminalId);
    if (!fresh && sentAt !== undefined && Date.now() - sentAt < TERMINAL_ATTACH_TIMEOUT_MS) return true;
    attachSentAtRef.current.set(terminalId, Date.now());
    const stream = terminalStreamsRef.current.get(terminalId);
    return sendProtocolMessageRef.current('terminal.attach', {
      ...flowFields(backendId),
      terminalId,
      tenantId: terminal.tenantId,
      ...(stream.seq > 0 && !fresh ? { since: stream.seq } : {}),
      rows: terminal.rows,
      cols: terminal.cols,
    }, createRequestId('terminal-attach'), undefined, backendId);
  }, [activeBackendConnectionIdRef, sendProtocolMessageRef]);
  attachTerminalRef.current = attachTerminal;

  const requestTerminalSnapshot = useCallback((terminalId: string) => {
    const terminal = terminalByIdRef.current[terminalId];
    if (!terminal || terminal.status !== 'running') return false;
    const backendId = terminal.backendConnectionId || activeBackendConnectionIdRef.current;
    if (!terminalSnapshotRef.current.get(backendId)) return false;
    return attachTerminal(terminalId, true);
  }, [activeBackendConnectionIdRef, attachTerminal]);

  /** The view skipped output and will ask for a snapshot once it caught up:
   * meanwhile this connection need not receive the terminal's output. Its
   * next `terminal.attach` resumes it. */
  const pauseTerminalOutput = useCallback((terminalId: string) => {
    const terminal = terminalByIdRef.current[terminalId];
    if (!terminal || terminal.status !== 'running') return;
    const backendId = terminal.backendConnectionId || activeBackendConnectionIdRef.current;
    if (!terminalFlowRef.current.get(backendId) || !terminalSnapshotRef.current.get(backendId)) return;
    sendProtocolMessageRef.current('terminal.pause', { terminalId, tenantId: terminal.tenantId }, createRequestId('terminal-pause'), undefined, backendId);
  }, [activeBackendConnectionIdRef, sendProtocolMessageRef]);

  const reattachTerminals = useCallback((backendId?: string) => {
    for (const terminal of Object.values(terminalByIdRef.current)) {
      if (terminal.status !== 'running' && terminal.status !== 'stopping') continue;
      const owner = terminal.backendConnectionId || activeBackendConnectionIdRef.current;
      if (backendId && owner !== backendId) continue;
      attachTerminal(terminal.terminalId);
    }
  }, [activeBackendConnectionIdRef, attachTerminal]);
  reattachTerminalsRef.current = reattachTerminals;

  const openTerminalSession = useCallback((target: TerminalTarget, options: TerminalStartOptions & { autoStart: boolean }) => {
    const frozenBackend = terminalBackendId(target);
    if (backendWakeGateRef.current?.isFrozen(frozenBackend)) {
      void backendWakeGateRef.current.wake(frozenBackend).then(
        () => openTerminalSessionRef.current(target, options),
        (error: unknown) => setLastError(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    const terminalId = seedTerminalState(target, { terminalId: options.terminalId, rows: options.rows, cols: options.cols });
    const backendId = terminalBackendId(target);
    const replay = terminalReplayFor(backendId);
    if (replay === undefined) {
      pendingTerminalOpensRef.current.set(terminalId, () => openTerminalSessionRef.current(target, options));
      return;
    }
    const start = () => {
      if (options.autoStart) startTerminalSessionRef.current?.(target, { ...options, terminalId });
    };
    if (!replay) {
      requestTerminalStatusRef.current(target, terminalId);
      window.setTimeout(() => {
        const latest = terminalByIdRef.current[terminalId];
        if (!latest || latest.status === 'idle' || latest.status === 'exited' || latest.status === 'error') start();
      }, 300);
      return;
    }
    startOnMissingRef.current.set(terminalId, start);
    const stream = terminalStreamsRef.current.get(terminalId);
    const sent = sendProtocolMessageRef.current('terminal.attach', {
      ...flowFields(backendId),
      terminalId,
      tenantId: terminalTenantId(target),
      ...(stream.seq > 0 ? { since: stream.seq } : {}),
      rows: options.rows,
      cols: options.cols,
    }, createRequestId('terminal-attach'), undefined, backendId);
    if (!sent) startOnMissingRef.current.delete(terminalId);
  }, [backendWakeGateRef, seedTerminalState, sendProtocolMessageRef, setLastError, terminalBackendId, terminalTenantId]);
  const openTerminalSessionRef = useRef(openTerminalSession);
  openTerminalSessionRef.current = openTerminalSession;

  const noteTerminalReplay = useCallback((backendId: string, replay: boolean) => {
    terminalReplayRef.current.set(backendId, replay);
    reattachTerminalsRef.current(backendId);
    const waiting = [...pendingTerminalOpensRef.current.entries()];
    for (const [terminalId, open] of waiting) {
      const terminal = terminalByIdRef.current[terminalId];
      const owner = terminal?.backendConnectionId || activeBackendConnectionIdRef.current;
      if (terminal && owner !== backendId) continue;
      pendingTerminalOpensRef.current.delete(terminalId);
      open();
    }
  }, [activeBackendConnectionIdRef]);

  const noteTerminalFeatures = useCallback((backendId: string, { snapshot, flow }: { snapshot: boolean; flow: boolean }) => {
    terminalSnapshotRef.current.set(backendId, snapshot);
    terminalFlowRef.current.set(backendId, flow);
  }, []);

  const clearTerminalOutput = useCallback((terminalId: string) => {
    terminalStreamsRef.current.get(terminalId).clear();
    const terminal = terminalByIdRef.current[terminalId];
    if (!terminal || terminal.status !== 'running') return;
    const backendId = terminal.backendConnectionId || activeBackendConnectionIdRef.current;
    if (terminalReplayFor(backendId)) {
      sendProtocolMessageRef.current('terminal.clear', { terminalId, tenantId: terminal.tenantId }, createRequestId('terminal-clear'), undefined, backendId);
    }
  }, [activeBackendConnectionIdRef, sendProtocolMessageRef]);

  const stopTerminalsWhere = useCallback((matches: (terminal: TerminalClientState) => boolean) => {
    for (const terminal of Object.values(terminalByIdRef.current)) {
      if (!matches(terminal)) continue;
      startOnMissingRef.current.delete(terminal.terminalId);
      pendingTerminalOpensRef.current.delete(terminal.terminalId);
      terminalStreamsRef.current.delete(terminal.terminalId);
      if (terminal.status === 'running' || terminal.status === 'starting' || terminal.status === 'stopping') {
        sendProtocolMessageRef.current('terminal.stop', { terminalId: terminal.terminalId, tenantId: terminal.tenantId, force: true }, createRequestId('terminal-stop'));
      }
    }
  }, [sendProtocolMessageRef]);

  return {
    terminalById,
    setTerminalById,
    terminalByIdRef,
    terminalStreams: terminalStreamsRef.current,
    handleTerminalEvent,
    seedTerminalState,
    startTerminalSession,
    sendTerminalInput,
    stopTerminalSession,
    resizeTerminalSession,
    requestTerminalStatus,
    attachTerminal,
    requestTerminalSnapshot,
    pauseTerminalOutput,
    reattachTerminals,
    openTerminalSession,
    noteTerminalReplay,
    noteTerminalFeatures,
    clearTerminalOutput,
    stopTerminalsWhere,
  };
}
