import { useCallback, useEffect, useRef, useState } from 'react';
import type { PermissionMode, PromptAfterPlan, PromptReplan, PromptSkillRef, ProviderDescriptor, ProviderModelDescriptor, SkillCatalogDescriptor } from '@todex/protocol/v2';
import { loadJson, saveJson } from '../lib/storage';
import { platform } from '../platform';

/**
 * Smart work mode (Claude Code and Pi): a conversation plans first with one
 * model, then, once the user approves the plan, the backend switches it to
 * implement with another model and the provider's execution permission mode
 * (the prompt's `afterPlan`, reported back as a `plan_handoff` provider
 * notice). During execution it plans again when a message attaches the
 * configured plan skill ([`smartPromptPhase`]) or, with Claude Code, when the
 * agent enters Plan mode on its own (the prompt's `replan`, reported back as
 * a `plan_reentered` notice). Smart is one-shot: once an execution turn
 * completes, the conversation goes back to the implement work mode
 * ([`smartRunFinished`]); choosing Smart again starts over with a plan. One
 * configuration per provider and device.
 */

export type SmartPhase = 'plan' | 'execute';

export type SmartStage = { model: string; reasoningEffort: string | null };

/** The agents smart work mode runs on, in settings order. */
export const SMART_WORK_MODE_PROVIDERS = ['claude-code', 'pi'] as const;
export type SmartWorkModeProvider = typeof SMART_WORK_MODE_PROVIDERS[number];

/** Permission mode each agent executes with; fixed, there is no per-config
 * choice. Pi has no approvals of its own, so full access is all it offers. */
export const SMART_EXECUTE_PERMISSIONS: Record<SmartWorkModeProvider, PermissionMode> = {
  'claude-code': 'auto',
  pi: 'full-access',
};

/** One provider's stages. An empty model is the provider's default model. */
export type SmartStages = {
  /** `skill`: name of a skill of this provider attached to plan prompts; empty for none. */
  plan: SmartStage & { skill: string };
  execute: SmartStage;
};

/** Claude Code's stages stay at the top level, where they were stored before
 * other providers were supported. */
export type SmartWorkModeConfig = SmartStages & { pi: SmartStages };

export const DEFAULT_SMART_WORK_MODE: SmartWorkModeConfig = {
  plan: { model: 'claude-fable-5-2', reasoningEffort: 'medium', skill: '' },
  execute: { model: 'claude-opus-5-5', reasoningEffort: 'medium' },
  // Pi's models depend on the accounts it is signed in to.
  pi: {
    plan: { model: '', reasoningEffort: null, skill: '' },
    execute: { model: '', reasoningEffort: null },
  },
};

export function isSmartWorkModeProvider(provider: string | undefined): provider is SmartWorkModeProvider {
  return (SMART_WORK_MODE_PROVIDERS as readonly (string | undefined)[]).includes(provider);
}

export function smartStages(config: SmartWorkModeConfig, provider: SmartWorkModeProvider): SmartStages {
  return provider === 'claude-code' ? { plan: config.plan, execute: config.execute } : config[provider];
}

/** `config` with one provider's stages replaced. */
export function withSmartStages(config: SmartWorkModeConfig, provider: SmartWorkModeProvider, stages: SmartStages): SmartWorkModeConfig {
  return provider === 'claude-code' ? { ...config, ...stages } : { ...config, [provider]: stages };
}

const STORAGE_KEY = `${platform.storagePrefix}.smartWorkMode.v1`;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function normalizeStage(value: unknown, fallback: SmartStage): SmartStage {
  const record = recordOf(value);
  const model = text(record.model) || fallback.model;
  // An explicit null keeps the provider's own default effort.
  const reasoningEffort = record.reasoningEffort === null ? null : text(record.reasoningEffort) || fallback.reasoningEffort;
  return { model, reasoningEffort };
}

function normalizeStages(value: unknown, fallback: SmartStages): SmartStages {
  const record = recordOf(value);
  return {
    plan: { ...normalizeStage(record.plan, fallback.plan), skill: text(recordOf(record.plan).skill) },
    execute: normalizeStage(record.execute, fallback.execute),
  };
}

/** Reads a stored configuration; anything malformed falls back to the defaults. */
export function normalizeSmartWorkModeConfig(value: unknown): SmartWorkModeConfig {
  return {
    ...normalizeStages(value, DEFAULT_SMART_WORK_MODE),
    pi: normalizeStages(recordOf(value).pi, DEFAULT_SMART_WORK_MODE.pi),
  };
}

/** Smart work mode needs a supported agent with Plan mode and the permission
 * mode it executes with. */
export function smartWorkModeAvailable(
  provider: string | undefined,
  config: ProviderDescriptor['capabilities']['permissionConfig'] | undefined,
): provider is SmartWorkModeProvider {
  return isSmartWorkModeProvider(provider) && config?.supportsPlan === true
    && config.modes?.includes(SMART_EXECUTE_PERMISSIONS[provider]) === true;
}

/** The stage's model and effort, checked against the provider's model list:
 * a model the list lacks (or none) falls back to the provider default, and an
 * effort the model does not support to its default. With no list, the stage is
 * used as configured, so its model may stay empty. */
