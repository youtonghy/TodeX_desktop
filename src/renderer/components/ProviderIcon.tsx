import antigravitySvg from '@lobehub/icons-static-svg/icons/antigravity.svg?raw';
import antigravityColorSvg from '@lobehub/icons-static-svg/icons/antigravity-color.svg?raw';
import claudeCodeSvg from '@lobehub/icons-static-svg/icons/claudecode.svg?raw';
import claudeCodeColorSvg from '@lobehub/icons-static-svg/icons/claudecode-color.svg?raw';
import codexSvg from '@lobehub/icons-static-svg/icons/codex.svg?raw';
import codexColorSvg from '@lobehub/icons-static-svg/icons/codex-color.svg?raw';
import deepseekSvg from '@lobehub/icons-static-svg/icons/deepseek.svg?raw';
import deepseekColorSvg from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw';
import devinSvg from '@lobehub/icons-static-svg/icons/devin.svg?raw';
import devinColorSvg from '@lobehub/icons-static-svg/icons/devin-color.svg?raw';
import grokSvg from '@lobehub/icons-static-svg/icons/grok.svg?raw';
import opencodeSvg from '@lobehub/icons-static-svg/icons/opencode.svg?raw';
import piSvg from '@lobehub/icons-static-svg/icons/pi.svg?raw';
import { RiRobot2Line } from '@remixicon/react';
import { useId } from 'react';
import ompSvg from '@/assets/providers/omp.svg?raw';
import { cx } from '@/utils/cx';

type Props = {
  provider?: string | null;
  className?: string;
  /** Draw the brand's own colors where the icon set has them (Claude Code,
   * Codex, Devin, Antigravity, DeepSeek); the rest stay monochrome. */
  colored?: boolean;
};

const COLOR_SVGS: Record<string, string> = {
  [claudeCodeSvg]: claudeCodeColorSvg,
  [codexSvg]: codexColorSvg,
  [devinSvg]: devinColorSvg,
  [antigravitySvg]: antigravityColorSvg,
  [deepseekSvg]: deepseekColorSvg,
};

// The color files reference their gradients and masks by fixed ids
// (`…-_R_0_`); give each instance its own so a hidden copy cannot break the
// others' fills.
const SHARED_ID = /_R_0_/g;

function InlineSvg({ svg, className }: { svg: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx('inline-flex shrink-0 [&>svg]:block [&>svg]:size-full', className)}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function brandSvg(provider?: string | null): string | null {
  const id = provider?.trim().toLowerCase() ?? '';
  if (id === 'claude-code' || id.includes('claude')) return claudeCodeSvg;
  if (id === 'codex' || id.includes('codex')) return codexSvg;
  if (id === 'pi') return piSvg;
  if (id === 'grok-build' || id === 'grok') return grokSvg;
  if (id === 'devin' || id === 'devin-cli' || id === 'devin_cli') return devinSvg;
  if (id === 'opencode' || id === 'open-code' || id === 'open_code') return opencodeSvg;
  if (id === 'antigravity' || id === 'agy' || id === 'antigravity-cli') return antigravitySvg;
  if (id === 'deepseek-harness' || id === 'deepseek_harness' || id === 'dsh') return deepseekSvg;
  if (id === 'omp' || id === 'oh-my-pi' || id === 'oh_my_pi') return ompSvg;
  return null;
}

export function ProviderIcon({ provider, className, colored = false }: Props) {
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const svg = brandSvg(provider);
  if (svg) {
    const colorSvg = colored ? COLOR_SVGS[svg] : undefined;
    return <InlineSvg className={className} svg={colorSvg ? colorSvg.replace(SHARED_ID, instanceId) : svg} />;
  }
  return <RiRobot2Line className={className} />;
}
