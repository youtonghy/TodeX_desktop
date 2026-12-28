import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SubmenuTrigger } from 'react-aria-components';
import {
  IconAddLine,
  IconArrowDownSLine,
  IconDeleteBinLine,
  IconFolder3Fill,
  IconFolderAddLine,
  IconFolderOpenFill,
  IconFolderReduceLine,
  IconFolderTransferLine,
  IconPencilLine,
} from '@/components/foundations/icons/icons';
import { Badge } from '@/components/base/badges/badge';
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view';
import { IconAction } from '@/components/ui/icon-action';
import { Menu, MenuItem, MenuPopover, MenuSeparator } from '@/components/ui/menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cx } from '@/utils/cx';
import {
  CONVERSATION_FOLDER_NAME_MAX,
  countConversationsInTree,
  createConversationFolder,
  deleteConversationFolder,
  findConversationTreeNode,
  isConversationNodeDescendant,
  listConversationFolders,
  moveConversationTreeNode,
  newConversationFolderId,
  reconcileConversationTree,
  renameConversationFolder,
  type ConversationTreeDropTarget,
  type ConversationTreeNode,
} from '@todex/protocol/conversationTree';
import { collectWorkspaceIds, type BigWorkspace } from '@todex/protocol/workspaceTree';
import {
  expandConversationFolder,
  setStoredConversationTree,
  toggleConversationFolderCollapsed,
  useCollapsedConversationFolders,
  useStoredConversationTree,
} from '../../session/conversationTreeStore';
import { conversationDisplayTitle, workspaceDisplayName, type ConversationRecord } from '../../session/helpers';
import type { HomePanelSession } from '../../session/sessionTypes';
import { ProviderIcon } from '../ProviderIcon';
import { RenameDialog } from '../RenameDialog';
import { WORKSPACE_GROUP_TINT } from '../workspaceIcons';
import { DROP_CLASS, FOCUS_RING, PointMenu, SUBMENU_CHEVRON } from '../sidebar/sidebarPrimitives';
import { useT } from '../../i18n';

type Props = {
  session: HomePanelSession;
  conversations: readonly ConversationRecord[];
  bigWorkspaces: readonly BigWorkspace[];
  fixed: boolean;
  onOpenConversation: (conversation: ConversationRecord) => void;
  onCreateConversation?: () => void;
};

type ConvContextMenu = { nodeId: string; x: number; y: number } | null;

function filterConversationTreeByWorkspaces(
  nodes: readonly ConversationTreeNode[],
  convById: ReadonlyMap<string, ConversationRecord>,
  allowedWorkspaceIds: ReadonlySet<string> | null,
): ConversationTreeNode[] {
  if (!allowedWorkspaceIds) return [...nodes];
  const out: ConversationTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'folder') {
      const children = filterConversationTreeByWorkspaces(node.children, convById, allowedWorkspaceIds);
      if (children.length > 0) out.push({ ...node, children });
    } else {
      const conv = convById.get(node.conversationId);
      if (conv && allowedWorkspaceIds.has(conv.workspaceId)) out.push(node);
    }
  }
  return out;
}

