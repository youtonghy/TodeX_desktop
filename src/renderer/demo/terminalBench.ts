// Terminal performance benchmark for the `?demo` preview (`pnpm bench:terminal`).
// It drives the real terminal view (`createTerminalView` over a
// `TerminalStream`) in this page, standing in for the backend: output is
// appended to the stream as fast as socket frames could arrive, and a
// requested snapshot is answered with the tail of what was sent. The socket,
// JSON decoding and the backend are left out; they are the same before and
// after a change to the view.
import { TerminalStream } from '@todex/protocol/terminalStream';
import { createTerminalView, type TerminalView } from '../components/terminalView';
import { getTerminalPreferences } from '../session/terminalPreferences';

/** Socket frames arrive in pieces this large (the backend's largest batch). */
const CHUNK = 256 * 1024;
/** What a stand-in snapshot carries: about a screen plus scrollback. */
const SNAPSHOT_TAIL = 64 * 1024;
const DONE_OSC = 7777;
const ECHO_OSC = 7778;
const DONE = `\x1b]${DONE_OSC};done\x07`;

export type CorpusName = 'ascii' | 'lines' | 'utf8' | 'styled' | 'mixed';

export type FloodResult = {
  corpus: CorpusName;
  megabytes: number;
  /** Megabytes sent per second, from the first frame until the end marker was drawn. */
  throughputMBs: number;
  elapsedMs: number;
  /** Longest main-thread task while it ran. */
  longestTaskMs: number;
  /** Sum of every long task's time over 50 ms (Lighthouse's total blocking time). */
  blockingMs: number;
  /** 95th percentile delay of a task posted every 50 ms: how late input would be handled. */
  loopLagP95Ms: number;
  /** Snapshots the view asked for (output it skipped). */
  resyncs: number;
};

export type BenchResult = {
  renderer: string;
  flood: FloodResult[];
  /** Frames arriving four at a time (a busy main thread lets socket
   * messages queue up): more output than the view can parse. */
  burst: FloodResult;
  /** Output stops (Ctrl-C) after a 2 s flood: until the last byte is drawn. */
  drainAfterStopMs: number;
  /** One echoed key on an idle terminal: arrival until parsed. */
  idleEchoMs: { p50: number; p95: number };
  /** Echoed keys during a flood: arrival until parsed; dropped ones were skipped. */
  floodEchoMs: { p50: number; p95: number; dropped: number; sent: number };
  /** Showing a parked terminal again until its first render. */
  showMs: { p50: number; p95: number };
};

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

/** Deterministic output of the given kind, `bytes` long (UTF-16 units). */
export function corpus(name: CorpusName, bytes: number): string {
  const random = rng(name.length * 7919 + 17);
  const pick = (alphabet: string) => alphabet[Math.floor(random() * alphabet.length)];
  const ascii = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ._-/:=()[]{}';
  const wide = '终端性能测试输出日志中文字符宽度变化😀🚀✅⚠️한국어日本語';
  const parts: string[] = [];
  let length = 0;
  const push = (text: string) => { parts.push(text); length += text.length; };
  let line = 0;
  while (length < bytes) {
    line += 1;
    if (name === 'ascii') {
      const width = 60 + Math.floor(random() * 60);
      let text = '';
      for (let i = 0; i < width; i += 1) text += pick(ascii);
      push(`${text}\r\n`);
    } else if (name === 'lines') {
      let text = '';
      for (let i = 0; i < 2000; i += 1) text += pick(ascii);
      push(`${text}\r\n`);
    } else if (name === 'utf8') {
      let text = '';
      for (let i = 0; i < 40; i += 1) text += random() < 0.6 ? pick(wide) : pick(ascii);
      push(`${text}\r\n`);
    } else if (name === 'styled') {
      let text = '';
      for (let i = 0; i < 12; i += 1) {
        const color = 30 + Math.floor(random() * 8);
        text += `\x1b[${random() < 0.3 ? '1;' : ''}${color}m${pick(ascii)}${pick(ascii)}${pick(ascii)}${pick(ascii)}\x1b[0m `;
      }
      push(`${text}\r\n`);
    } else {
      // Progress bars redrawn in place, cursor moves, a cleared line now and then.
      const done = line % 50;
      push(`\r\x1b[2K[${'#'.repeat(done)}${'.'.repeat(50 - done)}] ${done * 2}% \x1b[36mbuilding\x1b[0m`);
      if (done === 49) push(`\r\n\x1b[1A\x1b[2K\x1b[32m✓\x1b[0m step ${line}\r\n`);
      if (line % 7 === 0) push(`\x1b[s\x1b[1;1H\x1b[7m status ${line} \x1b[0m\x1b[u`);
    }
  }
  return parts.join('');
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
};
const round = (value: number) => Math.round(value * 10) / 10;