export function resolveSmartStage(stage: SmartStage, models: readonly ProviderModelDescriptor[]): SmartStage {
  if (models.length === 0) return { model: stage.model, reasoningEffort: stage.reasoningEffort };
  const descriptor = models.find((item) => item.id === stage.model)
    ?? models.find((item) => item.isDefault)
    ?? models[0];
  const efforts = descriptor.supportedReasoningEfforts ?? [];
  const reasoningEffort = stage.reasoningEffort && (efforts.length === 0 || efforts.includes(stage.reasoningEffort))
    ? stage.reasoningEffort
    : stage.reasoningEffort === null ? null : descriptor.defaultReasoningEffort ?? null;
  return { model: descriptor.id, reasoningEffort };
}

export type SmartPromptFields = {
  workMode: 'plan' | 'implement';
  model: string;
  reasoningEffort: string | null;
  /** Execute phase only; plan prompts keep the conversation's mode. */
  permissionMode?: PermissionMode;
  afterPlan?: PromptAfterPlan;
  /** Execute phase only: the plan model the agent switches to if it enters
   * Plan mode on its own; sent when the backend supports it. */
  replan?: PromptReplan;
  /** The configured plan skill, when the catalog lists it. */
  skill?: PromptSkillRef;
  /** The configured plan skill name the catalog did not list. */
  missingSkill?: string;
};

/** The phase a smart conversation's next prompt runs in: during execution,
 * a message that attaches the configured plan skill starts a new plan. */
export function smartPromptPhase(
  config: SmartStages,
  phase: SmartPhase,
  attachedSkills: readonly { name: string }[],
): SmartPhase {
  const planSkill = config.plan.skill;
  return phase === 'execute' && planSkill && attachedSkills.some((skill) => skill.name === planSkill) ? 'plan' : phase;
}

/** Whether a `turn.completed` at `sequence` ends a smart conversation's run,
 * sending it back to the implement work mode: the conversation is executing,
 * the completion is newer than the last time its phase was set (so replayed
 * history never undoes a later manual choice), and the turn did not only
 * approve a plan whose execution starts with the next message
 * (`deferredHandoff`, a `plan_handoff` applied `next_turn`). */
export function smartRunFinished(
  record: { mode?: string; smartPhase?: SmartPhase; smartPhaseSequence?: number },
  sequence: number,
  deferredHandoff: boolean,
): boolean {
  return record.mode === 'smart' && record.smartPhase === 'execute'
    && sequence > (record.smartPhaseSequence ?? 0) && !deferredHandoff;
}

/** How a smart conversation's next prompt runs in `phase`, or null while a
 * stage has no model (none configured and no model list to take the default
 * from). `supportsReplan`: the backend takes `replan` on execute prompts. */
export function smartPromptFields(
  config: SmartStages,
  executePermission: PermissionMode,
  phase: SmartPhase,
  models: readonly ProviderModelDescriptor[],
  skills: readonly SkillCatalogDescriptor[] | undefined,
  supportsReplan = false,
): SmartPromptFields | null {
  const execute = resolveSmartStage(config.execute, models);
  const plan = resolveSmartStage(config.plan, models);
  if (!execute.model || !plan.model) return null;
  if (phase === 'execute') {
    return {
      workMode: 'implement',
      ...execute,
      permissionMode: executePermission,
      ...(supportsReplan ? { replan: { model: plan.model, reasoningEffort: plan.reasoningEffort } } : {}),
    };
  }
  const skillName = config.plan.skill;
  const skill = skillName
    ? skills?.find((item) => item.name === skillName && item.valid && item.active)
      ?? skills?.find((item) => item.name === skillName && item.valid)
    : undefined;
  return {
    workMode: 'plan',
    ...plan,
    afterPlan: { model: execute.model, reasoningEffort: execute.reasoningEffort, permissionMode: executePermission },
    ...(skill ? { skill: { resourceId: skill.resourceId, name: skill.name } } : {}),
    ...(skillName && !skill ? { missingSkill: skillName } : {}),
  };
}

/** The device's smart work mode configuration, loaded from and saved to local storage. */
export function useSmartWorkMode() {
  const [smartWorkMode, setConfig] = useState<SmartWorkModeConfig>(DEFAULT_SMART_WORK_MODE);
  const [smartWorkModeHydrated, setHydrated] = useState(false);
  const changedRef = useRef(false);
  const savesRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    void loadJson<unknown>(STORAGE_KEY, null).then((value) => {
      if (!cancelled && !changedRef.current && value != null) setConfig(normalizeSmartWorkModeConfig(value));
    }).catch(() => {
      // Keep the defaults when local storage is unavailable.
    }).finally(() => { if (!cancelled) setHydrated(true); });
    return () => { cancelled = true; };
  }, []);

  const setSmartWorkMode = useCallback((value: SmartWorkModeConfig) => {
    const next = normalizeSmartWorkModeConfig(value);
    changedRef.current = true;
    setConfig(next);
    // Serialize quick edits so the final configuration also wins on disk.
    savesRef.current = savesRef.current.then(() => saveJson(STORAGE_KEY, next)).catch((error) => {
      console.error('Failed to save the smart work mode configuration', error);
    });
  }, []);

  return { smartWorkMode, setSmartWorkMode, smartWorkModeHydrated };
}
