import { ClipboardAddon, type ClipboardSelectionType, type IClipboardProvider } from '@xterm/addon-clipboard';
import { FitAddon } from '@xterm/addon-fit';
import { ProgressAddon } from '@xterm/addon-progress';
import { SearchAddon } from '@xterm/addon-search';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type IDisposable, type IMarker, type ITheme } from '@xterm/xterm';
import { TERMINAL_STREAM_LIMIT, type TerminalStream } from '@todex/protocol/terminalStream';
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
const HIDDEN_FLUSH_MS = 250;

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
  /** The kept output lost its start: ask the backend for the screen instead.
   * True when a snapshot is on its way (it arrives as a reset). */
  onRequestSnapshot?: () => boolean;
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

/** An xterm instance in its own element, which moves between the components
 * showing it (see `terminalViews`) and keeps parsing output in between. */
export type TerminalView = {
  host: HTMLDivElement;
  terminal: Terminal;
  searchAddon: SearchAddon;
  colors: TerminalColors;
  promptMarkers: IMarker[];
  /** On screen; only then it is fitted, drawn with WebGL, and may write the clipboard. */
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
  const colors = resolveColors(THEME_TOKENS);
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
      view.colors = resolveColors(THEME_TOKENS);
      terminal.options.theme = terminalTheme(view.colors);
    },
    setActive: (active) => {
      view.isActive = active;
      if (!active) {
        cancelFit();
        webgl?.dispose();
        webgl = null;
        return;
      }
      if (!webgl && !webglFailed) {
        try {
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            webglFailed = true;
            addon.dispose();
            if (webgl === addon) webgl = null;
          });
          terminal.loadAddon(addon);
          webgl = addon;
        } catch {
          webglFailed = true;
        }
      }
      view.requestFit();
      terminal.refresh(0, terminal.rows - 1);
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
    dispose: () => {
      unsubscribe();
      cancelFlush();
      cancelFit();
      window.clearTimeout(resizeTimer);
      disposables.forEach((disposable) => disposable.dispose());
      webgl?.dispose();
      webgl = null;
      terminal.dispose();
      host.remove();
    },
  };
  // Only visible terminals hold a WebGL context (browsers cap how many a page
  // may have). A lost or unavailable context falls back to the DOM renderer.
  let webgl: WebglAddon | null = null;
  let webglFailed = false;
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
  on(terminal.onData((data) => view.handlers.onData(data)));
  on(terminal.onResize(reportSize));

  // Output: what the stream kept, then live updates written once a frame.
  let pending = '';
  let writeFrame = 0;
  let writeTimer = 0;
  let lastActivity = 0;
  const flush = () => {
    writeFrame = 0;
    writeTimer = 0;
    if (!pending) return;
    terminal.write(pending);
    pending = '';
  };
  const cancelFlush = () => {
    window.cancelAnimationFrame(writeFrame);
    window.clearTimeout(writeTimer);
    writeFrame = 0;
    writeTimer = 0;
  };
  // Frames stop in a hidden window, so output is flushed on a timer there.
  const scheduleFlush = () => {
    if (writeFrame || writeTimer) return;
    if (document.hidden) writeTimer = window.setTimeout(flush, HIDDEN_FLUSH_MS);
    else writeFrame = window.requestAnimationFrame(flush);
  };
  // Kept output was laid out for the widths the PTY had back then (and a
  // truncated tail may start mid-sequence): replaying it here would garble
  // progress bars and prompts, so prefer the backend's screen snapshot.
  const kept = stream.snapshot();
  if (kept && !view.handlers.onRequestSnapshot?.()) terminal.write(kept);
  const unsubscribe = stream.subscribe((update) => {
    if (update.kind === 'reset') {
      cancelFlush();
      pending = '';
      terminal.reset();
      view.promptMarkers = [];
      if (update.data) terminal.write(update.data);
      return;
    }
    pending += update.data;
    if (pending.length > TERMINAL_STREAM_LIMIT) {
      // More than the stream keeps arrived unwritten: redraw from what it
      // kept instead of writing (and holding) all of it.
      cancelFlush();
      pending = '';
      terminal.reset();
      view.promptMarkers = [];
      terminal.write(stream.snapshot());
    } else {
      scheduleFlush();
    }
    const now = Date.now();
    if (now - lastActivity > ACTIVITY_THROTTLE_MS) {
      lastActivity = now;
      view.handlers.onActivity?.();
    }
  });

  return view;
}
