import type { MessageKey } from '../../i18n';

/**
 * The first-run tour's steps. A step with `targets` points at sidebar
 * controls found by their accessible names (the BoardUI sidebar rows take no
 * extra attributes); when none of them is on screen (a folded feature, the
 * collapsed rail, a closed drawer) the step is left out. Steps without
 * targets show a centred card.
 */
export type TourStep = {
  id: string;
  title: MessageKey;
  body: MessageKey;
  /** Accessible names of the sidebar controls to spotlight together. */
  targets?: readonly MessageKey[];
};

export const TOUR_STEPS: readonly TourStep[] = [
  { id: 'welcome', title: 'tour.welcome.title', body: 'tour.welcome.body' },
  { id: 'connect', title: 'tour.connect.title', body: 'tour.connect.body', targets: ['app.settings'] },
  { id: 'workspace', title: 'tour.workspace.title', body: 'tour.workspace.body', targets: ['sidebar.newWorkspace'] },
  { id: 'conversation', title: 'tour.conversation.title', body: 'tour.conversation.body', targets: ['sidebar.newConversation'] },
  { id: 'tools', title: 'tour.tools.title', body: 'tour.tools.body', targets: ['sidebar.terminal', 'sidebar.kanban'] },
  { id: 'search', title: 'tour.search.title', body: 'tour.search.body', targets: ['sidebar.quickSearch'] },
  { id: 'done', title: 'tour.done.title', body: 'tour.done.body' },
];

/** The on-screen sidebar controls named `labels`. */
export function findTourTargets(labels: readonly string[]): Element[] {
  const sidebar = document.querySelector('[data-tour="sidebar"]');
  if (!sidebar) return [];
  return labels.flatMap((label) => {
    const element = sidebar.querySelector(`[aria-label="${CSS.escape(label)}"]`);
    // Not `[inert]`: the tour's own modal makes the whole page inert. A
    // closed drawer is transparent, which `checkVisibility` sees.
    if (!element) return [];
    if (typeof element.checkVisibility === 'function' && !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    const rect = element.getBoundingClientRect();
    const onScreen = rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
    return rect.width > 0 && rect.height > 0 && onScreen ? [element] : [];
  });
}
