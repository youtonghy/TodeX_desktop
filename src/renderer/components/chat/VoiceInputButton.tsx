import { useEffect, type MouseEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Focusable } from 'react-aria-components';
import { VoiceCapture } from '@/components/application/voice-capture/voice-capture';
import { IconCloseLine, IconLoader4Line, IconMic2Line, IconStopFill } from '@/components/foundations/icons/icons';
import { Tooltip, TooltipTrigger } from '@/components/base/tooltip/tooltip';
import { useT } from '../../i18n';
import type { VoiceInput } from '../../session/voiceInput';
import { useNow } from '../useNow';
import { ComposerRoundButton } from './ComposerControls';

const clock = (milliseconds: number) => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
const DONE_KEYS = IS_MAC ? (['⌥', 'Space'] as const) : (['Alt', 'Space'] as const);
const CANCEL_KEYS = ['Esc'] as const;

/** Keeps the editor focused, so the transcript lands at the caret. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** Floating voice capture card anchored above the chat composer while recording.
 * Displays the live waveform, elapsed clock, and clickable shortcut hints. */
export function VoiceCapturePopover({ voice }: { voice: VoiceInput }) {
  const t = useT();
  const reducedMotion = useReducedMotion();
  const open = voice.phase === 'recording';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        voice.cancel();
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'Space') {
        event.preventDefault();
        event.stopPropagation();
        voice.stop();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, voice.cancel, voice.stop]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="voice-capture"
          initial={reducedMotion ? false : { opacity: 0, y: 10, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          onMouseDown={keepFocus}
          className="pointer-events-none absolute inset-x-0 bottom-full z-30 mb-3 flex justify-center"
        >
          <div className="pointer-events-auto w-full max-w-[480px]">
            <VoiceCapture
              start={0}
              fade={false}
              levels={voice.levels}
              doneLabel={t('voice.stop')}
              cancelLabel={t('voice.cancel')}
              doneKeys={DONE_KEYS}
              cancelKeys={CANCEL_KEYS}
              onDone={voice.stop}
              onCancel={voice.cancel}
              ariaLabel={t('voice.title')}
              className="w-full max-w-[480px] p-0"
            />
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** The microphone button. When `inlineControls` is true (e.g. Settings),
 * expands into an inline timer/stop + discard pair while recording; in the
 * composer, `VoiceCapturePopover` owns those controls and this stays a single
 * active toggle button. */
export function VoiceInputButton({
  voice,
  isDisabled = false,
  inlineControls = true,
}: {
  voice: VoiceInput;
  isDisabled?: boolean;
  inlineControls?: boolean;
}) {
  const t = useT();
  if (voice.phase === 'recording') {
    if (!inlineControls) {
      return (
        <TooltipTrigger delay={200}>
          <Focusable>
            <ComposerRoundButton
              aria-label={t('voice.title')}
              aria-pressed={true}
              onMouseDown={keepFocus}
              onClick={voice.stop}
              className="border-border-error-default/40 bg-background-secondary-default text-text-error-primary"
            >
              <IconStopFill aria-hidden className="size-4" />
            </ComposerRoundButton>
          </Focusable>
          <Tooltip placement="top">{t('voice.stop')}</Tooltip>
        </TooltipTrigger>
      );
    }
    return (
      <span className="flex shrink-0 items-center gap-1">
        <TooltipTrigger delay={200}>
          <Focusable>
            <ComposerRoundButton aria-label={t('voice.cancel')} onMouseDown={keepFocus} onClick={voice.cancel}>
              <IconCloseLine aria-hidden className="size-4" />
            </ComposerRoundButton>
          </Focusable>
          <Tooltip placement="top">{t('voice.cancel')}</Tooltip>
        </TooltipTrigger>
        <TooltipTrigger delay={200}>
          <Focusable>
            <ComposerRoundButton aria-label={t('voice.stop')} onMouseDown={keepFocus} onClick={voice.stop} className="w-auto gap-1.5 px-3 text-text-error-primary">
              <span aria-hidden className="size-2 rounded-full bg-current motion-safe:animate-pulse" />
              <Elapsed since={voice.startedAt} />
              <IconStopFill aria-hidden className="size-4" />
            </ComposerRoundButton>
          </Focusable>
          <Tooltip placement="top">{t('voice.stop')}</Tooltip>
        </TooltipTrigger>
      </span>
    );
  }
  const busy = voice.phase !== 'idle';
  const label = voice.phase === 'transcribing' ? t('voice.transcribing') : t('voice.start');
  return (
    <TooltipTrigger delay={200}>
      <Focusable>
        <ComposerRoundButton aria-label={label} aria-busy={busy || undefined} disabled={isDisabled || busy} onMouseDown={keepFocus} onClick={voice.start}>
          {busy
            ? <IconLoader4Line aria-hidden className="size-4 motion-safe:animate-spin" />
            : <IconMic2Line aria-hidden className="size-4" />}
        </ComposerRoundButton>
      </Focusable>
      <Tooltip placement="top">{label}</Tooltip>
    </TooltipTrigger>
  );
}

function Elapsed({ since }: { since: number }) {
  const now = useNow(true, 1000);
  return <span data-voice-elapsed className="text-body-2-medium tabular-nums">{clock(now - since)}</span>;
}
