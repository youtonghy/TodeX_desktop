/**
 * What a browser signed in to web access may ask of a backend. Requests go
 * out under this desktop's own device identity, so anything not listed here
 * is refused: a route a newer backend adds stays closed until it is reviewed.
 */

/** Settings the desktop user can open to browsers; all start closed. */
export const WEB_GRANTS = ['cli', 'ssh', 'agent-tools', 'agent-calling', 'smart-voice', 'history-cleanup'] as const;
export type WebGrant = (typeof WEB_GRANTS)[number];

export function normalizeGrants(value: unknown): WebGrant[] {
  return Array.isArray(value) ? WEB_GRANTS.filter((grant) => value.includes(grant)) : [];
}

type Rule = { methods?: readonly string[]; path: RegExp; grant?: WebGrant };

const READ = ['GET'] as const;

/** First match wins. Paths are matched as sent (percent-encoded). */
const REST_RULES: readonly Rule[] = [
  // Reading what the chat, the composer and the sidebar show.
  { methods: READ, path: /^\/health$/ },
  { methods: READ, path: /^\/v2\/(version|providers|agent-presets|agent-calling|agent-desktop|events)$/ },
  { methods: READ, path: /^\/v2\/providers\/(versions|models|image-input|commands|quota|claude-code\/quota)$/ },
  { methods: READ, path: /^\/v2\/catalog\/skills(\/|$)/ },
  // Names only; a single server's config carries its credentials.
  { methods: READ, path: /^\/v2\/catalog\/mcp$/ },
  { methods: READ, path: /^\/v2\/(transcription|auto-title)\/settings$/ },
  { methods: READ, path: /^\/v2\/ssh\/(hosts|settings)$/ },
  // Working: conversations, workspaces, files, Git, tasks, uploads, voice.
  { path: /^\/v2\/(conversations|workspaces|workspace|git|remote\/connections)(\/|$)/ },
  // (`/v2/uploads/link` stays closed: it names files on the client's disk.)
  { path: /^\/v2\/(kanban\/tasks|uploads|transcriptions)$/ },
  // Answers a login an agent is waiting for, like a permission request.
  { methods: ['POST'], path: /^\/v2\/ssh\/hosts\/[^/]+\/login$/ },
  // Settings, each behind its switch. The provider export carries API keys
  // in plain text and never leaves through a browser.
  { methods: [], path: /^\/v2\/agent-providers\/[^/]+\/export$/ },
  { grant: 'cli', path: /^\/v2\/(providers|agent-providers|catalog|instruction-presets|auto-title)(\/|$)/ },
  { grant: 'ssh', path: /^\/v2\/(ssh|ftp)(\/|$)/ },
  { grant: 'agent-tools', path: /^\/v2\/(agent-desktop|agent-browser)(\/|$)/ },
  { grant: 'agent-calling', path: /^\/v2\/(agent-calling|api-keys|agent-presets)(\/|$)/ },
  { grant: 'smart-voice', path: /^\/v2\/transcription\/settings$/ },
  { grant: 'history-cleanup', path: /^\/v2\/(history|native-history)(\/|$)/ },
];

/** Whether `path` can only mean what it spells: no dot segments, empty
 * segments, encoded separators or needlessly encoded characters (`%65xport`)
 * another parser could read differently. */
function isPlainPath(path: string): boolean {
  if (!path.startsWith('/') || path.includes('//') || /[\\\s#?]/.test(path)) return false;
  if (/%(2[DE]|3\d|4[1-9A-F]|5[0-9AF]|6[1-9A-F]|7[0-9AE])/i.test(path)) return false;
  try {
    return path.split('/').map(decodeURIComponent)
      .every((segment) => segment !== '.' && segment !== '..' && !/[/\\\0]/.test(segment));
  } catch {
    return false;
  }
}

export function allowsRequest(method: string, path: string, grants: readonly WebGrant[]): boolean {
  if (!isPlainPath(path)) return false;
  for (const rule of REST_RULES) {
    if (!rule.path.test(path)) continue;
    if (rule.methods) {
      if (rule.methods.includes(method)) return true;
      if (rule.methods.length === 0) return false;
      continue;
    }
    if (rule.grant && !grants.includes(rule.grant)) continue;
    return true;
  }
  return false;
}

/** The browser uses this desktop's history key. Registering, revoking or
 * granting keys would change who can read the history (and could lock this
 * desktop out), so of `history.*` only the reads pass. */
const COMMANDS = new Set([
  'server.ping',
  'session.resume',
  'history.encryption.get',
  'history.grant.list',
  'history.keys.list',
  'history.keys.wraps',
  'history.keys.wrapsBatch',
]);
const COMMAND_PREFIXES = ['conversation.', 'terminal.', 'agentBrowser.'];

export function allowsCommand(type: unknown): boolean {
  return typeof type === 'string' && (COMMANDS.has(type) || COMMAND_PREFIXES.some((prefix) => type.startsWith(prefix)));
}
