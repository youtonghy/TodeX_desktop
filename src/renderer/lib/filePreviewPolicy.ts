/**
 * Strict format allowlist and content validation for workspace/remote file previews.
 *
 * Only explicitly supported, safe formats are rendered in-app:
 * - Safe raster images (png/jpg/jpeg/gif/webp/avif/bmp) with matching MIME & strict base64 dataUrl
 * - Markdown documents (rendered without raw HTML)
 * - Known plain-text, config, and source code files (rendered as escaped highlighted text, never executed)
 * - HTML / XHTML / SVG files are routed exclusively to Desktop's isolated sandboxed BrowserPane
 *   (and marked incompatible where no isolated browser view exists)
 *
 * Every other format (PDF, Office docs, archives, executables, media, binaries, unknown extensions,
 * or text files carrying NUL/binary bytes) is rejected as incompatible to prevent injection attacks.
 */

export type PreviewFileLike = {
  name?: string;
  path: string;
  text?: string | null;
  mimeType: string;
  dataUrl?: string;
  sizeBytes?: number;
};

export type BrowserFileFormat = 'html' | 'svg';

export type IncompatiblePreviewReason = 'incompatible-format' | 'browser-required';

export type FilePreviewRoute =
  | { kind: 'browser'; format: BrowserFileFormat }
  | { kind: 'image'; mimeType: string }
  | { kind: 'markdown' }
  | { kind: 'code'; language: string }
  | { kind: 'unsupported'; reason: IncompatiblePreviewReason; formatLabel: string };

export type ValidatedPreviewFile =
  | { ok: true; kind: 'image'; mimeType: string; dataUrl: string }
  | { ok: true; kind: 'markdown'; text: string; empty: boolean }
  | { ok: true; kind: 'code'; language: string; text: string; empty: boolean }
  | { ok: false; reason: 'incompatible-format' | 'browser-required' | 'no-image-data'; formatLabel: string };

const BROWSER_HTML_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const BROWSER_SVG_EXTENSIONS = new Set(['svg']);

export const SAFE_RASTER_IMAGE_MIMES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdown', 'mkd']);

/** Exact lowercase filenames (including extensionless files and dotfiles) safe to preview as text. */
const SAFE_TEXT_FILENAMES: Readonly<Record<string, string>> = {
  'cmakelists.txt': 'cmake',
  'cargo.lock': 'toml',
  'podfile.lock': 'yaml',
  'pnpm-lock.yaml': 'yaml',
  'yarn.lock': 'yaml',
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  podfile: 'ruby',
  brewfile: 'ruby',
  vagrantfile: 'ruby',
  jenkinsfile: 'groovy',
  procfile: 'shellscript',
  license: 'plaintext',
  licence: 'plaintext',
  readme: 'plaintext',
  changelog: 'plaintext',
  authors: 'plaintext',
  contributors: 'plaintext',
  notice: 'plaintext',
  copying: 'plaintext',
  todo: 'plaintext',
  '.editorconfig': 'ini',
  '.gitignore': 'gitignore',
  '.gitattributes': 'gitignore',
  '.gitmodules': 'ini',
  '.dockerignore': 'gitignore',
  '.npmignore': 'gitignore',
  '.prettierignore': 'gitignore',
  '.eslintignore': 'gitignore',
  '.prettierrc': 'json',
  '.eslintrc': 'json',
  '.babelrc': 'json',
  '.npmrc': 'ini',
  '.yarnrc': 'yaml',
  '.nvmrc': 'plaintext',
  '.node-version': 'plaintext',
  '.python-version': 'plaintext',
  '.ruby-version': 'plaintext',
  '.tool-versions': 'plaintext',
  '.env': 'dotenv',
};

