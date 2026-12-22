import { ContainerConversationPrep } from '../components/container/ContainerConversationPrep';
import { ContainerFreezer } from '../components/container/ContainerFreezer';
import { ContainerMountCleanup } from '../components/container/ContainerMountCleanup';
import { ContainerSetupNotices } from '../components/workspace/ContainerWorkspaceFlow';
import { WebAccessRequestDialog } from '../components/webAccess/WebAccessRequestDialog';
import type { TodeXSession } from '../session/useTodeXSession';

export function AppOverlays({ session }: { session: TodeXSession }) {
  return (
    <>
      {window.todexDesktop.webAccess.available ? <WebAccessRequestDialog /> : null}
      <ContainerOverlays session={session} />
    </>
  );
}

/** Container housekeeping rendered beside the app, where Docker is available. */
function ContainerOverlays({ session }: { session: TodeXSession }) {
  if (!window.todexDesktop.container.available) return null;
  return (
    <>
      {session.hydrated ? <ContainerMountCleanup session={session} /> : null}
      {session.hydrated ? <ContainerFreezer session={session} /> : null}
      {session.hydrated ? <ContainerConversationPrep session={session} /> : null}
      <ContainerSetupNotices />
    </>
  );
}
