import { IconDeleteBinLine, IconDownload2Line, IconEdit2Line, IconEyeLine, IconFolder3Line, IconFolderAddLine, IconFolderOpenLine, IconLink, IconLinksLine, IconRefreshLine, IconUpload2Line } from '@/components/foundations/icons/icons';
import { type FileSource, type FileSourceEntry, remoteFilesBinding, type RemoteFilesBinding, remoteFileSource, sortFileEntries, workspaceFileSource } from '../../session/fileSources';
import type { TodeXSession } from '../../session/useTodeXSession';
import { useT } from '../../i18n';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backendApi } from '../../session/helpers';
import { platform } from '../../platform';
import { systemShellPathResolver } from '../../session/hostPaths';
import { isLocalBackendUrl } from '@todex/protocol/mobileParity';
import { mapBackendPathToHost } from '@todex/protocol/pathMapping';
import { useRemoteConnector } from '../ssh/useRemoteConnector';
import type { Key, Selection } from 'react-aria-components';
import { useNoticeToast } from '../useNoticeToast';
import { isConflictError } from '@todex/protocol/connectionError';
import { toast } from '@/components/ui/toast-store';
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view';
import { Spinner } from '@/components/ui/spinner';
import { IconAction } from '@/components/ui/icon-action';
import { Input } from '@/components/base/input/input';
import { ExpandableAction } from '../ExpandableAction';
import { ScrollArea } from '@/components/ui/scroll-area';
import { FileSystemContextMenu, type FileSystemContextMenuTarget } from './FileSystemContextMenu';
import { ConfirmDialog, Modal } from '@/components/ui/modal';
import { Button } from '@/components/base/buttons/button';
import type { IconComponent } from '../../screens/WorkbenchPanel';
import { fileIcon } from './fileIcons';

type FileTreeEntry = FileSourceEntry & {
  children?: FileTreeEntry[];
};

