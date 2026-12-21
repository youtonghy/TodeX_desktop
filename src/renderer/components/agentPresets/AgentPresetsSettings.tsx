import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconAddLine, IconDeleteBinLine, IconEdit2Line, IconUserStarLine } from '@/components/foundations/icons/icons';
import type { AgentCallingSettings, AgentPreset, AgentPresetInput, ProviderDescriptor, V2ApiClient } from '@todex/protocol/v2';
import { AGENT_PRESET_LIMITS, agentPresetsStoreAvatars, providerDisplayName } from '@todex/protocol/v2';
import { ConnectionError } from '@todex/protocol/connectionError';
import { Button } from '@/components/base/buttons/button';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/components/base/table/table';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { IconAction } from '@/components/ui/icon-action';
import { ConfirmDialog } from '@/components/ui/modal';
import { toast } from '@/components/ui/toast-store';
import { useT, type MessageKey } from '../../i18n';
import { backendApi, reasoningEffortLabel } from '../../session/helpers';
import { usePanelBackend, type PanelBackend } from '../../session/panelBackend';
import type { AgentPresetsSession } from '../../session/sessionTypes';
import { scopeAllowsAgent } from '../agentCalling/AgentScopeSettings';
import { ProviderIcon } from '../ProviderIcon';
import { BackendScopeRow } from '../settings/BackendScopeRow';
import { SettingsCard, SettingsGroup, SettingsNote } from '../settings/SettingsRows';
import { AgentAvatar } from '@/components/application/agent-avatar/agent-avatar';
import { presetAvatar } from '../../session/agentPresetAvatar';
import { AgentPresetEditor } from './AgentPresetEditor';

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; preset: AgentPreset }
  | { kind: 'delete'; preset: AgentPreset };

function errorMessage(error: unknown): string | undefined {
  if (error instanceof ConnectionError) return error.userMessage || error.message;
  return error instanceof Error ? error.message : undefined;
}

/** Why a preset's locked agent or model would not run now, or null. */
export function agentPresetWarning(
  preset: Pick<AgentPreset, 'agent' | 'model'>,
  providers: ProviderDescriptor[],
  calling: AgentCallingSettings | null | undefined,
): MessageKey | null {
  if (!preset.agent) return null;
  if (!providers.find(item => item.id === preset.agent)?.available) return 'agentPresets.agentUnavailable';
  if (!calling) return null;
  if (!scopeAllowsAgent(calling.scope, preset.agent)) return 'agentPresets.agentOutOfScope';
  const models = calling.scope.models[preset.agent];
  if (preset.model && models && !models.includes(preset.model)) return 'agentPresets.modelOutOfScope';
  return null;
}

/**
 * Settings → Agent presets for the picked backend: sub-agents any agent
 * session can launch through Agent Calling's `agent_run`. A preset's set
 * agent, model and effort are locked against the caller; empty ones are left
 * to it.
 */
export function AgentPresetsSettings({ session, onOpenAgentCalling }: {
  session: AgentPresetsSession;
  /** Shows Settings → Agent Calling, where the MCP entry is turned on. */
  onOpenAgentCalling: () => void;
}) {
  const backend = usePanelBackend(session);
  return (
    <div className="flex flex-col gap-6">
      <BackendScopeRow session={session} backend={backend} />
      <BackendAgentPresets key={backend.backendId} session={session} backend={backend} onOpenAgentCalling={onOpenAgentCalling} />
    </div>
  );
}

function BackendAgentPresets({ session, backend, onOpenAgentCalling }: {
  session: AgentPresetsSession;
  backend: PanelBackend;
  onOpenAgentCalling: () => void;
}) {
  const transport = backend.settings;
  const api = useMemo(
    () => backendApi(transport),
    [transport.deviceSecret, transport.encryptionProtocol, transport.encryptionPublicKey, transport.transportVerified, transport.serverUrl],
  );
  return (
    <AgentPresetsSection
      api={api}
      providers={backend.providers}
      workspace={session.activeWorkspace?.path ?? ''}
      modelCatalog={session.modelCatalog}
      onOpenAgentCalling={onOpenAgentCalling}
    />
  );
}

