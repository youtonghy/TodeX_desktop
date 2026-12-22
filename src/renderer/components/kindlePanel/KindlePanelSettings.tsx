import { useEffect, useState } from 'react';
import { IconExternalLinkLine, IconFileCopyLine } from '@/components/foundations/icons/icons';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Select, SelectItem } from '@/components/base/select/select';
import { Switch } from '@/components/base/switch/switch';
import { KINDLE_REFRESH_INTERVALS, type KindleRefreshInterval } from '../../../preload/kindlePanelTypes';
import { useT } from '../../i18n';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow } from '../settings/SettingsRows';
import { IconAction } from '../ui/icon-action';
import { toast } from '../ui/toast-store';
import { useKindlePanelState } from './useKindlePanelState';

const ROW_SELECT_TRIGGER = 'h-8 w-auto gap-1 rounded-lg px-2 py-1.5';

/** Settings → Kindle panel on the desktop: toggle the local e-ink dashboard
 * HTTP server, configure its port and copy LAN connection details. */
export function KindlePanelSettings() {
  const t = useT();
  const state = useKindlePanelState();
  const [busy, setBusy] = useState(false);
  const [port, setPort] = useState('');
  const savedPort = state?.port;
  useEffect(() => {
    if (savedPort) setPort(String(savedPort));
  }, [savedPort]);
  if (!state) return null;

  const { kindlePanel } = window.todexDesktop;
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success(t('common.copied')));

  const primaryHost = state.urls[0]?.replace(/^http:\/\//, '').split(':')[0];
  const confSnippet = primaryHost ? `HOST=${primaryHost}\nPORT=${state.port}` : null;

  return (
    <>
      <SettingsCard>
        <SettingsRow label={t('kindlePanel.enable')} description={t('kindlePanel.enableHint')}>
          <Switch
            size="sm"
            aria-label={t('kindlePanel.enable')}
            isSelected={state.enabled}
            isDisabled={busy}
            onChange={(enabled) => void run(() => kindlePanel.setEnabled(enabled))}
          />
        </SettingsRow>
        <SettingsRow label={t('kindlePanel.port')} description={t('kindlePanel.portHint')}>
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => kindlePanel.setPort(Number(port)));
            }}
          >
            <Input aria-label={t('kindlePanel.port')} size="small" className="w-24" inputMode="numeric" value={port} onChange={setPort} />
            <Button type="submit" size="small" variant="secondary" disabled={busy || port === String(state.port)}>{t('common.apply')}</Button>
          </form>
        </SettingsRow>
        <SettingsRow label={t('kindlePanel.refreshInterval')} description={t('kindlePanel.refreshIntervalHint')}>
          <Select
            aria-label={t('kindlePanel.refreshInterval')}
            triggerClassName={ROW_SELECT_TRIGGER}
            isDisabled={busy}
            selectedKey={String(state.refreshIntervalSec)}
            onSelectionChange={(key) => {
              if (key === null) return;
              const seconds = Number(key) as KindleRefreshInterval;
              if (seconds !== state.refreshIntervalSec) void run(() => kindlePanel.setRefreshInterval(seconds));
            }}
          >
            {KINDLE_REFRESH_INTERVALS.map((seconds) => (
              <SelectItem key={seconds} id={String(seconds)} textValue={t('kindlePanel.refreshSeconds', { count: seconds })}>
                {t('kindlePanel.refreshSeconds', { count: seconds })}
              </SelectItem>
            ))}
          </Select>
        </SettingsRow>
        {state.enabled && state.error ? <SettingsNote tone="danger" role="alert">{state.error}</SettingsNote> : null}
      </SettingsCard>

      {state.running ? (
        <SettingsGroup label={t('kindlePanel.connect')} description={t('kindlePanel.connectHint')}>
          <SettingsCard>
            {state.urls.length ? state.urls.map((item) => (
              <SettingsRow key={item} label={<span dir="ltr" className="font-mono text-body-2-regular">{item}</span>}>
                <IconAction icon={IconFileCopyLine} aria-label={t('common.copy')} tooltip onClick={() => copy(item)} />
              </SettingsRow>
            )) : <SettingsNote tone="warning">{t('webAccess.noAddress')}</SettingsNote>}
            {state.previewUrl ? (
              <SettingsRow
                label={t('kindlePanel.preview')}
                description={<span dir="ltr" className="font-mono text-body-2-regular">{state.previewUrl}</span>}
              >
                <div className="flex items-center gap-1">
                  <IconAction icon={IconFileCopyLine} aria-label={t('common.copy')} tooltip onClick={() => copy(state.previewUrl!)} />
                  <IconAction icon={IconExternalLinkLine} aria-label={t('kindlePanel.openPreview')} tooltip onClick={() => window.open(state.previewUrl!, '_blank', 'noopener,noreferrer')} />
                </div>
              </SettingsRow>
            ) : null}
            {confSnippet ? (
              <SettingsRow label={t('kindlePanel.clientConfig')} description={t('kindlePanel.clientConfigHint')}>
                <Button size="small" variant="secondary" leadingIcon={IconFileCopyLine} onClick={() => copy(confSnippet)}>
                  {t('kindlePanel.copyConfig')}
                </Button>
              </SettingsRow>
            ) : null}
            <SettingsNote>{t('kindlePanel.lanOnlyNote')}</SettingsNote>
          </SettingsCard>
        </SettingsGroup>
      ) : null}
    </>
  );
}