const nextTask = (() => {
  const channel = new MessageChannel();
  const queue: Array<() => void> = [];
  channel.port1.onmessage = () => queue.shift()?.();
  return () => new Promise<void>((resolve) => {
    queue.push(resolve);
    channel.port2.postMessage(null);
  });
})();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frames = (count: number) => new Promise<void>((resolve) => {
  const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
  step(count);
});

/** Long tasks and event-loop lag while `run` goes on. */
async function watchMainThread<T>(run: () => Promise<T>) {
  const tasks: number[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) tasks.push(entry.duration);
  });
  try {
    observer.observe({ type: 'longtask', buffered: false });
  } catch {
    // Not supported here: long tasks stay empty.
  }
  const lags: number[] = [];
  let probing = true;
  const probe = async () => {
    while (probing) {
      const posted = performance.now();
      await nextTask();
      lags.push(performance.now() - posted);
      await sleep(50);
    }
  };
  const probing$ = probe();
  try {
    const value = await run();
    return { value, tasks, lags };
  } finally {
    probing = false;
    await probing$;
    observer.disconnect();
  }
}

type Rig = {
  stream: TerminalStream;
  view: TerminalView;
  container: HTMLDivElement;
  /** Output sent so far, for stand-in snapshots. */
  sent: string[];
  resyncs: number;
  finished: boolean;
  dispose: () => void;
};

function createRig(): Rig {
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;width:960px;height:600px;z-index:2147483647;background:#000';
  document.body.appendChild(container);
  const stream = new TerminalStream();
  const rig: Rig = {
    stream,
    container,
    sent: [],
    resyncs: 0,
    finished: false,
    view: undefined as unknown as TerminalView,
    dispose: () => {
      rig.view.dispose();
      container.remove();
    },
  };
  const tail = () => {
    let text = '';
    for (let i = rig.sent.length - 1; i >= 0 && text.length < SNAPSHOT_TAIL; i -= 1) text = rig.sent[i] + text;
    return text.slice(-SNAPSHOT_TAIL);
  };
  rig.view = createTerminalView(stream, container, {
    preferences: getTerminalPreferences(),
    handlers: {
      onData: () => undefined,
      onResize: () => undefined,
      // The stand-in backend answers a snapshot request a moment later, with
      // the end marker once everything was sent.
      onRequestSnapshot: () => {
        rig.resyncs += 1;
        setTimeout(() => {
          stream.applyAttached({ reset: true, data: `\x1b[0m${tail()}${rig.finished ? DONE : ''}`, seq: 0 });
        }, 5);
        return true;
      },
    },
    ui: {
      setLinkHint: () => undefined,
      setHasSelection: () => undefined,
      setFindResult: () => undefined,
      actions: {
        copySelection: () => false,
        openFind: () => undefined,
        clearTerminal: () => undefined,
        jumpToPrompt: () => undefined,
        pasteText: () => undefined,
        pasteImages: async () => undefined,
      },
    },
  });
  rig.view.attach(container);
  rig.view.setActive(true);
  rig.view.fit();
  return rig;
}

/** Resolves when the view parses OSC `ident`; the payload goes to `onPayload`. */
function onOsc(rig: Rig, ident: number, onPayload: (data: string) => void) {
  return rig.view.terminal.parser.registerOscHandler(ident, (data) => {
    onPayload(data);
    return true;
  });
}

async function flood(name: CorpusName, megabytes: number, framesPerTask = 1): Promise<FloodResult> {
  // Built first: the task that builds it must end before long tasks are watched.
  const text = corpus(name, megabytes * 1024 * 1024);
  const rig = createRig();
  await frames(2);
  let resolveDone = () => undefined as void;
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });
  const handler = onOsc(rig, DONE_OSC, () => resolveDone());
  const started = performance.now();
  const { tasks, lags } = await watchMainThread(async () => {
    for (let offset = 0, frame = 0; offset < text.length; offset += CHUNK, frame += 1) {
      const chunk = text.slice(offset, offset + CHUNK);
      rig.sent.push(chunk);
      rig.stream.append(chunk);
      if ((frame + 1) % framesPerTask === 0) await nextTask();
    }
    rig.finished = true;
    rig.stream.append(DONE);
    await done;
    await frames(1);
  });
  const elapsed = performance.now() - started;
  handler.dispose();
  rig.dispose();
  return {
    corpus: name,
    megabytes,
    throughputMBs: round(megabytes / (elapsed / 1000)),
    elapsedMs: Math.round(elapsed),
    longestTaskMs: Math.round(Math.max(0, ...tasks)),
    blockingMs: Math.round(tasks.reduce((sum, duration) => sum + Math.max(0, duration - 50), 0)),
    loopLagP95Ms: round(percentile(lags, 0.95)),
    resyncs: rig.resyncs,
  };
}

