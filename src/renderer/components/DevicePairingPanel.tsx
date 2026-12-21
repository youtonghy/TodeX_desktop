import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import {
  PAIRING_POLL_INTERVAL_MS,
  DevicePairingRetryableError,
  beginDevicePairing,
  fetchBackendDeployment,
  nextPairingPollDelayMs,
  type DevicePairingRequest,
} from '../session/devicePairing';
import { deviceIdentityFromSecret, generateDeviceIdentity } from '@todex/protocol/deviceAuth';
import { transportFingerprint } from '@todex/protocol/secureChannel';
import type { BackendDeployment } from '@todex/protocol/pathMapping';
import { normalizeServerUrl, type BackendConnectionProfile } from '@todex/protocol/todex';
import type { DevicePairingSession } from '../session/sessionTypes';
import { useT } from '../i18n';
import { useNoticeToast } from './useNoticeToast';
import { approveContainerPairing } from '../lib/localApproval';
import { SETTINGS_ROW, SettingsCard, SettingsValueField } from './settings/SettingsRows';
import { Spinner, SpinnerIcon } from './ui/spinner';
import { CodeBlock } from './ui/code-block';
import { cx } from '@/utils/cx';

type Props = { session: DevicePairingSession; backendId: string; deviceName: string; autoStartNonce?: number };
type Phase = 'idle' | 'requesting' | 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled' | 'error';
type Attempt = {
  profileId: string;
  serverUrl: string;
  controller: AbortController;
  request?: DevicePairingRequest;
  pollTimer?: ReturnType<typeof setTimeout>;
  expiryTimer?: ReturnType<typeof setTimeout>;
  clockTimer?: ReturnType<typeof setInterval>;
};

/** Default container name of `todexc up`; the hint says to change it otherwise. */
const CONTAINER_NAME = 'todex';

/** The commands that approve `code` on a container backend's host. Only a
 * plain code (letters, digits, `-`) is put into a command line. */
function containerApprovalCommands(code: string): string[] {
  const commands = ['todexc pair'];
  if (/^[A-Za-z0-9-]+$/.test(code)) commands.push(`docker exec -u todex ${CONTAINER_NAME} todex-agentd pair approve ${code}`);
  return commands;
}

const STATUS_ROW = cx('flex min-h-[52px] items-center justify-between gap-4', SETTINGS_ROW);

type TransportStatus = { protocol: string; fingerprint: string; state: 'verified' | 'unverified' | 'unpaired' };

/** Read-only view of the profile's pinned transport; only device pairing writes it. */
function transportStatus(profile: BackendConnectionProfile): TransportStatus {
  const key = profile.encryptionPublicKey.trim();
  const pinned = profile.encryptionProtocol !== 'none' || Boolean(key);
  if (!pinned) return { protocol: 'none', fingerprint: 'none', state: 'unpaired' };
  let fingerprint = '-';
  if (profile.encryptionProtocol !== 'none' && key) {
    try {
      fingerprint = transportFingerprint(profile.encryptionProtocol, key);
    } catch {
      // An unusable key is refused at connect time; show it as missing here.
    }
  }
  return { protocol: profile.encryptionProtocol, fingerprint, state: profile.transportVerified ? 'verified' : 'unverified' };
}

/** Keep every asynchronous response attached to the profile that requested it.
 * Approval writes the device secret and the verified transport pin in one
 * profile update; nothing is persisted before that. */