export function HomeConversationsCard({ session, conversations, bigWorkspaces, fixed, onOpenConversation, onCreateConversation }: Props) {
  const t = useT();
  const storedTree = useStoredConversationTree();
  const collapsedFolders = useCollapsedConversationFolders();
  const [filterBigWsId, setFilterBigWsId] = useState<string>('all');
  const [creatingFolderParent, setCreatingFolderParent] = useState<string | null | undefined>(undefined);
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null);
  const [renamingConv, setRenamingConv] = useState<{ id: string; name: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<ConvContextMenu>(null);
  const dragSourceRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<ConversationTreeDropTarget | null>(null);
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);

  const sortedConversations = useMemo(
    () => [...conversations].sort((a, b) => (b.lastCompletedAt || b.updatedAt || b.createdAt || 0) - (a.lastCompletedAt || a.updatedAt || a.createdAt || 0)),
    [conversations],
  );
  const convById = useMemo(() => new Map(sortedConversations.map((c) => [c.id, c])), [sortedConversations]);
  const wsById = useMemo(() => new Map(session.workspaces.map((w) => [w.id, w])), [session.workspaces]);

  const tree = useMemo(
    () => reconcileConversationTree(storedTree, sortedConversations.map((c) => c.id)),
    [storedTree, sortedConversations],
  );
  const treeRef = useRef(tree);
  treeRef.current = tree;

  const allowedWorkspaceIds = useMemo(() => {
    if (filterBigWsId === 'all') return null;
    const bw = bigWorkspaces.find((item) => item.id === filterBigWsId);
    return bw ? new Set(collectWorkspaceIds(bw.items)) : null;
  }, [filterBigWsId, bigWorkspaces]);

  const visibleTree = useMemo(
    () => filterConversationTreeByWorkspaces(tree, convById, allowedWorkspaceIds),
    [tree, convById, allowedWorkspaceIds],
  );

  const titleOf = useCallback((conversationId: string) => {
    const conv = convById.get(conversationId);
    return conv ? conversationDisplayTitle(conv, '') : '';
  }, [convById]);

  const fallbackFolderName = t('sidebar.newFolderName');

  useEffect(() => {
    if (!containerEl) return;
    const finish = () => {
      dragSourceRef.current = null;
      setDraggingId(null);
      setDropTarget(null);
    };
    const markDraggable = () => {
      containerEl.querySelectorAll<HTMLElement>('[data-home-conv-drag]').forEach((el) => {
        if (!el.draggable) el.draggable = true;
      });
    };
    markDraggable();
    const observer = new MutationObserver(markDraggable);
    observer.observe(containerEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-home-conv-drag'] });

    const resolveTarget = (event: globalThis.DragEvent): ConversationTreeDropTarget | null => {
      const sourceId = dragSourceRef.current;
      if (!sourceId) return null;
      const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-home-conv-drag]') : null;
      if (!el) return { kind: 'root' };
      const targetId = el.dataset.homeConvDrag ?? '';
      if (!targetId || targetId === sourceId) return null;
      if (isConversationNodeDescendant(treeRef.current, sourceId, targetId)) return null;
      const targetKind = el.dataset.homeConvKind;
      const srcHit = findConversationTreeNode(treeRef.current, sourceId);
      const rect = el.getBoundingClientRect();
      const fraction = (event.clientY - rect.top) / Math.max(rect.height, 1);
      if (fraction < 0.25) return { kind: 'node', nodeId: targetId, position: 'before' };
      if (fraction > 0.75) return { kind: 'node', nodeId: targetId, position: 'after' };
      if (targetKind === 'folder') return { kind: 'node', nodeId: targetId, position: 'into' };
      if (targetKind === 'conversation' && srcHit?.node.kind === 'conversation') {
        return { kind: 'node', nodeId: targetId, position: 'merge' };
      }
      return { kind: 'node', nodeId: targetId, position: fraction < 0.5 ? 'before' : 'after' };
    };

    const onDragStart = (event: globalThis.DragEvent) => {
      const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-home-conv-drag]') : null;
      const id = el?.dataset.homeConvDrag;
      if (!id) return;
      event.stopPropagation();
      dragSourceRef.current = id;
      setDraggingId(id);
      event.dataTransfer?.setData('text/plain', id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    };

    const onDragOver = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const target = resolveTarget(event);
      if (!target) { setDropTarget(null); return; }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      setDropTarget(target);
    };

    const onDrop = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const sourceId = dragSourceRef.current;
      const target = resolveTarget(event);
      event.preventDefault();
      finish();
      if (!target) return;
      const folderId = newConversationFolderId();
      const next = moveConversationTreeNode(treeRef.current, sourceId, target, {
        newFolderId: folderId,
        fallbackName: fallbackFolderName,
        titleOf,
      });
      setStoredConversationTree(next);
      if (target.kind === 'node' && target.position === 'into') expandConversationFolder(target.nodeId);
      if (target.kind === 'node' && target.position === 'merge') {
        const created = findConversationTreeNode(next, folderId)?.node;
        if (created && created.kind === 'folder') {
          expandConversationFolder(created.id);
          setRenamingFolder({ id: created.id, name: created.name });
        }
      }
    };

    containerEl.addEventListener('dragstart', onDragStart);
    containerEl.addEventListener('dragover', onDragOver);
    containerEl.addEventListener('drop', onDrop);
    containerEl.addEventListener('dragend', finish);
    return () => {
      observer.disconnect();
      containerEl.removeEventListener('dragstart', onDragStart);
      containerEl.removeEventListener('dragover', onDragOver);
      containerEl.removeEventListener('drop', onDrop);
      containerEl.removeEventListener('dragend', finish);
    };
  }, [containerEl, fallbackFolderName, titleOf]);

  const openMenu = (event: MouseEvent, nodeId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ nodeId, x: event.clientX, y: event.clientY });
  };

  const folderIds = useMemo(() => {
    const ids: string[] = [];
    const visit = (nodes: readonly ConversationTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'folder') {
          ids.push(node.id);
          visit(node.children);
        }
      }
    };
    visit(visibleTree);
    return ids;
  }, [visibleTree]);

  const expandedKeys = useMemo(
    () => new Set(folderIds.filter((id) => !collapsedFolders.includes(id))),
    [folderIds, collapsedFolders],
  );

  const renderNode = (node: ConversationTreeNode): ReactNode => {
    const drop = dropTarget?.kind === 'node' && dropTarget.nodeId === node.id ? dropTarget.position : null;
    if (node.kind === 'folder') {
      const count = countConversationsInTree(node.children);
      const children = node.children.map(renderNode).filter(Boolean);
      if (children.length === 0) {
        children.push(
          <TreeViewItem
            key={`empty-conv-folder:${node.id}`}
            id={`empty-conv-folder:${node.id}`}
            label={t('home.emptyConvFolder')}
            icon={null}
            className="cursor-default bg-transparent text-caption-1-regular text-text-tertiary"
          />,
        );
      }
      return (
        <TreeViewItem
          key={node.id}
          id={node.id}
          label={node.name}
          icon={IconFolder3Fill}
          expandedIcon={IconFolderOpenFill}
          iconClassName={cx('opacity-100', WORKSPACE_GROUP_TINT)}
          className={({ isHovered, isPressed }) => cx(
            isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
            'text-body-semibold text-text-secondary',
            drop && DROP_CLASS[drop],
            draggingId === node.id && 'opacity-40',
          )}
          data-home-conv-drag={node.id}
          data-home-conv-kind="folder"
          onContextMenu={(event) => openMenu(event, node.id)}
          trailingContent={<span className="pe-1 tabular-nums">{count}</span>}
        >
          {children}
        </TreeViewItem>
      );
    }

    const conv = convById.get(node.conversationId);
    if (!conv) return null;
    const ws = wsById.get(conv.workspaceId);
    const title = conversationDisplayTitle(conv, '');
    return (
      <TreeViewItem
        key={node.id}
        id={node.id}
        label={title}
        leading={<ProviderIcon provider={conv.provider} className="size-4 shrink-0 text-foreground-icon-secondary" colored />}
        labelContent={(
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-medium text-text-primary">{title}</span>
            {ws ? <span className="truncate text-caption-1-regular text-text-tertiary">{workspaceDisplayName(ws)}</span> : null}
          </span>
        )}
        className={({ isHovered, isPressed }) => cx(
          isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          drop && DROP_CLASS[drop],
          draggingId === node.id && 'opacity-40',
        )}
        data-home-conv-drag={node.id}
        data-home-conv-kind="conversation"
        onContextMenu={(event) => openMenu(event, node.id)}
      />
    );
  };

  const menuHit = contextMenu ? findConversationTreeNode(tree, contextMenu.nodeId) : null;
  const moveFolders = contextMenu ? listConversationFolders(tree, contextMenu.nodeId) : [];

  const body = (
    <div
      ref={setContainerEl}
      className={cx(
        'flex min-h-24 flex-col gap-1 rounded-xl transition-colors duration-150',
        dropTarget?.kind === 'root' && 'bg-badge-new-background/40 ring-1 ring-inset ring-accent-500',
      )}
    >
      {visibleTree.length === 0 ? (
        <p className="px-2 py-2 text-body-2-regular text-text-tertiary">{t('home.conversationsEmpty')}</p>
      ) : (
        <TreeView
          aria-label={t('home.conversationsCard')}
          size="sm"
          className="rounded-none border-0 bg-transparent p-0"
          selectionMode="single"
          selectionBehavior="replace"
          selectedKeys={[]}
          expandedKeys={expandedKeys}
          onExpandedChange={(keys) => {
            for (const id of folderIds) {
              if (keys.has(id) !== expandedKeys.has(id)) toggleConversationFolderCollapsed(id);
            }
          }}
          onSelectionChange={(keys) => {
            const key = keys === 'all' ? '' : String([...keys][0] ?? '');
            if (!key || key.startsWith('empty-conv-folder:')) return;
            const hit = findConversationTreeNode(tree, key);
            if (!hit) return;
            if (hit.node.kind === 'folder') {
              toggleConversationFolderCollapsed(hit.node.id);
              return;
            }
            const conv = convById.get(hit.node.conversationId);
            if (conv) onOpenConversation(conv);
          }}
        >
          {visibleTree.map(renderNode)}
        </TreeView>
      )}
    </div>
  );

  return (
    <section className="flex h-full min-w-0 flex-col rounded-[20px] bg-background-secondary-default p-4" aria-label={t('home.conversationsCard')}>
      <div className="flex items-center justify-between gap-2 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-body-medium text-text-secondary">{t('home.conversationsCard')}</h2>
          <Badge color="neutral">{sortedConversations.length}</Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconAction
            size="xs"
            icon={IconFolderAddLine}
            aria-label={t('home.newConversationFolder')}
            tooltip
            onClick={() => setCreatingFolderParent(null)}
          />
          {onCreateConversation ? (
            <IconAction
              size="xs"
              icon={IconAddLine}
              aria-label={t('home.startConversation')}
              tooltip
              onClick={onCreateConversation}
            />
          ) : null}
        </div>
      </div>

      {bigWorkspaces.length > 1 ? (
        <div className="flex flex-wrap items-center gap-1 pb-2">
          {[{ id: 'all', name: t('home.allBigWorkspaces') }, ...bigWorkspaces.map((bw) => ({ id: bw.id, name: bw.name }))].map((chip) => {
            const active = filterBigWsId === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilterBigWsId(chip.id)}
                className={cx(
                  'cursor-pointer rounded-full px-2.5 py-0.5 text-caption-1-medium transition-colors duration-150',
                  active
                    ? 'bg-badge-new-background text-badge-new-text'
                    : 'bg-background-tertiary-default/60 text-text-tertiary hover:bg-background-secondary-hover hover:text-text-primary',
                  FOCUS_RING,
                )}
              >
                {chip.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {fixed ? (
        <ScrollArea className="-mx-2 min-h-0 flex-1" contentClassName="px-2" surface="secondary">{body}</ScrollArea>
      ) : (
        <ScrollArea className="-mx-2 max-h-80" contentClassName="px-2" surface="secondary">{body}</ScrollArea>
      )}

      <PointMenu position={contextMenu} onClose={() => setContextMenu(null)}>
        {menuHit ? (
          <Menu key={`${menuHit.node.kind}:${menuHit.node.id}`} aria-label={t('home.conversationsCard')} autoFocus="first">
            {menuHit.node.kind === 'folder' ? (
              <>
                <MenuItem key="new-sub" id="new-sub" icon={IconFolderAddLine} textValue={t('sidebar.newSubfolder')} onAction={() => { setCreatingFolderParent(menuHit.node.id); setContextMenu(null); }}>{t('sidebar.newSubfolder')}</MenuItem>
                <MenuItem key="toggle" id="toggle" icon={IconArrowDownSLine} textValue={collapsedFolders.includes(menuHit.node.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')} onAction={() => { toggleConversationFolderCollapsed(menuHit.node.id); setContextMenu(null); }}>{collapsedFolders.includes(menuHit.node.id) ? t('sidebar.unfoldGroup') : t('sidebar.foldGroup')}</MenuItem>
                <MenuItem key="rename-folder" id="rename-folder" icon={IconPencilLine} textValue={t('sidebar.renameFolder')} onAction={() => { if (menuHit.node.kind === 'folder') setRenamingFolder({ id: menuHit.node.id, name: menuHit.node.name }); setContextMenu(null); }}>{t('sidebar.renameFolder')}</MenuItem>
              </>
            ) : (
              <MenuItem key="rename-conv" id="rename-conv" icon={IconPencilLine} textValue={t('sidebar.rename')} onAction={() => {
                if (menuHit.node.kind === 'conversation') {
                  setRenamingConv({ id: menuHit.node.conversationId, name: titleOf(menuHit.node.conversationId) });
                }
                setContextMenu(null);
              }}>{t('sidebar.rename')}</MenuItem>
            )}
            {moveFolders.length > 0 ? (
              <SubmenuTrigger>
                <MenuItem id="move-folder" icon={IconFolderTransferLine} textValue={t('sidebar.moveToFolder')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToFolder')}</MenuItem>
                <MenuPopover placement="end top">
                  <Menu aria-label={t('sidebar.moveToFolder')}>
                    {moveFolders.map((folder) => (
                      <MenuItem
                        key={folder.id}
                        id={folder.id}
                        icon={IconFolder3Fill}
                        textValue={folder.name}
                        onAction={() => {
                          setStoredConversationTree(moveConversationTreeNode(
                            treeRef.current,
                            menuHit.node.id,
                            { kind: 'node', nodeId: folder.id, position: 'into' },
                            { newFolderId: newConversationFolderId(), fallbackName: fallbackFolderName, titleOf },
                          ));
                          expandConversationFolder(folder.id);
                          setContextMenu(null);
                        }}
                      >
                        {folder.name}
                      </MenuItem>
                    ))}
                  </Menu>
                </MenuPopover>
              </SubmenuTrigger>
            ) : null}
            {menuHit.parent ? (
              <MenuItem id="move-root" icon={IconFolderReduceLine} textValue={t('sidebar.moveToTopLevel')} onAction={() => {
                setStoredConversationTree(moveConversationTreeNode(
                  treeRef.current,
                  menuHit.node.id,
                  { kind: 'root' },
                  { newFolderId: newConversationFolderId(), fallbackName: fallbackFolderName, titleOf },
                ));
                setContextMenu(null);
              }}>{t('sidebar.moveToTopLevel')}</MenuItem>
            ) : null}
            {menuHit.node.kind === 'folder' ? (
              <>
                <MenuSeparator />
                <MenuItem id="delete-folder" icon={IconDeleteBinLine} tone="danger" textValue={t('sidebar.deleteFolder')} onAction={() => {
                  setStoredConversationTree(deleteConversationFolder(treeRef.current, menuHit.node.id));
                  setContextMenu(null);
                }}>{t('sidebar.deleteFolder')}</MenuItem>
              </>
            ) : null}
          </Menu>
        ) : <Menu key="empty" aria-label={t('home.conversationsCard')}>{[]}</Menu>}
      </PointMenu>

      {creatingFolderParent !== undefined ? (
        <RenameDialog
          title={creatingFolderParent ? t('sidebar.newSubfolder') : t('home.newConversationFolder')}
          label={t('sidebar.folderNameLabel')}
          maxLength={CONVERSATION_FOLDER_NAME_MAX}
          initialName=""
          onSubmit={(name) => {
            const id = newConversationFolderId();
            setStoredConversationTree(createConversationFolder(treeRef.current, { id, name, parentFolderId: creatingFolderParent }));
            if (creatingFolderParent) expandConversationFolder(creatingFolderParent);
            expandConversationFolder(id);
          }}
          onClose={() => setCreatingFolderParent(undefined)}
        />
      ) : null}
      {renamingFolder ? (
        <RenameDialog
          title={t('sidebar.renameFolder')}
          label={t('sidebar.folderNameLabel')}
          maxLength={CONVERSATION_FOLDER_NAME_MAX}
          initialName={renamingFolder.name}
          onSubmit={(name) => setStoredConversationTree(renameConversationFolder(treeRef.current, renamingFolder.id, name))}
          onClose={() => setRenamingFolder(null)}
        />
      ) : null}
      {renamingConv ? (
        <RenameDialog
          title={t('sidebar.renameConversation')}
          label={t('sidebar.renameConversationPrompt')}
          initialName={renamingConv.name}
          onSubmit={(name) => session.renameConversation(renamingConv.id, name)}
          onClose={() => setRenamingConv(null)}
        />
      ) : null}
    </section>
  );
}
