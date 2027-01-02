import type { TodeXSession } from '../../session/useTodeXSession';
import { backendApi, DEFAULT_TERMINAL_COLS, DEFAULT_TERMINAL_ROWS, latencyLabelOf, terminalStatusLabel, type TerminalTarget } from '../../session/helpers';
import { useT } from '../../i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { patchTerminalActivity, terminalActivity } from '../../session/terminalActivity';
import { toast } from '@/components/ui/toast-store';
import { postCompletionNotification } from '../../session/completionNotifications';
import { XtermTerminal, type XtermTerminalHandlers } from '../XtermTerminal';
import { uploadTerminalImages } from '../../session/terminalImagePaste';
import { isLocalTerminalHost, isNotFoundError } from '@todex/protocol/ssh';
import { resolveTerminalPath } from '@todex/protocol/terminalText';
import { IconRefreshLine, IconServerLine, IconStopCircleLine } from '@/components/foundations/icons/icons';
import { Chip } from '@/components/base/badges/chip';
import { Input } from '@/components/base/input/input';
import { MenuItem } from '@/components/ui/menu';
import { ConfirmDialog } from '@/components/ui/modal';
import { errorMessage } from '../ssh/sshShared';
import { ExpandableAction } from '../ExpandableAction';

/** How long opening a terminal waits for its view to report a size. */
const VIEW_SIZE_WAIT_MS = 400;

/** Commands this long that finish out of sight post a notification. */
const COMMAND_NOTIFY_MS = 10_000;

/** A terminal shows its "printing" dot this long after output. */
const PRINTING_MS = 1500;

/** At most one program notification per terminal in this window. */
const PROGRAM_NOTIFY_INTERVAL_MS = 5000;

