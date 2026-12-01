import {
  IconAppsFill,
  IconAppsLine,
  IconBook2Fill,
  IconBook2Line,
  IconBracesFill,
  IconBracesLine,
  IconBriefcase4Fill,
  IconBriefcase4Line,
  IconBugFill,
  IconBugLine,
  IconCloudFill,
  IconCloudLine,
  IconCodeFill,
  IconCodeLine,
  IconDatabase2Fill,
  IconDatabase2Line,
  IconFlaskFill,
  IconFlaskLine,
  IconFolder3Fill,
  IconFolder3Line,
  IconFolderOpenFill,
  IconFolderOpenLine,
  IconGamepadFill,
  IconGamepadLine,
  IconGitBranchFill,
  IconGitBranchLine,
  IconGlobalFill,
  IconGlobalLine,
  IconPaletteFill,
  IconPaletteLine,
  IconRobot2Fill,
  IconRobot2Line,
  IconRocketFill,
  IconRocketLine,
  IconServerFill,
  IconServerLine,
  IconStarFill,
  IconStarLine,
  IconTerminalBoxFill,
  IconTerminalBoxLine,
  IconToolsFill,
  IconToolsLine,
} from '@/components/foundations/icons/icons';

// Semantic keys stored on WorkspaceRecord.icon so every client (desktop, web,
// mobile) can map them to its own icon set. The colored sidebar icon style
// draws the filled variant, tinted.
export const WORKSPACE_ICON_CHOICES = [
  { key: 'folder', Icon: IconFolder3Line, FilledIcon: IconFolder3Fill },
  { key: 'folder-open', Icon: IconFolderOpenLine, FilledIcon: IconFolderOpenFill },
  { key: 'code', Icon: IconCodeLine, FilledIcon: IconCodeFill },
  { key: 'braces', Icon: IconBracesLine, FilledIcon: IconBracesFill },
  { key: 'terminal', Icon: IconTerminalBoxLine, FilledIcon: IconTerminalBoxFill },
  { key: 'git', Icon: IconGitBranchLine, FilledIcon: IconGitBranchFill },
  { key: 'apps', Icon: IconAppsLine, FilledIcon: IconAppsFill },
  { key: 'briefcase', Icon: IconBriefcase4Line, FilledIcon: IconBriefcase4Fill },
  { key: 'rocket', Icon: IconRocketLine, FilledIcon: IconRocketFill },
  { key: 'star', Icon: IconStarLine, FilledIcon: IconStarFill },
  { key: 'flask', Icon: IconFlaskLine, FilledIcon: IconFlaskFill },
  { key: 'bug', Icon: IconBugLine, FilledIcon: IconBugFill },
  { key: 'book', Icon: IconBook2Line, FilledIcon: IconBook2Fill },
  { key: 'cloud', Icon: IconCloudLine, FilledIcon: IconCloudFill },
  { key: 'database', Icon: IconDatabase2Line, FilledIcon: IconDatabase2Fill },
  { key: 'globe', Icon: IconGlobalLine, FilledIcon: IconGlobalFill },
  { key: 'tools', Icon: IconToolsLine, FilledIcon: IconToolsFill },
  { key: 'gamepad', Icon: IconGamepadLine, FilledIcon: IconGamepadFill },
  { key: 'robot', Icon: IconRobot2Line, FilledIcon: IconRobot2Fill },
  { key: 'palette', Icon: IconPaletteLine, FilledIcon: IconPaletteFill },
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