/** A 2 s flood, then output stops: how long until the screen is current. */
async function drainAfterStop(): Promise<number> {
  const text = corpus('ascii', 4 * 1024 * 1024);
  const rig = createRig();
  await frames(2);
  let resolveDone = () => undefined as void;
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });
  const handler = onOsc(rig, DONE_OSC, () => resolveDone());
  const until = performance.now() + 2000;
  let offset = 0;
  while (performance.now() < until) {
    const chunk = text.slice(offset % text.length, (offset % text.length) + CHUNK);
    offset += CHUNK;
    rig.sent.push(chunk);
    rig.stream.append(chunk);
    await nextTask();
  }
  const stopped = performance.now();
  rig.finished = true;
  rig.stream.append(DONE);
  await done;
  const drained = performance.now() - stopped;
  handler.dispose();
  rig.dispose();
  return Math.round(drained);
}

async function echoes(underFlood: boolean) {
  const text = underFlood ? corpus('styled', 4 * 1024 * 1024) : '';
  const rig = createRig();
  await frames(2);
  const arrived = new Map<number, number>();
  const latencies: number[] = [];
  const handler = onOsc(rig, ECHO_OSC, (data) => {
    const at = arrived.get(Number(data));
    if (at === undefined) return;
    arrived.delete(Number(data));
    latencies.push(performance.now() - at);
  });
  let flooding = underFlood;
  const floodLoop = async () => {
    let offset = 0;
    while (flooding) {
      const chunk = text.slice(offset % text.length, (offset % text.length) + CHUNK);
      offset += CHUNK;
      rig.sent.push(chunk);
      rig.stream.append(chunk);
      await nextTask();
    }
  };
  const flood$ = floodLoop();
  const sent = 40;
  for (let id = 0; id < sent; id += 1) {
    await sleep(50);
    arrived.set(id, performance.now());
    rig.stream.append(`\x1b]${ECHO_OSC};${id}\x07`);
  }
  await sleep(underFlood ? 3000 : 200);
  flooding = false;
  await flood$;
  handler.dispose();
  rig.dispose();
  return {
    p50: round(percentile(latencies, 0.5)),
    p95: round(percentile(latencies, 0.95)),
    dropped: sent - latencies.length,
    sent,
  };
}

async function show() {
  const rig = createRig();
  rig.stream.append(corpus('styled', 256 * 1024));
  await sleep(300);
  const times: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    rig.view.detach();
    await frames(1);
    const started = performance.now();
    const rendered = new Promise<void>((resolve) => {
      const once = rig.view.terminal.onRender(() => {
        once.dispose();
        resolve();
      });
    });
    rig.view.attach(rig.container);
    rig.view.setActive(true);
    rig.view.syncTheme();
    await rendered;
    times.push(performance.now() - started);
  }
  rig.dispose();
  return { p50: round(percentile(times, 0.5)), p95: round(percentile(times, 0.95)) };
}

function rendererName() {
  const rig = createRig();
  const name = rig.view.host.querySelector('canvas') ? 'webgl' : 'dom';
  rig.dispose();
  return name;
}

export async function runTerminalBench(options: { megabytes?: number; corpora?: CorpusName[] } = {}): Promise<BenchResult> {
  const megabytes = options.megabytes ?? 8;
  const names = options.corpora ?? ['ascii', 'lines', 'utf8', 'styled', 'mixed'];
  const result: BenchResult = {
    renderer: rendererName(),
    flood: [],
    burst: undefined as unknown as FloodResult,
    drainAfterStopMs: 0,
    idleEchoMs: { p50: 0, p95: 0 },
    floodEchoMs: { p50: 0, p95: 0, dropped: 0, sent: 0 },
    showMs: { p50: 0, p95: 0 },
  };
  for (const name of names) result.flood.push(await flood(name, megabytes));
  result.burst = await flood('styled', megabytes * 4, 4);
  result.drainAfterStopMs = await drainAfterStop();
  const idle = await echoes(false);
  result.idleEchoMs = { p50: idle.p50, p95: idle.p95 };
  result.floodEchoMs = await echoes(true);
  result.showMs = await show();
  return result;
}