export function TerminalPane({ session, terminalId, isActive, shown, workspaceTarget, sshHost, sshBackendId = '', autoConnect = true }: {
  session: TodeXSession;
  terminalId: string;
  isActive: boolean;
  /** The Workbench is on screen. */
  shown: boolean;
  workspaceTarget: TerminalTarget | null;
  /** Set for SSH tabs: the terminal runs `ssh -tt <host>` on the backend. */
  sshHost?: string;
  /** Backend an SSH tab runs on. */
  sshBackendId?: string;
  /** False for restored SSH tabs: they reattach to a live session but only
   * start `ssh` (and its password/host-key prompts) on an explicit Connect. */
  autoConnect?: boolean;
}) {
  const t = useT();
  const target = useMemo<TerminalTarget | null>(
    () => (sshHost ? { kind: 'ssh', host: sshHost, backendConnectionId: sshBackendId } : workspaceTarget),
    [sshBackendId, sshHost, workspaceTarget],
  );
  const workspace = target?.kind === 'workspace' ? target.workspace : null;
  const isSsh = target?.kind === 'ssh';
  const targetKey = !target ? '' : target.kind === 'ssh' ? `ssh:${target.host}` : target.conversation.id;
  const tenantId = workspace?.tenantId || (isSsh ? session.settingsForBackend(sshBackendId).tenantId : session.settings.tenantId);
  const backendIdentity = (isSsh ? sshBackendId : workspace?.backendConnectionId) || session.activeBackendConnectionId || session.settings.serverUrl;
  // An SSH tab follows its own backend's connection, not the focused one's.
  const connectionState = isSsh ? session.backendLinkStatus[sshBackendId]?.state ?? 'idle' : session.connectionState;
  const autoStartAttempts = useRef(new Set<string>());
  const manualStopRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const terminalByIdRef = useRef(session.terminalById);
  const terminalSizeRef = useRef({ rows: DEFAULT_TERMINAL_ROWS, cols: DEFAULT_TERMINAL_COLS });
  const terminal = terminalId ? session.terminalById[terminalId] : undefined;
  const stream = session.terminalStreams.get(terminalId);
  /** The shell's directory as it reports it (OSC 7). */
  const liveCwdRef = useRef('');

  terminalByIdRef.current = session.terminalById;

  useEffect(() => {
    autoStartAttempts.current.clear();
    manualStopRef.current = false;
    reconnectAttemptRef.current = 0;
    // A terminal left running reported its directory before this mount.
    liveCwdRef.current = terminalActivity(terminalId).cwd;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, [terminalId, backendIdentity]);

  /** The size the view last reported; null until it has been laid out. */
  const viewSizeRef = useRef<{ rows: number; cols: number } | null>(null);

  useEffect(() => {
    if (!terminal) return;
    // Until the view reports its size, starts use the PTY's last size.
    if (!viewSizeRef.current) terminalSizeRef.current = { rows: terminal.rows, cols: terminal.cols };
  }, [terminal?.cols, terminal?.rows]);

  // The view's size may arrive while the terminal is still starting (the
  // resize is dropped then): once it runs, bring the PTY to the view's size.
  // Only on that transition, so two windows never undo each other's size.
  useEffect(() => {
    const view = viewSizeRef.current;
    const current = terminalByIdRef.current[terminalId];
    if (terminal?.status !== 'running' || !current || !view) return;
    if (current.rows === view.rows && current.cols === view.cols) return;
    session.resizeTerminalSession(terminalId, tenantId, view.rows, view.cols);
  }, [terminal?.status, terminalId, tenantId, session.resizeTerminalSession]);

  // Opening waits for the view's size (or a moment, for a hidden tab), so
  // the PTY and its snapshot already have the size the view shows.
  const [viewReady, setViewReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setViewReady(true), VIEW_SIZE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Joins the terminal when the backend still runs it (after a reload, or
  // from another window), otherwise starts it.
  useEffect(() => {
    if (!target || !terminalId || connectionState !== 'open' || !viewReady) {
      return;
    }
    const current = terminalByIdRef.current[terminalId];
    if (current && current.status !== 'idle') {
      return;
    }
    const attemptKey = `${targetKey}:${terminalId}`;
    if (autoStartAttempts.current.has(attemptKey)) {
      return;
    }
    autoStartAttempts.current.add(attemptKey);
    const size = terminalSizeRef.current;
    session.openTerminalSession(target, {
      terminalId,
      cwd: workspace?.path ?? '',
      shell: '',
      rows: size.rows,
      cols: size.cols,
      autoStart: !isSsh || autoConnect,
    });
  }, [
    autoConnect,
    isSsh,
    targetKey,
    connectionState,
    viewReady,
    session.openTerminalSession,
    terminalId,
    workspace?.id,
    workspace?.path,
  ]);

  // Mirror the mobile client: the backoff counter only resets after the PTY
  // stayed up for a stable window, so a shell that exits on launch cannot
  // crash-loop at the minimum delay.
  useEffect(() => {
    if (terminal?.status !== 'running') {
      return;
    }
    const timer = window.setTimeout(() => {
      reconnectAttemptRef.current = 0;
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [terminal?.status]);

  // Local shells restart automatically. SSH sessions do not: an exit is
  // usually a deliberate `exit` or a failed login, and retrying would loop
  // through password or host-key prompts; the Reconnect button restarts them.
  useEffect(() => {
    if (!target || isSsh || !terminalId || connectionState !== 'open' || manualStopRef.current) {
      return;
    }
    if (terminal?.status !== 'error' && terminal?.status !== 'exited') {
      return;
    }
    if (terminal.stopRequested) {
      return;
    }
    if (reconnectTimerRef.current !== null) {
      return;
    }
    const delay = Math.min(10_000, 1000 * 2 ** reconnectAttemptRef.current);
    reconnectAttemptRef.current += 1;
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (manualStopRef.current) {
        return;
      }
      const latest = terminalByIdRef.current[terminalId];
      if (latest?.stopRequested) {
        return;
      }
      // Joins rather than restarts when another client already brought a
      // shell back under this id; restarting would spawn a duplicate.
      const size = terminalSizeRef.current;
      session.openTerminalSession(target, {
        terminalId,
        // The shell's own start directory: one it cd'ed to may lie outside
        // the backend's workspace roots.
        cwd: latest?.cwd || workspace?.path || '',
        shell: latest?.shell || '',
        rows: size.rows,
        cols: size.cols,
        preserveOutput: true,
        autoStart: true,
      });
    }, delay);
    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [target, isSsh, connectionState, session.openTerminalSession, terminal?.status, terminal?.stopRequested, terminalId, workspace]);

  const handleTerminalData = useCallback((data: string) => {
    const current = terminalByIdRef.current[terminalId];
    if (!target || !current || current.status !== 'running') return;
    session.sendTerminalInput(terminalId, tenantId, data);
  }, [session.sendTerminalInput, target, tenantId, terminalId]);

  const handleTerminalResize = useCallback((rows: number, cols: number) => {
    terminalSizeRef.current = { rows, cols };
    viewSizeRef.current = { rows, cols };
    setViewReady(true);
    const current = terminalByIdRef.current[terminalId];
    if (!target || !current || current.status !== 'running') return;
    if (current.rows === rows && current.cols === cols) return;
    session.resizeTerminalSession(terminalId, tenantId, rows, cols);
  }, [session.resizeTerminalSession, target, tenantId, terminalId]);

  const defaultPath = workspace?.path || '';
  const [cwdDraft, setCwdDraft] = useState(defaultPath);
  const editingCwdRef = useRef(false);

  useEffect(() => {
    setCwdDraft(liveCwdRef.current || workspace?.path || '');
  }, [terminalId, workspace?.path]);

  const handleCwdSubmit = (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed || !terminalId || !workspace) return;
    session.sendTerminalInput(terminalId, tenantId, `cd "${trimmed.replace(/"/g, '\\"')}"\r`);
  };

  // Activity, attention and notifications for the tab strip.
  const visibleRef = useRef(false);
  visibleRef.current = isActive && shown;
  useEffect(() => {
    visibleRef.current = isActive && shown;
    if (isActive && shown) patchTerminalActivity(terminalId, { attention: false });
    // The view keeps reporting after this pane is gone.
    return () => { visibleRef.current = false; };
  }, [isActive, shown, terminalId]);
  const printingTimerRef = useRef(0);
  useEffect(() => () => {
    window.clearTimeout(printingTimerRef.current);
    patchTerminalActivity(terminalId, { printing: false });
  }, [terminalId]);
  const lastProgramNoticeRef = useRef(0);
  const notify = useCallback((title: string, body: string) => {
    if (document.hasFocus()) {
      toast.info(title, { description: body });
      return;
    }
    postCompletionNotification({ title, body, tag: `terminal-${terminalId}`, onActivate: () => session.openPanel('Terminal') });
  }, [session.openPanel, terminalId]);
  const label = isSsh ? `ssh ${sshHost}` : t('workbench.tabTerminal');
  const terminalHandlers: XtermTerminalHandlers = {
    onData: handleTerminalData,
    onResize: handleTerminalResize,
    onClear: () => session.clearTerminalOutput(terminalId),
    onRequestSnapshot: () => session.requestTerminalSnapshot(terminalId),
    onSkipOutput: () => session.pauseTerminalOutput(terminalId),
    onPasteImages: async (files) => {
      const backendId = (isSsh ? sshBackendId : terminal?.backendConnectionId) || session.activeBackendConnectionId;
      const api = backendApi(session.settingsForBackend(backendId));
      const pending = toast.info(t('xterm.imageUploading', { count: String(files.length) }), { timeout: 0 });
      try {
        // The `Local` host is a shell on the backend's machine: its own uploads.
        return await uploadTerminalImages(files, isSsh && sshHost && !isLocalTerminalHost(sshHost)
          ? { kind: 'ssh', api, backendId, host: sshHost }
          : { kind: 'backend', api });
      } catch (error) {
        toast.danger(t('xterm.imageUploadFailed'), { description: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        toast.close(pending);
      }
    },
    onCwd: (path) => {
      liveCwdRef.current = path;
      patchTerminalActivity(terminalId, { cwd: path });
      if (!editingCwdRef.current) setCwdDraft(path);
    },
    onTitle: (title) => patchTerminalActivity(terminalId, { title: title.trim().slice(0, 40) }),
    onActivity: () => {
      patchTerminalActivity(terminalId, { printing: true });
      window.clearTimeout(printingTimerRef.current);
      printingTimerRef.current = window.setTimeout(() => patchTerminalActivity(terminalId, { printing: false }), PRINTING_MS);
    },
    onBell: () => {
      if (!visibleRef.current || !document.hasFocus()) patchTerminalActivity(terminalId, { attention: true });
    },
    onCommandRunning: (commandRunning) => patchTerminalActivity(terminalId, { commandRunning }),
    onCommandFinished: ({ exitCode, durationMs }) => {
      const seen = visibleRef.current && document.hasFocus();
      if (seen) return;
      patchTerminalActivity(terminalId, { attention: true });
      if (durationMs >= COMMAND_NOTIFY_MS) {
        notify(t('xterm.commandFinished', { terminal: label }), exitCode === null || exitCode === 0
          ? t('xterm.commandSucceeded', { seconds: String(Math.round(durationMs / 1000)) })
          : t('xterm.commandFailed', { code: String(exitCode), seconds: String(Math.round(durationMs / 1000)) }));
      }
    },
    onNotification: ({ title, body }) => {
      const now = Date.now();
      if (now - lastProgramNoticeRef.current < PROGRAM_NOTIFY_INTERVAL_MS) return;
      lastProgramNoticeRef.current = now;
      if (!visibleRef.current) patchTerminalActivity(terminalId, { attention: true });
      notify(title || label, body);
    },
    onProgress: ({ state, value }) => patchTerminalActivity(terminalId, { progress: state === 0 ? null : { state, value } }),
    onOpenFile: workspace ? (path) => {
      const resolved = resolveTerminalPath(path, liveCwdRef.current || terminal?.cwd || workspace.path, workspace.path);
      if (resolved) session.openPanel('FilePreview', { filePath: resolved });
      else toast.info(t('xterm.fileOutsideWorkspace'));
    } : undefined,
  };

  const sshEnded = isSsh && (
    terminal?.status === 'exited'
    || terminal?.status === 'error'
    || (!autoConnect && (!terminal || terminal.status === 'idle'))
  );
  const canForgetHostKey = Boolean(isSsh && sshHost && !isLocalTerminalHost(sshHost));
  const [confirmForgetHostKey, setConfirmForgetHostKey] = useState(false);
  const [forgettingHostKey, setForgettingHostKey] = useState(false);
  const reconnectSsh = () => {
    if (!target || !terminalId) return;
    manualStopRef.current = false;
    const size = terminalSizeRef.current;
    session.startTerminalSession(target, { terminalId, cwd: '', shell: '', rows: size.rows, cols: size.cols, preserveOutput: true });
  };
  const forgetHostKey = async () => {
    if (!sshHost || forgettingHostKey) return;
    setForgettingHostKey(true);
    try {
      const api = backendApi(session.settingsForBackend(sshBackendId));
      const result = await api.forgetSshHostKey(sshHost);
      setConfirmForgetHostKey(false);
      if (result.removed) {
        toast.success(t('ssh.hosts.hostKeyForgotten', { alias: sshHost }));
        if (sshEnded) reconnectSsh();
      } else {
        toast.info(t('ssh.hosts.hostKeyNotFound', { alias: sshHost }));
      }
    } catch (error) {
      setConfirmForgetHostKey(false);
      if (isNotFoundError(error)) toast.danger(t('ssh.hosts.forgetHostKeyUnsupported'));
      else toast.danger(errorMessage(error, t('ssh.hosts.forgetHostKeyFailed')));
    } finally {
      setForgettingHostKey(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col px-4 pb-4 pt-3">
      <div className="mb-3 flex items-center justify-between gap-3">
        {isSsh ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <IconServerLine className="size-4 shrink-0 text-foreground-icon-secondary" />
            <span className="truncate text-body-medium text-text-primary">{sshHost}</span>
            {terminal ? <Chip variant="caption" color="soft">{terminalStatusLabel(terminal.status)}</Chip> : null}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCwdSubmit(cwdDraft);
            }}
            className="min-w-0 flex-1"
          >
            <Input
              aria-label={t('workbench.terminalPath')}
              size="small"
              value={cwdDraft}
              onChange={setCwdDraft}
              onFocus={() => { editingCwdRef.current = true; }}
              onBlur={() => {
                editingCwdRef.current = false;
                if (liveCwdRef.current) setCwdDraft(liveCwdRef.current);
              }}
              placeholder="/path/to/directory..."
              inputClassName="text-caption-1-regular"
            />
          </form>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <Chip variant="caption" color="soft">
            {connectionState === 'open'
              ? session.connectionHealth.latencyMs === null ? t('workbench.detecting') : latencyLabelOf(session.connectionHealth.latencyMs)
              : t('workbench.disconnected')}
          </Chip>
          {sshEnded ? (
            <ExpandableAction
              icon={IconRefreshLine}
              label={t('ssh.terminal.reconnect')}
              disabled={connectionState !== 'open'}
              onClick={reconnectSsh}
              aria-label={t('ssh.terminal.reconnect')}
            />
          ) : (
            <ExpandableAction
              tone="danger"
              icon={IconStopCircleLine}
              label={t('workbench.stop')}
              disabled={!terminalId || !terminal || terminal.status === 'exited'}
              onClick={() => {
                manualStopRef.current = true;
                if (reconnectTimerRef.current !== null) {
                  window.clearTimeout(reconnectTimerRef.current);
                  reconnectTimerRef.current = null;
                }
                if (terminalId) {
                  session.stopTerminalSession(terminalId, tenantId);
                }
              }}
              aria-label={t('workbench.stopTerminal')}
            />
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-2xl bg-background-secondary-default">
        <XtermTerminal
          stream={stream}
          isActive={isActive && shown}
          isDisabled={!target || terminal?.status !== 'running'}
          extraMenuItems={canForgetHostKey ? (
            <MenuItem
              id="forget-host-key"
              isDisabled={connectionState !== 'open' || forgettingHostKey}
              textValue={t('ssh.hosts.forgetHostKey')}
              onAction={() => setConfirmForgetHostKey(true)}
            >
              {t('ssh.hosts.forgetHostKey')}
            </MenuItem>
          ) : undefined}
          {...terminalHandlers}
        />
      </div>
      {canForgetHostKey && sshHost ? (
        <ConfirmDialog
          isOpen={confirmForgetHostKey}
          onOpenChange={(open) => { if (!open && !forgettingHostKey) setConfirmForgetHostKey(false); }}
          title={t('ssh.hosts.forgetHostKeyTitle', { alias: sshHost })}
          description={t('ssh.hosts.forgetHostKeyBody', { alias: sshHost })}
          cancelLabel={t('common.cancel')}
          confirmLabel={t('ssh.hosts.forgetHostKeyConfirm')}
          tone="danger"
          isPending={forgettingHostKey}
          onConfirm={() => void forgetHostKey()}
        />
      ) : null}
    </div>
  );
}
