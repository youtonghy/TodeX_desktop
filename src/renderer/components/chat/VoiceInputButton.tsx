import type { MouseEvent } from 'react';
import { Focusable } from 'react-aria-components';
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

/** Keeps the editor focused, so the transcript lands at the caret. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** The microphone button; while recording, a timer pill that ends the
 * recording, next to one that throws it away. */
export function VoiceInputButton({ voice, isDisabled = false }: { voice: VoiceInput; isDisabled?: boolean }) {
  const t = useT();
  if (voice.phase === 'recording') {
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
