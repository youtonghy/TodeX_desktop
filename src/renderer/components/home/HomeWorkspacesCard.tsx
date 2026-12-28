import { type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { SubmenuTrigger } from 'react-aria-components';
import {
  IconAddLine,
  IconArrowDownSLine,
  IconDeleteBinLine,
  IconFolder3Fill,
  IconFolderAddLine,
  IconFolderOpenFill,
  IconFolderReduceLine,
  IconFoldersFill,
  IconFoldersLine,
  IconFolderTransferLine,
  IconPencilLine,
} from '@/components/foundations/icons/icons';
import { Badge } from '@/components/base/badges/badge';
import { TreeView, TreeViewItem } from '@/components/base/tree-view/tree-view';
import { IconAction } from '@/components/ui/icon-action';
import { Menu, MenuItem, MenuPopover, MenuSeparator } from '@/components/ui/menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cx } from '@/utils/cx';
import type { WorkspaceRecord } from '@todex/protocol/todex';
import {
  collectWorkspaceIds,
  createBigWorkspace,
  createWorkspaceFolder,
  deleteWorkspaceFolder,
  dissolveBigWorkspace,
  findWorkspaceTreeNode,
  isWorkspaceNodeDescendant,
  listWorkspaceFolderTargets,
  moveWorkspaceTreeNode,
  newBigWorkspaceId,
  newWorkspaceFolderId,
  promoteNodeToBigWorkspace,
  renameBigWorkspace,
  renameWorkspaceTreeNode,
  reorderOrMergeBigWorkspace,
  toggleWorkspaceNodeAsFolder,
  WORKSPACE_TREE_NAME_MAX,
  type BigWorkspace,
  type WorkspaceTreeNode,
} from '@todex/protocol/workspaceTree';
import {
  expandBigWorkspace,
  setStoredBigWorkspaces,
  toggleBigWorkspaceCollapsed,
  useCollapsedBigWorkspaces,
} from '../../session/workspaceTreeStore';
import { useSidebarGroupCollapse } from '../../session/useSidebarGroupCollapse';
import { NONE_WORKSPACE_ID, noneWorkspaceRowBackendId, workspaceDisplayName } from '../../session/helpers';
import type { HomePanelSession } from '../../session/sessionTypes';
import { RenameDialog } from '../RenameDialog';
import { CreateBigWorkspaceDialog } from '../sidebar/CreateBigWorkspaceDialog';
import { WORKSPACE_GROUP_TINT, WORKSPACE_ICON_TINT, workspaceIconComponent } from '../workspaceIcons';
import {
  DROP_CLASS,
  FOCUS_RING,
  isNoneRowId,
  NONE_GROUP_ID,
  PointMenu,
  sameDropTarget,
  SUBMENU_CHEVRON,
  type SidebarDragSource,
  type SidebarDropTarget,
} from '../sidebar/sidebarPrimitives';
import { useT } from '../../i18n';

type Props = {
  session: HomePanelSession;
  bigWorkspaces: readonly BigWorkspace[];
  rowById: ReadonlyMap<string, WorkspaceRecord>;
  fixed: boolean;
  onOpenWorkspace: (rowId: string) => void;
  onCreateWorkspace?: () => void;
  onCreateConversationIn?: (workspaceId: string, options?: { backendConnectionId?: string }) => void;
};

type WsCardMenu =
  | { kind: 'bigws'; id: string; x: number; y: number }
  | { kind: 'ws-node'; bigWorkspaceId: string; id: string; x: number; y: number }
  | null;

export function HomeWorkspacesCard({
  session,
  bigWorkspaces,
  rowById,
  fixed,
  onOpenWorkspace,
  onCreateWorkspace,
  onCreateConversationIn,
}: Props) {
  const t = useT();
  const collapsedBigWorkspaces = useCollapsedBigWorkspaces();
  const { collapsedGroups, toggleGroupCollapsed, expandGroup } = useSidebarGroupCollapse();
  const [creatingBigWorkspace, setCreatingBigWorkspace] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState<{ bigWorkspaceId: string; parentNodeId?: string | null } | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null);
  const [renamingBigWorkspace, setRenamingBigWorkspace] = useState<{ id: string; name: string } | null>(null);
  const [renamingWorkspace, setRenamingWorkspace] = useState<{ id: string; name: string } | null>(null);
  const [contextMenu, setContextMenu] = useState<WsCardMenu>(null);
  const dragSourceRef = useRef<SidebarDragSource | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<SidebarDropTarget | null>(null);
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);

  const bigWorkspacesRef = useRef(bigWorkspaces);
  bigWorkspacesRef.current = bigWorkspaces;
  const fallbackFolderName = t('sidebar.newFolderName');

  const totalWorkspaceCount = useMemo(() => {
    const ids = new Set<string>();
    for (const bw of bigWorkspaces) {
      for (const id of collectWorkspaceIds(bw.items)) ids.add(id);
    }
    return ids.size;
  }, [bigWorkspaces]);

  useEffect(() => {
    if (!containerEl) return;
    const finish = () => {
      dragSourceRef.current = null;
      setDraggingKey(null);
      setDropTarget(null);
    };
    const markDraggable = () => {
      containerEl.querySelectorAll<HTMLElement>('[data-home-ws-drag]').forEach((el) => {
        if (!el.draggable) el.draggable = true;
      });
    };
    markDraggable();
    const observer = new MutationObserver(markDraggable);
    observer.observe(containerEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-home-ws-drag'] });

    const parseDragEl = (target: EventTarget | null) => {
      const el = target instanceof Element ? target.closest<HTMLElement>('[data-home-ws-drag]') : null;
      const raw = el?.dataset.homeWsDrag ?? '';
      if (!el || !raw) return null;
      if (raw.startsWith('node:')) {
        const rest = raw.slice('node:'.length);
        const sep = rest.indexOf(':');
        if (sep < 0) return null;
        return {
          el,
          key: raw,
          source: { kind: 'ws-node' as const, bigWorkspaceId: rest.slice(0, sep), nodeId: rest.slice(sep + 1) },
          nodeKind: el.dataset.nodeKind as 'workspace' | 'folder' | undefined,
          isNone: el.dataset.nodeNone === 'true',
        };
      }
      if (raw.startsWith('bigws:')) {
        const bigWorkspaceId = raw.slice('bigws:'.length);
        return bigWorkspaceId ? { el, key: raw, source: { kind: 'bigws' as const, bigWorkspaceId } } : null;
      }
      return null;
    };

    const resolveTarget = (event: globalThis.DragEvent): SidebarDropTarget | null => {
      const source = dragSourceRef.current;
      if (!source) return null;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (!targetEl) return null;

      if (source.kind === 'bigws') {
        const sec = targetEl.closest<HTMLElement>('[data-home-bigws]');
        const dstId = sec?.dataset.homeBigws;
        if (!sec || !dstId || dstId === source.bigWorkspaceId) return null;
        const rect = sec.getBoundingClientRect();
        const fraction = (event.clientY - rect.top) / Math.max(rect.height, 1);
        return { kind: 'bigws', bigWorkspaceId: dstId, position: fraction < 0.28 ? 'before' : fraction > 0.72 ? 'after' : 'into' };
      }

      if (targetEl.closest('[data-home-new-bigws-drop]')) return { kind: 'new-bigws' };
      const hit = parseDragEl(targetEl);
      if (hit && hit.source.kind === 'ws-node') {
        const dstBwId = hit.source.bigWorkspaceId;
        const dstNodeId = hit.source.nodeId;
        if (dstNodeId === source.nodeId) return null;
        if (dstBwId === source.bigWorkspaceId) {
          const bw = bigWorkspacesRef.current.find((item) => item.id === dstBwId);
          if (bw && isWorkspaceNodeDescendant(bw.items, source.nodeId, dstNodeId)) return null;
        }
        const rect = hit.el.getBoundingClientRect();
        const fraction = (event.clientY - rect.top) / Math.max(rect.height, 1);
        if (fraction < 0.25) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'before' };
        if (fraction > 0.75) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'after' };
        if (hit.nodeKind === 'folder') return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'into' };
        if (!hit.isNone) return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'merge' };
        return { kind: 'node', bigWorkspaceId: dstBwId, nodeId: dstNodeId, position: 'after' };
      }
      const sec = targetEl.closest<HTMLElement>('[data-home-bigws]');
      const dstBwId = sec?.dataset.homeBigws;
      return dstBwId ? { kind: 'bigws-root', bigWorkspaceId: dstBwId } : null;
    };

    const onDragStart = (event: globalThis.DragEvent) => {
      const hit = parseDragEl(event.target);
      if (!hit) return;
      event.stopPropagation();
      dragSourceRef.current = hit.source;
      setDraggingKey(hit.key);
      event.dataTransfer?.setData('text/plain', hit.key);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    };

    const onDragOver = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const target = resolveTarget(event);
      if (!target) { setDropTarget(null); return; }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      setDropTarget((current) => (sameDropTarget(current, target) ? current : target));
    };

    const onDrop = (event: globalThis.DragEvent) => {
      if (!dragSourceRef.current) return;
      const source = dragSourceRef.current;
      const target = resolveTarget(event);
      event.preventDefault();
      finish();
      if (!target) return;
      const current = bigWorkspacesRef.current;
      if (source.kind === 'bigws' && target.kind === 'bigws') {
        setStoredBigWorkspaces(reorderOrMergeBigWorkspace(current, source.bigWorkspaceId, target.bigWorkspaceId, target.position));
        if (target.position === 'into') expandBigWorkspace(target.bigWorkspaceId);
        return;
      }
      if (source.kind === 'ws-node') {
        if (target.kind === 'new-bigws') {
          const bigId = newBigWorkspaceId();
          const next = promoteNodeToBigWorkspace(current, source.nodeId, { id: bigId });
          setStoredBigWorkspaces(next);
          expandBigWorkspace(bigId);
          const created = next.find((bw) => bw.id === bigId);
          if (created) setRenamingBigWorkspace({ id: created.id, name: created.name });
          return;
        }
        if (target.kind === 'node' || target.kind === 'bigws-root') {
          const folderId = newWorkspaceFolderId();
          const next = moveWorkspaceTreeNode(current, source.nodeId, target, { id: folderId, fallbackName: fallbackFolderName });
          setStoredBigWorkspaces(next);
          expandBigWorkspace(target.bigWorkspaceId);
          if (target.kind === 'node' && target.position === 'into') expandGroup(target.nodeId);
          if (target.kind === 'node' && target.position === 'merge') {
            const created = findWorkspaceTreeNode(next, folderId)?.node;
            if (created) {
              expandGroup(created.id);
              setRenamingFolder({ id: created.id, name: created.name });
            }
          }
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
  }, [containerEl, expandGroup, fallbackFolderName]);

  const openBigMenu = (event: MouseEvent, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind: 'bigws', id, x: event.clientX, y: event.clientY });
  };
  const openNodeMenu = (event: MouseEvent, bigWorkspaceId: string, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ kind: 'ws-node', bigWorkspaceId, id, x: event.clientX, y: event.clientY });
  };

  const renderNode = (bigWorkspaceId: string, node: WorkspaceTreeNode): ReactNode => {
    const dragKey = `node:${bigWorkspaceId}:${node.id}`;
    const drop = dropTarget?.kind === 'node' && dropTarget.bigWorkspaceId === bigWorkspaceId && dropTarget.nodeId === node.id
      ? dropTarget.position
      : null;

    if (node.kind === 'workspace' && node.workspaceId) {
      const ws = rowById.get(node.workspaceId);
      if (!ws) return null;
      const isNone = isNoneRowId(ws.id);
      const Glyph = workspaceIconComponent(ws.icon, true);
      return (
        <TreeViewItem
          key={node.id}
          id={node.id}
          label={workspaceDisplayName(ws)}
          leading={<Glyph className={cx('size-4 shrink-0', !ws.iconColor && WORKSPACE_ICON_TINT)} color={ws.iconColor} />}
          className={({ isHovered, isPressed }) => cx(
            isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
            'text-body-medium text-text-secondary',
            drop && DROP_CLASS[drop],
            draggingKey === dragKey && 'opacity-40',
          )}
          data-home-ws-drag={isNone ? undefined : dragKey}
          data-node-kind="workspace"
          data-node-none={isNone ? 'true' : undefined}
          onContextMenu={(event) => openNodeMenu(event, bigWorkspaceId, node.id)}
        />
      );
    }

    const boundWs = node.workspaceId ? rowById.get(node.workspaceId) : undefined;
    const isNoneGroup = node.id === `wf_${NONE_GROUP_ID}`;
    const name = boundWs ? workspaceDisplayName(boundWs) : (node.name || fallbackFolderName);
    const containedCount = collectWorkspaceIds([node]).length;
    const children = (node.children ?? []).map((child) => renderNode(bigWorkspaceId, child)).filter(Boolean);
    if (children.length === 0) {
      children.push(
        <TreeViewItem
          key={`empty-home-ws-folder:${node.id}`}
          id={`empty-home-ws-folder:${node.id}`}
          label={t('sidebar.emptyFolder')}
          icon={null}
          className="cursor-default bg-transparent text-caption-1-regular text-text-tertiary"
        />,
      );
    }

    return (
      <TreeViewItem
        key={node.id}
        id={node.id}
        label={name}
        icon={IconFolder3Fill}
        expandedIcon={IconFolderOpenFill}
        iconClassName={cx('opacity-100', WORKSPACE_GROUP_TINT)}
        labelContent={boundWs ? (
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="truncate"><bdi>{name}</bdi></span>
            <span className="shrink-0 rounded-sm bg-background-tertiary-default px-1 py-px text-caption-2-medium text-text-tertiary">
              {t('sidebar.workspaceFolderBadge')}
            </span>
          </span>
        ) : undefined}
        className={({ isHovered, isPressed }) => cx(
          isPressed ? 'bg-background-tertiary-default' : isHovered ? 'bg-background-secondary-hover' : 'bg-transparent',
          'text-body-semibold text-text-secondary',
          drop && DROP_CLASS[drop],
          draggingKey === dragKey && 'opacity-40',
        )}
        data-home-ws-drag={isNoneGroup ? undefined : dragKey}
        data-node-kind="folder"
        onContextMenu={(event) => openNodeMenu(event, bigWorkspaceId, node.id)}
        trailingContent={<span className="pe-1 tabular-nums">{containedCount}</span>}
      >
        {children}
      </TreeViewItem>
    );
  };

  const folderIdsOf = (nodes: readonly WorkspaceTreeNode[]): string[] => {
    const ids: string[] = [];
    const visit = (list: readonly WorkspaceTreeNode[]) => {
      for (const node of list) {
        if (node.kind === 'folder') {
          ids.push(node.id);
          if (node.children) visit(node.children);
        }
      }
    };
    visit(nodes);
    return ids;
  };

  const multiBig = bigWorkspaces.length > 1;
  const draggingWsNode = Boolean(draggingKey?.startsWith('node:'));

  const body = (
    <div ref={setContainerEl} className="flex flex-col gap-2">
      {bigWorkspaces.map((bw) => {
        const collapsed = collapsedBigWorkspaces.includes(bw.id);
        const count = collectWorkspaceIds(bw.items).length;
        const folderIds = folderIdsOf(bw.items);
        const expandedKeys = new Set(folderIds.filter((id) => !collapsedGroups.includes(id)));
        const sectionDrop = dropTarget?.kind === 'bigws' && dropTarget.bigWorkspaceId === bw.id
          ? DROP_CLASS[dropTarget.position]
          : dropTarget?.kind === 'bigws-root' && dropTarget.bigWorkspaceId === bw.id
            ? DROP_CLASS.into
            : undefined;

        return (
          <div
            key={bw.id}
            data-home-bigws={bw.id}
            className={cx(
              'relative flex flex-col gap-1 rounded-2xl transition-colors duration-150',
              multiBig && 'border border-separator-border bg-background-primary-default/50 p-1.5',
              draggingKey === `bigws:${bw.id}` && 'opacity-40',
              sectionDrop,
            )}
          >
            {multiBig ? (
              <div
                className="flex items-center justify-between gap-1"
                data-home-ws-drag={`bigws:${bw.id}`}
                onContextMenu={(event) => openBigMenu(event, bw.id)}
              >
                <button
                  type="button"
                  onClick={() => toggleBigWorkspaceCollapsed(bw.id)}
                  className={cx(
                    'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-xl px-2 py-1 text-start hover:bg-background-secondary-hover',
                    FOCUS_RING,
                  )}
                >
                  <IconArrowDownSLine aria-hidden className={cx('size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200', collapsed && '-rotate-90 rtl:rotate-90')} />
                  <IconFoldersFill aria-hidden className="size-3.5 shrink-0 text-accent-500" />
                  <span className="truncate text-body-medium text-text-primary">{bw.name}</span>
                  <span className="text-caption-1-regular text-text-tertiary">({count})</span>
                </button>
                <IconAction
                  size="xs"
                  icon={IconFolderAddLine}
                  aria-label={t('sidebar.newWorkspaceFolder')}
                  onClick={() => setCreatingFolder({ bigWorkspaceId: bw.id, parentNodeId: null })}
                />
              </div>
            ) : null}

            {!collapsed ? (
              bw.items.length === 0 ? (
                <p className="px-2 py-1 text-caption-1-regular text-text-tertiary">{t('sidebar.emptyBigWorkspace')}</p>
              ) : (
                <TreeView
                  aria-label={bw.name}
                  size="sm"
                  className="rounded-none border-0 bg-transparent p-0"
                  selectionMode="single"
                  selectionBehavior="replace"
                  selectedKeys={[]}
                  expandedKeys={expandedKeys}
                  onExpandedChange={(keys) => {
                    for (const id of folderIds) {
                      if (keys.has(id) !== expandedKeys.has(id)) toggleGroupCollapsed(id);
                    }
                  }}
                  onSelectionChange={(keys) => {
                    const key = keys === 'all' ? '' : String([...keys][0] ?? '');
                    if (!key || key.startsWith('empty-home-ws-folder:')) return;
                    const loc = findWorkspaceTreeNode(bigWorkspaces, key);
                    if (!loc) return;
                    if (loc.node.workspaceId) {
                      onOpenWorkspace(loc.node.workspaceId);
                      return;
                    }
                    toggleGroupCollapsed(loc.node.id);
                  }}
                >
                  {bw.items.map((node) => renderNode(bw.id, node))}
                </TreeView>
              )
            ) : null}
          </div>
        );
      })}

      {multiBig || draggingWsNode ? (
        <button
          type="button"
          data-home-new-bigws-drop="true"
          onClick={() => setCreatingBigWorkspace(true)}
          className={cx(
            'flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed px-2 text-caption-1-medium transition-colors duration-150',
            dropTarget?.kind === 'new-bigws'
              ? 'border-accent-500 bg-badge-new-background text-badge-new-text'
              : 'border-border-button-default text-text-tertiary hover:border-border-button-hover hover:bg-background-secondary-hover hover:text-text-primary',
            FOCUS_RING,
          )}
        >
          <IconAddLine aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{draggingWsNode ? t('sidebar.dropToNewBigWorkspace') : t('sidebar.newBigWorkspace')}</span>
        </button>
      ) : null}
    </div>
  );

  const menuBigWs = contextMenu?.kind === 'bigws' ? bigWorkspaces.find((bw) => bw.id === contextMenu.id) : undefined;
  const menuLoc = contextMenu?.kind === 'ws-node' ? findWorkspaceTreeNode(bigWorkspaces, contextMenu.id) : null;
  const menuNode = menuLoc?.node;
  const menuWs = menuNode?.workspaceId ? rowById.get(menuNode.workspaceId) : undefined;
  const menuIsNone = Boolean(menuNode && (menuNode.id === `wf_${NONE_GROUP_ID}` || (menuNode.workspaceId && isNoneRowId(menuNode.workspaceId))));
  const moveFolders = menuNode && !menuIsNone
    ? listWorkspaceFolderTargets(bigWorkspaces, menuNode.id).filter((item) => item.folderId !== `wf_${NONE_GROUP_ID}`)
    : [];
  const otherBigs = menuLoc && !menuIsNone ? bigWorkspaces.filter((bw) => bw.id !== menuLoc.bigWorkspace.id) : [];

  return (
    <section className="flex h-full min-w-0 flex-col rounded-[20px] bg-background-secondary-default p-4" aria-label={t('home.workspacesCard')}>
      <div className="flex items-center justify-between gap-2 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-body-medium text-text-secondary">{t('home.workspacesCard')}</h2>
          <Badge color="neutral">{totalWorkspaceCount}</Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {bigWorkspaces[0] ? (
            <IconAction
              size="xs"
              icon={IconFolderAddLine}
              aria-label={t('sidebar.newWorkspaceFolder')}
              tooltip
              onClick={() => setCreatingFolder({ bigWorkspaceId: bigWorkspaces[0].id, parentNodeId: null })}
            />
          ) : null}
          <IconAction
            size="xs"
            icon={IconFoldersLine}
            aria-label={t('sidebar.newBigWorkspace')}
            tooltip
            onClick={() => setCreatingBigWorkspace(true)}
          />
          {onCreateWorkspace ? (
            <IconAction
              size="xs"
              icon={IconAddLine}
              aria-label={t('home.addWorkspace')}
              tooltip
              onClick={onCreateWorkspace}
            />
          ) : null}
        </div>
      </div>

      {fixed ? (
        <ScrollArea className="-mx-2 min-h-0 flex-1" contentClassName="px-2" surface="secondary">{body}</ScrollArea>
      ) : (
        <ScrollArea className="-mx-2 max-h-80" contentClassName="px-2" surface="secondary">{body}</ScrollArea>
      )}

      <PointMenu position={contextMenu} onClose={() => setContextMenu(null)}>
        {menuBigWs ? (
          <Menu key={`bigws:${menuBigWs.id}`} aria-label={t('sidebar.bigWorkspaceMenu')} autoFocus="first">
            <MenuItem id="new-folder" icon={IconFolderAddLine} textValue={t('sidebar.newWorkspaceFolder')} onAction={() => { setCreatingFolder({ bigWorkspaceId: menuBigWs.id, parentNodeId: null }); setContextMenu(null); }}>{t('sidebar.newWorkspaceFolder')}</MenuItem>
            <MenuItem id="rename-bigws" icon={IconPencilLine} textValue={t('sidebar.renameBigWorkspace')} onAction={() => { setRenamingBigWorkspace({ id: menuBigWs.id, name: menuBigWs.name }); setContextMenu(null); }}>{t('sidebar.renameBigWorkspace')}</MenuItem>
            {bigWorkspaces.length > 1 ? (
              <>
                <MenuSeparator />
                <MenuItem id="dissolve" icon={IconFoldersLine} tone="danger" textValue={t('sidebar.dissolveBigWorkspace')} onAction={() => { setStoredBigWorkspaces(dissolveBigWorkspace(bigWorkspacesRef.current, menuBigWs.id)); setContextMenu(null); }}>{t('sidebar.dissolveBigWorkspace')}</MenuItem>
              </>
            ) : null}
          </Menu>
        ) : menuNode && menuLoc ? (
          <Menu
            key={`ws-node:${menuNode.id}:${menuNode.kind}:${Boolean(menuWs)}`}
            aria-label={t('sidebar.workspaceMenu')}
            autoFocus="first"
          >
            {menuWs && onCreateConversationIn ? (
              <MenuItem id="new-conv" icon={IconAddLine} textValue={t('sidebar.newConversationAria')} onAction={() => {
                const noneBackend = noneWorkspaceRowBackendId(menuWs.id);
                onCreateConversationIn(noneBackend !== null ? NONE_WORKSPACE_ID : menuWs.id, noneBackend ? { backendConnectionId: noneBackend } : undefined);
                setContextMenu(null);
              }}>{t('sidebar.newConversationAria')}</MenuItem>
            ) : null}
            {menuNode.kind === 'folder' && !menuIsNone ? (
              <MenuItem id="new-sub" icon={IconFolderAddLine} textValue={t('sidebar.newSubfolder')} onAction={() => { setCreatingFolder({ bigWorkspaceId: menuLoc.bigWorkspace.id, parentNodeId: menuNode.id }); setContextMenu(null); }}>{t('sidebar.newSubfolder')}</MenuItem>
            ) : null}
            {menuWs && !menuIsNone ? (
              <MenuItem
                id="toggle-folder"
                icon={menuNode.kind === 'folder' ? IconFolderReduceLine : IconFolderAddLine}
                textValue={menuNode.kind === 'folder' ? t('sidebar.revertWorkspaceFolder') : t('sidebar.setAsWorkspaceFolder')}
                onAction={() => {
                  const turningIntoFolder = menuNode.kind === 'workspace';
                  setStoredBigWorkspaces(toggleWorkspaceNodeAsFolder(bigWorkspacesRef.current, menuNode.id));
                  if (turningIntoFolder) expandGroup(menuNode.id);
                  setContextMenu(null);
                }}
              >
                {menuNode.kind === 'folder' ? t('sidebar.revertWorkspaceFolder') : t('sidebar.setAsWorkspaceFolder')}
              </MenuItem>
            ) : null}
            {!menuIsNone ? (
              <MenuItem id="promote" icon={IconFoldersLine} textValue={t('sidebar.promoteToBigWorkspace')} onAction={() => {
                const id = newBigWorkspaceId();
                setStoredBigWorkspaces(promoteNodeToBigWorkspace(bigWorkspacesRef.current, menuNode.id, { id }));
                expandBigWorkspace(id);
                setContextMenu(null);
              }}>{t('sidebar.promoteToBigWorkspace')}</MenuItem>
            ) : null}
            {moveFolders.length > 0 ? (
              <SubmenuTrigger>
                <MenuItem id="move-folder" icon={IconFolderTransferLine} textValue={t('sidebar.moveToFolder')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToFolder')}</MenuItem>
                <MenuPopover placement="end top">
                  <Menu aria-label={t('sidebar.moveToFolder')}>
                    {moveFolders.map((target) => (
                      <MenuItem
                        key={target.folderId}
                        id={target.folderId}
                        icon={IconFolder3Fill}
                        textValue={target.folderName}
                        onAction={() => {
                          setStoredBigWorkspaces(moveWorkspaceTreeNode(
                            bigWorkspacesRef.current,
                            menuNode.id,
                            { kind: 'node', bigWorkspaceId: target.bigWorkspaceId, nodeId: target.folderId, position: 'into' },
                            { id: newWorkspaceFolderId(), fallbackName: fallbackFolderName },
                          ));
                          expandBigWorkspace(target.bigWorkspaceId);
                          expandGroup(target.folderId);
                          setContextMenu(null);
                        }}
                      >
                        {multiBig ? `${target.folderName} (${target.bigWorkspaceName})` : target.folderName}
                      </MenuItem>
                    ))}
                  </Menu>
                </MenuPopover>
              </SubmenuTrigger>
            ) : null}
            {otherBigs.length > 0 ? (
              <SubmenuTrigger>
                <MenuItem id="move-bigws" icon={IconFoldersLine} textValue={t('sidebar.moveToBigWorkspace')} trailing={SUBMENU_CHEVRON}>{t('sidebar.moveToBigWorkspace')}</MenuItem>
                <MenuPopover placement="end top">
                  <Menu aria-label={t('sidebar.moveToBigWorkspace')}>
                    {otherBigs.map((bw) => (
                      <MenuItem
                        key={bw.id}
                        id={bw.id}
                        icon={IconFoldersFill}
                        textValue={bw.name}
                        onAction={() => {
                          setStoredBigWorkspaces(moveWorkspaceTreeNode(
                            bigWorkspacesRef.current,
                            menuNode.id,
                            { kind: 'bigws-root', bigWorkspaceId: bw.id },
                            { id: newWorkspaceFolderId(), fallbackName: fallbackFolderName },
                          ));
                          expandBigWorkspace(bw.id);
                          setContextMenu(null);
                        }}
                      >
                        {bw.name}
                      </MenuItem>
                    ))}
                  </Menu>
                </MenuPopover>
              </SubmenuTrigger>
            ) : null}
            {menuLoc.parent && !menuIsNone ? (
              <MenuItem id="move-root" icon={IconFolderReduceLine} textValue={t('sidebar.moveToTopLevel')} onAction={() => {
                setStoredBigWorkspaces(moveWorkspaceTreeNode(
                  bigWorkspacesRef.current,
                  menuNode.id,
                  { kind: 'bigws-root', bigWorkspaceId: menuLoc.bigWorkspace.id },
                  { id: newWorkspaceFolderId(), fallbackName: fallbackFolderName },
                ));
                setContextMenu(null);
              }}>{t('sidebar.moveToTopLevel')}</MenuItem>
            ) : null}
            {!menuIsNone ? (
              <>
                <MenuSeparator />
                {menuWs ? (
                  <MenuItem key="rename-ws" id="rename-ws" icon={IconPencilLine} textValue={t('sidebar.rename')} onAction={() => { setRenamingWorkspace({ id: menuWs.id, name: menuWs.name }); setContextMenu(null); }}>{t('sidebar.rename')}</MenuItem>
                ) : (
                  <>
                    <MenuItem key="rename-folder" id="rename-folder" icon={IconPencilLine} textValue={t('sidebar.renameFolder')} onAction={() => { setRenamingFolder({ id: menuNode.id, name: menuNode.name }); setContextMenu(null); }}>{t('sidebar.renameFolder')}</MenuItem>
                    <MenuItem key="delete-folder" id="delete-folder" icon={IconDeleteBinLine} tone="danger" textValue={t('sidebar.deleteFolder')} onAction={() => { setStoredBigWorkspaces(deleteWorkspaceFolder(bigWorkspacesRef.current, menuNode.id)); setContextMenu(null); }}>{t('sidebar.deleteFolder')}</MenuItem>
                  </>
                )}
              </>
            ) : null}
          </Menu>
        ) : <Menu key="empty" aria-label={t('sidebar.workspaceMenu')}>{[]}</Menu>}
      </PointMenu>

      {creatingFolder ? (
        <RenameDialog
          title={creatingFolder.parentNodeId ? t('sidebar.newSubfolder') : t('sidebar.newWorkspaceFolder')}
          label={t('sidebar.folderNameLabel')}
          maxLength={WORKSPACE_TREE_NAME_MAX}
          initialName=""
          onSubmit={(name) => {
            const id = newWorkspaceFolderId();
            setStoredBigWorkspaces(createWorkspaceFolder(bigWorkspacesRef.current, creatingFolder.bigWorkspaceId, { id, name, parentNodeId: creatingFolder.parentNodeId }));
            expandBigWorkspace(creatingFolder.bigWorkspaceId);
            if (creatingFolder.parentNodeId) expandGroup(creatingFolder.parentNodeId);
            expandGroup(id);
          }}
          onClose={() => setCreatingFolder(null)}
        />
      ) : null}
      {creatingBigWorkspace ? (
        <CreateBigWorkspaceDialog
          bigWorkspaces={bigWorkspaces}
          onSubmit={(name, members) => {
            const id = newBigWorkspaceId();
            setStoredBigWorkspaces(createBigWorkspace(bigWorkspacesRef.current, { id, name, memberNodeIds: members }));
            expandBigWorkspace(id);
          }}
          onClose={() => setCreatingBigWorkspace(false)}
        />
      ) : null}
      {renamingFolder ? (
        <RenameDialog
          title={t('sidebar.renameFolder')}
          label={t('sidebar.folderNameLabel')}
          maxLength={WORKSPACE_TREE_NAME_MAX}
          initialName={renamingFolder.name}
          onSubmit={(name) => setStoredBigWorkspaces(renameWorkspaceTreeNode(bigWorkspacesRef.current, renamingFolder.id, name))}
          onClose={() => setRenamingFolder(null)}
        />
      ) : null}
      {renamingBigWorkspace ? (
        <RenameDialog
          title={t('sidebar.renameBigWorkspace')}
          label={t('sidebar.bigWorkspaceNameLabel')}
          maxLength={WORKSPACE_TREE_NAME_MAX}
          initialName={renamingBigWorkspace.name}
          onSubmit={(name) => setStoredBigWorkspaces(renameBigWorkspace(bigWorkspacesRef.current, renamingBigWorkspace.id, name))}
          onClose={() => setRenamingBigWorkspace(null)}
        />
      ) : null}
      {renamingWorkspace ? (
        <RenameDialog
          title={t('sidebar.renameWorkspace')}
          label={t('sidebar.renameWorkspacePrompt')}
          initialName={renamingWorkspace.name}
          onSubmit={(name) => session.renameWorkspace(renamingWorkspace.id, name)}
          onClose={() => setRenamingWorkspace(null)}
        />
      ) : null}
    </section>
  );
}
