import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { isLocalNetworkAddress } from '../webAccess/network.ts';
import type { KindleDataSource } from './dataSource.ts';
import { KindleDashboardModel } from './layout.ts';

export type KindlePanelServerOptions = {
  dataSource: KindleDataSource;
  renderPng: (html: string) => Promise<Buffer>;
  getRefreshIntervalSec?: () => number;
  onSetRefreshIntervalSec?: (seconds: number) => void;
  log: (level: 'info' | 'warn' | 'error', event: string, data?: Record<string, unknown>) => void;
};

export type KindlePanelServer = {
  listen: (port: number) => Promise<void>;
  close: () => Promise<void>;
  port: () => number;
};

function previewHtml(intervalSec: number): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>TodeX Kindle 看板预览</title>
<style>
  body { background: #1e1e1e; color: #eee; font-family: -apple-system, sans-serif; display: flex; flex-direction: column; align-items: center; padding: 20px; margin: 0; }
  .bezel { background: #111; padding: 18px; border-radius: 20px; box-shadow: 0 12px 40px rgba(0,0,0,0.6); }
  img { display: block; cursor: pointer; background: #fff; border-radius: 4px; }
  .hint { margin-top: 12px; color: #aaa; font-size: 13px; }
</style>
</head>
<body>
  <div class="bezel"><img id="screen" src="/frame" width="600" height="800" /></div>
  <div class="hint">点击画面可直接模拟 Kindle 触摸交互（当前刷新间隔 ${intervalSec} 秒）</div>
  <script>
    const img = document.getElementById('screen');
    img.addEventListener('click', (e) => {
      const r = img.getBoundingClientRect();
      const x = Math.round((e.clientX - r.left) * 600 / r.width);
      const y = Math.round((e.clientY - r.top) * 800 / r.height);
      img.src = '/tap?x=' + x + '&y=' + y + '&t=' + Date.now();
    });
    setInterval(() => { img.src = '/frame?t=' + Date.now(); }, ${intervalSec * 1000});
  </script>
</body>
</html>`;
}

function sendBytes(res: ServerResponse, status: number, body: Buffer | string, headers: Record<string, string> = {}): void {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  res.writeHead(status, { 'content-length': String(buf.length), 'cache-control': 'no-store', ...headers });
  res.end(buf);
}

export function createKindlePanelServer(options: KindlePanelServerOptions): KindlePanelServer {
  const model = new KindleDashboardModel();
  const sockets = new Set<Socket>();
  let boundPort = 0;
  let lastPng: Buffer | null = null;
  let lastPngEtag = '';

  const currentIntervalSec = () => options.getRefreshIntervalSec?.() ?? 5;

  const renderCached = async (clientEtag: string): Promise<{ status: number; png?: Buffer; etag: string; fullRefresh: boolean; intervalSec: number }> => {
    const intervalSec = currentIntervalSec();
    const snap = await options.dataSource.snapshot(model.dayOffset);
    const doc = model.build(snap, intervalSec);
    if (clientEtag && clientEtag === doc.etag && !doc.fullRefresh) {
      return { status: 304, etag: doc.etag, fullRefresh: false, intervalSec };
    }
    if (lastPng && lastPngEtag === doc.etag) {
      return { status: 200, png: lastPng, etag: doc.etag, fullRefresh: doc.fullRefresh, intervalSec };
    }
    const png = await options.renderPng(doc.html);
    lastPng = png;
    lastPngEtag = doc.etag;
    return { status: 200, png, etag: doc.etag, fullRefresh: doc.fullRefresh, intervalSec };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!isLocalNetworkAddress(req.socket.remoteAddress)) {
      sendBytes(res, 403, 'Local network only\n', { 'content-type': 'text/plain; charset=utf-8' });
      return;
    }
    if (req.method !== 'GET') {
      sendBytes(res, 405, 'Method Not Allowed\n', { 'content-type': 'text/plain; charset=utf-8' });
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const batParam = url.searchParams.get('bat');
    const chgParam = url.searchParams.get('chg');
    model.updateDevice(
      batParam !== null && /^-?\d+$/.test(batParam) ? Number(batParam) : undefined,
      chgParam !== null ? chgParam === '1' : undefined,
    );

    if (url.pathname === '/ping') {
      sendBytes(res, 200, 'ok\n', { 'content-type': 'text/plain; charset=utf-8' });
      return;
    }

    if (url.pathname === '/' || url.pathname === '/preview') {
      sendBytes(res, 200, previewHtml(currentIntervalSec()), { 'content-type': 'text/html; charset=utf-8' });
      return;
    }

    if (url.pathname === '/frame') {
      const clientEtag = url.searchParams.get('etag') ?? '';
      const result = await renderCached(clientEtag);
      if (result.status === 304) {
        res.writeHead(304, {
          'x-etag': result.etag,
          'x-poll-interval': String(result.intervalSec),
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }
      sendBytes(res, 200, result.png!, {
        'content-type': 'image/png',
        'x-etag': result.etag,
        'x-full-refresh': result.fullRefresh ? '1' : '0',
        'x-poll-interval': String(result.intervalSec),
      });
      return;
    }

    if (url.pathname === '/tap') {
      const x = Number(url.searchParams.get('x') ?? '0') || 0;
      const y = Number(url.searchParams.get('y') ?? '0') || 0;
      const action = model.applyTap(x, y);
      if (action === 'exit') {
        sendBytes(res, 200, Buffer.alloc(0), { 'x-action': 'exit' });
        return;
      }
      if (action === 'config') {
        sendBytes(res, 200, Buffer.alloc(0), { 'x-action': 'config' });
        return;
      }
      if (typeof action === 'object' && action.type === 'interval') {
        options.onSetRefreshIntervalSec?.(action.seconds);
      }
      const result = await renderCached('');
      sendBytes(res, 200, result.png!, {
        'content-type': 'image/png',
        'x-etag': result.etag,
        'x-full-refresh': result.fullRefresh ? '1' : '0',
        'x-poll-interval': String(result.intervalSec),
      });
      return;
    }

    sendBytes(res, 404, 'Not Found\n', { 'content-type': 'text/plain; charset=utf-8' });
  };

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      options.log('warn', 'kindlePanel.requestFailed', { error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) {
        sendBytes(res, 500, 'Internal Server Error\n', { 'content-type': 'text/plain; charset=utf-8' });
      }
    });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    listen: (port: number) => new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        boundPort = addr && typeof addr === 'object' ? addr.port : port;
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '0.0.0.0');
    }),
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    }),
    port: () => boundPort,
  };
}
