import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { useT, type MessageKey } from '../../i18n';
import type { WebAccessLoginApi } from '../../lib/webAccess';
import { platform } from '../../platform';
import { AppIcon } from '../AppIcon';
import { SpinnerIcon } from '../ui/spinner';

const POLL_MS = 2_000;

/** What a browser sees before the desktop lets it in: the access code, then
 * (the first time) waiting for the user to allow it on the desktop. */
export function WebAccessLogin({ api, onSignedIn }: { api: WebAccessLoginApi; onSignedIn: () => void }) {
  const t = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ key: MessageKey; minutes?: number } | null>(null);
  const [matchCode, setMatchCode] = useState<string | null>(null);
  const signedInRef = useRef(onSignedIn);
  signedInRef.current = onSignedIn;

  // The app, which otherwise applies the theme, is not on this page.
  useEffect(() => {
    const apply = (dark: boolean) => {
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    void platform.theme.shouldUseDark().then(apply);
    return platform.theme.onUpdated(apply);
  }, []);

  useEffect(() => {
    if (!matchCode) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      const answer = await api.poll();
      if (stopped) return;
      if (answer.status === 'ok') signedInRef.current();
      else if (answer.status === 'rejected' || answer.status === 'expired') {
        setMatchCode(null);
        setError({ key: answer.status === 'rejected' ? 'webAccess.login.rejected' : 'webAccess.login.expired' });
      } else timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, matchCode]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError(null);
    const answer = await api.login(code);
    setBusy(false);
    if (answer.status === 'ok') onSignedIn();
    else if (answer.status === 'pending') setMatchCode(answer.matchCode);
    else if (answer.status === 'limited') setError({ key: 'webAccess.login.limited', minutes: Math.max(1, Math.ceil(answer.retryAfterMs / 60_000)) });
    else setError({ key: answer.status === 'denied' ? 'webAccess.login.denied' : answer.status === 'busy' ? 'webAccess.login.busy' : 'webAccess.login.unreachable' });
  };

  return (
    <main className="flex h-full items-center justify-center overflow-y-auto bg-background-full p-4">
      <section className="flex w-full max-w-sm flex-col items-center gap-6 rounded-3xl border border-border-button-default bg-background-primary-default p-6">
        <AppIcon className="size-14" />
        {matchCode ? (
          <>
            <div className="flex flex-col gap-1 text-center">
              <h1 className="text-title-3-semibold text-text-primary">{t('webAccess.login.waitTitle')}</h1>
              <p className="text-body-regular text-text-secondary">{t('webAccess.login.waitBody')}</p>
            </div>
            <p dir="ltr" aria-label={t('webAccess.matchCode')} className="rounded-2xl bg-background-tertiary-default px-5 py-3 font-mono text-title-1-medium text-text-primary">
              {matchCode.slice(0, 3)} {matchCode.slice(3)}
            </p>
            <p role="status" className="flex items-center gap-2 text-body-2-regular text-text-secondary">
              <SpinnerIcon className="size-4" />{t('webAccess.login.waiting')}
            </p>
            <Button variant="secondary" className="w-full" onClick={() => { setMatchCode(null); void api.cancel(); }}>{t('common.cancel')}</Button>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1 text-center">
              <h1 className="text-title-3-semibold text-text-primary">{t('webAccess.login.title')}</h1>
              <p className="text-body-regular text-text-secondary">{t('webAccess.login.body')}</p>
            </div>
            <form className="flex w-full flex-col gap-4" onSubmit={(event) => void submit(event)}>
              <Input
                label={t('webAccess.accessCode')}
                value={code}
                onChange={setCode}
                autoFocus
                autoComplete="off"
                spellCheck="false"
                placeholder="XXXXX-XXXXX"
                validationBehavior="aria"
                isInvalid={Boolean(error)}
                hint={error ? t(error.key, error.minutes ? { minutes: error.minutes } : undefined) : undefined}
              />
              <Button type="submit" className="w-full" disabled={busy || !code.trim()} aria-busy={busy || undefined}>{t('webAccess.login.submit')}</Button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