function findFileTreeEntry(entries: FileTreeEntry[], path: string): FileTreeEntry | undefined {
  for (const entry of entries) {
    if (entry.path === path) return entry;
    const nested = entry.children ? findFileTreeEntry(entry.children, path) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

function replaceFileTreeChildren(entries: FileTreeEntry[], path: string, children: FileTreeEntry[]): FileTreeEntry[] {
  return entries.map((entry) => {
    if (entry.path === path) return { ...entry, children };
    return entry.children ? { ...entry, children: replaceFileTreeChildren(entry.children, path, children) } : entry;
  });
}

type FileOperationDialog =
  | { kind: 'mkdir'; directory: string }
  | { kind: 'rename'; path: string }
  | { kind: 'delete'; path: string; isDirectory: boolean };

/**
 * Directory-only file browser for the Workbench `files` tab. Opening a file
 * delegates to `onOpenFile`, which opens a dedicated preview tab (or isolated
 * browser tab for HTML/SVG on desktop) in the Workbench sidebar.
 */
export function FilesPane({ session, remote, remoteBackendId, onRemoteRebind, onOpenFile }: {
  session: TodeXSession;
  /** Backend a remote binding's connection lives on. */
  remoteBackendId?: string;
  /** Bind the pane to a remote SFTP/FTP connection instead of the workspace. */
  remote?: RemoteFilesBinding;
  onRemoteRebind?: (remote: RemoteFilesBinding) => void;
  /** Open a file in its own Workbench preview tab. */
  onOpenFile?: (path: string, remote?: RemoteFilesBinding) => void;
}) {
  const t = useT();
  // Remote tabs talk to the SSH view's backend; workspace files to the focused one.
  const filesBackendId = remote && remoteBackendId ? remoteBackendId : session.activeBackendConnectionId;
  const { serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified } = session.settingsForBackend(filesBackendId);
  const api = useCallback(() => backendApi({ serverUrl, deviceSecret, encryptionProtocol, encryptionPublicKey, transportVerified }), [deviceSecret, encryptionProtocol, encryptionPublicKey, serverUrl, transportVerified]);
  const workspacePath = session.activeWorkspace?.path || '';
  // shell.openPath/showItemInFolder act on the desktop's own filesystem, so
  // the menu only makes sense when the backend runs on this machine; a
  // container backend's paths go through its published mappings, and
  // without any the menu stays hidden.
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
  const remoteConnector = useRemoteConnector(api, filesBackendId);
  const [entries, setEntries] = useState<FileTreeEntry[]>([]);
  const [selected, setSelected] = useState('');
  const [focused, setFocused] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Set<Key>>(new Set());
  // Directories whose listing is in flight (their placeholder row spins).
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const defaultPath = source.rootPath;
  const [currentPath, setCurrentPath] = useState(defaultPath);
  const [pathDraft, setPathDraft] = useState(defaultPath);
  const [operation, setOperation] = useState<FileOperationDialog | null>(null);
  const [operationName, setOperationName] = useState('');
  useNoticeToast(error, { variant: 'danger', scope: currentPath });

  useEffect(() => {
    setCurrentPath(source.rootPath);
    setPathDraft(source.rootPath);
  }, [source.key, source.rootPath]);

  const rootName = useMemo(() => {
    if (!currentPath) return remote ? remote.label : 'workspace';
    return currentPath.split(/[/\\]/).filter(Boolean).pop() || currentPath;
  }, [currentPath, remote]);

  const loadDirectory = useCallback(async (directory: string, quiet = false, force = false): Promise<boolean> => {
    setLoading(true);
    setLoadingDirs((current) => new Set(current).add(directory));
    if (!quiet) setError('');
    try {
      const children = sortFileEntries(await source.list(directory, force ? { force: true } : undefined));
      setEntries((current) => directory === currentPath ? children : replaceFileTreeChildren(current, directory, children));
      setExpandedKeys((current) => new Set([...current, directory]));
      return true;
    } catch (reason) {
      if (!quiet) setError(reason instanceof Error ? reason.message : t('workbench.dirReadFailed'));
      return false;
    } finally {
      setLoading(false);
      setLoadingDirs((current) => {
        const next = new Set(current);
        next.delete(directory);
        return next;
      });
    }
  }, [currentPath, source, t]);

  useEffect(() => {
    setEntries([]);
    setSelected('');
    setFocused('');
    setExpandedKeys(new Set());
    if (currentPath) void loadDirectory(currentPath);
  }, [currentPath, loadDirectory]);

  const handleNavigatePath = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setCurrentPath(trimmed);
  };

  const [contextMenu, setContextMenu] = useState<FileSystemContextMenuTarget | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const canUseSystemShell = source.canUseSystemShell;

  // File operations act on the focused tree entry (the last one clicked,
  // directory or file); directories receive uploads and new folders.
  const hasFileOperations = Boolean(source.upload || source.download || source.mkdir || source.rename || source.remove);

  const openPreview = useCallback((path: string) => {
    setSelected(path);
    onOpenFile?.(path, remote);
  }, [onOpenFile, remote]);

  const handleSelectEntry = async (key: string) => {
    const entry = findFileTreeEntry(entries, key);
    if (!entry) return;
    if (entry.kind === 'directory' || entry.children) {
      if (!entry.children) await loadDirectory(entry.path);
      setExpandedKeys((current) => new Set([...current, entry.path]));
    } else if (entry.kind === 'symlink') {
      // A link may point at a directory or a file; listing tells them apart.
      if (!(await loadDirectory(entry.path, true)) && !hasFileOperations) {
        openPreview(entry.path);
      }
    } else if (!hasFileOperations) {
      openPreview(entry.path);
    }
  };

  const handleActivateEntry = async (key: string) => {
    const entry = findFileTreeEntry(entries, key);
    if (!entry) return;
    if (entry.kind === 'directory' || entry.children) {
      if (!entry.children) await loadDirectory(entry.path);
      setExpandedKeys((current) => new Set([...current, entry.path]));
    } else if (entry.kind === 'symlink') {
      if (!(await loadDirectory(entry.path, true))) openPreview(entry.path);
    } else {
      openPreview(entry.path);
    }
  };

  const openEntryContextMenu = (event: ReactMouseEvent, path: string) => {
    event.preventDefault();
    event.stopPropagation();
    setSelected(path);
    if (hasFileOperations) setFocused(path);
    // A container path no mapping covers does not exist on this machine.
    const hostPath = hostPathFor?.(path);
    if (hostPath) setContextMenu({ hostPath, x: event.clientX, y: event.clientY });
  };

  const focusedPath = focused || selected;
  const selectedEntry = focusedPath ? findFileTreeEntry(entries, focusedPath) : undefined;
  const selectedIsDirectory = focusedPath === currentPath || selectedEntry?.kind === 'directory' || Boolean(selectedEntry?.children);
  const targetDirectory = selectedIsDirectory && focusedPath ? focusedPath : selectedEntry ? source.parentPath(selectedEntry.path) : currentPath;
  const refreshDirectory = (directory: string) => loadDirectory(directory === currentPath || findFileTreeEntry(entries, directory) ? directory : currentPath);

  const runOperation = async (label: string, task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (reason) {
      toast.danger(t('ssh.files.operationFailed', { action: label, error: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      setBusy(false);
    }
  };

  const uploadFiles = async (files: File[]) => {
    const upload = source.upload;
    if (!upload || !files.length) return;
    const directory = targetDirectory;
    await runOperation(t('ssh.files.upload'), async () => {
      for (const picked of files) {
        try {
          await upload(directory, picked, false);
        } catch (reason) {
          if (!isConflictError(reason) || !window.confirm(t('ssh.files.overwriteConfirm', { name: picked.name }))) throw reason;
          await upload(directory, picked, true);
        }
      }
      toast.success(t('ssh.files.uploaded', { count: files.length }));
      await refreshDirectory(directory);
    });
  };

  const submitOperation = async () => {
    const current = operation;
    if (!current) return;
    const name = operationName.trim();
    if (current.kind !== 'delete' && (!name || /[\\/]/.test(name))) {
      toast.danger(t('ssh.files.invalidName'));
      return;
    }
    setOperation(null);
    if (current.kind === 'mkdir' && source.mkdir) {
      const mkdir = source.mkdir;
      await runOperation(t('ssh.files.newFolder'), async () => {
        await mkdir(source.joinPath(current.directory, name));
        await refreshDirectory(current.directory);
      });
    } else if (current.kind === 'rename' && source.rename) {
      const rename = source.rename;
      const parent = source.parentPath(current.path);
      await runOperation(t('ssh.files.rename'), async () => {
        await rename(current.path, source.joinPath(parent, name));
        if (selected === current.path) setSelected('');
        if (focused === current.path) setFocused('');
        await refreshDirectory(parent);
      });
    } else if (current.kind === 'delete' && source.remove) {
      const remove = source.remove;
      const parent = source.parentPath(current.path);
      await runOperation(t('ssh.files.delete'), async () => {
        await remove(current.path);
        if (selected === current.path) setSelected('');
        if (focused === current.path) setFocused('');
        await refreshDirectory(parent);
      });
    }
  };

  const reconnectRemote = async () => {
    if (!remote) return;
    // FTP: try without a password first; the connector prompts on REMOTE_AUTH_FAILED.
    const connection = await remoteConnector.connect(remote.kind === 'sftp'
      ? { kind: 'sftp', host: remote.host ?? remote.label, label: remote.label }
      : { kind: 'ftp', siteId: remote.siteId ?? '', label: remote.label, askPassword: false });
    if (!connection) return;
    // The previous session is normally gone already; close it in case it is not.
    void api().closeRemoteConnection(remote.connectionId).catch(() => undefined);
    onRemoteRebind?.(remoteFilesBinding(connection));
  };

  // A row under a branch that is loading, empty or cut off. Disabled, so it
  // never takes selection or focus.
  const noteRow = (id: string, label: string, busy = false) => (
    <TreeViewItem
      key={id}
      id={id}
      label={label}
      icon={null}
      isDisabled
      className="cursor-default text-text-tertiary"
      trailingContent={busy ? <Spinner size="sm" aria-hidden /> : undefined}
    />
  );

  // Children of a directory row. One not listed yet gets a loading row, so
  // it shows a disclosure chevron and lists itself when expanded.
  const directoryChildren = (path: string, children: FileTreeEntry[] | undefined): ReactNode => {
    if (!children) return noteRow(`${path}\u0000loading`, t('workbench.treeLoading'), true);
    if (children.length === 0) {
      return loadingDirs.has(path)
        ? noteRow(`${path}\u0000loading`, t('workbench.treeLoading'), true)
        : noteRow(`${path}\u0000empty`, t('workbench.treeEmpty'));
    }
    return [
      ...children.map(renderEntry),
      ...(source.listLimit && children.length >= source.listLimit
        ? [noteRow(`${path}\u0000more`, t('workbench.treeTruncated', { count: source.listLimit }))]
        : []),
    ];
  };

  const renderEntry = (entry: FileTreeEntry): ReactNode => {
    const directory = entry.kind === 'directory' || Boolean(entry.children);
    return (
      <TreeViewItem
        key={entry.path}
        icon={directory ? IconFolder3Line : entry.kind === 'symlink' ? IconLinksLine : fileIcon(entry.name)}
        expandedIcon={directory ? IconFolderOpenLine : undefined}
        id={entry.path}
        label={entry.name}
        // Dotfiles recede, as in most file managers.
        className={entry.name.startsWith('.') ? 'text-text-secondary' : undefined}
        onClick={!directory && !hasFileOperations ? () => {
          // Clicking an already-selected workspace file still opens its preview tab.
          if (selected === entry.path) void handleActivateEntry(entry.path);
        } : undefined}
        onContextMenu={canUseSystemShell ? (event) => openEntryContextMenu(event, entry.path) : undefined}
      >
        {directory ? directoryChildren(entry.path, entry.children) : null}
      </TreeViewItem>
    );
  };

  const toolbarButton = (label: string, icon: IconComponent, onPress: () => void, isDisabled = false) => (
    <IconAction icon={icon} size="sm" aria-label={label} tooltip disabled={busy || isDisabled} onClick={onPress} />
  );
  const selectedRemovable = Boolean(selectedEntry);
  const treeSelection = hasFileOperations ? focusedPath : selected;

  return (
    <div className="flex h-full min-h-0 flex-col px-4 pb-4 pt-3">
      <div className="mb-3 flex items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleNavigatePath(pathDraft);
          }}
          className="min-w-0 flex-1"
        >
          <Input
            aria-label={t('workbench.pathLabel')}
            size="small"
            value={pathDraft}
            onChange={setPathDraft}
            placeholder="/path/to/directory..."
            inputClassName="text-caption-1-regular"
          />
        </form>
        <div className="flex shrink-0 items-center gap-2">
          {remote ? toolbarButton(t('ssh.files.reconnect'), IconLink, () => void reconnectRemote()) : null}
          <ExpandableAction
            icon={IconRefreshLine}
            label={t('workbench.refresh')}
            disabled={!currentPath || loading}
            onClick={() => currentPath && void loadDirectory(currentPath, false, true)}
            aria-label={t('workbench.refreshDir')}
          />
        </div>
      </div>
      {hasFileOperations ? (
        <div className="mb-3 flex items-center gap-1">
          {busy ? <Spinner size="sm" aria-label={t('ssh.files.working')} /> : null}
          {toolbarButton(t('filePreview.openPreview'), IconEyeLine, () => {
            if (!selectedEntry || selectedIsDirectory) return;
            void handleActivateEntry(selectedEntry.path);
          }, !selectedEntry || selectedIsDirectory)}
          {source.upload ? toolbarButton(t('ssh.files.upload'), IconUpload2Line, () => uploadInputRef.current?.click(), !currentPath) : null}
          {source.download ? toolbarButton(t('ssh.files.download'), IconDownload2Line, () => {
            const download = source.download;
            if (!download || !selectedEntry) return;
            void runOperation(t('ssh.files.download'), () => download(selectedEntry.path));
          }, !selectedEntry || selectedIsDirectory) : null}
          {source.mkdir ? toolbarButton(t('ssh.files.newFolder'), IconFolderAddLine, () => {
            setOperationName('');
            setOperation({ kind: 'mkdir', directory: targetDirectory });
          }, !currentPath) : null}
          {source.rename ? toolbarButton(t('ssh.files.rename'), IconEdit2Line, () => {
            if (!selectedEntry) return;
            setOperationName(selectedEntry.name);
            setOperation({ kind: 'rename', path: selectedEntry.path });
          }, !selectedRemovable) : null}
          {source.remove ? toolbarButton(t('ssh.files.delete'), IconDeleteBinLine, () => {
            if (!selectedEntry) return;
            setOperation({ kind: 'delete', path: selectedEntry.path, isDirectory: selectedIsDirectory });
          }, !selectedRemovable) : null}
          <span className="ms-1.5 min-w-0 truncate text-caption-1-regular text-text-tertiary">{t('ssh.files.target', { path: targetDirectory || '/' })}</span>
          <input
            ref={uploadInputRef}
            className="hidden"
            type="file"
            multiple
            onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              // Reset so picking the same file again still fires onChange.
              event.target.value = '';
              void uploadFiles(picked);
            }}
          />
        </div>
      ) : null}
      <ScrollArea
        className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-border-button-default bg-background-primary-default"
        contentClassName="p-1.5"
      >
        <TreeView
          key={`${source.key}:${currentPath || 'empty'}`}
          aria-label={remote ? t('ssh.files.treeLabel', { label: remote.label }) : t('workbench.workspaceFiles')}
          size="sm"
          className="rounded-none border-0 bg-transparent p-0"
          selectedKeys={treeSelection ? new Set([treeSelection]) : new Set()}
          expandedKeys={expandedKeys}
          selectionMode="single"
          selectionBehavior="replace"
          onAction={(key) => { void handleActivateEntry(String(key)); }}
          onSelectionChange={(keys: Selection) => {
            const key = keys === 'all' ? '' : String([...keys][0] ?? '');
            if (!key) return;
            if (hasFileOperations) setFocused(key);
            void handleSelectEntry(key);
          }}
          onExpandedChange={(keys) => {
            // Expanding a directory that was never listed lists it.
            for (const key of keys) {
              if (expandedKeys.has(key)) continue;
              const entry = findFileTreeEntry(entries, String(key));
              if (entry?.kind === 'directory' && !entry.children) void loadDirectory(entry.path);
            }
            setExpandedKeys(keys);
          }}
        >
          <TreeViewItem
            key={currentPath || 'root'}
            icon={IconFolder3Line}
            expandedIcon={IconFolderOpenLine}
            id={currentPath || 'root'}
            label={rootName}
            onContextMenu={canUseSystemShell && currentPath ? (event) => openEntryContextMenu(event, currentPath) : undefined}
          >
            {currentPath ? directoryChildren(currentPath, loadingDirs.has(currentPath) && entries.length === 0 ? undefined : entries) : null}
          </TreeViewItem>
        </TreeView>
      </ScrollArea>
      <FileSystemContextMenu target={contextMenu} onClose={closeContextMenu} />
      <Modal
        isOpen={operation?.kind === 'mkdir' || operation?.kind === 'rename'}
        onOpenChange={(open) => { if (!open) setOperation(null); }}
        title={operation?.kind === 'rename' ? t('ssh.files.rename') : t('ssh.files.newFolder')}
        size="sm"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setOperation(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="file-operation-form">{t('common.save')}</Button>
          </>
        )}
      >
        <form id="file-operation-form" onSubmit={(event) => { event.preventDefault(); void submitOperation(); }}>
          <Input label={t('ssh.files.name')} value={operationName} onChange={setOperationName} autoFocus />
        </form>
      </Modal>
      <ConfirmDialog
        isOpen={operation?.kind === 'delete'}
        onOpenChange={(open) => { if (!open) setOperation(null); }}
        title={t('ssh.files.deleteTitle')}
        description={(
          <span className="break-all">
            {operation?.kind === 'delete' ? t(operation.isDirectory ? 'ssh.files.deleteDirectoryBody' : 'ssh.files.deleteFileBody', { path: operation.path }) : null}
          </span>
        )}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        onConfirm={() => void submitOperation()}
      />
      {remoteConnector.dialog}
    </div>
  );
}
