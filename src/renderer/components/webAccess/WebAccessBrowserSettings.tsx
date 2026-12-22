import { Button } from '@/components/base/buttons/button';
import { useT } from '../../i18n';
import { clearWebAccessData, signOutOfWebAccess, webAccessBrowserName } from '../../lib/webAccess';
import { SettingsCard, SettingsNote, SettingsRow } from '../settings/SettingsRows';
import { toast } from '../ui/toast-store';

/** Settings → Web access as the browser itself sees it. */
export function WebAccessBrowserSettings() {
  const t = useT();
  return (
    <SettingsCard>
      <SettingsNote>{t('webAccess.browserNote')}</SettingsNote>
      <SettingsRow label={t('webAccess.signOut')} description={t('webAccess.signOutHint', { name: webAccessBrowserName() })}>
        <Button
          size="small"
          variant="secondary"
          onClick={() => void signOutOfWebAccess().catch((error: unknown) => toast.danger(error instanceof Error ? error.message : String(error)))}
        >
          {t('webAccess.signOut')}
        </Button>
      </SettingsRow>
      <SettingsRow label={t('webAccess.clearData')} description={t('webAccess.clearDataHint')}>
        <Button
          size="small"
          variant="danger"
          onClick={() => {
            if (!window.confirm(t('webAccess.clearDataConfirm'))) return;
            clearWebAccessData();
            window.location.reload();
          }}
        >
          {t('webAccess.clearData')}
        </Button>
      </SettingsRow>
    </SettingsCard>
  );
}
