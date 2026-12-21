import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  TRANSCRIPTION_DEFAULTS,
  TRANSCRIPTION_MASKED_KEY,
  TRANSCRIPTION_PROVIDERS,
  type TranscriptionProvider,
  type TranscriptionServiceSettings,
  type TranscriptionSettings,
  type TranscriptionSettingsInput,
} from '@todex/protocol/transcription';
import { ConnectionError } from '@todex/protocol/connectionError';
import type { V2ApiClient } from '@todex/protocol/v2';
import { Button } from '@/components/base/buttons/button';
import { Input } from '@/components/base/input/input';
import { Select, SelectItem } from '@/components/base/select/select';
import { getLocale, useT } from '../../i18n';
import { backendApi } from '../../session/helpers';
import { usePanelBackend, type PanelBackend } from '../../session/panelBackend';
import type { PanelBackendSession } from '../../session/sessionTypes';
import { noteVoiceService, useVoiceInput, voiceInputSupported } from '../../session/voiceInput';
import { VoiceInputButton } from '../chat/VoiceInputButton';
import { toast } from '../ui/toast-store';
import { BackendScopeRow } from './BackendScopeRow';
import { SettingsCard, SettingsGroup, SettingsNote, SettingsRow } from './SettingsRows';

const ROW_SELECT_TRIGGER = 'h-8 w-auto gap-1 rounded-lg px-2 py-1.5';
const PROVIDER_LABELS: Record<TranscriptionProvider, string> = { openai: 'OpenAI', gemini: 'Gemini', deepseek: 'DeepSeek' };
const LANGUAGES = ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'ru'];

/** Settings → Voice input: the speech service the picked backend uses. */
export function VoiceInputSettings({ session }: { session: PanelBackendSession }) {
  const backend = usePanelBackend(session);
  return (
    <div className="flex flex-col gap-6">
      <BackendScopeRow session={session} backend={backend} />
      <BackendVoiceInputSettings key={backend.backendId} backend={backend} />
    </div>
  );
}

/** What `PUT` takes: the stored settings without the read-only fields. */
function inputOf({ ready: _ready, maxDurationMs: _maxDurationMs, ...input }: TranscriptionSettings): TranscriptionSettingsInput {
  return input;
}

function BackendVoiceInputSettings({ backend }: { backend: PanelBackend }) {
  const t = useT();
  const transport = backend.settings;
  const api = useMemo(
    () => backendApi(transport),
    [transport.deviceSecret, transport.encryptionProtocol, transport.encryptionPublicKey, transport.transportVerified, transport.serverUrl],
  );
  // `null`: the backend predates voice input.
  const [settings, setSettings] = useState<TranscriptionSettings | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    setSettings(undefined);
    api.getTranscriptionSettings().then(
      (loaded) => {
        if (!current) return;
        setSettings(loaded);
        noteVoiceService(backend.backendId, loaded);
      },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof ConnectionError && error.httpStatus === 404) setSettings(null);
        else toast.danger(t('voice.loadFailed'), { description: error instanceof Error ? error.message : undefined });
      },
    );
    return () => { current = false; };
  }, [api, backend.backendId, t]);

  const save = useCallback(async (patch: Partial<TranscriptionSettingsInput>): Promise<boolean> => {
    if (!settings) return false;
    setSaving(true);
    try {
      const saved = await api.setTranscriptionSettings({ ...inputOf(settings), ...patch });
      setSettings(saved);
      noteVoiceService(backend.backendId, saved);
      return true;
    } catch (error) {
      toast.danger(t('voice.saveFailed'), { description: error instanceof Error ? error.message : undefined });
      return false;
    } finally {
      setSaving(false);
    }
  }, [api, backend.backendId, settings, t]);

  if (settings === null) return <p className="text-body-regular text-text-secondary">{t('voice.unsupported')}</p>;
  const provider = settings?.provider ?? null;
  const language = settings?.language ?? '';
  const languages = !language || LANGUAGES.includes(language) ? LANGUAGES : [language, ...LANGUAGES];
  const languageNames = new Intl.DisplayNames([getLocale()], { type: 'language' });
  const disabled = !settings || saving;
  return (
    <>
      <SettingsGroup description={t('voice.description')}>
        <SettingsCard>
          <SettingsRow label={t('voice.service')} description={t('voice.serviceHint')}>
            <Select
              aria-label={t('voice.service')}
              selectedKey={provider ?? 'off'}
              isDisabled={disabled}
              triggerClassName={ROW_SELECT_TRIGGER}
              onSelectionChange={(value) => {
                void save({ provider: TRANSCRIPTION_PROVIDERS.find((id) => id === value) ?? null });
              }}
            >
              <SelectItem id="off" textValue={t('voice.serviceOff')}>{t('voice.serviceOff')}</SelectItem>
              {TRANSCRIPTION_PROVIDERS.map((id) => <SelectItem key={id} id={id} textValue={PROVIDER_LABELS[id]}>{PROVIDER_LABELS[id]}</SelectItem>)}
            </Select>
          </SettingsRow>
          {/* DeepSeek always detects the language itself. */}
          {provider && provider !== 'deepseek' ? (
            <SettingsRow label={t('voice.language')} description={t('voice.languageHint')}>
              <Select
                aria-label={t('voice.language')}
                selectedKey={language || 'auto'}
                isDisabled={disabled}
                triggerClassName={ROW_SELECT_TRIGGER}
                onSelectionChange={(value) => { void save({ language: value === 'auto' ? '' : String(value) }); }}
              >
                <SelectItem id="auto" textValue={t('voice.languageAuto')}>{t('voice.languageAuto')}</SelectItem>
                {languages.map((id) => {
                  const name = languageNames.of(id) ?? id;
                  return <SelectItem key={id} id={id} textValue={name}>{name}</SelectItem>;
                })}
              </Select>
            </SettingsRow>
          ) : null}
          {provider && settings ? <SettingsNote>{t('voice.limit', { service: PROVIDER_LABELS[provider], seconds: settings.maxDurationMs / 1000 })}</SettingsNote> : null}
        </SettingsCard>
      </SettingsGroup>
      {provider && settings ? (
        <ServiceForm
          key={provider}
          provider={provider}
          stored={settings[provider]}
          saving={saving}
          onSave={(service) => save({ [provider]: service })}
        />
      ) : null}
      {settings?.ready ? <VoiceTest key={provider} backendId={backend.backendId} api={api} /> : null}
      {voiceInputSupported() ? null : <p className="px-3 text-body-2-regular text-text-secondary">{t('voice.insecure')}</p>}
    </>
  );
}