/** Explicitly allowed text / source / config extensions mapped to a fixed Shiki language id. */
const SAFE_TEXT_EXTENSIONS: Readonly<Record<string, string>> = {
  astro: 'astro',
  bash: 'shellscript',
  bat: 'bat',
  c: 'c',
  cc: 'cpp',
  cfg: 'ini',
  cjs: 'javascript',
  clj: 'clojure',
  cmake: 'cmake',
  cmd: 'bat',
  conf: 'ini',
  cpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  csv: 'csv',
  cts: 'typescript',
  cxx: 'cpp',
  dart: 'dart',
  diff: 'diff',
  dockerfile: 'dockerfile',
  editorconfig: 'ini',
  elm: 'elm',
  env: 'dotenv',
  erl: 'erlang',
  ex: 'elixir',
  exs: 'elixir',
  fish: 'shellscript',
  fs: 'fsharp',
  fsx: 'fsharp',
  go: 'go',
  gradle: 'groovy',
  graphql: 'graphql',
  gql: 'graphql',
  groovy: 'groovy',
  h: 'c',
  hcl: 'hcl',
  hpp: 'cpp',
  hs: 'haskell',
  http: 'http',
  ini: 'ini',
  ipynb: 'json',
  java: 'java',
  jl: 'julia',
  js: 'javascript',
  json: 'json',
  json5: 'json5',
  jsonc: 'jsonc',
  jsx: 'jsx',
  kt: 'kotlin',
  kts: 'kotlin',
  less: 'less',
  lock: 'plaintext',
  log: 'plaintext',
  lua: 'lua',
  m: 'objective-c',
  makefile: 'makefile',
  mdx: 'mdx',
  mjs: 'javascript',
  mm: 'objective-cpp',
  mts: 'typescript',
  nim: 'nim',
  patch: 'diff',
  php: 'php',
  pl: 'perl',
  plist: 'xml',
  pm: 'perl',
  prisma: 'prisma',
  properties: 'ini',
  proto: 'proto',
  ps1: 'powershell',
  py: 'python',
  r: 'r',
  rb: 'ruby',
  rs: 'rust',
  rst: 'plaintext',
  sass: 'sass',
  scala: 'scala',
  scss: 'scss',
  sh: 'shellscript',
  sol: 'solidity',
  sql: 'sql',
  svelte: 'svelte',
  swift: 'swift',
  tex: 'latex',
  tf: 'hcl',
  toml: 'toml',
  ts: 'typescript',
  tsv: 'csv',
  tsx: 'tsx',
  txt: 'plaintext',
  typ: 'typst',
  vb: 'vb',
  vue: 'vue',
  wat: 'wat',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  zig: 'zig',
  zsh: 'shellscript',
};

/** Strictly matches a valid base64 raster image data URL (never SVG or HTML). */
const SAFE_RASTER_DATA_URL_RE = /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp));base64,[A-Za-z0-9+/]+=*$/;

/** Strictly matches a valid base64 SVG data URL for isolated sandboxed browser views only. */
const SAFE_SVG_DATA_URL_RE = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/;

/** MIME types that must never be treated as plain text even if renamed to a text extension. */
const DISALLOWED_TEXT_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-tar',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/wasm',
  'application/x-msdownload',
  'application/x-mach-binary',
  'application/x-elf',
]);

export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? '';
}

