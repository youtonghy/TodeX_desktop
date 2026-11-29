import type { WorkspaceRecord } from '@todex/protocol/todex';
import { workspaceDisplayName } from '../../session/helpers';
import { useT } from '../../i18n';
import { ScrollArea } from '../ui/scroll-area';

/** In a dialog that removes backends: the workspaces that leave the sidebar
 * with them (see `workspacesLostWithBackends`). Renders nothing when none do. */
export function LostWorkspacesNote({ workspaces }: { workspaces: readonly WorkspaceRecord[] }) {
  const t = useT();
  if (!workspaces.length) return null;
  return (
    <div className="flex flex-col gap-1 text-body-regular text-text-secondary">
      <p>{t('settings.removeBackendWorkspaces')}</p>
      <ScrollArea className="max-h-48" surface="full">
        <ul className="list-disc ps-5 text-text-primary">
          {workspaces.map((workspace) => <li key={`${workspace.backendConnectionId}:${workspace.id}`}>{workspaceDisplayName(workspace)}</li>)}
        </ul>
      </ScrollArea>
    </div>
  );
}
