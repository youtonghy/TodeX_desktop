import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/base/buttons/button';
import { useDirection } from '@/components/foundations/direction/direction';
import { CoachMark } from '../ui/coach-mark';
import { DOCS_URL } from '../AppSidebar';
import { useT } from '../../i18n';
import { finishTour, markTourSeen, startTour, useTour } from '../../session/tour';
import { TOUR_STEPS, findTourTargets, type TourStep } from './tourSteps';

/** Any dialog or alert open over the app; the tour waits for it to close. */
const OTHER_DIALOG = '[role="dialog"], [role="alertdialog"]';
const START_POLL_MS = 300;

/**
 * Shows the first-run tour once per device: on the home page, after the
 * session is loaded, with no other dialog open. A returning user (a paired
 * backend) is never shown it unasked; Settings can ask
 * for it again at any time.
 */
export function AppTour({ hydrated, onHome, returningUser, onShowHome, onRevealSidebar }: {
  hydrated: boolean;
  /** The home page is the main content. */
  onHome: boolean;
  /** This device has been used before the tour existed. */
  returningUser: boolean;
  /** Brings the home page up (a tour asked for from Settings). */
  onShowHome: () => void;
  /** Opens the sidebar drawer on narrow windows so its controls can be shown. */
  onRevealSidebar: () => void;
}) {
  const tour = useTour();
  const wanted = tour.requested || tour.record.pending === true || tour.record.completedAt === undefined;
  const unasked = !tour.requested && !tour.record.pending;

  useEffect(() => {
    if (!tour.loaded || !hydrated || tour.running || !wanted) return;
    if (unasked && returningUser) {
      markTourSeen();
      return;
    }
    if (!onHome) {
      if (tour.requested) onShowHome();
      return;
    }
    const tryStart = () => {
      if (document.querySelector(OTHER_DIALOG)) return false;
      onRevealSidebar();
      startTour();
      return true;
    };
    if (tryStart()) return;
    const timer = window.setInterval(() => { if (tryStart()) window.clearInterval(timer); }, START_POLL_MS);
    return () => window.clearInterval(timer);
  }, [hydrated, onHome, onRevealSidebar, onShowHome, returningUser, tour.loaded, tour.requested, tour.running, unasked, wanted]);

  return tour.running ? <TourCard key={tour.runId} /> : null;
}

function TourCard() {
  const t = useT();
  const direction = useDirection();
  const [index, setIndex] = useState(0);
  // Re-read which steps have their controls on screen whenever the step
  // changes, and shortly after (the drawer and sidebar may still be settling).
  const [settleTick, setSettleTick] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettleTick((tick) => tick + 1), 350);
    return () => window.clearTimeout(timer);
  }, [index]);

  const step = TOUR_STEPS[index];
  const targetsOf = (entry: TourStep) => (entry.targets ? findTourTargets(entry.targets.map((key) => t(key))) : []);
  // `settleTick` is in the dependencies only to re-read the DOM.
  const targets = useMemo(() => targetsOf(step), [step, settleTick, t]);
  const shown = useMemo(
    () => TOUR_STEPS.filter((entry, at) => at === index || !entry.targets || targetsOf(entry).length > 0),
    [index, settleTick, t],
  );

  const position = shown.indexOf(step);
  const isFirst = position === 0;
  const isLast = position === shown.length - 1;
  const go = (delta: 1 | -1) => {
    const next = shown[position + delta];
    if (next) setIndex(TOUR_STEPS.indexOf(next));
    else if (delta === 1) finishTour();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backward = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === forward) { event.preventDefault(); go(1); }
    else if (event.key === backward && !isFirst) { event.preventDefault(); go(-1); }
  };

  const actions = isFirst ? (
    <>
      <Button variant="ghost" size="small" onClick={finishTour}>{t('tour.skip')}</Button>
      <Button size="small" autoFocus onClick={() => go(1)}>{t('tour.start')}</Button>
    </>
  ) : isLast ? (
    <>
      <Button variant="secondary" size="small" onClick={() => { window.open(DOCS_URL, '_blank', 'noopener'); finishTour(); }}>{t('tour.openDocs')}</Button>
      <Button size="small" autoFocus onClick={finishTour}>{t('tour.finish')}</Button>
    </>
  ) : (
    <>
      <Button variant="ghost" size="small" onClick={finishTour}>{t('tour.skip')}</Button>
      <Button variant="secondary" size="small" onClick={() => go(-1)}>{t('tour.back')}</Button>
      <Button size="small" autoFocus onClick={() => go(1)}>{t('tour.next')}</Button>
    </>
  );

  return (
    <CoachMark
      isOpen
      targets={targets}
      stepKey={step.id}
      title={t(step.title)}
      description={t(step.body)}
      progress={t('tour.progress', { current: position + 1, total: shown.length })}
      actions={<span key={step.id} className="contents">{actions}</span>}
      onDismiss={finishTour}
      onKeyDown={onKeyDown}
    />
  );
}