/** The presets of one backend: list, create, edit, delete. */
export function AgentPresetsSection({ api, providers, workspace, modelCatalog, onOpenAgentCalling }: {
  api: V2ApiClient;
  providers: ProviderDescriptor[];
  /** Workspace whose live model lists the form reads. */
  workspace: string;
  modelCatalog: AgentPresetsSession['modelCatalog'];
  onOpenAgentCalling: () => void;
}) {
  const t = useT();
  // `null`: the backend predates Agent presets.
  const [presets, setPresets] = useState<AgentPreset[] | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  // `null`: unknown (old backend or a failed read); then no scope warnings.
  const [calling, setCalling] = useState<AgentCallingSettings | null | undefined>(undefined);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [deleting, setDeleting] = useState(false);
  const presetsRef = useRef<AgentPreset[]>([]);
  presetsRef.current = presets ?? [];
  const close = () => setDialog(null);

  const refresh = useCallback(async () => {
    try {
      setPresets((await api.listAgentPresets()).presets);
      setLoadError('');
    } catch (error) {
      if (error instanceof ConnectionError && error.httpStatus === 404) setPresets(null);
      else setLoadError(errorMessage(error) ?? t('agentPresets.readFailed'));
    }
  }, [api, t]);
  useEffect(() => {
    setPresets(undefined);
    void refresh();
    api.getAgentCalling().then(setCalling, () => setCalling(null));
  }, [api, refresh]);

  // Whether the backend stores avatars; unknown until it lists a preset.
  const storesAvatars = presets ? agentPresetsStoreAvatars(presets) : null;
  /** Sends `input`; a backend that turns out to predate avatars (unknown
   * while it had no presets) gets it again without the avatar. */
  const withAvatarFallback = async <T,>(input: AgentPresetInput, send: (input: AgentPresetInput) => Promise<T>): Promise<T> => {
    try {
      return await send(input);
    } catch (error) {
      if (storesAvatars !== null || !input.avatar || !(error instanceof ConnectionError) || error.httpStatus !== 400) throw error;
      const { avatar: _avatar, ...rest } = input;
      return send(rest);
    }
  };
  const create = async (input: AgentPresetInput) => {
    const created = await withAvatarFallback(input, next => api.createAgentPreset(next));
    setPresets(current => [...(current ?? []).filter(item => item.id !== created.id), created]);
    close();
  };
  const update = async (id: string, input: AgentPresetInput) => {
    // A conflict reloads the list, so saving again carries the latest revision.
    const revision = presetsRef.current.find(item => item.id === id)?.revision ?? 0;
    try {
      const updated = await withAvatarFallback(input, next => api.updateAgentPreset(id, revision, next));
      setPresets(current => (current ?? []).map(item => (item.id === id ? updated : item)));
      close();
    } catch (error) {
      if (error instanceof ConnectionError && error.httpStatus === 409) {
        await refresh();
        throw new Error(t('agentPresets.staleRevision'), { cause: error });
      }
      throw error;
    }
  };
  const remove = async (preset: AgentPreset) => {
    setDeleting(true);
    try {
      await api.deleteAgentPreset(preset.id);
      setPresets(current => (current ?? []).filter(item => item.id !== preset.id));
      close();
    } catch (error) {
      toast.danger(t('agentPresets.deleteFailed'), { description: errorMessage(error) });
    } finally {
      setDeleting(false);
    }
  };

  if (presets === null) {
    return (
      <SettingsCard>
        <SettingsNote className="py-3 text-body-regular">{t('agentPresets.unsupported')}</SettingsNote>
      </SettingsCard>
    );
  }

  const agentName = (id: string) => providers.find(item => item.id === id)?.displayName || providerDisplayName(id);
  const modelName = (preset: AgentPreset) => {
    const provider = providers.find(item => item.id === preset.agent);
    return provider?.models.find(item => item.id === preset.model)?.displayName || preset.model || '';
  };
  const full = (presets?.length ?? 0) >= AGENT_PRESET_LIMITS.maxPresets;

  if (dialog?.kind === 'create' || dialog?.kind === 'edit') {
    return (
      <AgentPresetEditor
        key={dialog.kind === 'edit' ? dialog.preset.id : 'new'}
        preset={dialog.kind === 'edit' ? dialog.preset : undefined}
        presets={presets ?? []}
        api={api}
        providers={providers}
        workspace={workspace}
        modelCatalog={modelCatalog}
        storesAvatars={storesAvatars}
        onSubmit={input => (dialog.kind === 'edit' ? update(dialog.preset.id, input) : create(input))}
        onClose={close}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="px-3 text-body-2-regular text-text-secondary">{t('agentPresets.description')}</p>
      {calling && !calling.mcp.enabled ? (
        <Alert
          status="warning"
          title={t('agentPresets.mcpDisabled')}
          description={t('agentPresets.mcpDisabledHint')}
          actions={<Button size="small" variant="secondary" onClick={onOpenAgentCalling}>{t('agentPresets.openAgentCalling')}</Button>}
        />
      ) : null}
      <SettingsGroup
        label={t('agentPresets.listTitle')}
        description={full ? t('agentPresets.limitReached', { max: AGENT_PRESET_LIMITS.maxPresets }) : undefined}
        action={(
          <Button size="small" variant="secondary" leadingIcon={IconAddLine} onClick={() => setDialog({ kind: 'create' })} disabled={presets === undefined || full}>
            {t('agentPresets.create')}
          </Button>
        )}
      >
        {loadError ? (
          <SettingsCard>
            <SettingsNote tone="danger" role="alert">{t('agentPresets.readFailed')}: {loadError}</SettingsNote>
          </SettingsCard>
        ) : null}
        {presets && !presets.length ? (
          <SettingsCard className="ps-0">
            <EmptyState size="sm" icon={IconUserStarLine} title={t('agentPresets.emptyTitle')} description={t('agentPresets.emptyHint')} />
          </SettingsCard>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-border-button-default">
            <Table aria-label={t('agentPresets.listTitle')} size="sm">
              <TableHeader>
                <TableColumn id="name" isRowHeader>{t('agentPresets.colName')}</TableColumn>
                <TableColumn id="agent">{t('agentPresets.colAgent')}</TableColumn>
                <TableColumn id="model">{t('agentPresets.colModel')}</TableColumn>
                <TableColumn id="actions" aria-label={t('agentPresets.colActions')}>{''}</TableColumn>
              </TableHeader>
              <TableBody items={presets ?? []} renderEmptyState={() => <p className="py-3 text-body-2-regular text-text-secondary">{t('agentPresets.loading')}</p>}>
                {(preset) => {
                  const warning = agentPresetWarning(preset, providers, calling);
                  return (
                    <TableRow id={preset.id}>
                      <TableCell>
                        <div className="flex min-w-0 max-w-60 items-center gap-2">
                          <span className="flex size-8 shrink-0 items-center justify-center">
                            <AgentAvatar config={presetAvatar(preset)} size={32} paused label={preset.name} />
                          </span>
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate text-body-2-medium text-text-primary" title={preset.name}>{preset.name}</span>
                            {preset.description ? (
                              <span className="truncate text-caption-1-regular text-text-tertiary" title={preset.description}>{preset.description}</span>
                            ) : null}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex min-w-0 max-w-48 flex-col gap-0.5">
                          {preset.agent ? (
                            <span className="flex min-w-0 items-center gap-1.5 text-body-2-regular text-text-primary">
                              <ProviderIcon provider={preset.agent} className="size-4 shrink-0 text-foreground-icon-secondary" />
                              <span className="truncate">{agentName(preset.agent)}</span>
                            </span>
                          ) : (
                            <span className="truncate text-body-2-regular text-text-tertiary">{t('agentPresets.caller')}</span>
                          )}
                          {warning ? <span className="text-caption-1-regular text-status-yellow-text">{t(warning)}</span> : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        {preset.model ? (
                          <span className="block max-w-48 truncate text-body-2-regular text-text-primary" title={preset.model}>
                            {modelName(preset)}
                            {' · '}
                            {preset.reasoningEffort ? reasoningEffortLabel(preset.reasoningEffort) : <span className="text-text-tertiary">{t('agentPresets.effortUnset')}</span>}
                          </span>
                        ) : (
                          <span className="text-body-2-regular text-text-tertiary">{t('agentPresets.caller')}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-0.5">
                          <IconAction size="sm" icon={IconEdit2Line} tooltip aria-label={t('agentPresets.edit', { name: preset.name })} onClick={() => setDialog({ kind: 'edit', preset })} />
                          <IconAction size="sm" icon={IconDeleteBinLine} tooltip aria-label={t('agentPresets.delete', { name: preset.name })} onClick={() => setDialog({ kind: 'delete', preset })} />
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                }}
              </TableBody>
            </Table>
          </div>
        )}
      </SettingsGroup>

      <ConfirmDialog
        isOpen={dialog?.kind === 'delete'}
        onOpenChange={(open) => { if (!open && !deleting) close(); }}
        title={t('agentPresets.deleteTitle')}
        description={dialog?.kind === 'delete' ? t('agentPresets.deleteConfirm', { name: dialog.preset.name }) : undefined}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        isPending={deleting}
        onConfirm={() => { if (dialog?.kind === 'delete') void remove(dialog.preset); }}
      />
    </div>
  );
}
