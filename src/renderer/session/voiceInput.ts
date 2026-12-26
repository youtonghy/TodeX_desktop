import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { encodeVoiceWav, VOICE_SAMPLE_RATE, type TranscriptionSettings } from '@todex/protocol/transcription';
import type { V2ApiClient } from '@todex/protocol/v2';
import { toast } from '../components/ui/toast-store';
import { t } from '../i18n';

/**
 * Voice input: records the microphone, sends the clip to the backend and
 * hands back the transcript. The backend calls the speech service the user
 * picked (Settings → Voice input), so no API key is ever on this device.
 */

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'transcribing';

/** Opens Settings → Voice input; `App` listens. */
export const VOICE_SETTINGS_EVENT = 'todex-open-voice-settings';

/** Browsers only offer the microphone to secure pages (HTTPS or localhost). */
export function voiceInputSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

// Whether each backend has a speech service picked, as last read or saved.
// Shared, so a change in Settings shows in an open composer at once.
const serviceOn = new Map<string, boolean>();
const serviceListeners = new Set<() => void>();

function subscribeService(listener: () => void) {
  serviceListeners.add(listener);
  return () => { serviceListeners.delete(listener); };
}

/** Records the settings a backend just returned. */
export function noteVoiceService(backendId: string, { provider }: TranscriptionSettings) {
  const on = provider !== null;
  if (serviceOn.get(backendId) === on) return;
  serviceOn.set(backendId, on);
  serviceListeners.forEach((listener) => listener());
}

/**
 * Whether the backend has a speech service picked; false until that is known.
 * Read once the backend is `available`, and again when the window regains
 * focus, since another client may have changed it.
 */
export function useVoiceServiceOn(backendId: string, available: boolean, api: () => V2ApiClient): boolean {
  const apiRef = useRef(api);
  apiRef.current = api;
  useEffect(() => {
    if (!available) return;
    const read = () => {
      apiRef.current().getTranscriptionSettings().then(
        (settings) => noteVoiceService(backendId, settings),
        // Keeps the last known answer; the next focus or reconnect reads again.
        (error: unknown) => console.warn('Could not read the voice input settings', error),
      );
    };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [available, backendId]);
  return useSyncExternalStore(subscribeService, () => available && serviceOn.get(backendId) === true);
}

/** What goes between `before` and a transcript: a space, except at the start,
 * after whitespace, and after Chinese or Japanese text or punctuation. */
export function transcriptSeparator(before: string): '' | ' ' {
  return !before || /[\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]$/u.test(before) ? '' : ' ';
}

type Recording = {
  phase: 'starting' | 'recording' | 'done';
  /** Ends the recording; `keep` transcribes it, otherwise it is dropped. */
  end: (keep: boolean) => void;
};

/** The recorded clip (whatever container the browser records) as 16 kHz mono WAV. */
async function clipToWav(clip: Blob, maxDurationMs: number): Promise<Uint8Array> {
  // Decoding in an offline context also resamples to the context's rate.
  const audio = await new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE).decodeAudioData(await clip.arrayBuffer());
  const samples = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
    const data = audio.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) samples[index] += data[index] / audio.numberOfChannels;
  }
  return encodeVoiceWav(samples, maxDurationMs);
}

function startFailure(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return t('voice.micDenied');
  if (name === 'NotFoundError') return t('voice.micMissing');
  return t('voice.micFailed');
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : undefined);

const LEVEL_BARS = 64;
const LEVEL_INTERVAL_MS = 66;

/** Samples live microphone loudness into a rolling 0..1 bar history for the
 * waveform. Skips sampling under reduced motion so the panel stays static. */
function startLevelMeter(stream: MediaStream, onLevels: (levels: readonly number[]) => void): () => void {
  if (typeof AudioContext === 'undefined') return () => {};
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return () => {};
  }
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let timer = 0;
  try {
    context = new AudioContext();
    source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const history = new Array<number>(LEVEL_BARS).fill(0);
    timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const delta = (samples[i] - 128) / 128;
        sum += delta * delta;
      }
      const rms = Math.sqrt(sum / samples.length);
      const level = Math.min(1, Math.max(0, (rms - 0.015) * 4.5));
      history.shift();
      history.push(level);
      onLevels(history.slice());
    }, LEVEL_INTERVAL_MS);
  } catch {
    source?.disconnect();
    void context?.close().catch(() => {});
    return () => {};
  }
  return () => {
    window.clearInterval(timer);
    source?.disconnect();
    void context?.close().catch(() => {});
  };
}

export type VoiceInput = {
  phase: VoicePhase;
  /** When the running recording started (`Date.now()`). */
  startedAt: number;
  /** Live normalized microphone levels (`0..1`) while recording, when available. */
  levels?: readonly number[];
  start: () => void;
  /** Ends the recording and transcribes it. */
  stop: () => void;
  /** Ends the recording and throws it away. */
  cancel: () => void;
};

