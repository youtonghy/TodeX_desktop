import { ClipboardAddon, type ClipboardSelectionType, type IClipboardProvider } from '@xterm/addon-clipboard';
import { FitAddon } from '@xterm/addon-fit';
import { ProgressAddon } from '@xterm/addon-progress';
import { SearchAddon } from '@xterm/addon-search';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type IDisposable, type IMarker, type ITheme } from '@xterm/xterm';
import type { TerminalStream } from '@todex/protocol/terminalStream';
import {
  findFileLinks,
  isTerminalImageType,
  parseOsc133,
  parseOsc7,
  parseTerminalNotification,
  type TerminalNotification,
} from '@todex/protocol/terminalText';
import { toast } from '@/components/ui/toast-store';
import { t as translate } from '../i18n';
import { terminalFontFamily, type TerminalPreferences } from '../session/terminalPreferences';

/** OSC 52 clipboard writes longer than this are ignored. */
const OSC52_MAX_CHARS = 100_000;

// Flow control (xterm.js's write-callback watermarks): output handed to xterm
// and not parsed yet stays under a high-water mark, more waits in the view,
// and a view that falls further behind than its backlog limit skips ahead to
// the backend's screen snapshot instead of parsing everything in between.
// The terminal itself never slows down; only what this window shows skips.
/** Unparsed output on screen; xterm stays responsive to keys below 500K. */
const ACTIVE_HIGH_WATER = 256 * 1024;
/** Unparsed output of a parked view, topped up every `PARKED_REFILL_MS`. */
const PARKED_HIGH_WATER = 32 * 1024;
const PARKED_REFILL_MS = 50;
const ACTIVE_BACKLOG_LIMIT = 1024 * 1024;
const PARKED_BACKLOG_LIMIT = 256 * 1024;
/** A parked view that fell behind asks for a snapshot at most this often. */
const PARKED_RESYNC_DELAY_MS = 1000;
/** A snapshot that never comes: catch up from the output the stream kept. */
const RESYNC_TIMEOUT_MS = 3000;
/** Views keeping a WebGL context after they were last shown (browsers cap
 * how many a page may hold; the oldest falls back to the DOM renderer). */
const MAX_WEBGL_VIEWS = 4;

export type TerminalCommandFinished = { exitCode: number | null; durationMs: number };

export type XtermTerminalHandlers = {
  onData: (data: string) => void;
  onResize: (rows: number, cols: number) => void;
  /** Clear was chosen (menu or shortcut); the view is already cleared. */
  onClear?: () => void;
  /** OSC 7: the shell's working directory. */
  onCwd?: (path: string) => void;
  onTitle?: (title: string) => void;
  /** Output arrived (at most a few times a second). */
  onActivity?: () => void;
  onBell?: () => void;
  /** OSC 133: a command started (true) or the prompt is back (false). */
  onCommandRunning?: (running: boolean) => void;
  onCommandFinished?: (result: TerminalCommandFinished) => void;
  /** OSC 9 / OSC 777 notifications from programs. */
  onNotification?: (notification: TerminalNotification) => void;
  onProgress?: (progress: { state: number; value: number }) => void;
  /** Ctrl/⌘-click on a `path:line:col` reference; the receiver resolves it. */
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  /** The kept output lost its start, or the view fell behind and skipped
   * output: ask the backend for the screen instead. True when a snapshot is
   * on its way (it arrives as a reset). */
  onRequestSnapshot?: () => boolean;
  /** The view fell behind and drops output until its snapshot: the backend
   * may stop sending it (`terminal.pause`); the snapshot request resumes it. */
  onSkipOutput?: () => void;
  /** Images pasted (with no text) or dropped: store them where the program
   * can read them and resolve with their paths, which are then pasted. */
  onPasteImages?: (files: File[]) => Promise<string[]>;
};

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** PTY resizes go out at most this often; the last size wins. */
const RESIZE_THROTTLE_MS = 25;
/** A width must hold this long before the terminal takes it: panels animate
 * open and closed, and their in-between widths must not reach the PTY. */