/** Lowercase extension without the leading dot; dotfiles like `.gitignore` have no extension. */
export function fileExtension(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Short label describing the file's format for incompatible-format notices. */
export function fileFormatLabel(path: string): string {
  const ext = fileExtension(path);
  return ext ? `.${ext}` : (fileNameOf(path) || path);
}

export function browserFileFormat(path: string): BrowserFileFormat | null {
  const ext = fileExtension(path);
  if (BROWSER_HTML_EXTENSIONS.has(ext)) return 'html';
  if (BROWSER_SVG_EXTENSIONS.has(ext)) return 'svg';
  return null;
}

export function isBrowserPreviewFile(path: string): boolean {
  return browserFileFormat(path) !== null;
}

export function isSafeSvgDataUrl(value: string | undefined): boolean {
  return typeof value === 'string' && SAFE_SVG_DATA_URL_RE.test(value);
}

export function textLanguageForFile(path: string): string | null {
  const name = fileNameOf(path).toLowerCase();
  if (!name) return null;
  if (SAFE_TEXT_FILENAMES[name]) return SAFE_TEXT_FILENAMES[name];
  if (name.startsWith('dockerfile.') || name.startsWith('containerfile.')) return 'dockerfile';
  if (name.startsWith('makefile.')) return 'makefile';
  if (name.startsWith('.env.')) return 'dotenv';
  const ext = fileExtension(path);
  return ext ? (SAFE_TEXT_EXTENSIONS[ext] ?? null) : null;
}

/**
 * Classifies how a path should be previewed BEFORE fetching its content.
 * Unknown or active-content formats are rejected early so they are never read or rendered.
 */
export function classifyFilePreview(
  path: string,
  options?: { browserPreviewSupported?: boolean },
): FilePreviewRoute {
  const browserFormat = browserFileFormat(path);
  if (browserFormat) {
    if (options?.browserPreviewSupported) {
      return { kind: 'browser', format: browserFormat };
    }
    return { kind: 'unsupported', reason: 'browser-required', formatLabel: fileFormatLabel(path) };
  }

  const ext = fileExtension(path);
  if (ext && SAFE_RASTER_IMAGE_MIMES[ext]) {
    return { kind: 'image', mimeType: SAFE_RASTER_IMAGE_MIMES[ext] };
  }

  if (ext && MARKDOWN_EXTENSIONS.has(ext)) {
    return { kind: 'markdown' };
  }

  const language = textLanguageForFile(path);
  if (language) {
    return { kind: 'code', language };
  }

  return { kind: 'unsupported', reason: 'incompatible-format', formatLabel: fileFormatLabel(path) };
}

function normalizeMime(mimeType: string | undefined): string {
  return (mimeType ?? '').split(';', 1)[0].trim().toLowerCase();
}

/** Detects binary/control-character payloads disguised under a text file extension. */
export function containsUnsafeBinaryContent(text: string): boolean {
  if (text.includes('\u0000')) return true;
  const sampleLen = Math.min(text.length, 8192);
  if (sampleLen === 0) return false;
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const code = text.charCodeAt(i);
    // Allow TAB (9), LF (10), FF (12), CR (13); flag other C0 control bytes.
    if (code < 32 && code !== 9 && code !== 10 && code !== 12 && code !== 13) {
      controlCount += 1;
    }
  }
  return controlCount / sampleLen > 0.02;
}

/**
 * Validates a fetched file payload against the strict preview policy before rendering.
 * Never permits SVG/HTML/active rendering inside WorkspaceFilePreview.
 */
export function validatePreviewFile(file: PreviewFileLike): ValidatedPreviewFile {
  const route = classifyFilePreview(file.path, { browserPreviewSupported: false });
  if (route.kind === 'unsupported') {
    return { ok: false, reason: route.reason, formatLabel: route.formatLabel };
  }
  if (route.kind === 'browser') {
    return { ok: false, reason: 'browser-required', formatLabel: fileFormatLabel(file.path) };
  }

  const reportedMime = normalizeMime(file.mimeType);

  if (route.kind === 'image') {
    // Allow exact MIME match, or legacy backends that report octet-stream / empty MIME.
    const mimeAcceptable = reportedMime === route.mimeType
      || reportedMime === ''
      || reportedMime === 'application/octet-stream';
    if (!mimeAcceptable) {
      return { ok: false, reason: 'incompatible-format', formatLabel: fileFormatLabel(file.path) };
    }
    const match = typeof file.dataUrl === 'string' ? SAFE_RASTER_DATA_URL_RE.exec(file.dataUrl) : null;
    if (!match || match[1] !== route.mimeType) {
      return { ok: false, reason: 'no-image-data', formatLabel: fileFormatLabel(file.path) };
    }
    return { ok: true, kind: 'image', mimeType: route.mimeType, dataUrl: file.dataUrl! };
  }

  // Text-based previews (Markdown & whitelisted code/config/plain text).
  if (DISALLOWED_TEXT_MIMES.has(reportedMime) || reportedMime.startsWith('image/') || reportedMime.startsWith('audio/') || reportedMime.startsWith('video/')) {
    return { ok: false, reason: 'incompatible-format', formatLabel: fileFormatLabel(file.path) };
  }
  if (typeof file.text !== 'string') {
    return { ok: false, reason: 'incompatible-format', formatLabel: fileFormatLabel(file.path) };
  }
  if (containsUnsafeBinaryContent(file.text)) {
    return { ok: false, reason: 'incompatible-format', formatLabel: fileFormatLabel(file.path) };
  }

  if (route.kind === 'markdown') {
    return { ok: true, kind: 'markdown', text: file.text, empty: file.text.length === 0 };
  }
  return { ok: true, kind: 'code', language: route.language, text: file.text, empty: file.text.length === 0 };
}