/**
 * One microphone button's recording. `target` names where the text goes (a
 * conversation): moving to another target ends the recording, and its text
 * still goes to the target it was started for. Unmounting drops a running
 * recording, so the microphone is never left on without a visible control.
 */
export function useVoiceInput({ target, backendId, api, onTranscript }: {
  target: string;
  backendId: string;
  api: () => V2ApiClient;
  onTranscript: (target: string, text: string) => void;
}): VoiceInput {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [startedAt, setStartedAt] = useState(0);
  const [levels, setLevels] = useState<readonly number[] | undefined>(undefined);
  const recordingRef = useRef<Recording | null>(null);
  const callbacks = useRef({ api, onTranscript });
  callbacks.current = { api, onTranscript };

  const transcribe = useCallback(async (client: V2ApiClient, to: string, wav: Uint8Array): Promise<void> => {
    try {
      const { text } = await client.transcribeAudio(wav);
      if (text) callbacks.current.onTranscript(to, text);
      else toast.info(t('voice.noSpeech'));
    } catch (error) {
      // The clip is kept for a retry: the words are not lost to a busy service.
      toast.danger(t('voice.failed'), {
        description: messageOf(error),
        timeout: 15_000,
        actionProps: { children: t('voice.retry'), onPress: () => { void transcribe(client, to, wav); } },
      });
    }
  }, []);

  const start = useCallback(() => {
    if (recordingRef.current) return;
    const client = callbacks.current.api();
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let stopMeter = () => {};
    let limit = 0;
    let keepClip = true;
    const release = () => {
      window.clearTimeout(limit);
      stopMeter();
      stopMeter = () => {};
      stream?.getTracks().forEach((track) => track.stop());
    };
    const recording: Recording = {
      phase: 'starting',
      end: (keep) => {
        if (recording.phase === 'done') return;
        keepClip = keep && recording.phase === 'recording';
        recording.phase = 'done';
        // The recorder's `stop` event carries on from here.
        if (recorder && recorder.state !== 'inactive') recorder.stop();
        else finish();
      },
    };
    const finish = () => {
      recording.phase = 'done';
      release();
      if (recordingRef.current === recording) {
        recordingRef.current = null;
        setLevels(undefined);
        setPhase('idle');
      }
    };
    recordingRef.current = recording;
    setPhase('starting');

    void (async () => {
      let maxDurationMs: number;
      try {
        const settings = await client.getTranscriptionSettings();
        noteVoiceService(backendId, settings);
        if (!settings.ready) {
          finish();
          toast.info(t('voice.notSetUp'), {
            description: t('voice.notSetUpHint'),
            actionProps: { children: t('voice.openSettings'), onPress: () => window.dispatchEvent(new Event(VOICE_SETTINGS_EVENT)) },
          });
          return;
        }
        maxDurationMs = settings.maxDurationMs;
      } catch (error) {
        finish();
        toast.danger(t('voice.failed'), { description: messageOf(error) });
        return;
      }
      if (recordingRef.current !== recording) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
        // Cancelled while the permission prompt was open.
        if (recordingRef.current !== recording) { release(); return; }
        recorder = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        // Also fires on its own when the microphone is unplugged.
        recorder.onstop = () => {
          recording.phase = 'done';
          release();
          if (!keepClip || !chunks.length) { finish(); return; }
          setPhase('transcribing');
          void clipToWav(new Blob(chunks, { type: recorder?.mimeType }), maxDurationMs).then(
            (wav) => transcribe(client, target, wav),
            () => { toast.danger(t('voice.recordingUnreadable')); },
          ).finally(finish);
        };
        recorder.start();
        stopMeter = startLevelMeter(stream, (next) => {
          if (recordingRef.current === recording) setLevels(next);
        });
      } catch (error) {
        finish();
        toast.danger(startFailure(error), { description: messageOf(error) });
        return;
      }
      recording.phase = 'recording';
      setStartedAt(Date.now());
      setPhase('recording');
      limit = window.setTimeout(() => {
        toast.info(t('voice.limitReached', { seconds: Math.round(maxDurationMs / 1000) }));
        recording.end(true);
      }, maxDurationMs);
    })();
  }, [backendId, target, transcribe]);

  const stop = useCallback(() => recordingRef.current?.end(true), []);
  const cancel = useCallback(() => recordingRef.current?.end(false), []);

  // In this order: an unmount runs both cleanups, and the first one decides.
  useEffect(() => () => recordingRef.current?.end(false), []);
  useEffect(() => () => recordingRef.current?.end(true), [target]);

  return { phase, startedAt, levels, start, stop, cancel };
}
