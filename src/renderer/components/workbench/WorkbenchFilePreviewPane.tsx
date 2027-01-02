import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconRefreshLine } from '@/components/foundations/icons/icons';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast-store';
import { isConflictError } from '@todex/protocol/connectionError';
import { isLocalBackendUrl } from '@todex/protocol/mobileParity';
import { mapBackendPathToHost } from '@todex/protocol/pathMapping';
import { useT } from '../../i18n';
import { classifyFilePreview, fileNameOf } from '../../lib/filePreviewPolicy';
import { platform } from '../../platform';
import { type FileSource, type RemoteFilesBinding, remoteFileSource, workspaceFileSource } from '../../session/fileSources';
import { attachmentId, backendApi, referenceToken, uniqueReferenceName } from '../../session/helpers';
import { systemShellPathResolver } from '../../session/hostPaths';
import type { TodeXSession } from '../../session/useTodeXSession';
import { ExpandableAction } from '../ExpandableAction';
import { useNoticeToast } from '../useNoticeToast';
import { IncompatibleFilePreview, type PreviewFile, type ReferenceSelection, WorkspaceFilePreview, type WorkspaceFileSaveOutcome } from '../WorkspaceFilePreview';
import { fileIcon } from './fileIcons';
import { FileSystemContextMenu, type FileSystemContextMenuTarget } from './FileSystemContextMenu';

/**
 * Dedicated Workbench tab for previewing (and editing) a single workspace or
 * remote file. Enforces the format allowlist before reading so unsupported or
 * potentially unsafe formats show an incompatible notice without fetching or
 * executing their contents.
 */
