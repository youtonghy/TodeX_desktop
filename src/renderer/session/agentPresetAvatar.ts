import type { AgentPreset } from '@todex/protocol/v2';
import { FOLD_CONFIG, FOLD_SHAPES, parsePreset, type AvatarConfig } from '@/components/application/agent-avatar/model';

/** Faces a generated avatar picks from: friendly ones only. */
const DEFAULT_EYES: readonly AvatarConfig['eyes'][] = ['neutral', 'happy', 'curious', 'focused', 'calm', 'thinking'];

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/** A stable avatar for a preset that has none yet, derived from its id. */
export function generatedPresetAvatar(seed: string): AvatarConfig {
  const value = hash(seed);
  return {
    ...FOLD_CONFIG,
    foldShape: FOLD_SHAPES[value % FOLD_SHAPES.length],
    hue: (value >>> 4) % 360,
    saturation: 48 + ((value >>> 12) % 37),
    eyes: DEFAULT_EYES[(value >>> 20) % DEFAULT_EYES.length],
    seed: (value >>> 8) % 1000,
    lookAt: 'wander',
  };
}

/** A stored avatar recipe, validated; `null` when it is missing or not one
 * this client can draw. */
export function storedPresetAvatar(value: unknown): AvatarConfig | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    return parsePreset({ name: 'preset', description: '', config: value }).config;
  } catch {
    return null;
  }
}

/** The avatar a preset is drawn with: its own, or one derived from its id. */
export function presetAvatar(preset: Pick<AgentPreset, 'id' | 'avatar'>): AvatarConfig {
  return storedPresetAvatar(preset.avatar) ?? generatedPresetAvatar(preset.id);
}
