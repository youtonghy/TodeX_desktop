import {
  RiAppsFill,
  RiAppsLine,
  RiBook2Fill,
  RiBook2Line,
  RiBracesFill,
  RiBracesLine,
  RiBriefcase4Fill,
  RiBriefcase4Line,
  RiBugFill,
  RiBugLine,
  RiCloudFill,
  RiCloudLine,
  RiCodeFill,
  RiCodeLine,
  RiDatabase2Fill,
  RiDatabase2Line,
  RiFlaskFill,
  RiFlaskLine,
  RiFolder3Fill,
  RiFolder3Line,
  RiFolderOpenFill,
  RiFolderOpenLine,
  RiGamepadFill,
  RiGamepadLine,
  RiGitBranchFill,
  RiGitBranchLine,
  RiGlobalFill,
  RiGlobalLine,
  RiPaletteFill,
  RiPaletteLine,
  RiRobot2Fill,
  RiRobot2Line,
  RiRocketFill,
  RiRocketLine,
  RiServerFill,
  RiServerLine,
  RiStarFill,
  RiStarLine,
  RiTerminalBoxFill,
  RiTerminalBoxLine,
  RiToolsFill,
  RiToolsLine,
} from '@remixicon/react';

// Semantic keys stored on WorkspaceRecord.icon so every client (desktop, web,
// mobile) can map them to its own icon set. The colored sidebar icon style
// draws the filled variant, tinted.
export const WORKSPACE_ICON_CHOICES = [
  { key: 'folder', Icon: RiFolder3Line, FilledIcon: RiFolder3Fill },
  { key: 'folder-open', Icon: RiFolderOpenLine, FilledIcon: RiFolderOpenFill },
  { key: 'code', Icon: RiCodeLine, FilledIcon: RiCodeFill },
  { key: 'braces', Icon: RiBracesLine, FilledIcon: RiBracesFill },
  { key: 'terminal', Icon: RiTerminalBoxLine, FilledIcon: RiTerminalBoxFill },
  { key: 'git', Icon: RiGitBranchLine, FilledIcon: RiGitBranchFill },
  { key: 'apps', Icon: RiAppsLine, FilledIcon: RiAppsFill },
  { key: 'briefcase', Icon: RiBriefcase4Line, FilledIcon: RiBriefcase4Fill },
  { key: 'rocket', Icon: RiRocketLine, FilledIcon: RiRocketFill },
  { key: 'star', Icon: RiStarLine, FilledIcon: RiStarFill },
  { key: 'flask', Icon: RiFlaskLine, FilledIcon: RiFlaskFill },
  { key: 'bug', Icon: RiBugLine, FilledIcon: RiBugFill },
  { key: 'book', Icon: RiBook2Line, FilledIcon: RiBook2Fill },
  { key: 'cloud', Icon: RiCloudLine, FilledIcon: RiCloudFill },
  { key: 'database', Icon: RiDatabase2Line, FilledIcon: RiDatabase2Fill },
  { key: 'globe', Icon: RiGlobalLine, FilledIcon: RiGlobalFill },
  { key: 'tools', Icon: RiToolsLine, FilledIcon: RiToolsFill },
  { key: 'gamepad', Icon: RiGamepadLine, FilledIcon: RiGamepadFill },
  { key: 'robot', Icon: RiRobot2Line, FilledIcon: RiRobot2Fill },
  { key: 'palette', Icon: RiPaletteLine, FilledIcon: RiPaletteFill },
] as const;

/** A workspace glyph's tint in the colored icon style when the user picked no
 * color of their own. */
export const WORKSPACE_ICON_TINT = 'text-chart-4-active';
/** Workspace group (folder) glyphs. */
export const WORKSPACE_GROUP_TINT = 'text-chart-8-active';

export function workspaceIconComponent(icon?: string, filled = false) {
  const choice = WORKSPACE_ICON_CHOICES.find((item) => item.key === icon) ?? WORKSPACE_ICON_CHOICES[0];
  return filled ? choice.FilledIcon : choice.Icon;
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
