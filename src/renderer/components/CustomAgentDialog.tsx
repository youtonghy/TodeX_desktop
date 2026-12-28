import { useEffect, useState } from 'react';
import type { AgentCallingSettings, ProviderKind } from '@todex/protocol/v2';
import { isMentionableModel, type CustomAgentMention } from '@todex/protocol/referenceMenu';
import { Button } from '@/components/base/buttons/button';
import { Label } from '@/components/base/input/label';
import { Select, SelectItem } from '@/components/base/select/select';
import { Alert } from '@/components/ui/alert';
import { Modal } from '@/components/ui/modal';
import { useT } from '../i18n';
import type { CustomAgentDialogSession } from '../session/sessionTypes';
import { scopeAllowsAgent } from './agentCalling/AgentScopeSettings';
import { ProviderIcon } from './ProviderIcon';
import { ModelEffortPicker, type ModelEffortValue } from './settings/ModelEffortPicker';

const UNSET: ModelEffortValue = { model: null, reasoningEffort: null };

/**
 * `@agent:` › Custom…: the agent, and optionally the model and reasoning
 * effort, one message asks for. Offers what the Agent Calling scope allows;
 * a model or effort left unset is the calling agent's to choose.
 */
export function CustomAgentDialog({ isOpen, session, initialAgent, onInsert, onClose }: {
  isOpen: boolean;
  session: CustomAgentDialogSession;
  /** Preselected when it can be called: the conversation's own agent. */
  initialAgent?: string;
  onInsert: (agent: CustomAgentMention) => void;
  onClose: () => void;
}) {
  const t = useT();
  // `undefined`: loading. `null`: unknown (an old backend or a failed read);
  // nothing is narrowed then, the backend still checks the call itself.
  const [calling, setCalling] = useState<AgentCallingSettings | null | undefined>(undefined);
  const [chosen, setChosen] = useState<ProviderKind | null>(null);
  const [value, setValue] = useState<ModelEffortValue>(UNSET);

  const { fetchAgentCalling } = session;
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setCalling(undefined);
    setChosen(null);
    setValue(UNSET);
    fetchAgentCalling()
      .then((settings) => { if (active) setCalling(settings); })
      .catch((error: unknown) => {
        if (!active) return;
        console.warn('Could not read the Agent Calling settings', error);
        setCalling(null);
      });
    return () => { active = false; };
  }, [isOpen, fetchAgentCalling]);

  const loading = calling === undefined;
  const off = calling?.mcp.enabled === false;
  const agents = loading ? [] : session.v2Providers.filter((item) => item.available && (!calling || scopeAllowsAgent(calling.scope, item.id)));
  const provider = agents.find((item) => item.id === chosen) ?? agents.find((item) => item.id === initialAgent) ?? agents[0];
  const agent = provider?.id ?? null;
  const live = agent ? session.providerModels[agent] : undefined;
  const meta = agent ? session.providerModelsMeta?.[agent] : undefined;
  const allowed = agent ? calling?.scope.models[agent] : undefined;
  const models = (live?.length ? live : provider?.models ?? [])
    .filter((item) => isMentionableModel(item.id) && (!allowed || allowed.includes(item.id)));

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t('customAgent.title')}
      description={t('customAgent.description')}
      size="md"
      bodyClassName="flex flex-col gap-4"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={!agent || off} onClick={() => { if (agent) onInsert({ agent, ...value }); }}>{t('customAgent.insert')}</Button>
        </>
      )}
    >
      {off ? <Alert status="warning" title={t('agentPresets.mcpDisabled')} description={t('customAgent.callingOff')} /> : null}
      <Select
        label={t('agentPresets.agent')}
        placeholder={t(loading ? 'customAgent.loading' : 'customAgent.noAgents')}
        isDisabled={!agent || off}
        selectedKey={agent}
        onSelectionChange={(key) => {
          if (key == null || key === agent) return;
          setChosen(String(key) as ProviderKind);
          setValue(UNSET);
        }}
      >
        {agents.map((item) => (
          <SelectItem key={item.id} id={item.id} textValue={item.displayName}>
            <ProviderIcon provider={item.id} className="size-4 shrink-0 text-foreground-icon-secondary" />
            {item.displayName}
          </SelectItem>
        ))}
      </Select>
      <div className="flex items-center justify-between gap-3">
        <Label elementType="span">{t('agentPresets.modelEffort')}</Label>
        <ModelEffortPicker
          label={t('agentPresets.modelEffort')}
          value={value}
          models={models}
          hasMoreModels={Boolean(meta?.hasMore)}
          isLoadingMoreModels={Boolean(meta?.loadingMore)}
          onLoadMoreModels={agent && session.loadMoreProviderModels ? () => session.loadMoreProviderModels(agent) : undefined}
          modelCatalog={session.modelCatalog}
          isDisabled={!agent || off || !models.length}
          unset={{
            model: t('agentPresets.modelUnset'),
            effort: t('agentPresets.effortUnset'),
            clearModel: t('agentPresets.clearModel'),
            clearEffort: t('agentPresets.clearEffort'),
          }}
          onChange={(next) => setValue(next.model ? next : UNSET)}
        />
      </div>
    </Modal>
  );
}
