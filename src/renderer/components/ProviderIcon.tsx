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
import { IconRobot2Fill, IconRobot2Line } from '@/components/foundations/icons/icons';
import { useId } from 'react';
import ompSvg from '@/assets/providers/omp.svg?raw';
import piColorSvg from '@/assets/providers/pi-color.svg?raw';
import { cx } from '@/utils/cx';

type Props = {
  provider?: string | null;
  className?: string;
  /** Draw the brand's own colors where there is a colored mark (Claude Code,
   * Codex, Devin, Antigravity, DeepSeek, Pi); monochrome marks take a tint. */
  colored?: boolean;
  /** Play the mark's own motion (a colored icon only; e.g. while its agent
   * works). Reduced motion keeps it still. */
  animate?: boolean;
};

/** Each mark's motion, picked to suit its shape: the Claude Code critter hops
 * on its pixel legs, the Codex cloud drifts, Antigravity levitates, the
 * DeepSeek whale swims, Devin's cells pulse, Grok's orbit turns, π waddles on
 * its two legs, OpenCode's frame breathes, the fallback robot bobs. */
type Motion = 'hop' | 'float' | 'levitate' | 'swim' | 'pulse' | 'spin' | 'waddle' | 'breathe' | 'bob';

type Brand = {
  svg: string;
  /** The brand's own colored mark. */
  colorSvg?: string;
  /** A tint for marks that only come in monochrome. */
  tint?: string;
  motion: Motion;
};

const BRANDS = {
  claude: { svg: claudeCodeSvg, colorSvg: claudeCodeColorSvg, motion: 'hop' },
  codex: { svg: codexSvg, colorSvg: codexColorSvg, motion: 'float' },
  pi: { svg: piSvg, colorSvg: piColorSvg, motion: 'waddle' },
  grok: { svg: grokSvg, tint: 'text-chart-9-active', motion: 'spin' },
  devin: { svg: devinSvg, colorSvg: devinColorSvg, motion: 'pulse' },
  opencode: { svg: opencodeSvg, tint: 'text-chart-1-active', motion: 'breathe' },
  antigravity: { svg: antigravitySvg, colorSvg: antigravityColorSvg, motion: 'levitate' },
  deepseek: { svg: deepseekSvg, colorSvg: deepseekColorSvg, motion: 'swim' },
  omp: { svg: ompSvg, tint: 'text-chart-3-active', motion: 'waddle' },
} satisfies Record<string, Brand>;

const FALLBACK_TINT = 'text-chart-4-active';

// The color files reference their gradients and masks by fixed ids
// (`…-_R_0_`); give each instance its own so a hidden copy cannot break the
// others' fills.
const SHARED_ID = /_R_0_/g;

function InlineSvg({ svg, className, motion }: { svg: string; className?: string; motion?: Motion }) {
  return (
    <span
      aria-hidden
      data-motion={motion}
      className={cx('inline-flex shrink-0 [&>svg]:block [&>svg]:size-full', motion && 'provider-motion', className)}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function brandOf(provider?: string | null): Brand | null {
  const id = provider?.trim().toLowerCase() ?? '';
  if (id === 'claude-code' || id.includes('claude')) return BRANDS.claude;
  if (id === 'codex' || id.includes('codex')) return BRANDS.codex;
  if (id === 'pi') return BRANDS.pi;
  if (id === 'grok-build' || id === 'grok') return BRANDS.grok;
  if (id === 'devin' || id === 'devin-cli' || id === 'devin_cli') return BRANDS.devin;
  if (id === 'opencode' || id === 'open-code' || id === 'open_code') return BRANDS.opencode;
  if (id === 'antigravity' || id === 'agy' || id === 'antigravity-cli') return BRANDS.antigravity;
  if (id === 'deepseek-harness' || id === 'deepseek_harness' || id === 'dsh') return BRANDS.deepseek;
  if (id === 'omp' || id === 'oh-my-pi' || id === 'oh_my_pi') return BRANDS.omp;
  return null;
}

export function ProviderIcon({ provider, className, colored = false, animate = false }: Props) {
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const brand = brandOf(provider);
  if (!colored) {
    return brand ? <InlineSvg className={className} svg={brand.svg} /> : <IconRobot2Line className={className} />;
  }
  if (!brand) {
    return (
      <span aria-hidden data-motion={animate ? 'bob' : undefined} className={cx('inline-flex shrink-0', animate && 'provider-motion', className, FALLBACK_TINT)}>
        <IconRobot2Fill className="size-full" />
      </span>
    );
  }
  return (
    <InlineSvg
      className={cx(className, brand.tint)}
      svg={brand.colorSvg ? brand.colorSvg.replace(SHARED_ID, instanceId) : brand.svg}
      motion={animate ? brand.motion : undefined}
    />
  );
}
