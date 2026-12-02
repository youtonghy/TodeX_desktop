import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Dialog, Heading, Modal as AriaModal, ModalOverlay } from 'react-aria-components';
import { motion, useReducedMotion } from 'motion/react';
import { useDirection } from '@/components/foundations/direction/direction';
import { cx } from '@/utils/cx';

/**
 * A coach mark: the window dims except for a cut-out around the elements a
 * step is about, and a card beside them explains it. BoardUI ships no tour;
 * this is built from its pieces: the modal scrim, the radius/3xl card on the
 * primary surface, the focus-ring accent, and the popover entrance (fade,
 * slight scale, small blur; opacity only under reduced motion).
 *
 * It is a modal dialog (react-aria): focus stays in the card, Escape calls
 * `onDismiss`, a press on the dimmed page does nothing. Being a dialog also
 * makes the native views (agent browser, Workbench preview) step aside.
 * With no target in view the card sits centred over a fully dimmed window.
 */

type Box = { x: number; y: number; width: number; height: number };

/** Room between the target and the cut-out edge, and the cut-out's corner. */
const HOLE_PADDING = 6;
const HOLE_RADIUS = 14;
/** Distance between the cut-out and the card, and the card and the window edge. */
const GAP = 12;
const MARGIN = 12;
const EASE = [0.22, 1, 0.36, 1] as const;

function sameBox(a: Box | null, b: Box | null) {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
    && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** The padded union of the targets' boxes, or null when none is laid out. */
function measure(targets: readonly Element[]): Box | null {
  let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
  for (const target of targets) {
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (left === Infinity) return null;
  return { x: left - HOLE_PADDING, y: top - HOLE_PADDING, width: right - left + HOLE_PADDING * 2, height: bottom - top + HOLE_PADDING * 2 };
}

type Side = 'start' | 'end' | 'top' | 'bottom';

/** Where the card goes: beside the hole on the first side with room
 * (inline end first), kept inside the window. */
function place(hole: Box, card: { width: number; height: number }, rtl: boolean) {
  const viewWidth = window.innerWidth;
  const viewHeight = window.innerHeight;
  const centredX = hole.x + hole.width / 2 - card.width / 2;
  const centredY = hole.y + hole.height / 2 - card.height / 2;
  const right = { x: hole.x + hole.width + GAP, y: centredY, fits: hole.x + hole.width + GAP + card.width <= viewWidth - MARGIN };
  const left = { x: hole.x - GAP - card.width, y: centredY, fits: hole.x - GAP - card.width >= MARGIN };
  const sides: Record<Side, { x: number; y: number; fits: boolean }> = {
    end: rtl ? left : right,
    start: rtl ? right : left,
    bottom: { x: centredX, y: hole.y + hole.height + GAP, fits: hole.y + hole.height + GAP + card.height <= viewHeight - MARGIN },
    top: { x: centredX, y: hole.y - GAP - card.height, fits: hole.y - GAP - card.height >= MARGIN },
  };
  const order: Side[] = ['end', 'bottom', 'top', 'start'];
  const chosen = sides[order.find((side) => sides[side].fits) ?? 'end'];
  const clamp = (value: number, max: number) => Math.min(Math.max(value, MARGIN), Math.max(MARGIN, max));
  return { x: clamp(chosen.x, viewWidth - card.width - MARGIN), y: clamp(chosen.y, viewHeight - card.height - MARGIN) };
}

export interface CoachMarkProps {
  isOpen: boolean;
  /** Elements to spotlight together; none (or none laid out) centres the card. */
  targets: readonly Element[];
  /** Changes per step, so the card replays its entrance. */
  stepKey: string;
  title: ReactNode;
  description: ReactNode;
  /** Small muted line above the actions, e.g. "2 / 7". */
  progress?: ReactNode;
  /** The action row (Back, Next, Skip…). */
  actions: ReactNode;
  /** Escape. */
  onDismiss: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}

export function CoachMark({ isOpen, targets, stepKey, title, description, progress, actions, onDismiss, onKeyDown }: CoachMarkProps) {
  const direction = useDirection();
  const reduceMotion = useReducedMotion();
  const maskId = `coach-mark-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const cardRef = useRef<HTMLElement>(null);
  const [hole, setHole] = useState<Box | null>(null);
  const [cardSize, setCardSize] = useState<{ width: number; height: number } | null>(null);

  // Follow the targets every frame while open: the sidebar slides, scrolls
  // and resizes under the tour, and nothing else reports those moves.
  useLayoutEffect(() => {
    if (!isOpen) {
      setHole(null);
      return;
    }
    let frame = 0;
    // `undefined` until the first measure, so a step without targets still
    // clears the previous step's hole.
    let last: Box | null | undefined;
    const tick = () => {
      const next = measure(targets);
      if (last === undefined || !sameBox(last, next)) {
        last = next;
        setHole(next);
      }
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, targets]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!isOpen || !card) return;
    const read = () => setCardSize((current) => {
      const next = { width: card.offsetWidth, height: card.offsetHeight };
      return current && current.width === next.width && current.height === next.height ? current : next;
    });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(card);
    return () => observer.disconnect();
  }, [isOpen, stepKey]);

  const position = hole && cardSize ? place(hole, cardSize, direction === 'rtl') : null;
  const holeTransition = { duration: reduceMotion ? 0 : 0.3, ease: EASE };

  return (
    <ModalOverlay
      dir={direction}
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onDismiss(); }}
      isDismissable={false}
      className="window-no-drag fixed inset-0 z-110"
    >
      <AriaModal className="fixed inset-0 outline-none">
        <svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
          <defs>
            <mask id={maskId}>
              {/* Mask luminance: white keeps the scrim, black cuts the hole. */}
              <rect width="100%" height="100%" fill="white" />
              {hole ? (
                <motion.rect
                  initial={false}
                  animate={{ x: hole.x, y: hole.y, width: hole.width, height: hole.height }}
                  transition={holeTransition}
                  rx={HOLE_RADIUS}
                  fill="black"
                />
              ) : null}
            </mask>
          </defs>
          <rect width="100%" height="100%" mask={`url(#${maskId})`} className="fill-scrim/60" />
        </svg>
        {hole ? (
          <motion.div
            aria-hidden
            initial={false}
            animate={{ left: hole.x, top: hole.y, width: hole.width, height: hole.height }}
            transition={holeTransition}
            style={{ borderRadius: HOLE_RADIUS }}
            className="pointer-events-none absolute ring-2 ring-border-focus-ring"
          />
        ) : null}
        <div className={cx('absolute inset-0 p-3', !hole && 'flex items-center justify-center')}>
          <Dialog
            ref={cardRef}
            style={hole ? { position: 'absolute', left: position?.x ?? 0, top: position?.y ?? 0, visibility: position ? undefined : 'hidden' } : undefined}
            className="w-80 max-w-[calc(100vw-24px)] outline-none"
          >
            <motion.div
              key={stepKey}
              onKeyDown={onKeyDown}
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              transition={{ duration: reduceMotion ? 0.1 : 0.2, ease: EASE }}
              className="flex flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-5 text-text-primary shadow-card"
            >
              <div className="flex flex-col gap-1.5">
                <Heading slot="title" className="text-headline-medium text-text-primary">{title}</Heading>
                <p className="text-body-regular text-text-secondary">{description}</p>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-caption-1-regular text-text-tertiary tabular-nums">{progress}</span>
                <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
              </div>
            </motion.div>
          </Dialog>
        </div>
      </AriaModal>
    </ModalOverlay>
  );
}