/** The picked service's key, address and model. */
function ServiceForm({ provider, stored, saving, onSave }: {
  provider: TranscriptionProvider;
  stored: TranscriptionServiceSettings;
  saving: boolean;
  onSave: (service: TranscriptionServiceSettings) => Promise<boolean>;
}) {
  const t = useT();
  const defaults = TRANSCRIPTION_DEFAULTS[provider];
  const hasKey = stored.apiKey !== '';
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(stored.baseUrl);
  const [model, setModel] = useState(stored.model);
  const service = PROVIDER_LABELS[provider];
  const addressChanged = baseUrl.trim().replace(/\/+$/, '') !== stored.baseUrl;
  // The backend never sends a stored key to an address it was not entered for.
  const needsKey = hasKey && addressChanged && !apiKey.trim();
  const changed = apiKey.trim() !== '' || addressChanged || model.trim() !== stored.model;
  return (
    <SettingsGroup label={service}>
      <SettingsCard>
        <form
          className="flex flex-col gap-4 py-3 pe-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!changed || needsKey || saving) return;
            void onSave({ apiKey: apiKey.trim() || (hasKey ? TRANSCRIPTION_MASKED_KEY : ''), baseUrl: baseUrl.trim(), model: model.trim() })
              .then((saved) => { if (saved) setApiKey(''); });
          }}
        >
          <Input
            className="w-full"
            type="password"
            autoComplete="off"
            label={t('voice.apiKey')}
            placeholder={hasKey ? t('voice.apiKeySaved') : undefined}
            hint={needsKey ? t('voice.apiKeyAgain') : t('voice.apiKeyHint')}
            isInvalid={needsKey}
            value={apiKey}
            onChange={setApiKey}
          />
          {defaults.model ? (
            <Input className="w-full" inputDir="ltr" label={t('voice.model')} placeholder={defaults.model} hint={t('voice.modelHint')} value={model} onChange={setModel} />
          ) : null}
          <Input className="w-full" inputDir="ltr" label={t('voice.baseUrl')} placeholder={defaults.baseUrl} value={baseUrl} onChange={setBaseUrl} />
          <div className="flex justify-end gap-2">
            {hasKey ? (
              <Button type="button" size="small" variant="secondary" disabled={saving} onClick={() => { void onSave({ ...stored, apiKey: '' }); }}>
                {t('voice.removeKey')}
              </Button>
            ) : null}
            <Button type="submit" size="small" disabled={!changed || needsKey || saving}>{t('common.save')}</Button>
          </div>
        </form>
      </SettingsCard>
    </SettingsGroup>
  );
}

/** Records with the saved settings and shows what the service heard. */
function VoiceTest({ backendId, api }: { backendId: string; api: V2ApiClient }) {
  const t = useT();
  const [heard, setHeard] = useState('');
  const voice = useVoiceInput({ target: 'settings', backendId, api: () => api, onTranscript: (_target, text) => setHeard(text) });
  if (!voiceInputSupported()) return null;
  return (
    <SettingsCard>
      <SettingsRow label={t('voice.test')} description={t('voice.testHint')}>
        <VoiceInputButton voice={voice} />
      </SettingsRow>
      {heard ? <SettingsNote role="status"><bdi>{heard}</bdi></SettingsNote> : null}
    </SettingsCard>
  );
}
