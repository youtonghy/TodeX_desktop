import { ConfirmDialog } from '../ui/modal';
import { useT } from '../../i18n';
import { useWebAccessState } from './useWebAccessState';

/** Asks whether a browser that entered the access code may come in. Closing
 * the dialog is a no; no button is focused, so a stray key answers nothing. */
export function WebAccessRequestDialog() {
  const t = useT();
  const request = useWebAccessState()?.requests[0];
  if (!request) return null;
  const decide = (approved: boolean) => void window.todexDesktop.webAccess.decide(request.id, approved);
  return (
    <ConfirmDialog
      key={request.id}
      isOpen
      onOpenChange={(open) => { if (!open) decide(false); }}
      title={t('webAccess.request.title')}
      description={t('webAccess.request.body')}
      cancelLabel={t('webAccess.request.deny')}
      confirmLabel={t('webAccess.request.allow')}
      onConfirm={() => decide(true)}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-2xl bg-background-secondary-default p-3 text-body-regular">
        <dt className="text-text-secondary">{t('webAccess.matchCode')}</dt>
        <dd dir="ltr" className="text-end font-mono text-headline-medium text-text-primary">{request.matchCode.slice(0, 3)} {request.matchCode.slice(3)}</dd>
        <dt className="text-text-secondary">{t('webAccess.browser')}</dt>
        <dd className="text-end text-text-primary"><bdi>{request.name}</bdi></dd>
        <dt className="text-text-secondary">{t('webAccess.address')}</dt>
        <dd dir="ltr" className="text-end font-mono text-text-primary">{request.address}</dd>
      </dl>
    </ConfirmDialog>
  );
}
