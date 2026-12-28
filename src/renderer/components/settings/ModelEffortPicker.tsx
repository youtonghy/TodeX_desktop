import { IconBrainLine } from '@/components/foundations/icons/icons';
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger as AriaDialogTrigger,
  Popover as AriaPopover,
} from 'react-aria-components';
import type { ProviderModelDescriptor } from '@todex/protocol/v2';
import { normalizeReasoningEffort } from '@todex/protocol/todex';
import { Button } from '@/components/base/buttons/button';
import { cx } from '@/utils/cx';
import { modelDisplayLabel, reasoningEffortLabel } from '../../session/helpers';
import type { ModelCatalog } from '../../session/sessionTypes';
import { COMPOSER_POPOVER } from '../chat/ComposerControls';
import { ModelReasoningCard } from '../ModelReasoningCard';
import { EFFORT_TEXT } from '../modelReasoning';

/** The model trigger matches a settings row select's trigger. */
const MODEL_TRIGGER = cx(
  'flex h-8 max-w-60 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5',
  'border border-border-button-default bg-background-primary-default text-body-medium text-text-primary shadow-xs',
  'transition-colors duration-150 ease hover:border-border-button-hover hover:bg-background-primary-hover',
  'outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:ring-offset-2',
  'disabled:cursor-not-allowed disabled:bg-background-primary-disabled disabled:text-text-tertiary disabled:shadow-none',
);

export type ModelEffortValue = { model: string | null; reasoningEffort: string | null };

/** Labels of the "left unset" choices; set, the model and effort may stay unset. */
export type ModelEffortUnsetLabels = {
  /** The trigger (and a line under the card) while no model is set. */
  model: string;
  /** After the model on the trigger while no effort is set. */
  effort: string;
  /** Action clearing the model (and so the effort). */
  clearModel: string;
  /** Action clearing the effort. */
  clearEffort: string;
};

/**
 * A model and its reasoning effort: a row trigger opening the composer's
 * model card. With `unset`, a null model or effort is a choice of its own
 * (shown as `unset.model` / `unset.effort`, picked with the clear actions
 * under the card): the card previews the default model until one is picked,
 * and picking a model keeps the effort unset. Without it the value is always
 * concrete and a new model starts at its default effort.
 */
export function ModelEffortPicker({
  label,
  value,
  models,
  hasMoreModels,
  isLoadingMoreModels,
  onLoadMoreModels,
  modelCatalog,
  isDisabled = false,
  unset,
  onChange,
}: {
  label: string;
  value: ModelEffortValue;
  models: ProviderModelDescriptor[];
  hasMoreModels?: boolean;
  isLoadingMoreModels?: boolean;
  onLoadMoreModels?: () => void | Promise<void>;
  modelCatalog: ModelCatalog;
  isDisabled?: boolean;
  unset?: ModelEffortUnsetLabels;
  onChange: (value: ModelEffortValue) => void;
}) {
  const model = value.model ?? '';
  // Unset, the card previews the default model; nothing is set until a model or an effort is picked.
  const cardModel = model || (unset ? (models.find((item) => item.isDefault) ?? models[0])?.id ?? '' : '');
  const descriptor = models.find((item) => item.id === model);
  const cardDescriptor = models.find((item) => item.id === cardModel);
  const efforts = cardModel ? cardDescriptor?.supportedReasoningEfforts ?? [] : [];
  const displayedEffort = value.reasoningEffort
    ?? cardDescriptor?.defaultReasoningEffort
    ?? (efforts.includes('medium') ? 'medium' : efforts[0])
    ?? null;
  // Left unset, the trigger names no effort, though the slider rests on the default.
  const shownEffort = unset && !value.reasoningEffort ? null : displayedEffort;
  const effortLevel = normalizeReasoningEffort(shownEffort) ?? undefined;
  const modelUnset = Boolean(unset) && !model;
  return (
    <AriaDialogTrigger>
      <AriaButton aria-label={label} isDisabled={isDisabled} className={MODEL_TRIGGER}>
        <IconBrainLine aria-hidden className={cx('size-4 shrink-0', effortLevel ? EFFORT_TEXT[effortLevel] : 'text-foreground-icon-secondary')} />
        <span className={cx('min-w-0 truncate', modelUnset && 'text-text-secondary')}>
          {modelUnset ? unset?.model : descriptor?.displayName || modelDisplayLabel(model, modelCatalog)}
        </span>
        {shownEffort ? (
          <span className={cx('shrink-0 text-caption-1-semibold', effortLevel ? EFFORT_TEXT[effortLevel] : 'text-text-accent')}>
            · {reasoningEffortLabel(shownEffort)}
          </span>
        ) : unset && model ? (
          <span className="shrink-0 text-caption-1-semibold text-text-secondary">· {unset.effort}</span>
        ) : null}
      </AriaButton>
      <AriaPopover placement="bottom end" offset={8} className={cx(COMPOSER_POPOVER, 'w-[min(20.5rem,calc(100vw-2rem))] overflow-hidden')}>
        <AriaDialog aria-label={label} className="outline-none">
          {({ close }) => (
            <>
              <ModelReasoningCard
                currentModel={cardModel}
                currentModelDescriptor={cardDescriptor}
                modelCatalog={modelCatalog}
                providerModels={models}
                hasMoreModels={hasMoreModels}
                isLoadingMoreModels={isLoadingMoreModels}
                onLoadMoreModels={onLoadMoreModels}
                supportedReasoningEfforts={efforts}
                currentReasoningEffort={value.reasoningEffort}
                displayedReasoningEffort={displayedEffort}
                onSelectModel={(next) => {
                  const nextDescriptor = models.find((item) => item.id === next);
                  const keep = value.reasoningEffort && nextDescriptor?.supportedReasoningEfforts.includes(value.reasoningEffort);
                  onChange({
                    model: next,
                    reasoningEffort: keep ? value.reasoningEffort : unset ? null : nextDescriptor?.defaultReasoningEffort ?? null,
                  });
                }}
                onSelectReasoningEffort={(reasoningEffort) => onChange({ model: value.model ?? (cardModel || null), reasoningEffort })}
              />
              {unset && !model ? (
                <p className="border-t border-separator-border px-3 py-2.5 text-caption-1-regular text-text-secondary">{unset.model}</p>
              ) : null}
              {unset && model ? (
                <div className="flex flex-wrap justify-end gap-2 border-t border-separator-border p-2">
                  {value.reasoningEffort ? (
                    <Button size="small" variant="ghost" onClick={() => onChange({ model: value.model, reasoningEffort: null })}>
                      {unset.clearEffort}
                    </Button>
                  ) : null}
                  <Button size="small" variant="ghost" onClick={() => { onChange({ model: null, reasoningEffort: null }); close(); }}>
                    {unset.clearModel}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </AriaDialog>
      </AriaPopover>
    </AriaDialogTrigger>
  );
}
