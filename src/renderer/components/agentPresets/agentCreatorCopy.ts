import type { MessageKey } from '../../i18n';

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

const EMOTIONS = ['neutral', 'happy', 'angry', 'thinking', 'shook', 'curious', 'wink', 'sleepy', 'sad', 'worried', 'skeptical', 'focused', 'excited', 'calm', 'shy', 'confused'] as const;
const SHAPES = ['slender', 'pocket', 'petal', 'flower', 'star', 'heart', 'cloud', 'diamond', 'shield'] as const;
const COLORS = ['blue', 'teal', 'violet', 'pink', 'red', 'orange', 'cyan', 'lime', 'green'] as const;

const capitalized = (word: string) => `${word[0].toUpperCase()}${word.slice(1)}`;

/**
 * Translates the English copy the BoardUI agent-creator source renders
 * (through its `TemplateCopyProvider` hook) into the app's language; copy it
 * does not know passes through unchanged.
 */
export function agentCreatorTranslator(t: Translate): (text: string) => string {
  const exact = new Map<string, string>([
    ['Name', t('agentPresets.name')],
    ['Description', t('agentPresets.descriptionLabel')],
    ['Michael Scott', t('agentPresets.namePlaceholder')],
    ['Details for the agent', t('agentPresets.descriptionPlaceholder')],
    ['Agent name', t('agentCreator.agentName')],
    ['Agent description', t('agentCreator.agentDescription')],
    ['Agent editor', t('agentCreator.editor')],
    ['Agent emotion', t('agentCreator.emotionGroup')],
    ['Avatar shape', t('agentCreator.shapeGroup')],
    ['Avatar color', t('agentCreator.colorGroup')],
    ['Custom avatar color', t('agentCreator.customColor')],
    ['Saturation and brightness', t('agentCreator.saturation')],
    ['Hue', t('agentCreator.hue')],
    ['Hex color', t('agentCreator.hex')],
    ['New agent', t('agentCreator.newAgent')],
  ]);
  for (const emotion of EMOTIONS) exact.set(capitalized(emotion), t(`agentCreator.emotion.${emotion}` as MessageKey));
  for (const shape of SHAPES) {
    const name = t(`agentCreator.shape.${shape}` as MessageKey);
    exact.set(`${capitalized(shape)} shape`, t('agentCreator.shapeOption', { shape: name }));
    exact.set(`${shape} silhouette`, t('agentCreator.silhouette', { shape: name }));
  }
  for (const color of COLORS) {
    const name = t(`agentCreator.color.${color}` as MessageKey);
    exact.set(`${capitalized(color)} avatar`, t('agentCreator.colorOption', { color: name }));
    // The swatch's tooltip is the bare hue id.
    exact.set(color, name);
  }
  const previewSuffix = ', live avatar preview';
  return (text: string) => {
    const known = exact.get(text);
    if (known !== undefined) return known;
    if (text.endsWith(previewSuffix)) {
      const name = text.slice(0, -previewSuffix.length);
      return t('agentCreator.preview', { name: exact.get(name) ?? name });
    }
    return text;
  };
}
