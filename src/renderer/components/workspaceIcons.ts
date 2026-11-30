import {
  RiAppsFill,
  RiBook2Fill,
  RiBracesFill,
  RiBriefcase4Fill,
  RiBugFill,
  RiCloudFill,
  RiCodeFill,
  RiDatabase2Fill,
  RiFlaskFill,
  RiFolder3Fill,
  RiFolderOpenFill,
  RiGamepadFill,
  RiGitBranchFill,
  RiGlobalFill,
  RiPaletteFill,
  RiRobot2Fill,
  RiRocketFill,
  RiServerFill,
  RiStarFill,
  RiTerminalBoxFill,
  RiToolsFill,
} from '@remixicon/react';

// Semantic keys stored on WorkspaceRecord.icon so every client (desktop, web,
// mobile) can map them to its own icon set. The sidebar draws them filled and
// tinted, matching the colored agent marks in its conversation rows.
export const WORKSPACE_ICON_CHOICES = [
  { key: 'folder', Icon: RiFolder3Fill },
  { key: 'folder-open', Icon: RiFolderOpenFill },
  { key: 'code', Icon: RiCodeFill },
  { key: 'braces', Icon: RiBracesFill },
  { key: 'terminal', Icon: RiTerminalBoxFill },
  { key: 'git', Icon: RiGitBranchFill },
  { key: 'apps', Icon: RiAppsFill },
  { key: 'briefcase', Icon: RiBriefcase4Fill },
  { key: 'rocket', Icon: RiRocketFill },
  { key: 'star', Icon: RiStarFill },
  { key: 'flask', Icon: RiFlaskFill },
  { key: 'bug', Icon: RiBugFill },
  { key: 'book', Icon: RiBook2Fill },
  { key: 'cloud', Icon: RiCloudFill },
  { key: 'database', Icon: RiDatabase2Fill },
  { key: 'globe', Icon: RiGlobalFill },
  { key: 'tools', Icon: RiToolsFill },
  { key: 'gamepad', Icon: RiGamepadFill },
  { key: 'robot', Icon: RiRobot2Fill },
  { key: 'palette', Icon: RiPaletteFill },
] as const;

/** A workspace glyph's tint when the user picked no color of their own. */
export const WORKSPACE_ICON_TINT = 'text-chart-4-active';
/** Workspace group (folder) glyphs. */
export const WORKSPACE_GROUP_TINT = 'text-chart-8-active';

export function workspaceIconComponent(icon?: string) {
  return WORKSPACE_ICON_CHOICES.find((choice) => choice.key === icon)?.Icon ?? RiFolder3Fill;
}

/* Workspace status rings: five stroke-matched treatments drawn as SVG
   overlays so caps, gaps, and dots share the icon's ~1.5px stroke. 'orbit'
   is the default; any unknown key resolves to it. */
export const WORKSPACE_RING_STYLES = [
  { key: 'orbit', labelKey: 'sidebar.ringOrbit' },
  { key: 'pulse', labelKey: 'sidebar.ringPulse' },
  { key: 'ellipsis', labelKey: 'sidebar.ringEllipsis' },
  { key: 'beads', labelKey: 'sidebar.ringBeads' },
  { key: 'arc', labelKey: 'sidebar.ringArc' },
] as const;

export type WorkspaceStatusKind = 'working' | 'issue' | 'unread';

/** Ring colors: running (emerald), needs attention (yellow), unread (accent),
 * one step stronger than the sidebar's status dots so thin strokes read. */
export const WORKSPACE_STATUS_TEXT: Record<WorkspaceStatusKind, string> = {
  working: 'text-chart-7-active',
  issue: 'text-chart-8-active',
  unread: 'text-accent-500',
};

export function ringStyleKey(style?: string) {
  return WORKSPACE_RING_STYLES.some((choice) => choice.key === style) ? (style as (typeof WORKSPACE_RING_STYLES)[number]['key']) : 'orbit';
}
