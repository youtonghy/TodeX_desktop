import { useEffect } from 'react';
import { IconAppsLine, IconExternalLinkLine, IconFolderOpenLine } from '@/components/foundations/icons/icons';
import { ContextMenu, Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { toast } from '@/components/ui/toast-store';
import { useT } from '../../i18n';
import { platform } from '../../platform';

export type FileSystemContextMenuTarget = {
  hostPath: string;
  x: number;
  y: number;
};

/**
 * Right-click menu for opening or revealing a file on the local machine
 * (Open, Open With…, Reveal in Finder / Explorer / File Manager). Shared
 * between the Files sidebar tree and clickable file links in chat messages.
 */
export function FileSystemContextMenu({
  target,
  onClose,
}: {
  target: FileSystemContextMenuTarget | null;
  onClose: () => void;
}) {
  const t = useT();
  const revealInManagerLabel = platform.os === 'darwin'
    ? t('workbench.revealInFinder')
    : platform.os === 'win32'
      ? t('workbench.revealInExplorer')
      : t('workbench.revealInFileManager');

  useEffect(() => {
    if (!target) return;
    window.addEventListener('click', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('click', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [target, onClose]);

  const runAction = async (action: 'open' | 'open-with' | 'reveal') => {
    const path = target?.hostPath;
    onClose();
    const files = platform.files;
    if (!path || !files) return;
    try {
      if (action === 'open') await files.openPath(path);
      else if (action === 'open-with') await files.openWith(path);
      else await files.reveal(path);
    } catch (reason) {
      toast.danger((reason instanceof Error && reason.message) || t('workbench.openFailed'));
    }
  };

  return (
    <ContextMenu position={target} onClose={onClose}>
      <Menu aria-label={t('workbench.fileMenu')}>
        <MenuItem id="open" icon={IconExternalLinkLine} textValue={t('workbench.open')} onAction={() => void runAction('open')}>
          {t('workbench.open')}
        </MenuItem>
        <MenuItem id="open-with" icon={IconAppsLine} textValue={t('workbench.openWith')} onAction={() => void runAction('open-with')}>
          {t('workbench.openWith')}
        </MenuItem>
        <MenuSeparator />
        <MenuItem id="reveal" icon={IconFolderOpenLine} textValue={revealInManagerLabel} onAction={() => void runAction('reveal')}>
          {revealInManagerLabel}
        </MenuItem>
      </Menu>
    </ContextMenu>
  );
}
