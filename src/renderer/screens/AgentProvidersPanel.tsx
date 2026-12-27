import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Button as AriaButton,
  ListBox as AriaListBox,
  ListBoxItem as AriaListBoxItem,
  Popover as AriaPopover,
  Select as AriaSelect,
  SelectValue as AriaSelectValue,
} from 'react-aria-components';
import { IconAddLine, IconArrowDownSLine, IconCheckLine, IconCloseLine, IconDeleteBinLine, IconDownload2Line, IconEdit2Line, IconRefreshLine, IconUpload2Line } from '@/components/foundations/icons/icons';
import { Chip } from '@/components/base/badges/chip';
import { Button } from '@/components/base/buttons/button';
import { Checkbox } from '@/components/base/checkbox/checkbox';
import { ButtonGroup, ButtonGroupItem } from '@/components/base/buttons/button-group';
import { MENU_ITEM, MENU_ITEM_ACTIVE, MENU_ITEMS_CONTAINER, MENU_POPOVER_SURFACE } from '@/components/base/dropdown/menu-styles';
import { Input } from '@/components/base/input/input';
import { Label } from '@/components/base/input/label';
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control';
import { Select, SelectItem } from '@/components/base/select/select';
import { Switch } from '@/components/base/switch/switch';
import { Textarea } from '@/components/base/textarea/textarea';
import { ChevronDownSmall } from '@/components/foundations/icons/chevrons';
import { Alert } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { ComboBox, ComboBoxItem } from '@/components/ui/combo-box';
import { IconAction } from '@/components/ui/icon-action';
import { ConfirmDialog } from '@/components/ui/modal';
import { Spinner, SpinnerIcon } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast-store';
import { cx } from '@/utils/cx';
import {
  AGENT_PROVIDER_TRANSFER_FORMAT,
  PROVIDER_DISPLAY_NAMES,
  type AgentProviderBucket,
  type AgentProviderProfile,
  type AgentProviderTransfer,
  type AgentProvidersResponse,
  type ManagedProviderAgent,
} from '@todex/protocol/v2';
import { ConnectionError } from '@todex/protocol/connectionError';
import { ProviderIcon } from '../components/ProviderIcon';
import { Field } from '../components/Field';
import {
  asRecord,
  buildSettingsConfig,
  claudeUnmanagedKeys,
  CODEX_REASONING_EFFORTS,
  COST_FIELDS,
  defaultEfforts,
  editsModelCost,
  editsModelEfforts,
  OMP_API_KINDS,
  DSH_API_KINDS,
  DSH_DEEPSEEK_ROUTE,
  emptyModelEntry,
  extractFormValues,
  GROK_API_BACKENDS,
  isAdditiveAgent,
  modelIdsFromText,
  nextImportedProvider,
  providerBaseUrl,
  providerModelIds,
  thinkingLevelsFor,
  validateModelForm,
  type ModelCostForm,
  type ModelFormEntry,
  type ProviderConfigSource,
  type ProviderFormValues,
} from '../lib/agentProviders';
import { useT } from '../i18n';
import type { PanelBackend } from '../session/panelBackend';
import { backendApi } from '../session/helpers';

type EditorState =
  | { kind: 'new' }
  | { kind: 'edit'; profile: AgentProviderProfile }
  | { kind: 'adopt'; nodeId: string }
  | null;

/// `api` values pi supports in models.json (built-in APIs plus gateway
/// protocols); extension-registered customs stay possible via JSON mode.
const PI_API_KINDS = [
  'openai-completions',
  'openai-responses',
  'azure-openai-responses',
  'openai-codex-responses',
  'anthropic-messages',
  'google-generative-ai',
  'google-vertex',
  'mistral-conversations',
  'bedrock-converse-stream',
  'pi-messages',
];

