import { useEffect, useState } from 'react';
import { IconFileCopyLine, IconRefreshLine } from '@/components/foundations/icons/icons';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Switch } from '@/components/base/switch/switch';
import type { WebAccessGrant } from '../../../preload/webAccessTypes';
import { getLocale, useT, type MessageKey } from '../../i18n';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow, SettingsValueField } from '../settings/SettingsRows';
import { Alert } from '../ui/alert';
import { IconAction } from '../ui/icon-action';
import { ConfirmDialog } from '../ui/modal';
import { QrCode } from '../ui/qr-code';
import { toast } from '../ui/toast-store';
import { useWebAccessState } from './useWebAccessState';

const GRANTS: { id: WebAccessGrant; label: MessageKey; hint: MessageKey }[] = [
  { id: 'cli', label: 'webAccess.grant.cli', hint: 'webAccess.grant.cliHint' },
  { id: 'ssh', label: 'webAccess.grant.ssh', hint: 'webAccess.grant.sshHint' },
  { id: 'agent-tools', label: 'webAccess.grant.agentTools', hint: 'webAccess.grant.agentToolsHint' },
  { id: 'agent-calling', label: 'webAccess.grant.agentCalling', hint: 'webAccess.grant.agentCallingHint' },
  { id: 'smart-voice', label: 'webAccess.grant.smartVoice', hint: 'webAccess.grant.smartVoiceHint' },
  { id: 'history-cleanup', label: 'webAccess.grant.historyCleanup', hint: 'webAccess.grant.historyCleanupHint' },
];

/** Settings → Web access on the desktop: the switch, how to get in, what
 * browsers may change and which ones were allowed. */
export function WebAccessSettings() {
  const t = useT();
  const state = useWebAccessState();
  const [busy, setBusy] = useState(false);
  const [port, setPort] = useState('');
  const [confirming, setConfirming] = useState<'code' | { id: string; name: string } | null>(null);
  const savedPort = state?.port;
  useEffect(() => {
    if (savedPort) setPort(String(savedPort));
  }, [savedPort]);
  if (!state) return null;

  const { webAccess } = window.todexDesktop;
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
  const url = state.running ? state.urls[0] : undefined;

  return (
    <>
      <SettingsCard>
        <SettingsRow label={t('webAccess.enable')} description={t('webAccess.enableHint')}>
          <Switch
            size="sm"
            aria-label={t('webAccess.enable')}
            isSelected={state.enabled}
            isDisabled={busy}
            onChange={(enabled) => void run(() => webAccess.setEnabled(enabled))}
          />
        </SettingsRow>
        <SettingsRow label={t('webAccess.port')} description={t('webAccess.portHint')}>
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => webAccess.setPort(Number(port)));
            }}
          >
            <Input aria-label={t('webAccess.port')} size="small" className="w-24" inputMode="numeric" value={port} onChange={setPort} />
            <Button type="submit" size="small" variant="secondary" disabled={busy || port === String(state.port)}>{t('common.apply')}</Button>
          </form>
        </SettingsRow>
        {state.enabled && state.error ? <SettingsNote tone="danger" role="alert">{state.error}</SettingsNote> : null}
      </SettingsCard>

      {state.running ? (
        <SettingsGroup label={t('webAccess.connect')} description={t('webAccess.connectHint')}>
          <SettingsCard>
            {state.urls.length ? state.urls.map((item) => (
              <SettingsRow key={item} label={<span dir="ltr" className="font-mono text-body-2-regular">{item}</span>}>
                <IconAction icon={IconFileCopyLine} aria-label={t('common.copy')} tooltip onClick={() => copy(item)} />
              </SettingsRow>
            )) : <SettingsNote tone="warning">{t('webAccess.noAddress')}</SettingsNote>}
            {url ? (
              <SettingsRow label={t('webAccess.scan')} description={t('webAccess.scanHint')}>
                <QrCode text={url} label={t('webAccess.scan')} className="size-32" />
              </SettingsRow>
            ) : null}
            <SettingsRow label={t('webAccess.accessCode')} description={t('webAccess.accessCodeHint')}>
              <SettingsValueField mono className="w-auto pe-2"><span dir="ltr">{state.accessCode}</span></SettingsValueField>
              <IconAction icon={IconFileCopyLine} aria-label={t('common.copy')} tooltip onClick={() => copy(state.accessCode)} />
              <IconAction icon={IconRefreshLine} aria-label={t('webAccess.regenerate')} tooltip onClick={() => setConfirming('code')} />
            </SettingsRow>
            <SettingsNote>
              <p>{t('webAccess.certificate')}</p>
              {state.fingerprint ? <p dir="ltr" className="pt-1 font-mono break-all">SHA-256 {state.fingerprint}</p> : null}
            </SettingsNote>
          </SettingsCard>
          <Alert status="warning" title={t('webAccess.riskTitle')} description={t('webAccess.risk')} />
        </SettingsGroup>
      ) : null}

      <SettingsGroup label={t('webAccess.grants')} description={t('webAccess.grantsHint')}>
        <SettingsCard>
          {GRANTS.map(({ id, label, hint }) => (
            <SettingsRow key={id} label={t(label)} description={t(hint)}>
              <Switch
                size="sm"
                aria-label={t(label)}
                isSelected={state.grants.includes(id)}
                isDisabled={busy}
                onChange={(allowed) => void run(() => webAccess.setGrants(allowed ? [...state.grants, id] : state.grants.filter((item) => item !== id)))}
              />
            </SettingsRow>
          ))}
        </SettingsCard>
      </SettingsGroup>

      <SettingsGroup label={t('webAccess.browsers')} description={t('webAccess.browsersHint')}>
        <SettingsCard>
          {state.browsers.length ? state.browsers.map((browser) => (
            <SettingsRow
              key={browser.id}
              label={<bdi>{browser.name}</bdi>}
              description={t(browser.signedIn ? 'webAccess.browserSeen' : 'webAccess.browserSignedOut', {
                address: browser.address, time: new Date(browser.lastSeenAt).toLocaleString(getLocale()),
              })}
            >
              <Button size="small" variant="secondary" disabled={busy} onClick={() => setConfirming(browser)}>{t('webAccess.remove')}</Button>
            </SettingsRow>
          )) : <SettingsNote>{t('webAccess.noBrowsers')}</SettingsNote>}
        </SettingsCard>
      </SettingsGroup>

      <ConfirmDialog
        isOpen={confirming !== null}
        onOpenChange={(open) => { if (!open) setConfirming(null); }}
        title={confirming === 'code' ? t('webAccess.regenerate') : t('webAccess.removeTitle')}
        description={confirming === 'code' ? t('webAccess.regenerateConfirm') : t('webAccess.removeConfirm', { name: confirming?.name ?? '' })}
        cancelLabel={t('common.cancel')}
        confirmLabel={confirming === 'code' ? t('webAccess.regenerate') : t('webAccess.remove')}
        tone="danger"
        onConfirm={() => {
          const target = confirming;
          setConfirming(null);
          if (target) void run(() => (target === 'code' ? webAccess.regenerateCode() : webAccess.removeBrowser(target.id)));
        }}
      />
    </>
  );
}
