import { BrowserWindow } from 'electron';

export type HtmlPngCapture = {
  render: (html: string) => Promise<Buffer>;
  close: () => void;
};

const WIDTH = 600;
const HEIGHT = 800;

/** Captures static 600x800 HTML into an exact 600x800 PNG using a single
 * hidden offscreen Electron window with JavaScript disabled. */
export function createHtmlPngCapture(): HtmlPngCapture {
  let win: BrowserWindow | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  const ensureWindow = () => {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      useContentSize: true,
      show: false,
      skipTaskbar: true,
      focusable: false,
      enableLargerThanScreen: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        javascript: false,
        backgroundThrottling: false,
      },
    });
    win.setContentSize(WIDTH, HEIGHT);
    return win;
  };

  const renderOne = async (html: string): Promise<Buffer> => {
    if (closed) throw new Error('Kindle capture closed');
    const target = ensureWindow();
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    await target.loadURL(url);
    // Give Chromium one frame tick to finish rasterization.
    await new Promise((resolve) => setTimeout(resolve, 16));
    if (closed || target.isDestroyed()) throw new Error('Kindle capture closed');
    const image = await target.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
    const size = image.getSize();
    const normalized = size.width === WIDTH && size.height === HEIGHT
      ? image
      : image.resize({ width: WIDTH, height: HEIGHT, quality: 'good' });
    return normalized.toPNG();
  };

  return {
    render: (html: string) => {
      const task = queue.then(() => renderOne(html));
      queue = task.catch(() => undefined);
      return task;
    },
    close: () => {
      closed = true;
      if (win && !win.isDestroyed()) win.destroy();
      win = null;
    },
  };
}