export function DevicePairingPanel({ session, backendId, deviceName, autoStartNonce = 0 }: Props) {
  const t = useT();
  const profile = session.backendConnections.find(item => item.id === backendId);
  const latest = useRef(session);
  latest.current = session;
  const active = useRef<Attempt | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [verificationCode, setVerificationCode] = useState('');
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState('');
  const [fingerprint, setFingerprint] = useState('');
  // Read before pairing (unauthenticated): a container shows how to approve.
  const [deployment, setDeployment] = useState<BackendDeployment>('host');
  // A device key generated for a profile that has none is kept only in memory
  // until approval, so retries for the same backend enroll the same key.
  const pendingDeviceSecret = useRef<{ scope: string; secret: string } | null>(null);

  const dispose = (attempt: Attempt, cancel: boolean) => {
    if (active.current === attempt) active.current = null;
    attempt.controller.abort();
    clearTimeout(attempt.pollTimer);
    clearTimeout(attempt.expiryTimer);
    clearInterval(attempt.clockTimer);
    if (cancel && attempt.request) void attempt.request.cancel().catch(() => {});
  };

  useLayoutEffect(() => {
    setPhase('idle');
    setVerificationCode('');
    setFingerprint('');
    setError('');
    setDeployment('host');
    return () => { if (active.current) dispose(active.current, true); };
  }, [profile?.id, profile?.serverUrl]);

  // A re-pair request (e.g. from a refused connection) bumps the nonce.
  const lastAutoStart = useRef(autoStartNonce);
  useEffect(() => {
    if (autoStartNonce === lastAutoStart.current) return;
    lastAutoStart.current = autoStartNonce;
    void start();
  }, [autoStartNonce]);

  const isCurrent = (attempt: Attempt) => {
    const current = latest.current;
    return active.current === attempt && !attempt.controller.signal.aborted
      && current.backendConnections.some(item => item.id === attempt.profileId && item.serverUrl === attempt.serverUrl);
  };

  const start = async () => {
    if (!profile || active.current) return;
    // Re-pairing the same backend reuses its device key (same deviceId and
    // history-key recipient); changing the server URL already cleared it.
    const scope = `${profile.id}\n${normalizeServerUrl(profile.serverUrl)}`;
    let deviceSecret = latest.current.backendConnections.find(item => item.id === profile.id)?.deviceSecret ?? '';
    if (!deviceIdentityFromSecret(deviceSecret)) {
      if (pendingDeviceSecret.current?.scope !== scope) {
        pendingDeviceSecret.current = { scope, secret: generateDeviceIdentity().secretKey };
      }
      deviceSecret = pendingDeviceSecret.current.secret;
    }
    const device = deviceIdentityFromSecret(deviceSecret)!;
    const attempt: Attempt = {
      profileId: profile.id, serverUrl: profile.serverUrl, controller: new AbortController(),
    };
    active.current = attempt;
    setPhase('requesting');
    setError('');
    setVerificationCode('');
    setFingerprint('');
    void fetchBackendDeployment(attempt.serverUrl, attempt.controller.signal).then((kind) => {
      if (isCurrent(attempt)) setDeployment(kind);
    });
    try {
      const request = await beginDevicePairing(attempt.serverUrl, deviceName, device, attempt.controller.signal);
      attempt.request = request;
      if (!isCurrent(attempt)) { dispose(attempt, true); return; }
      const expire = () => {
        if (!isCurrent(attempt)) return;
        dispose(attempt, true);
        setPhase('expired');
      };
      if (request.expiresAt <= Date.now()) { expire(); return; }
      setVerificationCode(request.verificationCode);
      setFingerprint(request.transportFingerprint);
      setRemaining(Math.ceil((request.expiresAt - Date.now()) / 1000));
      setPhase('pending');
      attempt.clockTimer = setInterval(() => {
        if (isCurrent(attempt)) setRemaining(Math.max(0, Math.ceil((request.expiresAt - Date.now()) / 1000)));
      }, 1000);
      attempt.expiryTimer = setTimeout(expire, request.expiresAt - Date.now());
      // Transient failures (429, 5xx, network) back off and keep polling
      // until the request expires; anything else ends the attempt.
      // The server's interval (older backends send none).
      const pollInterval = request.pollIntervalMs > 0 ? request.pollIntervalMs : PAIRING_POLL_INTERVAL_MS;
      let pollDelay = pollInterval;
      const schedulePoll = () => { attempt.pollTimer = setTimeout(() => { void poll(); }, pollDelay); };
      const poll = async () => {
        if (!isCurrent(attempt)) return;
        try {
          const result = await request.poll(attempt.controller.signal);
          if (!isCurrent(attempt)) return;
          if (request.expiresAt <= Date.now()) { expire(); return; }
          if (result.status === 'pending') {
            // Schedule only after the previous request settles; never overlap polls.
            pollDelay = pollInterval;
            schedulePoll();
            return;
          }
          if (result.status === 'approved') {
            // The approval verified this device and the transport key the
            // code authenticated: pin both in one update, then connect.
            const current = latest.current;
            if (!current.backendConnections.some(item => item.id === attempt.profileId && item.serverUrl === attempt.serverUrl)) {
              return;
            }
            current.onDevicePairingApproved(attempt.profileId, {
              deviceSecret,
              encryptionProtocol: result.pin.encryptionProtocol,
              encryptionPublicKey: result.pin.encryptionPublicKey,
              transportVerified: true,
            });
            if (pendingDeviceSecret.current?.scope === scope) pendingDeviceSecret.current = null;
          }
          dispose(attempt, false);
          setPhase(result.status);
        } catch (cause) {
          if (!isCurrent(attempt)) return;
          if (cause instanceof DevicePairingRetryableError && request.expiresAt > Date.now()) {
            pollDelay = nextPairingPollDelayMs(pollDelay, cause);
            schedulePoll();
            return;
          }
          dispose(attempt, true);
          setError(cause instanceof Error ? cause.message : t('pair.verifyFailed'));
          setPhase('error');
        }
      };
      schedulePoll();
    } catch (cause) {
      if (!isCurrent(attempt)) return;
      dispose(attempt, true);
      setError(cause instanceof Error ? cause.message : t('pair.requestFailed'));
      setPhase('error');
    }
  };

  // A container on this machine whose socket is not shared (Docker Desktop):
  // run the approval command shown below ourselves, once per request.
  const [dockerApproval, setDockerApproval] = useState<{ code: string; state: 'running' | 'failed'; error?: string } | null>(null);
  useEffect(() => {
    if (phase !== 'pending' || deployment !== 'container' || !verificationCode || !profile) return;
    if (dockerApproval?.code === verificationCode) return;
    const code = verificationCode;
    setDockerApproval({ code, state: 'running' });
    void approveContainerPairing(profile.serverUrl, code).then((attempted) => {
      if (!attempted) setDockerApproval(null);
    }).catch((cause: unknown) => {
      setDockerApproval({ code, state: 'failed', error: cause instanceof Error ? cause.message : String(cause) });
    });
  }, [phase, deployment, verificationCode, profile?.serverUrl]);

  const waiting = phase === 'requesting' || phase === 'pending';
  const status = profile ? transportStatus(profile) : null;
  const paired = Boolean(deviceIdentityFromSecret(profile?.deviceSecret)) || status?.state !== 'unpaired';
  const noticeScope = `${profile?.id}:${profile?.serverUrl}`;
  const phaseMessage = phase === 'approved' ? t('pair.approved')
    : phase === 'rejected' ? t('pair.rejected')
    : phase === 'expired' ? t('pair.expired')
    : phase === 'cancelled' ? t('pair.cancelled')
    : phase === 'error' ? error : null;
  useNoticeToast(phaseMessage, {
    variant: phase === 'approved' ? 'success' : phase === 'error' ? 'danger' : phase === 'cancelled' ? 'info' : 'warning',
    scope: noticeScope,
  });
  const requesting = phase === 'requesting';
  return (
    <section aria-label={t('pair.sectionLabel')} className="flex flex-col gap-3">
      <div>
        <h3 className="text-headline-medium text-text-primary">{t('pair.title')}</h3>
        <p className="mt-1 text-body-2-regular text-text-secondary">{t('pair.hint')}</p>
      </div>
      {status ? (
        <SettingsCard>
          <dl aria-label={t('pair.transportStatus')} className="flex flex-col">
            <div className={STATUS_ROW}>
              <dt className="text-body-regular text-text-primary">{t('pair.transportProtocol')}</dt>
              <dd><SettingsValueField mono>{status.protocol}</SettingsValueField></dd>
            </div>
            <div className={STATUS_ROW}>
              <dt className="shrink-0 text-body-regular text-text-primary">{t('pair.transportFingerprint')}</dt>
              <dd className="min-w-0"><SettingsValueField mono wrap className="w-auto max-w-80">{status.fingerprint}</SettingsValueField></dd>
            </div>
            <div className={STATUS_ROW}>
              <dt className="text-body-regular text-text-primary">{t('pair.transportState')}</dt>
              <dd>
                <Chip variant="caption" color={status.state === 'verified' ? 'lime' : status.state === 'unverified' ? 'yellow' : 'neutral'}>
                  {status.state === 'verified' ? t('pair.transportVerified') : status.state === 'unverified' ? t('pair.transportUnverified') : t('pair.transportUnpaired')}
                </Chip>
              </dd>
            </div>
          </dl>
        </SettingsCard>
      ) : null}
      {phase === 'pending' ? (
        <SettingsCard>
          <div className={cx('flex flex-col gap-2', SETTINGS_ROW, 'py-3')}>
            <p className="text-body-2-regular text-text-secondary">{t('pair.code')}</p>
            <output aria-label={t('pair.code')} className="font-mono text-title-1-semibold tracking-widest text-text-primary">{verificationCode}</output>
            <p className="text-body-2-regular text-text-secondary">{t('pair.codeFingerprint')} <span className="font-mono break-all">{fingerprint}</span></p>
            <p role="status" className="flex items-center gap-2 text-body-regular text-text-secondary"><Spinner size="sm" />{t('pair.waiting')}</p>
            <p className="text-body-2-regular text-text-tertiary">{t('pair.remaining', { seconds: remaining })}</p>
          </div>
        </SettingsCard>
      ) : null}
      {phase === 'pending' && deployment === 'container' ? (
        <SettingsCard>
          <div className={cx('flex flex-col gap-2', SETTINGS_ROW, 'py-3')}>
            <p className="text-body-medium text-text-primary">{t('pair.containerTitle')}</p>
            {dockerApproval?.code === verificationCode && dockerApproval.state === 'running' ? (
              <p role="status" className="flex items-center gap-2 text-body-2-regular text-text-secondary"><Spinner size="sm" />{t('localBackend.dockerApproving')}</p>
            ) : null}
            {dockerApproval?.code === verificationCode && dockerApproval.state === 'failed' ? (
              <p role="alert" className="text-body-2-regular text-status-yellow-text">{t('localBackend.dockerApproveFailed', { error: dockerApproval.error ?? '' })}</p>
            ) : null}
            <p className="text-body-2-regular text-text-secondary">{t('pair.containerHint')}</p>
            {containerApprovalCommands(verificationCode).map((command) => (
              <CodeBlock key={command} code={command} language="bash" title="shell" copyLabel={t('pair.copyCommand')} />
            ))}
            <p className="text-body-2-regular text-text-tertiary">{t('pair.containerNameHint')}</p>
          </div>
        </SettingsCard>
      ) : null}
      <div className="flex gap-2">
        {phase !== 'pending' ? (
          <Button
            size="small"
            variant="secondary"
            leadingIcon={requesting ? SpinnerIcon : undefined}
            aria-busy={requesting || undefined}
            disabled={requesting || !profile?.serverUrl.trim()}
            onClick={() => { void start(); }}
          >
            {requesting ? t('pair.requesting') : phase === 'idle' ? (paired ? t('pair.repair') : t('pair.title')) : t('pair.reapply')}
          </Button>
        ) : null}
        {waiting ? <Button size="small" variant="secondary" onClick={() => {
          if (active.current) dispose(active.current, true);
          setVerificationCode('');
          setPhase('cancelled');
        }}>{t('pair.cancel')}</Button> : null}
      </div>
    </section>
  );
}