const WIDTH_SETTLE_MS = 100;
const ACTIVITY_THROTTLE_MS = 500;

/** Resolves CSS colors (tokens included) to `#rrggbb` / `#rrggbbaa`, the
 * format xterm's renderers and search decorations require. */
function resolveColors<K extends string>(colors: Record<K, string>): Record<K, string> {
  const resolved = {} as Record<K, string>;
  const probe = document.createElement('div');
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  document.body.appendChild(probe);
  try {
    for (const key of Object.keys(colors) as K[]) {
      probe.style.color = '';
      probe.style.color = colors[key];
      const computed = window.getComputedStyle(probe).color;
      if (!ctx || !computed) {
        resolved[key] = '#000000';
        continue;
      }
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = computed;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      const hex = (value: number) => value.toString(16).padStart(2, '0');
      resolved[key] = `#${hex(r)}${hex(g)}${hex(b)}${a < 255 ? hex(a) : ''}`;
    }
  } finally {
    probe.remove();
  }
  return resolved;
}

const THEME_TOKENS = {
  background: 'var(--color-background-secondary-default)',
  foreground: 'var(--color-text-primary)',
  cursor: 'var(--color-terminal-cursor)',
  cursorAccent: 'var(--color-background-secondary-default)',
  selectionBackground: 'var(--color-terminal-selection)',
  black: 'var(--color-terminal-black)',
  red: 'var(--color-terminal-red)',
  green: 'var(--color-terminal-green)',
  yellow: 'var(--color-terminal-yellow)',
  blue: 'var(--color-terminal-blue)',
  magenta: 'var(--color-terminal-magenta)',
  cyan: 'var(--color-terminal-cyan)',
  white: 'var(--color-terminal-white)',
  brightBlack: 'var(--color-terminal-bright-black)',
  brightRed: 'var(--color-terminal-bright-red)',
  brightGreen: 'var(--color-terminal-bright-green)',
  brightYellow: 'var(--color-terminal-bright-yellow)',
  brightBlue: 'var(--color-terminal-bright-blue)',
  brightMagenta: 'var(--color-terminal-bright-magenta)',
  brightCyan: 'var(--color-terminal-bright-cyan)',
  brightWhite: 'var(--color-terminal-bright-white)',
  markSuccess: 'var(--color-terminal-mark-success)',
  markFailure: 'var(--color-terminal-mark-failure)',
  searchMatch: 'var(--color-terminal-search-match)',
  searchActive: 'var(--color-terminal-search-active)',
};

type TerminalColors = Record<keyof typeof THEME_TOKENS, string>;

function terminalTheme(colors: TerminalColors): ITheme {
  const { markSuccess: _success, markFailure: _failure, searchMatch: _match, searchActive: _active, ...theme } = colors;
  return theme;
}

/** Resolved once and shared by every view, until the app's theme changes. */
let cachedColors: TerminalColors | null = null;
const currentColors = () => (cachedColors ??= resolveColors(THEME_TOKENS));
const liveViews = new Set<TerminalView>();
let themeObserver: MutationObserver | null = null;

