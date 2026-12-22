import { useCallback, useEffect, useRef, useState } from 'react';
import { IconArrowDownSLine, IconArrowUpSLine, IconCloseLine, IconSearchLine } from '@/components/foundations/icons/icons';
import type { TerminalStream } from '@todex/protocol/terminalStream';
import { pasteNeedsConfirmation, sanitizePaste } from '@todex/protocol/terminalText';
import { Input } from '@/components/base/input/input';
import { ConfirmDialog } from '@/components/ui/modal';
import { ContextMenu, Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { IconAction } from '@/components/ui/icon-action';
import { toast } from '@/components/ui/toast-store';
import { cx } from '@/utils/cx';
import { t as translate, useT } from '../i18n';
import { platform } from '../platform';
import { terminalViews, type TerminalViewPool } from '../session/terminal/terminalViewPool';
import { terminalFontFamily, useTerminalPreferences } from '../session/terminalPreferences';
import { IS_MAC, createTerminalView, imagesOf, opaque, type TerminalView, type TerminalViewUi, type XtermTerminalHandlers } from './terminalView';

export type { XtermTerminalHandlers } from './terminalView';

type Props = XtermTerminalHandlers & {
  stream: TerminalStream;
  isActive: boolean;
  isDisabled?: boolean;
};

/** The pool lives in the session layer, which only parks and disposes views. */
const views = terminalViews as TerminalViewPool<TerminalView>;

export function XtermTerminal({ stream, isActive, isDisabled = false, ...handlers }: Props) {
  const t = useT();
  const preferences = useTerminalPreferences();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<TerminalView | null>(null);
  const handlersRef = useRef(handlers);
  const preferencesRef = useRef(preferences);
  handlersRef.current = handlers;
  preferencesRef.current = preferences;
  if (viewRef.current) viewRef.current.handlers = handlers;

  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findResult, setFindResult] = useState<{ index: number; count: number } | null>(null);
  const [pendingPaste, setPendingPaste] = useState<string | null>(null);
  const [linkHint, setLinkHint] = useState('');

  const pasteText = useCallback((text: string) => {
    const terminal = viewRef.current?.terminal;
    if (!terminal || !text || terminal.options.disableStdin) return;
    if (pasteNeedsConfirmation(text, terminal.modes.bracketedPasteMode)) {
      setPendingPaste(text);
      return;
    }
    terminal.paste(sanitizePaste(text));
  }, []);

  /** Pastes each stored image's path on its own, as agent CLIs expect. */
  const pasteImages = useCallback(async (files: File[]) => {
    const upload = handlersRef.current.onPasteImages;
    if (!upload || !files.length || viewRef.current?.terminal.options.disableStdin) return;
    let paths: string[];
    try {
      paths = await upload(files);
    } catch {
      return;
    }
    for (const path of paths) viewRef.current?.terminal.paste(path);
    viewRef.current?.terminal.focus();
  }, []);

  const copySelection = useCallback(() => {
    const selection = viewRef.current?.terminal.getSelection() ?? '';
    if (selection) void navigator.clipboard?.writeText(selection).catch(() => undefined);
    return Boolean(selection);
  }, []);

  const requestPaste = useCallback(() => {
    viewRef.current?.terminal.focus();
    // Desktop: a native paste event, so no clipboard read permission is
    // needed; it reaches the paste listener like a keyboard paste.
    const desktopPaste = platform.app.paste;
    if (desktopPaste) {
      desktopPaste();
      return;
    }
    void navigator.clipboard?.readText().then(pasteText).catch(() => undefined);
  }, [pasteText]);

  const clearTerminal = useCallback(() => {
    viewRef.current?.terminal.clear();
    if (viewRef.current) viewRef.current.promptMarkers = [];
    handlersRef.current.onClear?.();
  }, []);

  const jumpToPrompt = useCallback((direction: -1 | 1) => {
    const view = viewRef.current;
    if (!view) return;
    const { terminal } = view;
    const top = terminal.buffer.active.viewportY;
    const lines = view.promptMarkers.filter((marker) => !marker.isDisposed).map((marker) => marker.line);
    const target = direction < 0
      ? [...lines].reverse().find((line) => line < top)
      : lines.find((line) => line > top);
    if (target !== undefined) terminal.scrollToLine(target);
    else if (direction > 0) terminal.scrollToBottom();
  }, []);

  const openFind = useCallback(() => {
    setFindOpen(true);
    const selection = viewRef.current?.terminal.getSelection() ?? '';
    if (selection && !selection.includes('\n')) setFindQuery(selection);
  }, []);

  const runSearch = useCallback((query: string, direction: 'next' | 'previous', incremental = false) => {
    const view = viewRef.current;
    if (!view) return;
    const { searchAddon: search, colors } = view;
    if (!query) {
      search.clearDecorations();
      setFindResult(null);
      return;
    }
    const options = {
      incremental,
      decorations: {
        matchBackground: opaque(colors.searchMatch),
        matchOverviewRuler: opaque(colors.searchMatch),
        activeMatchBackground: opaque(colors.searchActive),
        activeMatchColorOverviewRuler: opaque(colors.searchActive),
      },
    };
    if (direction === 'next') search.findNext(query, options);
    else search.findPrevious(query, options);
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindResult(null);
    viewRef.current?.searchAddon.clearDecorations();
    viewRef.current?.terminal.focus();
  }, []);

  // The view's key and paste handlers read the latest callbacks here.
  const uiRef = useRef<TerminalViewUi | null>(null);
  const actions = { copySelection, openFind, clearTerminal, jumpToPrompt, pasteText, pasteImages };
  uiRef.current ??= { setLinkHint, setHasSelection, setFindResult, actions };
  uiRef.current.actions = actions;

  // Shows the stream's view: the one parked when this terminal was last left,
  // or a new one. Leaving parks it again, so it keeps running off screen.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const owner = {};
    const ui = uiRef.current!;
    const view = views.acquire(stream, owner, () => createTerminalView(stream, container, {
      preferences: preferencesRef.current,
      handlers: handlersRef.current,
      ui,
    }));
    view.handlers = handlersRef.current;
    view.ui = ui;
    viewRef.current = view;
    view.attach(container);
    view.syncTheme();
    setHasSelection(view.terminal.hasSelection());

    // Dropped files never fall through to the page: a browser would open them
    // in place of the app.
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = handlersRef.current.onPasteImages ? 'copy' : 'none';
    };
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      const images = imagesOf(event.dataTransfer);
      if (handlersRef.current.onPasteImages && images.length) void ui.actions.pasteImages(images);
      else toast.info(translate('terminal.dropImagesOnly'));
    };
    const dropTarget = wrapperRef.current ?? container;
    dropTarget.addEventListener('dragover', onDragOver);
    dropTarget.addEventListener('drop', onDrop);

    let disposed = false;
    const resizeObserver = new ResizeObserver(view.requestFit);
    resizeObserver.observe(container);
    let dprMedia: MediaQueryList | null = null;
    const onDprChange = () => {
      watchDpr();
      view.requestFit();
    };
    const watchDpr = () => {
      dprMedia?.removeEventListener('change', onDprChange);
      dprMedia = typeof window.matchMedia === 'function'
        ? window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        : null;
      dprMedia?.addEventListener('change', onDprChange);
    };
    watchDpr();
    void document.fonts?.ready.then(() => {
      if (!disposed) view.requestFit();
    });

    return () => {
      disposed = true;
      resizeObserver.disconnect();
      dprMedia?.removeEventListener('change', onDprChange);
      dropTarget.removeEventListener('dragover', onDragOver);
      dropTarget.removeEventListener('drop', onDrop);
      viewRef.current = null;
      if (views.isOwner(stream, owner)) view.detach();
      views.release(stream, owner);
    };
  }, [stream]);

  // The palette follows the app's light/dark switch.
  useEffect(() => {
    const observer = new MutationObserver(() => viewRef.current?.syncTheme());
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.terminal.options.fontSize = preferences.fontSize;
    view.terminal.options.fontFamily = terminalFontFamily(preferences.fontFamily);
    view.terminal.options.cursorStyle = preferences.cursorStyle;
    view.requestFit();
  }, [preferences.cursorStyle, preferences.fontFamily, preferences.fontSize, stream]);

  useEffect(() => {
    if (viewRef.current) viewRef.current.terminal.options.disableStdin = isDisabled;
  }, [isDisabled, stream]);

  useEffect(() => { viewRef.current?.setActive(isActive); }, [isActive, stream]);

  useEffect(() => {
    if (findOpen) runSearch(findQuery, 'next', true);
  }, [findOpen, findQuery, runSearch]);

  const shortcut = (key: string) => (IS_MAC ? `⌘${key}` : `Ctrl+Shift+${key}`);
  return (
    <div className="relative h-full min-h-0 w-full">
      {/* Keep padding off the element FitAddon measures: with border-box sizing,
          getComputedStyle(parentElement) includes padding that FitAddon never subtracts. */}
      <div
        ref={wrapperRef}
        className="h-full min-h-0 w-full px-3 py-2"
        onContextMenu={(event) => {
          event.preventDefault();
          setHasSelection(Boolean(viewRef.current?.terminal.hasSelection()));
          setMenuPosition({ x: event.clientX, y: event.clientY });
        }}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) viewRef.current?.terminal.focus();
        }}
      >
        <div
          ref={containerRef}
          aria-label={t('xterm.interactive')}
          className="h-full min-h-0 w-full overflow-hidden"
          role="application"
          title={linkHint ? t('xterm.openLinkHint', { target: linkHint, key: IS_MAC ? '⌘' : 'Ctrl' }) : undefined}
        />
      </div>
      {findOpen ? (
        <div className="absolute end-3 top-2 z-10 flex max-w-[calc(100%-1.5rem)] items-center gap-1 rounded-xl border border-border-button-default bg-background-primary-default p-1 shadow-sm">
          <Input
            aria-label={t('xterm.find')}
            size="small"
            autoFocus
            value={findQuery}
            onChange={setFindQuery}
            placeholder={t('xterm.find')}
            leadingIcon={IconSearchLine}
            className="w-56 min-w-0 shrink"
            onKeyDown={(event) => {
              if (event.key === 'Enter') runSearch(findQuery, event.shiftKey ? 'previous' : 'next');
              if (event.key === 'Escape') closeFind();
            }}
          />
          <span className={cx('min-w-12 shrink-0 px-1 text-center text-caption-1-regular', findResult?.count === 0 && findQuery ? 'text-text-error-primary' : 'text-text-tertiary')}>
            {findQuery && findResult ? (findResult.count === 0 ? t('xterm.noMatches') : `${findResult.index + 1}/${findResult.count}`) : ''}
          </span>
          <IconAction size="sm" icon={IconArrowUpSLine} aria-label={t('xterm.findPrevious')} tooltip onClick={() => runSearch(findQuery, 'previous')} />
          <IconAction size="sm" icon={IconArrowDownSLine} aria-label={t('xterm.findNext')} tooltip onClick={() => runSearch(findQuery, 'next')} />
          <IconAction size="sm" icon={IconCloseLine} aria-label={t('xterm.closeFind')} tooltip onClick={closeFind} />
        </div>
      ) : null}
      <ContextMenu position={menuPosition} onClose={() => setMenuPosition(null)}>
        <Menu aria-label={t('xterm.menu')}>
          <MenuItem isDisabled={!hasSelection} trailing={shortcut('C')} onAction={() => { copySelection(); }}>{t('xterm.copy')}</MenuItem>
          <MenuItem isDisabled={isDisabled} trailing={shortcut('V')} onAction={requestPaste}>{t('xterm.paste')}</MenuItem>
          <MenuItem onAction={() => viewRef.current?.terminal.selectAll()}>{t('xterm.selectAll')}</MenuItem>
          <MenuSeparator />
          <MenuItem trailing={shortcut('F')} onAction={openFind}>{t('xterm.find')}</MenuItem>
          <MenuItem trailing={shortcut('K')} onAction={clearTerminal}>{t('xterm.clear')}</MenuItem>
        </Menu>
      </ContextMenu>
      <ConfirmDialog
        isOpen={pendingPaste !== null}
        onOpenChange={(open) => { if (!open) setPendingPaste(null); }}
        title={t('xterm.pasteConfirmTitle')}
        description={t('xterm.pasteConfirmDescription', { count: String((pendingPaste ?? '').split(/\r\n|\r|\n/).length) })}
        confirmLabel={t('xterm.pasteConfirm')}
        cancelLabel={t('xterm.cancel')}
        onConfirm={() => {
          const text = pendingPaste;
          setPendingPaste(null);
          if (text) viewRef.current?.terminal.paste(sanitizePaste(text));
          viewRef.current?.terminal.focus();
        }}
      >
        <pre dir="ltr" className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">
          {(pendingPaste ?? '').slice(0, 2000)}
        </pre>
      </ConfirmDialog>
    </div>
  );
}
