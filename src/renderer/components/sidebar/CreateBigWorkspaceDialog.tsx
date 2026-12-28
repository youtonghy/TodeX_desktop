import { useMemo, useState } from 'react';
import { IconFolder3Fill, IconFoldersFill } from '@/components/foundations/icons/icons';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Modal } from '@/components/ui/modal';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cx } from '@/utils/cx';
import { WORKSPACE_TREE_NAME_MAX, type BigWorkspace, type WorkspaceTreeNode } from '@todex/protocol/workspaceTree';
import { WORKSPACE_GROUP_TINT, WORKSPACE_ICON_TINT } from '../workspaceIcons';
import { isNoneRowId } from './sidebarPrimitives';
import { useT } from '../../i18n';

type Candidate = {
  bigWorkspaceName: string;
  node: WorkspaceTreeNode;
  depth: number;
};

type Props = {
  bigWorkspaces: readonly BigWorkspace[];
  onSubmit: (name: string, memberNodeIds: string[]) => void;
  onClose: () => void;
};

export function CreateBigWorkspaceDialog({ bigWorkspaces, onSubmit, onClose }: Props) {
  const t = useT();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const candidates = useMemo<Candidate[]>(() => {
    const list: Candidate[] = [];
    for (const bw of bigWorkspaces) {
      const walk = (nodes: readonly WorkspaceTreeNode[], depth: number) => {
        for (const node of nodes) {
          if (node.workspaceId && isNoneRowId(node.workspaceId)) continue;
          list.push({ bigWorkspaceName: bw.name, node, depth });
          if (node.children) walk(node.children, depth + 1);
        }
      };
      walk(bw.items, 0);
    }
    return list;
  }, [bigWorkspaces]);

  const toggle = (nodeId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const trimmed = name.trim();

  const submit = () => {
    if (!trimmed) return;
    onSubmit(trimmed, [...selected]);
    onClose();
  };

  return (
    <Modal
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('sidebar.createBigWorkspaceTitle')}
      size="md"
      bodyClassName="flex flex-col gap-4"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" form="create-big-workspace-form" disabled={!trimmed}>
            {t('app.workspaceCreate')}
          </Button>
        </>
      )}
    >
      <form
        id="create-big-workspace-form"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          label={t('sidebar.bigWorkspaceNameLabel')}
          placeholder={t('sidebar.bigWorkspaceNamePlaceholder')}
          maxLength={WORKSPACE_TREE_NAME_MAX}
          value={name}
          onChange={setName}
          autoFocus
        />
        {candidates.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-body-2-medium text-text-secondary">{t('sidebar.bigWorkspaceMembersLabel')}</span>
            <ScrollArea className="max-h-56 rounded-xl border border-border-button-default" contentClassName="flex flex-col gap-0.5 p-1.5" surface="primary">
              {candidates.map(({ bigWorkspaceName, node, depth }) => {
                const checked = selected.has(node.id);
                const isFolder = node.kind === 'folder';
                return (
                  <label
                    key={node.id}
                    className={cx(
                      'flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-body-2-regular transition-colors duration-150',
                      checked ? 'bg-badge-new-background text-text-primary' : 'text-text-secondary hover:bg-background-secondary-hover',
                    )}
                    style={{ paddingInlineStart: `${8 + depth * 16}px` }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(node.id)}
                      className="size-4 shrink-0 rounded border-border-button-default accent-accent-500"
                    />
                    {isFolder ? (
                      <IconFoldersFill aria-hidden className={cx('size-4 shrink-0', WORKSPACE_GROUP_TINT)} />
                    ) : (
                      <IconFolder3Fill aria-hidden className={cx('size-4 shrink-0', WORKSPACE_ICON_TINT)} />
                    )}
                    <span className="min-w-0 flex-1 truncate">{node.name}</span>
                    {bigWorkspaces.length > 1 ? (
                      <span className="shrink-0 text-caption-2-regular text-text-tertiary">{bigWorkspaceName}</span>
                    ) : null}
                  </label>
                );
              })}
            </ScrollArea>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