/** One observer follows the app's light/dark switch for every view. */
function watchTheme() {
  if (themeObserver) return;
  themeObserver = new MutationObserver(() => {
    cachedColors = null;
    for (const view of liveViews) if (view.host.isConnected) view.syncTheme();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
}

/** Views holding a WebGL context, least recently shown first. */
const webglHolders: Array<{ isActive: () => boolean; release: () => void }> = [];

function keepWebgl(holder: (typeof webglHolders)[number]) {
  const index = webglHolders.indexOf(holder);
  if (index >= 0) webglHolders.splice(index, 1);
  webglHolders.push(holder);
  let excess = webglHolders.length - MAX_WEBGL_VIEWS;
  for (const candidate of [...webglHolders]) {
    if (excess <= 0) break;
    if (candidate.isActive()) continue;
    candidate.release();
    excess -= 1;
  }
}

function dropWebgl(holder: (typeof webglHolders)[number]) {
  const index = webglHolders.indexOf(holder);
  if (index >= 0) webglHolders.splice(index, 1);
}

/** `#rrggbb` without alpha, as overview rulers and search highlights need. */
export const opaque = (color: string) => color.slice(0, 7);

/** Maps string offsets of a buffer line to its cells (a wide character takes
 * two cells but appears once in the line's text). */
function cellOffsets(terminal: Terminal, y: number): { text: string; cellAt: number[] } | null {
  const line = terminal.buffer.active.getLine(y);
  if (!line) return null;
  let text = '';
  const cellAt: number[] = [];
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    if (cell?.getWidth() === 0) continue;
    const value = cell?.getChars() || ' ';
    for (let i = 0; i < value.length; i += 1) cellAt.push(x);
    text += value;
  }
  cellAt.push(line.length);
  return { text, cellAt };
}

function isOpenGesture(event: MouseEvent) {
  return IS_MAC ? event.metaKey : event.ctrlKey;
}

/** What the view tells the component showing it, and asks of it. */
export type TerminalViewUi = {
  setLinkHint: (hint: string) => void;
  setHasSelection: (selected: boolean) => void;
  setFindResult: (result: { index: number; count: number } | null) => void;
  actions: {
    copySelection: () => boolean;
    openFind: () => void;
    clearTerminal: () => void;
    jumpToPrompt: (direction: -1 | 1) => void;
    pasteText: (text: string) => void;
    pasteImages: (files: File[]) => Promise<void>;
  };
};

/** Reads the terminal's active buffer (scrollback + viewport) as logical
 * lines, joining soft-wrapped rows and trimming trailing empty lines. */
export function readTerminalBufferText(terminal: Pick<Terminal, 'buffer'>): string {
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index);
    if (!line) continue;
    const nextWrapped = index + 1 < buffer.length && buffer.getLine(index + 1)?.isWrapped === true;
    const text = line.translateToString(!nextWrapped);
    if (line.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += text;
    } else {
      lines.push(text);
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

/** An xterm instance in its own element, which moves between the components
 * showing it (see `terminalViews`) and keeps parsing output in between. */
export type TerminalView = {
  host: HTMLDivElement;
  terminal: Terminal;
  searchAddon: SearchAddon;
  colors: TerminalColors;
  promptMarkers: IMarker[];
  /** On screen; only then it is fitted, parses output at full speed, and may
   * write the clipboard. Recently shown views keep their WebGL renderer. */
  isActive: boolean;
  handlers: XtermTerminalHandlers;
  ui: TerminalViewUi;
  /** Fits to the host now. */
  fit: () => void;
  /** Fits on the next frame, or once a changing width has settled. */
  requestFit: () => void;
  syncTheme: () => void;
  setActive: (active: boolean) => void;
  attach: (container: HTMLElement) => void;
  detach: () => void;
  readText: () => string;
  dispose: () => void;
};

/** Image files of a paste or drop. */
export const imagesOf = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((file) => isTerminalImageType(file.type));

/** Creates the stream's view inside `container` (xterm measures on opening). */
export function createTerminalView(stream: TerminalStream, container: HTMLElement, initial: {
  preferences: TerminalPreferences;
  handlers: XtermTerminalHandlers;
  ui: TerminalViewUi;
}): TerminalView {
  const { preferences } = initial;
  const host = document.createElement('div');
  host.className = 'h-full min-h-0 w-full';
  container.appendChild(host);
  const terminal = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: preferences.cursorStyle,
    disableStdin: true,
    fontFamily: terminalFontFamily(preferences.fontFamily),
    fontSize: preferences.fontSize,
    lineHeight: 1.25,
    scrollback: 10_000,
    minimumContrastRatio: 4.5,
    linkHandler: {
      // OSC 8 hyperlinks open like other links (http(s) only, see main).
      activate: (event, uri) => {
        if (isOpenGesture(event)) window.open(uri, '_blank', 'noopener');
      },
      hover: (_event, uri) => view.ui.setLinkHint(uri),
      leave: () => view.ui.setLinkHint(''),
    },
  });
  watchTheme();
  const colors = currentColors();
  terminal.options.theme = terminalTheme(colors);

  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();
  const progressAddon = new ProgressAddon();
  const clipboardProvider: IClipboardProvider = {
    // Programs may set the clipboard (OSC 52) but never read it. Only the
    // terminal on screen may, within a size limit, and the user is told:
    // any output (a cat'ed file, a remote host) can send the sequence.
    readText: () => '',
    writeText: (_selection: ClipboardSelectionType, text: string) => {
      if (!view.isActive || !text || text.length > OSC52_MAX_CHARS) return;
      return navigator.clipboard?.writeText(text)
        .then(() => { toast.info(translate('terminal.clipboardWritten', { count: text.length })); })
        .catch(() => undefined);
    },
  };
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(searchAddon);
  terminal.loadAddon(progressAddon);
  terminal.loadAddon(new ClipboardAddon(undefined, clipboardProvider));
  terminal.loadAddon(new UnicodeGraphemesAddon());
  terminal.loadAddon(new WebLinksAddon((event, uri) => {
    if (isOpenGesture(event)) window.open(uri, '_blank', 'noopener');
  }, {
    hover: (_event, uri) => view.ui.setLinkHint(uri),
    leave: () => view.ui.setLinkHint(''),
  }));
  terminal.open(host);

  let resizeTimer = 0;
  let fitFrame = 0;
  let settleTimer = 0;
  const cancelFit = () => {
    window.cancelAnimationFrame(fitFrame);
    window.clearTimeout(settleTimer);
  };
  const view: TerminalView = {
    host,
    terminal,
    searchAddon,
    colors,
    promptMarkers: [],
    isActive: false,
    handlers: initial.handlers,
    ui: initial.ui,
    fit: () => {
      if (!view.isActive || host.clientWidth === 0 || host.clientHeight === 0) return;
      fitAddon.fit();
      // In the DOM fallback renderer at fractional DPR, cell height can shift
      // slightly after the first resize; re-check once against the real height.
      const screen = host.querySelector<HTMLElement>('.xterm-screen');
      if (screen && screen.offsetHeight > host.clientHeight && terminal.rows > 1) {
        fitAddon.fit();
        if (screen.offsetHeight > host.clientHeight && terminal.rows > 1) {
          terminal.resize(terminal.cols, terminal.rows - 1);
        }
      }
      reportSize();
    },
    requestFit: () => {
      cancelFit();
      fitFrame = window.requestAnimationFrame(() => {
        if (!view.isActive || host.clientWidth === 0 || host.clientHeight === 0) return;
        const size = fitAddon.proposeDimensions();
        if (!size) return;
        // A new width reflows the terminal and makes programs redraw, so it
        // waits until the panel stopped moving; new heights apply at once.
        if (size.cols === terminal.cols) view.fit();
        else settleTimer = window.setTimeout(view.fit, WIDTH_SETTLE_MS);
      });
    },
    syncTheme: () => {
      // Setting a theme rebuilds the renderer's glyph atlas: only on a change.
      const latest = currentColors();
      if (latest === view.colors) return;
      view.colors = latest;
      terminal.options.theme = terminalTheme(latest);
    },
    setActive: (active) => {
      if (view.isActive === active) return;
      view.isActive = active;
      if (!active) {
        cancelFit();
        return;
      }
      if (!webgl && !webglFailed) {
        try {
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            webglFailed = true;
            if (webgl === addon) {
              dropWebgl(webglHolder);
              webgl = null;
            }
            addon.dispose();
          });
          terminal.loadAddon(addon);
          webgl = addon;
        } catch {
          webglFailed = true;
        }
      }
      if (webgl) keepWebgl(webglHolder);
      view.requestFit();
      terminal.refresh(0, terminal.rows - 1);
      // Output that waited while parked, or a skip that waited for this.
      refill();
    },
    attach: (container) => {
      // The component showing it now has not heard the size yet.
      reportedSize = '';
      container.appendChild(host);
    },
    detach: () => {
      view.setActive(false);
      window.clearTimeout(resizeTimer);
      searchAddon.clearDecorations();
      host.remove();
    },
    readText: () => readTerminalBufferText(terminal),
    dispose: () => {
      liveViews.delete(view);
      unsubscribe();
      cancelOutputTimers();
      cancelFit();
      window.clearTimeout(resizeTimer);
      disposables.forEach((disposable) => disposable.dispose());
      releaseWebgl();
      terminal.dispose();
      host.remove();
    },
  };
  liveViews.add(view);
  // Shown and recently shown terminals hold a WebGL context (see
  // `MAX_WEBGL_VIEWS`). A lost or unavailable context falls back to the DOM
  // renderer.
  let webgl: WebglAddon | null = null;
  let webglFailed = false;
  const releaseWebgl = () => {
    dropWebgl(webglHolder);
    webgl?.dispose();
    webgl = null;
  };
  const webglHolder = { isActive: () => view.isActive, release: releaseWebgl };
  let reportedSize = '';
  const reportSize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const size = `${terminal.rows}x${terminal.cols}`;
      if (size === reportedSize) return;
      reportedSize = size;
      view.handlers.onResize(terminal.rows, terminal.cols);
    }, RESIZE_THROTTLE_MS);
  };

  const disposables: IDisposable[] = [];
  const on = (disposable: IDisposable) => { disposables.push(disposable); };

  // `path:line:col` references in the output.
  on(terminal.registerLinkProvider({
    provideLinks: (y, callback) => {
      const line = view.handlers.onOpenFile ? cellOffsets(terminal, y - 1) : null;
      if (!line) {
        callback(undefined);
        return;
      }
      const links = findFileLinks(line.text).map((link) => {
        const text = line.text.slice(link.start, link.end);
        return {
          range: {
            start: { x: line.cellAt[link.start] + 1, y },
            end: { x: line.cellAt[link.end - 1] + 1, y },
          },
          text,
          activate: (event: MouseEvent) => {
            if (isOpenGesture(event)) view.handlers.onOpenFile?.(link.path, link.line, link.column);
          },
          hover: () => view.ui.setLinkHint(text),
          leave: () => view.ui.setLinkHint(''),
        };
      });
      callback(links.length ? links : undefined);
    },
  }));

  // Shell integration and program notices.
  let commandStartedAt = 0;
  let lastPromptMarker: IMarker | undefined;
  on(terminal.parser.registerOscHandler(7, (data) => {
    const path = parseOsc7(data);
    if (path) view.handlers.onCwd?.(path);
    return true;
  }));
  on(terminal.parser.registerOscHandler(133, (data) => {
    const mark = parseOsc133(data);
    if (!mark) return true;
    if (mark.kind === 'prompt') {
      const marker = terminal.registerMarker(0);
      if (marker) {
        lastPromptMarker = marker;
        view.promptMarkers = [...view.promptMarkers.filter((item) => !item.isDisposed), marker].slice(-1000);
      }
      view.handlers.onCommandRunning?.(false);
    } else if (mark.kind === 'command') {
      commandStartedAt = Date.now();
      view.handlers.onCommandRunning?.(true);
    } else if (mark.kind === 'finished') {
      const marker = lastPromptMarker;
      if (marker && !marker.isDisposed && commandStartedAt) {
        const failed = mark.exitCode !== null && mark.exitCode !== 0;
        const { colors } = view;
        const decoration = terminal.registerDecoration({
          marker,
          width: 1,
          overviewRulerOptions: { color: opaque(failed ? colors.markFailure : colors.markSuccess), position: 'left' },
        });
        decoration?.onRender((element) => {
          element.classList.add('todex-prompt-mark');
          element.dataset.failed = String(failed);
        });
      }
      if (commandStartedAt) {
        view.handlers.onCommandFinished?.({ exitCode: mark.exitCode, durationMs: Date.now() - commandStartedAt });
      }
      commandStartedAt = 0;
      view.handlers.onCommandRunning?.(false);
    }
    return true;
  }));
  const notify = (ident: 9 | 777) => (data: string) => {
    const notification = parseTerminalNotification(ident, data);
    if (!notification) return false;
    view.handlers.onNotification?.(notification);
    return true;
  };
  // Registered after the progress addon, so they see OSC 9 first and pass
  // OSC 9;4 progress reports on to it.
  on(terminal.parser.registerOscHandler(9, notify(9)));
  on(terminal.parser.registerOscHandler(777, notify(777)));
  on(progressAddon.onChange((progress) => view.handlers.onProgress?.(progress)));
  on(terminal.onTitleChange((title) => view.handlers.onTitle?.(title)));
  on(terminal.onBell(() => view.handlers.onBell?.()));
  on(searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => view.ui.setFindResult({ index: resultIndex, count: resultCount })));
  on(terminal.onSelectionChange(() => view.ui.setHasSelection(terminal.hasSelection())));

  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey && !event.metaKey;
    const key = event.key.toLowerCase();
    const actions = view.ui.actions;
    if (mod && key === 'c') {
      actions.copySelection();
      event.preventDefault();
      return false;
    }
    // Ctrl+C copies a selection; without one it interrupts as usual.
    if (!IS_MAC && event.ctrlKey && !event.shiftKey && !event.altKey && key === 'c' && terminal.hasSelection()) {
      actions.copySelection();
      terminal.clearSelection();
      event.preventDefault();
      return false;
    }
    // The browser turns the paste key into a paste event (handled below).
    if (mod && key === 'v') return false;
    if (mod && key === 'f') {
      actions.openFind();
      event.preventDefault();
      return false;
    }
    if (mod && key === 'k') {
      actions.clearTerminal();
      event.preventDefault();
      return false;
    }
    // Ctrl+1…9 select right panel tabs, so they skip xterm's legacy control
    // codes (Ctrl+2 → NUL, Ctrl+3 → ESC…) and bubble to the app shortcuts.
    if (!IS_MAC && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && /^Digit[1-9]$/.test(event.code)) return false;
    if (mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      actions.jumpToPrompt(event.key === 'ArrowUp' ? -1 : 1);
      event.preventDefault();
      return false;
    }
    return true;
  });

  // Every paste (keys, menu, middle click) goes through the safety checks.
  // Text wins; with no text, pasted images are uploaded and their paths
  // pasted (an agent CLI then attaches them).
  const onPaste = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const images = text ? [] : imagesOf(event.clipboardData);
    if (images.length) void view.ui.actions.pasteImages(images);
    else view.ui.actions.pasteText(text);
  };
  host.addEventListener('paste', onPaste, true);
  // Input produced together (a paste, a burst of mouse reports) goes out as
  // one message, still within the same task.
  let input = '';
  on(terminal.onData((data) => {
    if (!input) {
      queueMicrotask(() => {
        const pending = input;
        input = '';
        if (pending) view.handlers.onData(pending);
      });
    }
    input += data;
  }));
  on(terminal.onResize(reportSize));

  // Output: what the stream kept, then live updates, written to xterm as they
  // arrive (it parses in slices that leave room for each frame) as long as
  // what it has not parsed stays under the high-water mark.
  let unparsed = 0;
  const backlog: string[] = [];
  let backlogLength = 0;
  /** Dropping output until a snapshot arrives. */
  let skipping = false;
  let skippedAt = 0;
  /** The snapshot was asked for; the next reset ends the skip. */
  let resyncAsked = false;
  let refillTimer = 0;
  let resyncTimer = 0;
  let lastActivity = 0;
  const highWater = () => (view.isActive ? ACTIVE_HIGH_WATER : PARKED_HIGH_WATER);
  const write = (data: string) => {
    unparsed += data.length;
    terminal.write(data, () => {
      unparsed = Math.max(0, unparsed - data.length);
      if (backlog.length) scheduleRefill();
      else if (skipping) requestResync();
    });
  };
  const clearBacklog = () => {
    backlog.length = 0;
    backlogLength = 0;
    window.clearTimeout(refillTimer);
    refillTimer = 0;
  };
  function refill() {
    window.clearTimeout(refillTimer);
    refillTimer = 0;
    while (backlog.length && unparsed < highWater()) {
      const data = backlog.shift()!;
      backlogLength -= data.length;
      write(data);
    }
    if (skipping) requestResync();
  }
  function scheduleRefill() {
    if (view.isActive) refill();
    else if (!refillTimer) refillTimer = window.setTimeout(refill, PARKED_REFILL_MS);
  }
  const endSkip = () => {
    skipping = false;
    resyncAsked = false;
    window.clearTimeout(resyncTimer);
    resyncTimer = 0;
  };
  const cancelOutputTimers = () => {
    clearBacklog();
    endSkip();
  };
  /** Starts over from what the stream kept, when no snapshot comes. */
  const catchUpLocally = () => {
    endSkip();
    terminal.reset();
    view.promptMarkers = [];
    const kept = stream.snapshot();
    if (kept) write(kept);
  };
  /** Once what was handed to xterm is parsed (and, parked, a while after the
   * skip began), asks for the screen as it is now. */
  function requestResync() {
    if (!skipping || resyncAsked || unparsed > 0 || backlog.length) return;
    const wait = view.isActive ? 0 : skippedAt + PARKED_RESYNC_DELAY_MS - Date.now();
    if (wait > 0) {
      window.clearTimeout(resyncTimer);
      resyncTimer = window.setTimeout(requestResync, wait);
      return;
    }
    resyncAsked = true;
    if (!view.handlers.onRequestSnapshot?.()) {
      catchUpLocally();
      return;
    }
    window.clearTimeout(resyncTimer);
    resyncTimer = window.setTimeout(catchUpLocally, RESYNC_TIMEOUT_MS);
  }
  const skipAhead = () => {
    skipping = true;
    skippedAt = Date.now();
    clearBacklog();
    view.handlers.onSkipOutput?.();
    requestResync();
  };
  const push = (data: string) => {
    if (skipping) return;
    if (!backlog.length && unparsed < highWater()) {
      write(data);
      return;
    }
    backlog.push(data);
    backlogLength += data.length;
    if (backlogLength > (view.isActive ? ACTIVE_BACKLOG_LIMIT : PARKED_BACKLOG_LIMIT)) skipAhead();
    else if (!view.isActive) scheduleRefill();
  };
  // Kept output was laid out for the widths the PTY had back then (and a
  // truncated tail may start mid-sequence): replaying it here would garble
  // progress bars and prompts, so prefer the backend's screen snapshot.
  const kept = stream.snapshot();
  if (kept && !view.handlers.onRequestSnapshot?.()) write(kept);
  const unsubscribe = stream.subscribe((update) => {
    if (update.kind === 'reset') {
      // While skipping, only a reset after this view's own request counts:
      // another window's snapshot would leave this one's output paused.
      if (skipping && !resyncAsked) return;
      endSkip();
      clearBacklog();
      terminal.reset();
      view.promptMarkers = [];
      if (update.data) write(update.data);
      return;
    }
    push(update.data);
    const now = Date.now();
    if (now - lastActivity > ACTIVITY_THROTTLE_MS) {
      lastActivity = now;
      view.handlers.onActivity?.();
    }
  });

  return view;
}