export function FilePreviewPane({
  session,
  filePath,
  refreshToken = 0,
  remote,
  remoteBackendId,
  onOpenFileLink,
  onDirtyChange,
}: {
  session: TodeXSession;
  filePath: string;
  /** Incrementing value forces a fresh read of `filePath` (e.g. re-clicking a link). */
  refreshToken?: number;
  remote?: RemoteFilesBinding;
  remoteBackendId?: string;
  onOpenFileLink?: (filePath: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const t = useT();
  const filesBackendId = remote && remoteBackendId ? remoteBackendId : session.activeBackendConnectionId;
  const { serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified } = session.settingsForBackend(filesBackendId);
  const api = useCallback(() => backendApi({ serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified }), [deviceSecret, encryptionProtocol, encryptionPublicKey, serverUrl, transportVerified]);
  const workspacePath = session.activeWorkspace?.path || '';
  const filesServerVersion = session.backendLinkStatus[filesBackendId]?.serverVersion;
  const filesDeployment = filesServerVersion?.deployment ?? 'host';
  const filesPathMappings = filesServerVersion?.pathMappings;
  const hostPathFor = useMemo(() => (platform.files ? systemShellPathResolver({
    loopback: isLocalBackendUrl(serverUrl),
    deployment: filesDeployment,
    pathMappings: filesPathMappings ?? [],
    windows: platform.os === 'win32',
  }, mapBackendPathToHost) : null), [filesDeployment, filesPathMappings, serverUrl]);

  const source: FileSource = useMemo(
    () => (remote ? remoteFileSource(api, remote) : workspaceFileSource(api, workspacePath, Boolean(hostPathFor))),
    [api, hostPathFor, remote, workspacePath],
  );

  // Pre-flight allowlist check before calling the backend.
  const preflight = useMemo(
    () => (filePath ? classifyFilePreview(filePath, { browserPreviewSupported: false }) : null),
    [filePath],
  );
  const preflightBlocked = preflight?.kind === 'unsupported';

  const [file, setFile] = useState<PreviewFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestRef = useRef(0);
  const dirtyRef = useRef(false);
  const [contextMenu, setContextMenu] = useState<FileSystemContextMenuTarget | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  useNoticeToast(error, { variant: 'danger', scope: filePath });

  const loadFile = useCallback(async (force = false) => {
    if (!filePath || preflightBlocked) {
      requestRef.current += 1;
      setFile(null);
      setLoading(false);
      setError('');
      return;
    }
    const request = ++requestRef.current;
    setLoading(true);
    setError('');
    try {
      const next = await source.read(filePath, force ? { force: true } : undefined);
      if (request === requestRef.current) setFile(next);
    } catch (reason) {
      if (request === requestRef.current) {
        setFile(null);
        setError(reason instanceof Error ? reason.message : t('workbench.fileReadFailed'));
      }
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [filePath, preflightBlocked, source, t]);

  useEffect(() => {
    void loadFile(true);
    return () => { requestRef.current += 1; };
  }, [loadFile, refreshToken]);

  const handleRefresh = () => {
    if (dirtyRef.current && !window.confirm(t('filePreview.discardChanges'))) return;
    void loadFile(true);
  };

  const saveFile = useCallback(async (path: string, text: string, expectedText: string): Promise<WorkspaceFileSaveOutcome> => {
    try {
      const result = await source.save(path, text, expectedText);
      if (!result?.saved) {
        setError(t('workbench.fileSaveFailed'));
        return 'failed';
      }
      setFile((current) => (current && current.path === path ? { ...current, text, sizeBytes: new TextEncoder().encode(text).length } : current));
      return 'saved';
    } catch (reason) {
      if (isConflictError(reason)) return 'conflict';
      setError(reason instanceof Error ? reason.message : t('workbench.fileSaveFailed'));
      return 'failed';
    }
  }, [source, t]);

  const reloadFile = useCallback(async (path: string): Promise<PreviewFile | null> => {
    try {
      const latest = await source.read(path, { force: true });
      setFile((current) => (current && current.path === path ? latest : current));
      return latest;
    } catch {
      return null;
    }
  }, [source]);

  const addReferenceToChat = useCallback((selection: ReferenceSelection) => {
    const conversationId = session.activeConversation?.id;
    if (!conversationId || !file) {
      toast.danger(t('workbench.pickConversation'));
      return;
    }
    const baseName = file.name || fileNameOf(file.path) || file.path;
    const base = selection.lineStart
      ? `${baseName}:${selection.lineStart}${selection.lineEnd && selection.lineEnd !== selection.lineStart ? `-${selection.lineEnd}` : ''}`
      : t('workbench.excerpt', { name: baseName });
    const draft = session.chatDrafts[conversationId] ?? '';
    const name = uniqueReferenceName(base, session.composerAttachments[conversationId] ?? [], draft);
    session.setConversationAttachments(conversationId, (current) => [...current, {
      id: attachmentId(), kind: 'reference', name, mimeType: 'text/plain',
      sizeBytes: new TextEncoder().encode(selection.text).length, dataUrl: '',
      textContent: selection.text, source: 'preview', path: file.path,
      ...(selection.lineStart ? { lineStart: selection.lineStart, lineEnd: selection.lineEnd ?? selection.lineStart } : {}),
    }]);
    const token = referenceToken(name);
    session.setConversationChatDraft(conversationId, (current) => current ? `${current}\n${token}` : token);
    toast.success(t('workbench.referenceAdded', { name }));
  }, [file, session, t]);

  const openPathContextMenu = (event: ReactMouseEvent) => {
    if (!source.canUseSystemShell || !filePath) return;
    const hostPath = hostPathFor?.(filePath);
    if (!hostPath) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ hostPath, x: event.clientX, y: event.clientY });
  };

  const handleDirtyChange = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    onDirtyChange?.(dirty);
  }, [onDirtyChange]);

  const displayName = fileNameOf(filePath) || filePath;
  const Icon = fileIcon(displayName);

  return (
    <div className="flex h-full min-h-0 flex-col px-4 pb-4 pt-3">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div
          className="flex min-w-0 flex-1 items-center gap-2"
          title={filePath}
          onContextMenu={openPathContextMenu}
        >
          <Icon aria-hidden className="size-4 shrink-0 text-foreground-icon-secondary" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-body-2-medium text-text-primary"><bdi>{displayName}</bdi></span>
            <span dir="ltr" className="truncate text-caption-1-regular text-text-tertiary">
              {remote ? `${remote.label} · ${filePath}` : filePath}
            </span>
          </div>
        </div>
        {!preflightBlocked ? (
          <div className="flex shrink-0 items-center gap-2">
            <ExpandableAction
              icon={IconRefreshLine}
              label={t('workbench.refresh')}
              disabled={!filePath || loading}
              onClick={handleRefresh}
              aria-label={t('filePreview.refresh')}
            />
          </div>
        ) : null}
      </div>
      <ScrollArea
        className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-border-button-default bg-background-primary-default"
        contentClassName="p-3"
      >
        {preflight?.kind === 'unsupported' ? (
          <IncompatibleFilePreview path={filePath} reason={preflight.reason} formatLabel={preflight.formatLabel} />
        ) : loading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner size="sm" aria-label={t('workbench.readingFile')} />
          </div>
        ) : error ? (
          <p className="text-caption-1-regular text-text-error-primary">{error}</p>
        ) : (
          <WorkspaceFilePreview
            file={file}
            workspacePath={remote ? undefined : workspacePath}
            onOpenFileLink={remote ? undefined : onOpenFileLink}
            onAddReference={source.canAddReference ? addReferenceToChat : undefined}
            onSaveFile={saveFile}
            onReloadFile={reloadFile}
            onDirtyChange={handleDirtyChange}
          />
        )}
      </ScrollArea>
      <FileSystemContextMenu target={contextMenu} onClose={closeContextMenu} />
    </div>
  );
}
