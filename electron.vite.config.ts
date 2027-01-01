import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { resolveBuildMetadata } from './scripts/build-metadata.ts';

const desktopRoot = import.meta.dirname;
const buildMeta = resolveBuildMetadata({ cwd: desktopRoot });
const buildDefines = {
  __TODEX_BUILD_VERSION__: JSON.stringify(buildMeta.version),
  __TODEX_BUILD_DATE__: JSON.stringify(buildMeta.date),
  __TODEX_BUILD_BRANCH__: JSON.stringify(buildMeta.branch),
  __TODEX_BUILD_COMMIT__: JSON.stringify(buildMeta.commit),
};
const rendererDevPort = Number(process.env.TODEX_RENDERER_PORT) || 45173;

/**
 * BoardUI source is licensed, so it lives in the private sibling checkout
 * ../TodeX_boardui (README "Development") and the renderer keeps importing it
 * through '@/components/base/…', '@/utils/cx' and friends.
 */
const boardUiRoot = resolve(desktopRoot, '../TodeX_boardui/src');
if (!existsSync(boardUiRoot)) {
  throw new Error(`BoardUI source not found at ${boardUiRoot}: clone the private youtonghy/TodeX_boardui next to TodeX_desktop.`);
}
const boardUiAliases = Object.fromEntries(
  ['components/base', 'components/application', 'components/foundations', 'utils', 'hooks'].map((dir) => [
    `@/${dir}`,
    resolve(boardUiRoot, dir),
  ]),
);
/** Packages the BoardUI files import: the checkout has no node_modules, so they come from this app's. */
const boardUiDependencies = [
  'react',
  'react-dom',
  'react-aria-components',
  '@internationalized/date',
  '@remixicon/react',
  '@hugeicons/react',
  '@dnd-kit/core',
  '@dnd-kit/sortable',
  '@dnd-kit/utilities',
  'motion',
  'recharts',
  'tailwind-merge',
];

/**
 * Content Security Policy of the bundled renderer. Scripts only come from the
 * app bundle ('wasm-unsafe-eval' lets Shiki compile its bundled Oniguruma
 * WebAssembly; it does not allow JS eval); connections go to whatever backend the user configured (any
 * http/https/ws/wss host, or a local IPC backend at todex-ipc:). Images allow remote http(s) for Markdown in chat.
 * Styles keep 'unsafe-inline' because React Aria, motion and xterm inject inline styles.
 * Build-only: the dev server needs inline React Refresh code and its HMR socket.
 */
const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https: todex-ipc:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: http: https: ws: wss: todex-ipc:",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');

const rendererCsp: Plugin = {
  name: 'todex-renderer-csp',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    attrs: { 'http-equiv': 'Content-Security-Policy', content: RENDERER_CSP },
    injectTo: 'head-prepend',
  }],
};

/**
 * Work around an electron-vite + Vite 8 mismatch: when the configured port is
 * busy, Vite falls back to the next free port without mutating
 * `server.config.server.port`, so electron-vite still points Electron's
 * `ELECTRON_RENDERER_URL` at the old port. Syncing the actual bound port on
 * `listening` keeps `ELECTRON_RENDERER_URL` accurate even on port fallback.
 */
const syncBoundPort: Plugin = {
  name: 'todex-sync-bound-port',
  apply: 'serve',
  configureServer(server) {
    server.httpServer?.once('listening', () => {
      const address = server.httpServer?.address();
      if (address && typeof address === 'object' && address.port) {
        server.config.server.port = address.port;
      }
    });
  },
};

export default defineConfig({
  main: {
    define: buildDefines,
    // The agent desktop executor speaks the shared protocol from main.
    resolve: {
      alias: {
        '@todex/protocol': resolve(desktopRoot, '../TodeX_protocol/src'),
        '@react-native-community/netinfo': resolve(desktopRoot, 'src/renderer/stubs/netinfo.ts'),
      },
    },
  },
  preload: {
    define: buildDefines,
    build: {
      rolldownOptions: {
        output: {
          format: 'cjs',
          codeSplitting: false,
          entryFileNames: '[name].cjs',
          chunkFileNames: '[name].cjs',
          assetFileNames: '[name].[ext]',
        },
      },
    },
  },
  renderer: {
    define: buildDefines,
    server: {
      host: '127.0.0.1',
      port: rendererDevPort,
    },
    resolve: {
      alias: {
        // BoardUI components import through '@/…' (see AGENTS.md); its
        // directories must come before the catch-all '@'.
        ...boardUiAliases,
        '@': resolve(desktopRoot, 'src/renderer'),
        '@renderer': resolve(desktopRoot, 'src/renderer'),
        '@todex/protocol': resolve(desktopRoot, '../TodeX_protocol/src'),
        '@noble/ciphers': resolve(desktopRoot, 'node_modules/@noble/ciphers'),
        '@noble/curves': resolve(desktopRoot, 'node_modules/@noble/curves'),
        '@noble/hashes': resolve(desktopRoot, 'node_modules/@noble/hashes'),
        '@noble/post-quantum': resolve(desktopRoot, 'node_modules/@noble/post-quantum'),
        '@react-native-community/netinfo': resolve(desktopRoot, 'src/renderer/stubs/netinfo.ts'),
      },
      dedupe: boardUiDependencies,
    },
    plugins: [react(), tailwindcss(), rendererCsp, syncBoundPort],
  },
});