/** One agent's provider accounts on the backend picked in CLI management. */
export function AgentProvidersPanel({ backend, agent, onChanged }: { backend: PanelBackend; agent: ManagedProviderAgent; onChanged?: () => void }) {
  const t = useT();
  const [agents, setAgents] = useState<AgentProvidersResponse['agents']>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [editor, setEditor] = useState<EditorState>(null);
  // Activating and deleting rewrite the agent's global config, so both ask first.
  const [confirming, setConfirming] = useState<{ action: 'activate' | 'delete'; profile: AgentProviderProfile } | null>(null);
  const requestGeneration = useRef(0);
  const importInput = useRef<HTMLInputElement>(null);
  const { settings } = backend;
  const api = useCallback(() => backendApi(settings), [settings.deviceSecret, settings.encryptionProtocol, settings.encryptionPublicKey, settings.transportVerified, settings.serverUrl]);

  // Another backend's agents replace this one's, not merge into them.
  useEffect(() => {
    setAgents({});
    setEditor(null);
  }, [backend.backendId]);

  const refresh = useCallback(async (quiet = false) => {
    const generation = ++requestGeneration.current;
    if (!quiet) setLoading(true);
    try {
      const response = await api().listAgentProviders();
      if (generation !== requestGeneration.current) return;
      setAgents(response.agents);
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      if (!quiet) toast.danger(error instanceof Error ? error.message : t('ap.readFailed'));
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    return () => { requestGeneration.current += 1; };
  }, [refresh]);

  const bucket: AgentProviderBucket | undefined = agents[agent];

  const applyBucket = (next: AgentProviderBucket) => {
    setAgents((current) => ({ ...current, [next.agent as ManagedProviderAgent]: next }));
  };

  const run = async (key: string, action: () => Promise<AgentProviderBucket | void>, successKey?: Parameters<typeof t>[0]) => {
    setBusy(key);
    try {
      const next = await action();
      if (next) applyBucket(next);
      if (successKey) toast.success(t(successKey));
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : t('ap.failed'));
    } finally {
      setBusy(undefined);
    }
  };

  const activate = (profile: AgentProviderProfile) =>
    run(`activate:${profile.id}`, async () => {
      const next = await api().activateAgentProvider(agent, profile.id);
      onChanged?.();
      return next;
    }, 'ap.activated');

  const remove = (profile: AgentProviderProfile) =>
    run(`delete:${profile.id}`, async () => {
      await api().deleteAgentProvider(agent, profile.id);
      onChanged?.();
      await refresh(true);
    }, 'ap.deleted');

  /** What confirming the pending action does to the agent's config. */
  const confirmDescription = (action: 'activate' | 'delete', profile: AgentProviderProfile): string => {
    const agentName = PROVIDER_DISPLAY_NAMES[agent];
    if (action === 'activate') {
      return agent === 'claude-code' ? t('ap.activateConfirmClaude') : t('ap.activateConfirmOther', { agent: agentName });
    }
    if (isAdditiveAgent(agent)) return t('ap.deleteConfirmAdditive', { agent: agentName });
    return agent === 'claude-code' && bucket?.currentProviderId === profile.id
      ? t('ap.deleteConfirmCurrentClaude')
      : t('ap.deleteConfirmProfileOnly');
  };

  /// The file carries every secret in clear so another backend can use it;
  /// the toast says so because nothing else in the panel shows raw keys.
  const exportProviders = () => {
    void run('export', async () => {
      const transfer = await api().exportAgentProviders(agent);
      const now = new Date();
      const pad = (value: number) => String(value).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      downloadJson(`todex-${agent}-providers-${stamp}.json`, transfer);
    }, 'ap.exported');
  };

  const importProviders = async (file: File) => {
    let transfer: AgentProviderTransfer;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<AgentProviderTransfer> | null;
      if (parsed?.format !== AGENT_PROVIDER_TRANSFER_FORMAT || !Array.isArray(parsed.providers)) {
        toast.danger(t('ap.importInvalid'));
        return;
      }
      if (parsed.agent !== agent) {
        toast.danger(t('ap.importWrongAgent', { agent: PROVIDER_DISPLAY_NAMES[parsed.agent as ManagedProviderAgent] ?? String(parsed.agent) }));
        return;
      }
      transfer = parsed as AgentProviderTransfer;
    } catch {
      toast.danger(t('ap.importInvalid'));
      return;
    }
    setEditor(null);
    await run('import', async () => {
      const next = await api().importAgentProviders(agent, transfer);
      onChanged?.();
      toast.success(t('ap.importedCount', { count: transfer.providers.length }));
      return next;
    });
  };

  const additiveAgent = isAdditiveAgent(agent);
  const additive = bucket?.mode === 'additive';
  const live = bucket?.live;
  const liveSelection = live?.kind === 'additive' ? live.selection : null;
  const unmanaged = live?.kind === 'additive' ? live.unmanagedProviders : [];
  const unmanagedNodes = live?.kind === 'additive' ? live.providers : {};
  const liveMismatch = live?.kind === 'exclusive' && live.configured && !live.matchesCurrent;
  const currentProfile = !additive && bucket?.currentProviderId
    ? bucket.providers.find((profile) => profile.id === bucket.currentProviderId)
    : undefined;

  /// The editor mounts inline under the card it edits (or at the bottom for
  /// 'new'); the key remounts it when the target changes so form state resets.
  const renderEditor = () => editor ? (
    <ProviderEditor
      key={editor.kind === 'edit' ? editor.profile.id : editor.kind === 'adopt' ? `adopt:${editor.nodeId}` : 'new'}
      settings={settings}
      agent={agent}
      editor={editor}
      unmanagedNodes={unmanagedNodes}
      busy={Boolean(busy)}
      onCancel={() => setEditor(null)}
      onSave={(id, input) => void run('save', async () => {
        if (editor.kind === 'adopt') {
          try {
            await api().importLiveAgentProvider(agent, id, input.name);
          } catch (error) {
            const details = error instanceof ConnectionError ? error.technicalDetails : '';
            if (!details.includes('CONFLICT') && !details.includes('HTTP 409')) throw error;
          }
        }
        const next = await api().upsertAgentProvider(agent, id, input);
        onChanged?.();
        setEditor(null);
        return next;
      }, 'ap.saved')}
    />
  ) : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 text-caption-1-regular text-text-secondary">{t(additiveAgent ? 'ap.globalNoteAdditive' : 'ap.globalNote')}</p>
        <IconAction icon={IconRefreshLine} size="sm" aria-label={t('ap.refresh')} disabled={loading} onClick={() => void refresh()} />
      </div>

      {loading ? (
        <div className="flex min-h-48 items-center justify-center"><Spinner size="md" aria-label={t('cli.reading')} /></div>
      ) : !bucket ? (
        <p className="py-10 text-center text-body-regular text-text-secondary">{t('ap.unsupported')}</p>
      ) : (
        <>
          {liveMismatch ? (
            <Alert
              status="warning"
              description={t('ap.liveMismatch')}
              actions={(
                <>
                  {currentProfile ? (
                    <Button size="small" variant="secondary" disabled={Boolean(busy)}
                      onClick={() => void run('sync-live', async () => {
                        const next = await api().importLiveAgentProvider(agent, currentProfile.id, currentProfile.name, { overwrite: true });
                        onChanged?.();
                        return next;
                      }, 'ap.syncedCurrent')}>
                      {t('ap.syncCurrent')}
                    </Button>
                  ) : null}
                  <Button size="small" variant="secondary" disabled={Boolean(busy)}
                    onClick={() => void run('import-live', async () => {
                      const nextImport = nextImportedProvider(bucket.providers.map((profile) => profile.id), t('ap.importedName'));
                      const next = await api().importLiveAgentProvider(agent, nextImport.id, nextImport.name);
                      onChanged?.();
                      return next;
                    }, 'ap.imported')}>
                    {currentProfile ? t('ap.importLiveAsNew') : t('ap.importLive')}
                  </Button>
                </>
              )}
            />
          ) : null}

          <div className="grid gap-2">
            {bucket.providers.map((profile) => {
              const editingThis = editor?.kind === 'edit' && editor.profile.id === profile.id;
              const settings = profile.settingsConfig as Record<string, unknown>;
              const isCurrent = !additive && bucket.currentProviderId === profile.id;
              const isDefault = liveSelection?.providerId === profile.id;
              const defaultModelId = isDefault ? liveSelection?.modelId : null;
              const modelIds = providerModelIds(agent, settings);
              const activating = busy === `activate:${profile.id}`;
              return (
                <Fragment key={profile.id}>
                <Card variant="secondary" className="min-w-0 gap-0">
                  <div className="flex items-start gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-stat-card-icon-background">
                      <ProviderIcon className="size-5" provider={agent} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-body-semibold text-text-primary">{profile.name}</h3>
                        {isCurrent ? <Chip variant="caption" color="lime">{t('ap.active')}</Chip> : null}
                        {isDefault ? <Chip variant="caption" color="lime">{t('ap.default')}</Chip> : null}
                      </div>
                      <p className="mt-0.5 truncate text-caption-1-regular text-text-secondary">{providerBaseUrl(agent, settings) || profile.id}</p>
                      {additive && modelIds.length ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {modelIds.map((modelId) => (
                            <Chip key={modelId} variant="caption" color={modelId === defaultModelId ? 'lime' : 'neutral'}>
                              {modelId}
                            </Chip>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {agent === 'deepseek-harness' && !isDefault ? (
                        <Button size="small" variant="secondary" className="me-1" disabled={Boolean(busy)} aria-busy={activating || undefined}
                          leadingIcon={activating ? SpinnerIcon : IconCheckLine}
                          onClick={() => void activate(profile)}>
                          {t('ap.setDefault')}
                        </Button>
                      ) : null}
                      {!additive && !isCurrent ? (
                        <Button size="small" variant="primary" className="me-1" disabled={Boolean(busy)} aria-busy={activating || undefined}
                          leadingIcon={activating ? SpinnerIcon : IconCheckLine}
                          onClick={() => setConfirming({ action: 'activate', profile })}>
                          {t('ap.activate')}
                        </Button>
                      ) : null}
                      <IconAction icon={IconEdit2Line} size="sm" aria-label={t('ap.edit')}
                        onClick={() => setEditor({ kind: 'edit', profile })} />
                      <IconAction icon={IconDeleteBinLine} size="sm" aria-label={t('ap.delete')}
                        disabled={busy === `delete:${profile.id}`} onClick={() => setConfirming({ action: 'delete', profile })} />
                    </div>
                  </div>
                </Card>
                {editingThis ? renderEditor() : null}
                </Fragment>
              );
            })}

            {unmanaged.map((nodeId) => {
              const nodeSettings = asRecord(unmanagedNodes[nodeId]);
              const nodeBaseUrl = providerBaseUrl(agent, nodeSettings);
              const nodeModels = providerModelIds(agent, nodeSettings);
              const isLiveSelection = liveSelection?.providerId === nodeId;
              const adoptingThis = editor?.kind === 'adopt' && editor.nodeId === nodeId;
              return (
                <Fragment key={nodeId}>
                <div className="min-w-0 rounded-2xl border border-dashed border-border-button-default bg-background-primary-default p-4">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-body-semibold text-text-primary">{nodeId}</h3>
                        <Chip variant="caption" color="neutral">{t('ap.unmanaged')}</Chip>
                        {isLiveSelection ? <Chip variant="caption" color="lime">{t('ap.default')}</Chip> : null}
                      </div>
                      {nodeBaseUrl ? (
                        <p className="mt-0.5 truncate text-caption-1-regular text-text-secondary">{nodeBaseUrl}</p>
                      ) : null}
                      {nodeModels.length ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {nodeModels.map((modelId) => (
                            <Chip key={modelId} variant="caption"
                              color={isLiveSelection && liveSelection?.modelId === modelId ? 'lime' : 'neutral'}>
                              {modelId}
                            </Chip>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <Button size="small" variant="secondary" className="shrink-0" disabled={Boolean(busy)} onClick={() => setEditor({ kind: 'adopt', nodeId })}>
                      {t('ap.adopt')}
                    </Button>
                  </div>
                </div>
                {adoptingThis ? renderEditor() : null}
                </Fragment>
              );
            })}

            {bucket.providers.length === 0 && unmanaged.length === 0 ? (
              <p className="rounded-2xl bg-background-secondary-default px-6 py-8 text-center text-body-regular text-text-secondary">{t('ap.noProviders')}</p>
            ) : null}
          </div>

          {editor?.kind === 'new' ? renderEditor() : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" leadingIcon={IconAddLine} onClick={() => setEditor({ kind: 'new' })}>
                {t('ap.add')}
              </Button>
              <Button variant="secondary" disabled={Boolean(busy) || bucket.providers.length === 0}
                leadingIcon={busy === 'export' ? SpinnerIcon : IconDownload2Line} aria-busy={busy === 'export' || undefined}
                onClick={exportProviders}>
                {t('ap.export')}
              </Button>
              <Button variant="secondary" disabled={Boolean(busy)}
                leadingIcon={busy === 'import' ? SpinnerIcon : IconUpload2Line} aria-busy={busy === 'import' || undefined}
                onClick={() => importInput.current?.click()}>
                {t('ap.import')}
              </Button>
              <input
                ref={importInput}
                className="hidden"
                type="file"
                accept="application/json,.json"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  // Reset so picking the same file again still fires onChange.
                  event.target.value = '';
                  if (file) void importProviders(file);
                }}
              />
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        isOpen={confirming !== null}
        onOpenChange={(open) => { if (!open) setConfirming(null); }}
        title={confirming ? t(confirming.action === 'activate' ? 'ap.activateConfirmTitle' : 'ap.deleteConfirmTitle', { name: confirming.profile.name }) : null}
        description={confirming ? confirmDescription(confirming.action, confirming.profile) : null}
        cancelLabel={t('common.cancel')}
        confirmLabel={t(confirming?.action === 'delete' ? 'ap.delete' : 'ap.activate')}
        tone={confirming?.action === 'delete' ? 'danger' : 'default'}
        isPending={Boolean(confirming && busy === `${confirming.action}:${confirming.profile.id}`)}
        onConfirm={async () => {
          if (!confirming) return;
          await (confirming.action === 'activate' ? activate(confirming.profile) : remove(confirming.profile));
          setConfirming(null);
        }}
      />
    </div>
  );
}

function downloadJson(fileName: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoke after the click has handed the blob to the download manager.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ProviderEditor({
  settings,
  agent,
  editor,
  unmanagedNodes,
  busy,
  onCancel,
  onSave,
}: {
  /** Transport of the backend the panel acts on. */
  settings: Parameters<typeof backendApi>[0];
  agent: ManagedProviderAgent;
  editor: Exclude<EditorState, null>;
  unmanagedNodes: Record<string, unknown>;
  busy: boolean;
  onCancel: () => void;
  onSave: (id: string, input: { name: string; settingsConfig: Record<string, unknown> }) => void;
}) {
  const t = useT();
  const profile = editor.kind === 'edit' ? editor.profile : undefined;
  const adoptNode = editor.kind === 'adopt' ? asRecord(unmanagedNodes[editor.nodeId]) : undefined;
  const adoptName = editor.kind === 'adopt' && typeof adoptNode?.name === 'string' && adoptNode.name.trim()
    ? adoptNode.name.trim()
    : editor.kind === 'adopt' ? editor.nodeId : '';
  const baseSource: ProviderConfigSource | undefined = profile
    ?? (adoptNode ? { name: adoptName, settingsConfig: adoptNode } : undefined);
  const [form, setForm] = useState<ProviderFormValues>(() => {
    const values = extractFormValues(agent, baseSource);
    // A new dsh route starts as a custom one, which needs a protocol.
    return agent === 'deepseek-harness' && !baseSource ? { ...values, apiKind: DSH_API_KINDS[0] } : values;
  });
  const [formDirty, setFormDirty] = useState(false);
  const updateForm = (patch: Partial<ProviderFormValues>) => {
    setForm((current) => ({ ...current, ...patch }));
    setFormDirty(true);
  };
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState(() => JSON.stringify(
    profile?.settingsConfig ?? adoptNode ?? {},
    null,
    2,
  ));
  const [id, setId] = useState(() => editor.kind === 'adopt' ? editor.nodeId : (profile?.id ?? ''));
  const [error, setError] = useState('');

  const idLocked = editor.kind !== 'new';
  const isClaude = agent === 'claude-code';
  // Claude Code switches write only the keys a profile manages; anything
  // else in the JSON stays in the profile but no longer reaches settings.json.
  // Text that does not parse lists nothing (saving reports it).
  const unmanagedKeys = useMemo(() => {
    if (!isClaude || !jsonMode) return [];
    try {
      return claudeUnmanagedKeys(JSON.parse(jsonText));
    } catch {
      return [];
    }
  }, [isClaude, jsonMode, jsonText]);
  const isCodex = agent === 'codex';
  const isGrok = agent === 'grok-build';
  const grokSubscription = isGrok && form.authMode === 'subscription';
  const isDsh = agent === 'deepseek-harness';
  // dsh's built-in DeepSeek route takes only a key and an endpoint.
  const dshDeepseek = isDsh && id.trim() === DSH_DEEPSEEK_ROUTE;
  const isAdditive = isAdditiveAgent(agent) && !dshDeepseek;

  const knownApiKinds: readonly string[] = agent === 'omp' ? OMP_API_KINDS : PI_API_KINDS;
  const apiKindOptions =
    form.apiKind && !knownApiKinds.includes(form.apiKind)
      ? [...knownApiKinds, form.apiKind]
      : knownApiKinds;

  // The backend resolves masked secrets against the stored profile or the
  // live additive node of the same id, so this works pre-save in all modes.
  const fetchEditorModels = async () => {
    const client = backendApi(settings);
    const response = await client.previewAgentProviderModels(
      agent,
      id.trim() || 'preview',
      buildSettingsConfig(agent, form, baseSource),
    );
    return response.models;
  };

  // Shared fetched catalog across Claude Code's main model and alias mappings
  // so one fetch populates every picker in the form.
  const [claudeFetched, setClaudeFetched] = useState<Array<{ id: string; name: string }>>();
  const [claudeFetching, setClaudeFetching] = useState(false);
  const [claudeFetchFailed, setClaudeFetchFailed] = useState(false);
  const claudeFetchGen = useRef(0);
  useEffect(() => {
    if (!isClaude) return;
    claudeFetchGen.current += 1;
    setClaudeFetched(undefined);
    setClaudeFetchFailed(false);
  }, [isClaude, form.baseUrl, form.apiKey]);
  const runClaudeFetch = async () => {
    const gen = ++claudeFetchGen.current;
    setClaudeFetching(true);
    try {
      const models = await fetchEditorModels();
      if (gen !== claudeFetchGen.current) return;
      setClaudeFetched(models);
      setClaudeFetchFailed(false);
    } catch (error) {
      if (gen !== claudeFetchGen.current) return;
      setClaudeFetchFailed(true);
      toast.danger(error instanceof Error ? error.message : t('ap.failed'));
    } finally {
      if (gen === claudeFetchGen.current) setClaudeFetching(false);
    }
  };
  const claudeCatalog: SharedModelCatalog = {
    fetched: claudeFetched,
    fetching: claudeFetching,
    fetchFailed: claudeFetchFailed,
    runFetch: runClaudeFetch,
  };
  const canFetchClaude = Boolean(form.baseUrl.trim() || form.apiKey.trim());

  const save = () => {
    const name = form.name.trim();
    const providerId = id.trim();
    if (!name || !providerId) {
      setError(t('ap.nameIdRequired'));
      return;
    }
    if (jsonMode) {
      try {
        const parsed = JSON.parse(jsonText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        onSave(providerId, { name, settingsConfig: parsed as Record<string, unknown> });
      } catch {
        setError(t('ap.jsonInvalid'));
      }
      return;
    }
    const invalid = validateModelForm(agent, form, baseSource);
    if (invalid) {
      setError(t(invalid));
      return;
    }
    onSave(providerId, { name, settingsConfig: buildSettingsConfig(agent, form, baseSource) });
  };

  const switchToJson = () => {
    if (!jsonMode && (editor.kind === 'new' || formDirty)) {
      setJsonText(JSON.stringify(buildSettingsConfig(agent, form, baseSource), null, 2));
      setFormDirty(false);
    }
    setJsonMode(true);
  };

  return (
    <Card className="gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-body-semibold text-text-primary">
          {editor.kind === 'new' ? t('ap.add') : editor.kind === 'adopt' ? t('ap.adopt') : t('ap.edit')}
        </h3>
        <SegmentedControl
          selectedKeys={[jsonMode ? 'json' : 'form']}
          onSelectionChange={(keys) => {
            const next = [...keys][0];
            if (next === 'form') setJsonMode(false);
            else if (next === 'json') switchToJson();
          }}
        >
          <SegmentedControlItem id="form">{t('ap.formMode')}</SegmentedControlItem>
          <SegmentedControlItem id="json">{t('ap.jsonMode')}</SegmentedControlItem>
        </SegmentedControl>
      </div>

      {editor.kind === 'adopt' ? (
        <p className="text-caption-1-regular text-text-secondary">{t('ap.adoptParsed')}</p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('ap.name')} value={form.name} onChange={(name) => updateForm({ name })} />
        <Input className="w-full" label={t('ap.providerId')} placeholder="my-provider" value={id} onChange={setId} isDisabled={idLocked} />
      </div>

      {jsonMode ? (
        <>
          <Textarea
            className="w-full"
            label={t('ap.settingsConfig')}
            value={jsonText}
            onChange={setJsonText}
            rows={10}
            inputClassName="font-mono text-caption-1-regular"
          />
          {unmanagedKeys.length ? (
            <Alert status="warning" description={t('ap.unmanagedKeys', { count: unmanagedKeys.length, keys: unmanagedKeys.join(', ') })} />
          ) : null}
        </>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {isGrok ? (
            <Select
              label={t('ap.authMode')}
              className="w-full sm:col-span-2"
              popoverClassName="w-(--trigger-width)"
              selectedKey={form.authMode}
              onSelectionChange={(key) => {
                if (key === 'subscription' || key === 'api') updateForm({ authMode: key });
              }}
            >
              <SelectItem id="subscription" textValue={t('ap.authSubscription')}>{t('ap.authSubscription')}</SelectItem>
              <SelectItem id="api" textValue={t('ap.authApi')}>{t('ap.authApi')}</SelectItem>
            </Select>
          ) : null}
          {isDsh && editor.kind === 'new' ? (
            <Select
              label={t('ap.dshRouteKind')}
              className="w-full sm:col-span-2"
              popoverClassName="w-(--trigger-width)"
              selectedKey={dshDeepseek ? 'deepseek' : 'custom'}
              onSelectionChange={(key) => {
                if (key === 'deepseek') {
                  setId(DSH_DEEPSEEK_ROUTE);
                  updateForm({ apiKind: '', models: [], name: form.name || 'DeepSeek' });
                } else if (key === 'custom') {
                  if (dshDeepseek) setId('');
                  updateForm({ apiKind: form.apiKind || DSH_API_KINDS[0] });
                }
              }}
            >
              <SelectItem id="deepseek" textValue={t('ap.dshRouteDeepseek')}>{t('ap.dshRouteDeepseek')}</SelectItem>
              <SelectItem id="custom" textValue={t('ap.dshRouteCustom')}>{t('ap.dshRouteCustom')}</SelectItem>
            </Select>
          ) : null}
          {grokSubscription ? null : (
            <>
              <Field label={t('ap.baseUrl')} value={form.baseUrl} onChange={(baseUrl) => updateForm({ baseUrl })}
                description={isGrok ? t('ap.grokBaseUrlHint') : dshDeepseek ? t('ap.dshDeepseekBaseUrlHint') : undefined} />
              <Field label={t('ap.apiKey')} value={form.apiKey} onChange={(apiKey) => updateForm({ apiKey })} description={t('ap.secretKept')} />
            </>
          )}
          {isClaude ? (
            <>
              <ModelPicker
                value={form.model}
                onChange={(model) => updateForm({ model })}
                fetchModels={fetchEditorModels}
                canFetch={canFetchClaude}
                catalog={claudeCatalog}
              />
              <ClaudeModelMappings
                form={form}
                onChange={updateForm}
                fetchModels={fetchEditorModels}
                canFetch={canFetchClaude}
                catalog={claudeCatalog}
              />
            </>
          ) : null}
          {isGrok ? (
            <Field label={t('ap.model')} value={form.model} onChange={(model) => updateForm({ model })}
              description={grokSubscription ? t('ap.grokModelHint') : undefined} />
          ) : null}
          {isGrok && !grokSubscription ? (
            <Select
              label={t('ap.apiKind')}
              className="w-full"
              popoverClassName="w-(--trigger-width)"
              placeholder={GROK_API_BACKENDS[0]}
              selectedKey={form.apiKind || null}
              onSelectionChange={(key) => {
                if (typeof key === 'string') updateForm({ apiKind: key });
              }}
            >
              {GROK_API_BACKENDS.map((backend) => (
                <SelectItem key={backend} id={backend} textValue={backend}>{backend}</SelectItem>
              ))}
            </Select>
          ) : null}
          {grokSubscription ? (
            <p className="text-caption-1-regular text-text-secondary sm:col-span-2">{t('ap.grokSubscriptionHint')}</p>
          ) : null}
          {isCodex ? (
            <>
              <ModelPicker
                value={form.model}
                onChange={(model) => updateForm({ model })}
                fetchModels={fetchEditorModels}
                canFetch={Boolean(form.baseUrl.trim())}
              />
              <ContextWindowField value={form.contextWindow} onChange={(contextWindow) => updateForm({ contextWindow })} />
              <ReasoningEffortPicker
                className="sm:col-span-2"
                value={form.reasoningEffort}
                onChange={(reasoningEffort) => updateForm({ reasoningEffort })}
              />
            </>
          ) : null}
          {agent === 'pi' || agent === 'omp' || (isDsh && !dshDeepseek) ? (
            <Select
              label={t('ap.apiKind')}
              className="w-full"
              popoverClassName="w-(--trigger-width)"
              selectedKey={form.apiKind || null}
              onSelectionChange={(key) => {
                if (typeof key === 'string') updateForm({ apiKind: key });
              }}
            >
              {(isDsh ? DSH_API_KINDS : apiKindOptions).map((kind) => (
                <SelectItem key={kind} id={kind} textValue={kind}>{kind}</SelectItem>
              ))}
            </Select>
          ) : null}
          {isAdditive ? (
            <div className="flex flex-col gap-2 sm:col-span-2">
              <ModelsField
                ids={form.models.map((model) => model.id)}
                onChange={(ids) =>
                  updateForm({
                    models: ids.map(
                      (id) => form.models.find((model) => model.id === id) ?? emptyModelEntry(id),
                    ),
                  })
                }
                fetchModels={fetchEditorModels}
                autoFetch={editor.kind !== 'new' || Boolean(form.baseUrl.trim())}
              />
              <ModelConfigList
                agent={agent}
                models={form.models}
                onChange={(models) => updateForm({ models })}
              />
            </div>
          ) : null}
          {isDsh ? (
            <p className="text-caption-1-regular text-text-secondary sm:col-span-2">{t(dshDeepseek ? 'ap.dshDeepseekHint' : 'ap.dshCustomHint')}</p>
          ) : null}
        </div>
      )}

      {error ? <p className="text-caption-1-regular text-text-error-primary">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>{t('ap.cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={save}>{t('ap.save')}</Button>
      </div>
    </Card>
  );
}

/// Multi-select model list: fetched catalogs populate the options, while the
/// in-popover input appends ids the endpoint did not return.
function ModelsField({
  ids,
  onChange,
  fetchModels,
  autoFetch,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
  fetchModels: () => Promise<Array<{ id: string; name: string }>>;
  autoFetch: boolean;
}) {
  const t = useT();
  const [fetched, setFetched] = useState<Array<{ id: string; name: string }>>();
  const [fetching, setFetching] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [draft, setDraft] = useState('');

  const options = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ id: string; label: string }> = [];
    for (const model of fetched ?? []) {
      if (model.id && !seen.has(model.id)) {
        seen.add(model.id);
        out.push({ id: model.id, label: model.name || model.id });
      }
    }
    for (const id of ids) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push({ id, label: id });
      }
    }
    return out;
  }, [fetched, ids]);

  const runFetch = async () => {
    setFetching(true);
    try {
      setFetched(await fetchModels());
      setFetchFailed(false);
    } catch (error) {
      setFetchFailed(true);
      toast.danger(error instanceof Error ? error.message : t('ap.failed'));
    } finally {
      setFetching(false);
    }
  };

  const commitDraft = () => {
    const additions = modelIdsFromText(draft).filter((value) => !ids.includes(value));
    if (additions.length) onChange([...ids, ...additions]);
    setDraft('');
  };

  // A bespoke multi-select on the BoardUI select recipe (trigger, menu
  // surface, listbox rows): the popover carries an add/fetch row above the
  // options, which the stock BoardUI Select has no slot for.
  return (
    <div>
      <AriaSelect
        className="group flex w-full flex-col gap-1"
        selectionMode="multiple"
        // Open with no options too: the add/fetch row lives in the popover.
        allowsEmptyCollection
        value={ids}
        onChange={(keys) => onChange([...keys].map(String))}
        placeholder={t('ap.modelsHint')}
        onOpenChange={(open) => {
          if (open && autoFetch && fetched === undefined && !fetchFailed) void runFetch();
        }}
      >
        {({ isOpen }) => (
          <>
            <Label>{t('ap.models')}</Label>
            <AriaButton
              className={cx(
                'flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-2lg px-2.5 py-2',
                'border border-border-button-default bg-background-primary-default text-body-medium text-text-primary shadow-xs',
                'transition-[background-color,border-color] duration-150 ease',
                'hover:border-border-button-hover hover:bg-background-primary-hover',
                'outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-offset-2',
              )}
            >
              <AriaSelectValue className="flex min-w-0 items-center truncate data-[placeholder]:text-text-tertiary">
                {({ isPlaceholder, selectedItems }) =>
                  isPlaceholder
                    ? t('ap.modelsHint')
                    : t('ap.modelsSelected', { count: selectedItems.length })}
              </AriaSelectValue>
              <ChevronDownSmall
                className={cx('size-4 shrink-0 text-text-secondary transition-transform duration-200 ease', isOpen && 'rotate-180')}
              />
            </AriaButton>
            <AriaPopover offset={4} className={cx('w-(--trigger-width) min-w-64', MENU_POPOVER_SURFACE, 'p-2')}>
              <div className="mb-1 flex items-center gap-1 border-b border-separator-border pb-2">
                <Input
                  size="small"
                  className="min-w-0 flex-1"
                  placeholder={t('ap.addModelPlaceholder')}
                  aria-label={t('ap.addModelPlaceholder')}
                  value={draft}
                  onChange={setDraft}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitDraft();
                    }
                  }}
                />
                <IconAction
                  icon={IconAddLine}
                  size="sm"
                  aria-label={t('ap.addModel')}
                  disabled={!draft.trim()}
                  onClick={commitDraft}
                />
                <IconAction
                  icon={fetching ? SpinnerIcon : IconRefreshLine}
                  size="sm"
                  aria-label={t('ap.fetchModels')}
                  aria-busy={fetching || undefined}
                  disabled={fetching}
                  onClick={() => void runFetch()}
                />
              </div>
              <AriaListBox
                className={cx(MENU_ITEMS_CONTAINER, 'max-h-[240px] overflow-auto')}
                renderEmptyState={() => (
                  <span className="block px-3 py-2 text-caption-1-regular text-text-secondary">{t('ap.noModels')}</span>
                )}
              >
                {options.map((option) => (
                  <AriaListBoxItem
                    key={option.id}
                    id={option.id}
                    textValue={option.id}
                    className={({ isFocused, isDisabled }) => cx(
                      MENU_ITEM,
                      'text-body-medium',
                      isFocused && MENU_ITEM_ACTIVE,
                      isDisabled && 'cursor-not-allowed text-text-disabled',
                    )}
                  >
                    {({ isSelected }) => (
                      <>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{option.label}</span>
                          {option.label !== option.id ? (
                            <span className="truncate text-caption-1-regular text-text-secondary">{option.id}</span>
                          ) : null}
                        </div>
                        {isSelected ? <IconCheckLine aria-hidden className="size-4 shrink-0 text-foreground-icon-primary" /> : null}
                      </>
                    )}
                  </AriaListBoxItem>
                ))}
              </AriaListBox>
            </AriaPopover>
          </>
        )}
      </AriaSelect>
      {ids.length ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {ids.map((id) => (
            <Chip key={id} variant="caption" color="neutral" className="gap-0.5 pe-1">
              {id}
              <button
                type="button"
                aria-label={t('ap.removeModel')}
                className="inline-flex cursor-pointer items-center rounded-xs text-foreground-icon-tertiary outline-none transition-colors duration-150 ease hover:text-foreground-icon-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                onClick={() => onChange(ids.filter((item) => item !== id))}
              >
                <IconCloseLine aria-hidden className="size-3.5" />
              </button>
            </Chip>
          ))}
        </div>
      ) : null}
      <p className="mt-1 text-caption-1-medium text-text-secondary">{t('ap.modelsHint')}</p>
    </div>
  );
}

/// Common context-window sizes listed in the combo box, at the exact token
/// counts models ship with: binary sizes for the 128K/512K/1M classes (Qwen,
/// DeepSeek, Gemini), decimal for GPT-5's 272K input window. The input still
/// accepts any number (allowsCustomValue).
const CONTEXT_PRESETS = [
  { id: '131072', label: '128K' },
  { id: '272000', label: '272K' },
  { id: '524288', label: '512K' },
  { id: '1048576', label: '1M' },
] as const;

/// Context-window input with the CONTEXT_PRESETS as quick fills.
function ContextWindowField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  return (
    <ComboBox
      label={t('ap.contextWindow')}
      allowsCustomValue
      inputValue={value}
      items={CONTEXT_PRESETS}
      defaultFilter={() => true}
      onInputChange={onChange}
      onSelectionChange={(key) => {
        if (key != null) onChange(String(key));
      }}
    >
      {(preset) => (
        <ComboBoxItem id={preset.id} textValue={preset.id}>
          <div className="flex min-w-0 items-baseline gap-2">
            <span>{preset.label}</span>
            <span className="text-caption-1-regular text-text-secondary">{preset.id}</span>
          </div>
        </ComboBoxItem>
      )}
    </ComboBox>
  );
}

type SharedModelCatalog = {
  fetched: Array<{ id: string; name: string }> | undefined;
  fetching: boolean;
  fetchFailed: boolean;
  runFetch: () => Promise<void>;
};

/// Single-model picker for exclusive agents (Codex, Claude Code): fetched
/// catalog entries as suggestions, while any typed id is kept as is.
function ModelPicker({
  label,
  value,
  onChange,
  fetchModels,
  canFetch,
  catalog,
  hideHint = false,
  hideRefresh = false,
  placeholder,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  fetchModels: () => Promise<Array<{ id: string; name: string }>>;
  /** The catalog lives at the profile's endpoint; without one there is nothing to fetch. */
  canFetch: boolean;
  /** Optional shared catalog across multiple pickers in the same editor. */
  catalog?: SharedModelCatalog;
  hideHint?: boolean;
  hideRefresh?: boolean;
  placeholder?: string;
}) {
  const t = useT();
  const [localFetched, setLocalFetched] = useState<Array<{ id: string; name: string }>>();
  const [localFetching, setLocalFetching] = useState(false);
  const [localFetchFailed, setLocalFetchFailed] = useState(false);
  const fetched = catalog ? catalog.fetched : localFetched;
  const fetching = catalog ? catalog.fetching : localFetching;
  const fetchFailed = catalog ? catalog.fetchFailed : localFetchFailed;

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ id: string; label: string }> = [];
    for (const model of fetched ?? []) {
      if (model.id && !seen.has(model.id)) {
        seen.add(model.id);
        out.push({ id: model.id, label: model.name || model.id });
      }
    }
    const current = value.trim();
    if (current && !seen.has(current)) out.unshift({ id: current, label: current });
    return out;
  }, [fetched, value]);

  const runFetch = async () => {
    if (catalog) {
      await catalog.runFetch();
      return;
    }
    setLocalFetching(true);
    try {
      setLocalFetched(await fetchModels());
      setLocalFetchFailed(false);
    } catch (error) {
      setLocalFetchFailed(true);
      toast.danger(error instanceof Error ? error.message : t('ap.failed'));
    } finally {
      setLocalFetching(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-end gap-1">
        <ComboBox
          className="min-w-0 flex-1"
          label={label ?? t('ap.model')}
          placeholder={placeholder}
          allowsCustomValue
          inputValue={value}
          items={items}
          onInputChange={onChange}
          onSelectionChange={(key) => {
            if (key != null) onChange(String(key));
          }}
          onOpenChange={(open) => {
            if (open && canFetch && fetched === undefined && !fetchFailed && !fetching) void runFetch();
          }}
        >
          {(item) => (
            <ComboBoxItem id={item.id} textValue={item.id}>
              <div className="flex min-w-0 flex-col">
                <span className="truncate">{item.label}</span>
                {item.label !== item.id ? (
                  <span className="truncate text-caption-1-regular text-text-secondary">{item.id}</span>
                ) : null}
              </div>
            </ComboBoxItem>
          )}
        </ComboBox>
        {hideRefresh ? null : (
          <IconAction
            className="mb-1.5"
            icon={fetching ? SpinnerIcon : IconRefreshLine}
            size="sm"
            aria-label={t('ap.fetchModels')}
            tooltip={t('ap.fetchModels')}
            aria-busy={fetching || undefined}
            disabled={fetching || !canFetch}
            onClick={() => void runFetch()}
          />
        )}
      </div>
      {hideHint ? null : (
        <p className="text-caption-1-medium text-text-secondary">
          {canFetch
            ? fetched ? t('ap.modelsFetched', { count: fetched.length }) : t('ap.modelFetchHint')
            : t('ap.modelFetchNeedsBaseUrl')}
        </p>
      )}
    </div>
  );
}

const CLAUDE_MAPPING_FIELDS = [
  { key: 'opusModel', label: 'ap.claudeOpusModel', short: 'Opus', env: 'ANTHROPIC_DEFAULT_OPUS_MODEL' },
  { key: 'sonnetModel', label: 'ap.claudeSonnetModel', short: 'Sonnet', env: 'ANTHROPIC_DEFAULT_SONNET_MODEL' },
  { key: 'haikuModel', label: 'ap.claudeHaikuModel', short: 'Haiku', env: 'ANTHROPIC_DEFAULT_HAIKU_MODEL' },
  { key: 'smallFastModel', label: 'ap.claudeSmallFastModel', short: 'Small/Fast', env: 'ANTHROPIC_SMALL_FAST_MODEL' },
] as const;

/// Optional Claude Code alias mappings (`ANTHROPIC_DEFAULT_*_MODEL` and legacy
/// `ANTHROPIC_SMALL_FAST_MODEL`) behind a disclosure, sharing the editor's
/// fetched model catalog.
function ClaudeModelMappings({
  form,
  onChange,
  fetchModels,
  canFetch,
  catalog,
}: {
  form: ProviderFormValues;
  onChange: (patch: Partial<ProviderFormValues>) => void;
  fetchModels: () => Promise<Array<{ id: string; name: string }>>;
  canFetch: boolean;
  catalog: SharedModelCatalog;
}) {
  const t = useT();
  const hasAny = CLAUDE_MAPPING_FIELDS.some(({ key }) => Boolean(form[key].trim()));
  const [open, setOpen] = useState(hasAny);
  const panelId = useId();
  const summary = CLAUDE_MAPPING_FIELDS
    .filter(({ key }) => form[key].trim())
    .map(({ key, short }) => `${short}: ${form[key].trim()}`)
    .join(' · ');

  return (
    <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 self-start rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        onClick={() => setOpen(!open)}
      >
        <IconArrowDownSLine
          aria-hidden
          className={cx('size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200 ease-out motion-reduce:transition-none', !open && '-rotate-90')}
        />
        <span className="text-caption-1-semibold text-text-secondary">{t('ap.claudeModelMappings')}</span>
        {summary ? <span className="truncate text-caption-1-regular text-text-tertiary">{summary}</span> : null}
      </button>
      {open ? (
        <div id={panelId} className="flex flex-col gap-2">
          <div className="grid gap-3 sm:grid-cols-2">
            {CLAUDE_MAPPING_FIELDS.map(({ key, label, env }) => (
              <ModelPicker
                key={key}
                label={t(label)}
                placeholder={env}
                value={form[key]}
                onChange={(value) => onChange({ [key]: value })}
                fetchModels={fetchModels}
                canFetch={canFetch}
                catalog={catalog}
                hideHint
                hideRefresh
              />
            ))}
          </div>
          <p className="text-caption-1-medium text-text-secondary">{t('ap.claudeModelMappingsHint')}</p>
        </div>
      ) : null}
    </div>
  );
}

/// Codex reasoning effort as one choice among CODEX_REASONING_EFFORTS; the
/// empty "default" leaves it to Codex's per-model default. A stored value
/// outside the list shows as an extra option so it is never silently lost.
function ReasoningEffortPicker({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const t = useT();
  const labelId = useId();
  const current = value.trim();
  const levels: string[] = [...CODEX_REASONING_EFFORTS];
  if (current && !levels.includes(current)) levels.push(current);
  const option = (level: string, label: string) => {
    const selected = current === level;
    return (
      <ButtonGroupItem
        key={level || 'default'}
        size="small"
        selected={selected}
        className={cx(selected ? 'bg-badge-new-background text-badge-new-text hover:bg-badge-new-background' : 'text-text-secondary')}
        onClick={() => onChange(level)}
      >
        {label}
      </ButtonGroupItem>
    );
  };
  return (
    <div className={cx('flex min-w-0 flex-col gap-1', className)}>
      <Label id={labelId} elementType="span">{t('ap.reasoningEffort')}</Label>
      <ButtonGroup size="small" aria-labelledby={labelId} className="max-w-full self-start overflow-x-auto">
        {option('', t('ap.effortDefault'))}
        {levels.map((level) => option(level, level))}
      </ButtonGroup>
      <p className="text-caption-1-medium text-text-secondary">{t('ap.effortDefaultHint')}</p>
    </div>
  );
}

const COST_LABELS = {
  input: 'ap.costInput',
  output: 'ap.costOutput',
  cacheRead: 'ap.costCacheRead',
  cacheWrite: 'ap.costCacheWrite',
} as const satisfies Record<keyof ModelCostForm, string>;

/// A model's input types: text is always on; image is the declaration that
/// matters, and an undeclared list says the CLI's catalog decides.
function InputTypesField({ value, onChange }: { value: boolean | null; onChange: (imageInput: boolean) => void }) {
  const t = useT();
  const labelId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
      <Label id={labelId} elementType="span">{t('ap.inputTypes')}</Label>
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap items-center gap-4">
        <Checkbox size="sm" isSelected isDisabled>{t('ap.inputText')}</Checkbox>
        <Checkbox size="sm" isSelected={value === true} onChange={onChange}>{t('ap.inputImage')}</Checkbox>
      </div>
      <p className="text-caption-1-medium text-text-secondary">
        {value === null ? t('ap.inputUndeclared') : t('ap.inputHint')}
      </p>
    </div>
  );
}

/// Per-model prices behind a disclosure, summarized on its header.
function CostFields({ value, onChange }: { value: ModelCostForm; onChange: (cost: ModelCostForm) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const summary = COST_FIELDS.filter((field) => value[field].trim())
    .map((field) => `${t(COST_LABELS[field])} ${value[field].trim()}`)
    .join(' · ');
  return (
    <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        className="flex min-w-0 cursor-pointer items-center gap-1.5 self-start rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        onClick={() => setOpen(!open)}
      >
        <IconArrowDownSLine
          aria-hidden
          className={cx('size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200 ease-out motion-reduce:transition-none', !open && '-rotate-90')}
        />
        <span className="text-caption-1-semibold text-text-secondary">{t('ap.cost')}</span>
        {summary ? <span className="truncate text-caption-1-regular text-text-tertiary">{summary}</span> : null}
      </button>
      {open ? (
        <div id={panelId} className="grid gap-3 sm:grid-cols-2">
          {COST_FIELDS.map((field) => (
            <Field
              key={field}
              label={t(COST_LABELS[field])}
              value={value[field]}
              onChange={(text) => onChange({ ...value, [field]: text })}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/// Per-model settings below the membership picker: context/output limits,
/// input types, prices and the enabled thinking levels. Rows stay collapsed
/// to a one-line summary.
function ModelConfigList({
  agent,
  models,
  onChange,
}: {
  agent: ManagedProviderAgent;
  models: ModelFormEntry[];
  onChange: (models: ModelFormEntry[]) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!models.length) return null;
  const levels = thinkingLevelsFor(agent);
  const update = (id: string, patch: Partial<ModelFormEntry>) =>
    onChange(models.map((model) => (model.id === id ? { ...model, ...patch } : model)));
  return (
    <div className="flex flex-col rounded-2xl bg-background-secondary-default ps-3">
      {models.map((model) => {
        const open = expanded === model.id;
        const summary = [
          model.contextWindow.trim() ? `${model.contextWindow.trim()} ctx` : '',
          model.imageInput ? t('ap.inputImage') : '',
          model.reasoning ? model.efforts.join('/') : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <div key={model.id} className="border-b border-separator-border pe-2.5 last:border-b-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-expanded={open}
                className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                onClick={() => setExpanded(open ? null : model.id)}
              >
                <IconArrowDownSLine
                  aria-hidden
                  className={cx('size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200 ease-out motion-reduce:transition-none', !open && '-rotate-90')}
                />
                <span className="truncate text-body-regular text-text-primary">{model.name || model.id}</span>
                {model.name ? (
                  <span className="truncate text-caption-1-regular text-text-tertiary">{model.id}</span>
                ) : null}
                {summary ? (
                  <span className="ml-auto shrink-0 pl-2 text-caption-1-regular text-text-secondary">{summary}</span>
                ) : null}
              </button>
              <IconAction
                icon={IconDeleteBinLine}
                size="sm"
                aria-label={t('ap.removeModel')}
                onClick={() => onChange(models.filter((item) => item.id !== model.id))}
              />
            </div>
            {open ? (
              <div className="grid gap-3 border-t border-separator-border py-3 sm:grid-cols-2">
                <Field
                  label={t('ap.displayName')}
                  value={model.name}
                  onChange={(name) => update(model.id, { name })}
                />
                <ContextWindowField
                  value={model.contextWindow}
                  onChange={(contextWindow) => update(model.id, { contextWindow })}
                />
                <Field
                  label={t('ap.maxTokens')}
                  value={model.maxTokens}
                  onChange={(maxTokens) => update(model.id, { maxTokens })}
                />
                <InputTypesField
                  value={model.imageInput}
                  onChange={(imageInput) => update(model.id, { imageInput })}
                />
                {editsModelCost(agent) ? (
                  <CostFields value={model.cost} onChange={(cost) => update(model.id, { cost })} />
                ) : null}
                <div className="sm:col-span-2">
                  <Switch
                    size="sm"
                    isSelected={model.reasoning}
                    onChange={(reasoning) =>
                      update(model.id, {
                        reasoning,
                        efforts:
                          reasoning && !model.efforts.length ? defaultEfforts(agent) : model.efforts,
                      })
                    }
                  >
                    {t('ap.reasoning')}
                  </Switch>
                </div>
                {model.reasoning && editsModelEfforts(agent) ? (
                  <div className="sm:col-span-2">
                    <p className="mb-1.5 text-caption-1-regular text-text-secondary">{t('ap.efforts')}</p>
                    <ButtonGroup size="small" aria-label={t('ap.efforts')} className="max-w-full">
                      {levels.map((level) => {
                        const enabled = model.efforts.includes(level);
                        return (
                          <ButtonGroupItem
                            key={level}
                            size="small"
                            selected={enabled}
                            aria-pressed={enabled}
                            className={cx(enabled ? 'bg-badge-new-background text-badge-new-text hover:bg-badge-new-background' : 'text-text-secondary')}
                            onClick={() =>
                              update(model.id, {
                                efforts: enabled
                                  ? model.efforts.filter((item) => item !== level)
                                  : [...model.efforts, level],
                              })
                            }
                          >
                            {level}
                          </ButtonGroupItem>
                        );
                      })}
                    </ButtonGroup>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
