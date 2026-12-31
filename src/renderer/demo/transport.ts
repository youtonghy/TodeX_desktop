// In-memory stand-in for the todex-agentd transport used by the demo preview.
// REST paths answer from ./fixtures; the socket opens at once, backfills
// subscriptions and plays a canned turn for every prompt, so the real session
// reducers build the timeline, running state and usage exactly as they would.
import { FOLD_CONFIG } from '@/components/application/agent-avatar/model';
import type {
  SecureRequest,
  SecureResponse,
  SecureSocket,
  SecureSocketOptions,
  SecureStreamResponse,
  SecureTransport,
} from '@todex/protocol/secureTransport';
import { isSshPqKexPolicy, type SshCapabilities, type SshPqKexPolicy } from '@todex/protocol/ssh';
import type { AgentCallingSettings, AgentPreset, ApiKeySummary, ConversationEvent, ConversationManifest, DshPackage, DshPluginList, DshPluginOperation, DshPluginRow, McpCatalog, McpServerCatalogDescriptor, ProviderKind, SkillCatalog, SkillCatalogDescriptor } from '@todex/protocol/v2';
import { applyMergePatch, setAt, type SettingsObject } from '../lib/cliSettings';
import { isDevVersion } from '../session/helpers';
import { isSmartWorkModeProvider } from '../session/smartWorkMode';
import { TRANSCRIPTION_MASKED_KEY, TRANSCRIPTION_PROVIDERS, type TranscriptionSettingsInput } from '@todex/protocol/transcription';
import { demoMesh } from './mesh';
import * as fixtures from './fixtures';

const demoBackendVersion = isDevVersion(__TODEX_BUILD_VERSION__)
  ? '2.2.0'
  : __TODEX_BUILD_VERSION__.trim().replace(/^v/i, '');

/** `?mesh=1` or `?mesh=local`: the demo backend is a node of the demo group. */
function demoInMeshGroup(): boolean {
  const mode = new URLSearchParams(window.location.search).get('mesh');
  return mode === '1' || mode === 'local';
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Journal = { manifest: ConversationManifest; events: ConversationEvent[] };

// Mutable copies so prompts, renames and kanban edits persist for the tab.
// Region failures are opt-in so the normal demo runs unchanged.
function demoClaudeRegionMode() {
  return new URLSearchParams(window.location.search).get('claude-region');
}

// `container=prepare`: the demo backend is a TodeX container that lacks
// Claude Code and installs it on a first send; the install never finishes,
// so the composer keeps showing it.
function demoContainerPrepare() {
  return new URLSearchParams(window.location.search).get('container') === 'prepare';
}

function demoProviderDrift() {
  return new URLSearchParams(window.location.search).has('provider-drift');
}

function demoClaudeThirdParty() {
  return new URLSearchParams(window.location.search).has('claude-third-party');
}

const journals = new Map<string, Journal>(
  [...fixtures.demoJournals, fixtures.demoPrivateJournal,
    ...(new URLSearchParams(window.location.search).has('turn-outline') ? [fixtures.demoLongJournal()] : [])].map((journal) => [journal.manifest.id, { manifest: { ...journal.manifest }, events: [...journal.events] }]),
);
let workspaces = [...fixtures.demoWorkspaces];
let workspaceTree: unknown = null;
let kanbanTasks = [...fixtures.demoKanbanTasks];
let demoUploadSeq = 0;
let cleanupPolicy = { enabled: false, maxAgeDays: null as number | null, maxTotalBytes: null as number | null };

/** Stable fake size per conversation: events plus an id-derived base. */
function demoConversationBytes(journal: Journal): number {
  const seed = [...journal.manifest.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return 40_000 + (seed % 97) * 23_000 + journal.events.length * 1_800;
}

type DemoSettingsFile = { path: string; format: 'json' | 'toml' | 'yaml'; text: string; settings: SettingsObject | null };

/** Enough TOML for the demo: scalars and arrays, then one `[table]` per nested object. */
function demoToml(settings: SettingsObject, prefix: string[] = []): string {
  const entries = Object.entries(settings);
  const isTable = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const scalars = entries.filter(([, value]) => !isTable(value)).map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`).join('');
  const header = prefix.length > 0 && scalars ? `\n[${prefix.join('.')}]\n` : '';
  const tables = entries.filter(([, value]) => isTable(value)).map(([key, value]) => demoToml(value as SettingsObject, [...prefix, key])).join('');
  return header + scalars + tables;
}

function demoSettingsFile(path: string, format: 'json' | 'toml', settings: SettingsObject): DemoSettingsFile {
  const text = format === 'toml' ? demoToml(settings).replace(/^\n/, '') : `${JSON.stringify(settings, null, 2)}\n`;
  return { path, format, text, settings };
}

const demoCliSettings: Record<string, DemoSettingsFile> = {
  'deepseek-harness': {
    path: '/home/demo/.dsh/profiles/acp/cordis.patch.yml',
    format: 'yaml',
    text: "# Your patch layer for this dsh profile, applied after every bundle layer.\n- id: llm-pi-ai\n  config:\n    providers:\n      team-gateway:\n        displayName: 团队网关\n        api: openai-completions\n        baseURL: https://gateway.example.com/v1\n        apiKeyEnv: TODEX_DSH_TEAM_GATEWAY_API_KEY\n        models:\n        - id: qwen3-coder\n- id: acp\n  config:\n    provider: team-gateway\n    model: qwen3-coder\n",
    settings: {},
  },
  'claude-code': demoSettingsFile('/home/demo/.claude/settings.json', 'json', {
    env: { ANTHROPIC_BASE_URL: 'https://gateway.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-demo-0000' },
    permissions: { defaultMode: 'acceptEdits', allow: ['Bash(pnpm test:*)'] },
    attribution: { commit: '', pr: '' },
    theme: 'dark',
    hooks: { Stop: [] },
  }),
  codex: demoSettingsFile('/home/demo/.codex/config.toml', 'toml', {
    model: 'gpt-5.5',
    model_reasoning_effort: 'high',
    approval_policy: 'on-request',
    sandbox_mode: 'workspace-write',
    sandbox_workspace_write: { network_access: true },
    tui: { notifications: ['agent-turn-complete', 'approval-requested'] },
    mcp_servers: { docs: { command: 'docs-mcp' } },
  }),
  pi: demoSettingsFile('/home/demo/.pi/agent/settings.json', 'json', {
    defaultProvider: 'anthropic',
    defaultModel: 'claude-opus-4-5',
    defaultThinkingLevel: 'medium',
    theme: 'dark',
    quietStartup: 'header',
    compaction: { enabled: true, reserveTokens: 16384 },
    enabledModels: ['anthropic/claude-opus-4-5', 'anthropic/claude-sonnet-4-5', 'openai/*'],
    packages: [
      'npm:@gotgenes/pi-permission-system',
      'npm:pi-mcp-adapter',
      'npm:pi-web-access',
      'npm:@tintinweb/pi-subagents',
      { source: 'npm:pi-context-prune', extensions: [], skills: [], prompts: [], themes: [] },
      'npm:pi-cache-optimizer',
      { source: 'npm:pi-skills', skills: ['!legacy/**'] },
      'npm:pi-tool-display',
    ],
    extensions: ['-builtin:mcp'],
  }),
};

function demoCliSettingsDocument(file: DemoSettingsFile) {
  const revision = [...file.text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7).toString(16);
  return { path: file.path, format: file.format, exists: true, revision, text: file.text, settings: file.settings };
}

const demoPiPackageMeta: Record<string, { name: string; version: string; description: string }> = {
  'npm:@gotgenes/pi-permission-system': { name: '@gotgenes/pi-permission-system', version: '40.1.2', description: 'Permission policies for Pi' },
  'npm:pi-mcp-adapter': { name: 'pi-mcp-adapter', version: '5.1.0', description: 'MCP adapter' },
  'npm:pi-web-access': { name: 'pi-web-access', version: '0.37.0', description: 'Web search and fetch' },
  'npm:@tintinweb/pi-subagents': { name: '@tintinweb/pi-subagents', version: '0.20.0', description: 'Subagents' },
  'npm:pi-context-prune': { name: 'pi-context-prune', version: '2.1.0', description: 'Context pruning' },
  'npm:pi-cache-optimizer': { name: 'pi-cache-optimizer', version: '1.4.0', description: 'Prompt cache optimizer' },
  'npm:pi-skills': { name: 'pi-skills', version: '0.3.1', description: 'A collection of community skills for Pi' },
  'npm:pi-tool-display': { name: 'pi-tool-display', version: '0.8.0', description: 'Tool output rendering' },
};
const demoPiPluginConfigs: Record<string, SettingsObject | null> = {
  'permission-system': {
    yoloMode: false,
    permission: {
      '*': 'ask',
      bash: { '*': 'allow', 'rm *': 'ask', 'sudo *': { action: 'deny', reason: 'No root on this host' }, 'git push *': 'ask' },
      path_write: { '~/.ssh/*': 'deny', '~/.pi/agent/settings.json': 'ask' },
    },
  },
  'web-access': { provider: 'exa', braveApiKey: '__todex_secret__', tavilyApiKey: '$TAVILY_API_KEY' },
};
let demoPiMcp: SettingsObject | null = {
  mcpServers: {
    context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'], description: 'Library documentation' },
    linear: { url: 'https://mcp.linear.app/mcp', exposure: 'deferred', enabled: false },
  },
};
let demoPiOperation: { id: string; action: 'install' | 'remove'; source: string; status: string; startedAt: string; finishedAt?: string; error?: string } | null = null;

function demoPiPluginList() {
  const file = demoCliSettings.pi;
  const settings = file.settings ?? {};
  const entries = Array.isArray(settings.packages) ? settings.packages : [];
  const extensions = Array.isArray(settings.extensions) ? settings.extensions : [];
  const packages = entries.map((entry) => {
    const object = typeof entry === 'object' && entry !== null ? entry as SettingsObject : null;
    const source = object ? String(object.source) : String(entry);
    const disabled = object !== null && Object.keys(object).length === 5 && ['extensions', 'skills', 'prompts', 'themes'].every((kind) => Array.isArray(object[kind]) && (object[kind] as unknown[]).length === 0);
    const meta = demoPiPackageMeta[source];
    return { source, state: object ? (disabled ? 'disabled' : 'filtered') : 'enabled', installedPath: `/home/demo/.pi/agent/npm/node_modules/${meta?.name ?? source.slice(4)}`, ...meta };
  });
  return {
    settingsPath: file.path,
    revision: demoCliSettingsDocument(file).revision,
    packages,
    builtins: ['mcp', 'codemode', 'tool-search', 'llama.cpp'].map((id) => ({ id, enabled: !extensions.includes(`-builtin:${id}`) })),
  };
}

// --- DeepSeek Harness plugins: a few rows of the composed acp profile ------

const DSH_PROFILE_PATCH = '/home/demo/.dsh/profiles/acp/cordis.patch.yml';
const demoDshRows: DshPluginRow[] = [
  ...['session-log-deepseek', 'plugin-package-inventory-deepseek'].map((id): DshPluginRow => ({
    id, name: `@deepseek-ai/dsh-${id}`, state: { kind: 'disabled' }, source: '@deepseek-ai/dsh-base', sourceLayer: 'bundle', patchedBy: ['/home/demo/.todex-agent/providers/deepseek-harness/todex.patch.yml'], locked: true, overridden: false, toggleable: false, configurable: false,
  })),
  { id: 'plugin-manager', name: '@deepseek-ai/dsh-plugin-manager', state: { kind: 'conditional', expression: "!ctx.get('profileContext')" }, source: '@deepseek-ai/dsh-base', sourceLayer: 'bundle', locked: false, overridden: false, toggleable: false, configurable: false },
  ...['tool-todo', 'tool-subagent', 'goal', 'tool-workflow'].map((id): DshPluginRow => ({
    id, name: `@deepseek-ai/dsh-${id}`, state: { kind: 'enabled' }, source: '@deepseek-ai/dsh-base', sourceLayer: 'bundle', locked: false, overridden: false, toggleable: true, configurable: false,
  })),
  { id: 'web', name: '@deepseek-ai/dsh-web', state: { kind: 'enabled' }, source: '@deepseek-ai/dsh-base', sourceLayer: 'bundle', locked: false, overridden: false, toggleable: true, configurable: true },
  { id: 'web-deepseek-api', name: '@deepseek-ai/dsh-web-deepseek-api', state: { kind: 'enabled' }, source: '@deepseek-ai/dsh-base', sourceLayer: 'bundle', locked: false, overridden: false, toggleable: true, configurable: true },
  { id: 'todex-mcp-docs', name: '@deepseek-ai/dsh-mcp-client', state: { kind: 'enabled' }, source: DSH_PROFILE_PATCH, sourceLayer: 'profile', locked: false, overridden: false, toggleable: true, configurable: false },
];
const demoDshPackages: DshPackage[] = [
  { name: '@deepseek-ai/dsh-base', bundle: true, selected: true, builtin: true },
  { name: '@deepseek-ai/dsh-acp-app', bundle: true, selected: true, builtin: true },
  { name: '@deepseek-ai/dsh-subagent-codex', spec: '0.2.1-rc.2', version: '0.2.1-rc.2', description: 'Codex as a dsh subagent provider', bundle: true, selected: true, builtin: false },
];
const demoDshConfigs: Record<string, SettingsObject> = {
  web: { searchProvider: 'deepseek-official', fetchProvider: 'http' },
  'web-deepseek-api': { sendOriginalQuestion: true, baseURL: 'https://api.deepseek.com/v1/tools' },
};
let demoDshRevision = 1;
let demoDshOperation: DshPluginOperation | null = null;

function demoDshPluginList(): DshPluginList {
  return {
    profilePath: DSH_PROFILE_PATCH,
    revision: `dsh-${demoDshRevision}`,
    manifestRevision: `dsh-manifest-${demoDshRevision}`,
    runtimeVersion: '0.2.1-rc.2',
    pnpmAvailable: true,
    rows: demoDshRows,
    packages: demoDshPackages,
    exemptions: [],
  };
}

function demoDshPluginsRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | null {
  const base = '/v2/providers/deepseek-harness/';
  if (!path.startsWith(base)) return null;
  const rest = path.slice(base.length);
  const conflict = () => json({ error: { code: 'CONFLICT', message: 'changed on disk' } }, 409);
  if (rest === 'plugins' && method === 'GET') return json(demoDshPluginList());
  if (rest === 'plugins/state' && method === 'PUT') {
    if (body.revision !== demoDshPluginList().revision) return conflict();
    const row = demoDshRows.find((item) => item.id === body.id);
    if (!row?.toggleable) return conflict();
    row.state = { kind: body.enabled ? 'enabled' : 'disabled' };
    demoDshRevision += 1;
    return json(demoDshPluginList());
  }
  if (rest === 'plugins/bundles' && method === 'PUT') {
    const pkg = demoDshPackages.find((item) => item.name === body.name);
    if (!pkg || pkg.builtin) return conflict();
    pkg.selected = Boolean(body.enabled);
    demoDshRevision += 1;
    return json(demoDshPluginList());
  }
  if (rest === 'plugins/operations' && method === 'POST') {
    const action = String(body.action) as DshPluginOperation['action'];
    demoDshOperation = { id: `dshpkg_demo_${Date.now()}`, action, source: String(body.source), status: 'running', startedAt: new Date().toISOString() };
    return json(demoDshOperation);
  }
  const operationId = rest.match(/^plugins\/operations\/([^/]+)$/)?.[1];
  if (operationId && method === 'GET') {
    if (!demoDshOperation || demoDshOperation.id !== operationId) return json({ error: { code: 'NOT_FOUND', message: 'operation not found' } }, 404);
    if (demoDshOperation.status === 'running') {
      // The demo finishes an operation on its first poll.
      const { action, source } = demoDshOperation;
      if (action === 'install' && !demoDshPackages.some((item) => item.name === source)) {
        demoDshPackages.push({ name: source, spec: 'latest', bundle: true, selected: true, builtin: false });
      } else if (action === 'remove') {
        demoDshPackages.splice(demoDshPackages.findIndex((item) => item.name === source), 1);
      }
      demoDshRevision += 1;
      demoDshOperation = { ...demoDshOperation, status: 'succeeded', finishedAt: new Date().toISOString() };
    }
    return json(demoDshOperation);
  }
  const plugin = rest.match(/^plugin-config\/([^/]+)$/)?.[1];
  if (plugin && demoDshConfigs[plugin]) {
    const document = () => ({ id: plugin, revision: `dsh-${demoDshRevision}`, config: demoDshConfigs[plugin], overridden: false });
    if (method === 'GET') return json(document());
    if (method === 'PATCH') {
      if (body.revision !== document().revision) return conflict();
      const patch = body.patch as SettingsObject;
      demoDshConfigs[plugin] = { ...demoDshConfigs[plugin], ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null)) };
      demoDshRevision += 1;
      return json(document());
    }
  }
  return null;
}

/** `@tintinweb/pi-subagents` templates: front matter written one `key: value` line each (strings as JSON). */
const DEMO_PI_BUILT_IN_SUBAGENTS = ['general-purpose', 'Explore', 'Plan'];
const demoPiSubagentTemplates = new Map<string, { frontMatter: SettingsObject; body: string }>([
  ['auditor', { frontMatter: { display_name: 'Security Auditor', description: 'Reviews code for vulnerabilities', color: 'red', tools: 'read, grep, find, ls', thinking: 'high' }, body: 'You are a security auditor. Report findings with file paths and severity.' }],
]);

function demoPiSubagentTemplateDocument(file: string) {
  const template = demoPiSubagentTemplates.get(file)!;
  const lines = Object.entries(template.frontMatter).map(([name, value]) => `${name}: ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`);
  const content = `${lines.length ? `---\n${lines.join('\n')}\n---\n\n` : ''}${template.body}\n`;
  return { file, path: `/home/demo/.pi/agent/agents/${file}.md`, revision: demoRevision(content), content, frontMatter: template.frontMatter, body: template.body };
}

function demoPiSubagentTemplateList() {
  const isStub = (file: string) => {
    const template = demoPiSubagentTemplates.get(file)!;
    return DEMO_PI_BUILT_IN_SUBAGENTS.includes(file) && !template.body && Object.keys(template.frontMatter).length === 1 && template.frontMatter.enabled === false;
  };
  const templates = [...demoPiSubagentTemplates.keys()].filter((file) => !isStub(file)).sort().map((file) => {
    const { frontMatter } = demoPiSubagentTemplates.get(file)!;
    const text = (name: string) => (typeof frontMatter[name] === 'string' && frontMatter[name] ? frontMatter[name] as string : undefined);
    const name = text('name') ?? file;
    return { file, name, displayName: text('display_name'), description: text('description'), color: text('color'), model: text('model'), enabled: frontMatter.enabled !== false, overridesBuiltIn: DEMO_PI_BUILT_IN_SUBAGENTS.includes(name) };
  });
  const builtIns = DEMO_PI_BUILT_IN_SUBAGENTS.map((name) => {
    const overriding = templates.find((template) => template.name === name);
    if (overriding) return { name, state: 'overridden' as const, file: overriding.file };
    return demoPiSubagentTemplates.has(name) && isStub(name) ? { name, state: 'disabled' as const, file: name } : { name, state: 'enabled' as const };
  });
  return { dir: '/home/demo/.pi/agent/agents', templates, builtIns };
}

/** Parses the demo's own `key: value` front matter; enough for text typed in the source view. */
function demoParseTemplate(content: string): { frontMatter: SettingsObject; body: string } {
  const match = content.replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) return { frontMatter: {}, body: content.trim() };
  const frontMatter: SettingsObject = {};
  for (const line of match[1].split('\n')) {
    const at = line.indexOf(':');
    if (at <= 0) continue;
    const raw = line.slice(at + 1).trim();
    let value: unknown = raw;
    try { value = JSON.parse(raw); } catch { /* a bare string */ }
    if (raw !== '') frontMatter[line.slice(0, at).trim()] = value;
  }
  return { frontMatter, body: match[2].trim() };
}

function demoPiSubagentTemplatesRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | null {
  const base = '/v2/providers/pi/subagent-templates';
  const conflict = (message: string) => json({ error: { code: 'CONFLICT', message } }, 409);
  const notFound = (file: string) => json({ error: { code: 'NOT_FOUND', message: `${file}.md does not exist` } }, 404);
  const input = (previous?: SettingsObject) => (typeof body.content === 'string'
    ? demoParseTemplate(body.content)
    : { frontMatter: applyMergePatch(previous ?? {}, body.frontMatter as SettingsObject), body: String(body.body ?? '').trim() });
  if (path === base && method === 'GET') return json(demoPiSubagentTemplateList());
  if (path === base && method === 'POST') {
    const file = String(body.file);
    if (demoPiSubagentTemplates.has(file)) return conflict(`${file}.md already exists`);
    demoPiSubagentTemplates.set(file, input());
    return json(demoPiSubagentTemplateDocument(file));
  }
  const builtIn = path.startsWith(`${base}/built-ins/`) ? decodeURIComponent(path.slice(`${base}/built-ins/`.length)) : null;
  if (builtIn !== null && method === 'PUT') {
    const state = demoPiSubagentTemplateList().builtIns.find((item) => item.name === builtIn);
    if (!state) return notFound(builtIn);
    if (state.state === 'overridden') return conflict(`${builtIn} is replaced by ${state.file}.md`);
    if (body.enabled) demoPiSubagentTemplates.delete(builtIn);
    else demoPiSubagentTemplates.set(builtIn, { frontMatter: { enabled: false }, body: '' });
    return json(demoPiSubagentTemplateList());
  }
  const file = path.startsWith(`${base}/`) ? decodeURIComponent(path.slice(base.length + 1)) : null;
  if (file === null) return null;
  if (!demoPiSubagentTemplates.has(file)) return notFound(file);
  if (method === 'GET') return json(demoPiSubagentTemplateDocument(file));
  if (method === 'PUT') {
    if (body.revision !== demoPiSubagentTemplateDocument(file).revision) return conflict(`${file}.md changed on disk`);
    demoPiSubagentTemplates.set(file, input(demoPiSubagentTemplates.get(file)!.frontMatter));
    return json(demoPiSubagentTemplateDocument(file));
  }
  if (method === 'DELETE') {
    demoPiSubagentTemplates.delete(file);
    return json({ file });
  }
  return null;
}

function demoPiPluginsRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | null {
  const file = demoCliSettings.pi;
  const save = (settings: SettingsObject) => Object.assign(file, demoSettingsFile(file.path, 'json', settings));
  if (path === '/v2/providers/pi/plugins' && method === 'GET') return json(demoPiPluginList());
  if (path === '/v2/providers/pi/plugins/state' && method === 'PUT') {
    if (body.revision !== demoPiPluginList().revision) return json({ error: { code: 'CONFLICT', message: 'settings changed on disk' } }, 409);
    const settings = { ...(file.settings ?? {}) };
    if (typeof body.builtin === 'string') {
      const off = `-builtin:${body.builtin}`;
      const extensions = (Array.isArray(settings.extensions) ? settings.extensions : []).filter((entry) => entry !== off && entry !== `+builtin:${body.builtin}`);
      settings.extensions = body.enabled ? extensions : [...extensions, off];
    } else {
      const source = String(body.source);
      settings.packages = (Array.isArray(settings.packages) ? settings.packages : []).map((entry) => {
        const entrySource = typeof entry === 'object' && entry !== null ? (entry as SettingsObject).source : entry;
        if (entrySource !== source) return entry;
        return body.enabled ? source : { source, extensions: [], skills: [], prompts: [], themes: [] };
      });
    }
    save(settings);
    return json(demoPiPluginList());
  }
  if (path === '/v2/providers/pi/plugins/operations' && method === 'POST') {
    demoPiOperation = { id: `pipkg_demo_${Date.now()}`, action: body.action === 'remove' ? 'remove' : 'install', source: String(body.source), status: 'running', startedAt: new Date().toISOString() };
    return json(demoPiOperation);
  }
  const operationId = path.match(/^\/v2\/providers\/pi\/plugins\/operations\/([^/]+)$/)?.[1];
  if (operationId && method === 'GET') {
    if (!demoPiOperation || demoPiOperation.id !== operationId) return json({ error: { code: 'NOT_FOUND', message: 'operation not found' } }, 404);
    if (demoPiOperation.status === 'running') {
      // The demo finishes an operation on its first poll.
      const { action, source } = demoPiOperation;
      const settings = { ...(file.settings ?? {}) };
      const entries = Array.isArray(settings.packages) ? settings.packages : [];
      const sourceOf = (entry: unknown) => (typeof entry === 'object' && entry !== null ? (entry as SettingsObject).source : entry);
      settings.packages = action === 'install' ? [...entries.filter((entry) => sourceOf(entry) !== source), source] : entries.filter((entry) => sourceOf(entry) !== source);
      save(settings);
      demoPiOperation = { ...demoPiOperation, status: 'succeeded', finishedAt: new Date().toISOString() };
    }
    return json(demoPiOperation);
  }
  const plugin = path.match(/^\/v2\/providers\/pi\/plugin-config\/([^/]+)$/)?.[1];
  if (plugin) {
    const stored = demoPiPluginConfigs[plugin] ?? null;
    const document = () => {
      const current = demoPiPluginConfigs[plugin] ?? null;
      const text = current ? JSON.stringify(current) : null;
      return { plugin, path: `/home/demo/.pi/agent/${plugin}.json`, exists: current !== null, revision: demoRevision(text), settings: current ?? {} };
    };
    if (method === 'GET') return json(document());
    if (method === 'PATCH') {
      if (body.revision !== document().revision) return json({ error: { code: 'CONFLICT', message: 'settings changed on disk' } }, 409);
      let next = applyMergePatch(stored ?? {}, body.patch as SettingsObject);
      for (const replacePath of Array.isArray(body.replace) ? body.replace as string[][] : []) {
        let value: unknown = body.patch;
        for (const key of replacePath) value = (value as SettingsObject | undefined)?.[key];
        next = setAt(next, replacePath, value);
      }
      demoPiPluginConfigs[plugin] = next;
      return json(document());
    }
  }
  const templates = demoPiSubagentTemplatesRoute(method, path, body);
  if (templates) return templates;
  if (path === '/v2/providers/pi/mcp') {
    const document = () => {
      const text = demoPiMcp ? JSON.stringify(demoPiMcp) : null;
      const list = demoPiPluginList();
      return {
        path: '/home/demo/.pi/agent/mcp.json',
        exists: demoPiMcp !== null,
        revision: demoRevision(text),
        config: demoPiMcp ?? {},
        builtinEnabled: list.builtins.some((builtin) => builtin.id === 'mcp' && builtin.enabled),
        adapterInstalled: list.packages.some((pkg) => pkg.source.includes('pi-mcp-adapter') && pkg.state !== 'disabled'),
      };
    };
    if (method === 'GET') return json(document());
    if (method === 'PATCH') {
      if (body.revision !== document().revision) return json({ error: { code: 'CONFLICT', message: 'mcp.json changed on disk' } }, 409);
      const patch = body.patch as SettingsObject;
      const next: SettingsObject = { ...(demoPiMcp ?? {}) };
      const servers = { ...(next.mcpServers as SettingsObject | undefined) };
      for (const [name, entry] of Object.entries((patch.mcpServers as SettingsObject | undefined) ?? {})) {
        if (entry === null) delete servers[name];
        else servers[name] = entry;
      }
      if (patch.mcpServers) next.mcpServers = servers;
      if (patch.autoEnableCodemode === null) delete next.autoEnableCodemode;
      else if (patch.autoEnableCodemode !== undefined) next.autoEnableCodemode = patch.autoEnableCodemode;
      demoPiMcp = next;
      return json(document());
    }
  }
  return null;
}

type DemoInstructionPreset = { id: string; name: string; text: string; revision: number; updatedAt: number };
const demoInstructionFiles: Record<string, { path: string; text: string | null; presetId?: string; written?: string }> = {
  'claude-code': { path: '/home/demo/.claude/CLAUDE.md', text: '# Personal rules\n\n- Answer in Chinese.\n- Prefer pnpm.\n' },
  codex: { path: '/home/demo/.codex/AGENTS.md', text: null },
  pi: { path: '/home/demo/.pi/agent/AGENTS.md', text: null },
  'deepseek-harness': { path: '/home/demo/.dsh/AGENTS.md', text: null },
};
let demoInstructionPresets: DemoInstructionPreset[] = [
  { id: 'demo-preset-team', name: 'Team defaults', text: '# Team defaults\n\n- Run the tests before committing.\n- Keep commits small.\n', revision: 1, updatedAt: Date.now() },
];

const demoRevision = (text: string | null) => (text === null ? 'missing' : [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7).toString(16));

function demoInstructionsDocument(provider: string) {
  const file = demoInstructionFiles[provider];
  const revision = demoRevision(file.text);
  return { path: file.path, exists: file.text !== null, revision, text: file.text ?? '', presetId: file.presetId, drifted: Boolean(file.presetId) && file.written !== revision };
}

function demoPresetView(preset: DemoInstructionPreset) {
  return { ...preset, usedBy: Object.keys(demoInstructionFiles).filter((provider) => demoInstructionFiles[provider].presetId === preset.id) };
}

function demoInstructionsRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | undefined {
  const conflict = () => json({ error: { code: 'CONFLICT', message: 'changed on disk' } }, 409);
  const fileMatch = path.match(/^\/v2\/providers\/(claude-code|codex|pi|deepseek-harness)\/instructions(\/source)?$/);
  if (fileMatch) {
    const [, provider, source] = fileMatch;
    const file = demoInstructionFiles[provider];
    if (method === 'GET' && !source) return json(demoInstructionsDocument(provider));
    if (method !== 'PUT') return undefined;
    if (body.revision !== demoRevision(file.text)) return conflict();
    if (!source) {
      file.text = String(body.text);
      file.presetId = undefined;
    } else if (typeof body.presetId === 'string') {
      const preset = demoInstructionPresets.find((item) => item.id === body.presetId);
      if (!preset) return json({ error: { code: 'NOT_FOUND', message: 'instruction preset not found' } }, 404);
      file.text = preset.text;
      file.presetId = preset.id;
      file.written = demoRevision(preset.text);
    } else {
      file.presetId = undefined;
    }
    return json(demoInstructionsDocument(provider));
  }
  if (path === '/v2/instruction-presets') {
    if (method === 'GET') return json({ presets: demoInstructionPresets.map(demoPresetView) });
    if (method === 'POST') {
      const preset = { id: `demo-preset-${Date.now()}`, name: String(body.name).trim(), text: String(body.text), revision: 1, updatedAt: Date.now() };
      demoInstructionPresets.push(preset);
      return json(demoPresetView(preset), 201);
    }
    return undefined;
  }
  const presetMatch = path.match(/^\/v2\/instruction-presets\/([^/]+)$/);
  const preset = presetMatch ? demoInstructionPresets.find((item) => item.id === decodeURIComponent(presetMatch[1])) : undefined;
  if (!presetMatch) return undefined;
  if (!preset) return json({ error: { code: 'NOT_FOUND', message: 'instruction preset not found' } }, 404);
  if (method === 'DELETE') {
    demoInstructionPresets = demoInstructionPresets.filter((item) => item !== preset);
    for (const file of Object.values(demoInstructionFiles)) if (file.presetId === preset.id) file.presetId = undefined;
    return { status: 204, headers: {}, body: new Uint8Array() };
  }
  if (method !== 'PUT') return undefined;
  if (body.revision !== preset.revision) return conflict();
  const textChanged = preset.text !== body.text;
  Object.assign(preset, { name: String(body.name).trim(), text: String(body.text), revision: preset.revision + 1, updatedAt: Date.now() });
  const sync = textChanged ? Object.entries(demoInstructionFiles).filter(([, file]) => file.presetId === preset.id).map(([provider, file]) => {
    if (demoRevision(file.text) !== file.written) return { provider, status: 'drifted' };
    file.text = preset.text;
    file.written = demoRevision(file.text);
    return { provider, status: 'updated' };
  }) : [];
  return json({ preset: demoPresetView(preset), sync });
}

function nextDailyCleanupIso(): string {
  const next = new Date();
  next.setHours(4, 0, 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return next.toISOString();
}

function demoCleanupPolicy() {
  return { policy: cleanupPolicy, lastRun: null, nextRunAt: cleanupPolicy.enabled ? nextDailyCleanupIso() : null };
}

type DemoNativeSession = { id: string; title: string | null; cwd: string | null; createdAt: string | null; updatedAt: string; bytes: number | null; referencedBy: string[]; running: boolean };
const DAY = 86_400_000;
const demoNativeAt = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();
const demoNativeSessions: Record<string, DemoNativeSession[]> = {
  'claude-code': [
    { id: '0f9d6c1e-7a1b-4c55-9e1a-3c1b2a4d5e60', title: '重构结账页表单校验', cwd: `${fixtures.DEMO_ROOT}/lumen-web`, createdAt: demoNativeAt(1), updatedAt: demoNativeAt(0.1), bytes: 4_800_000, referencedBy: ['demo-conversation'], running: false },
    { id: '2b7e1d0c-4f3a-4e2b-8c9d-1a2b3c4d5e6f', title: '排查 Safari 下商品卡片抖动', cwd: `${fixtures.DEMO_ROOT}/lumen-web`, createdAt: demoNativeAt(0.2), updatedAt: demoNativeAt(0.01), bytes: 1_200_000, referencedBy: [], running: true },
    { id: '5c4b3a29-1807-4f6e-9d5c-4b3a29180716', title: '升级 Vite 到 7', cwd: `${fixtures.DEMO_ROOT}/infra-scripts`, createdAt: demoNativeAt(40), updatedAt: demoNativeAt(38), bytes: 9_600_000, referencedBy: [], running: false },
    { id: '7d6e5f40-3a2b-4c1d-8e9f-0a1b2c3d4e5f', title: null, cwd: `${fixtures.DEMO_ROOT}/lumen-api`, createdAt: demoNativeAt(12), updatedAt: demoNativeAt(11), bytes: 310_000, referencedBy: [], running: false },
  ],
  pi: [
    { id: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', title: '整理 design-tokens 命名', cwd: `${fixtures.DEMO_ROOT}/design-tokens`, createdAt: demoNativeAt(3), updatedAt: demoNativeAt(2), bytes: 420_000, referencedBy: [], running: false },
    { id: 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e', title: '为订单列表加分页', cwd: `${fixtures.DEMO_ROOT}/lumen-web`, createdAt: demoNativeAt(20), updatedAt: demoNativeAt(19), bytes: 880_000, referencedBy: ['demo-conversation-2'], running: false },
  ],
  codex: [
    { id: '019a1b2c-3d4e-7f50-8a6b-7c8d9e0f1a2b', title: '修复 CI 中的 flaky 测试', cwd: `${fixtures.DEMO_ROOT}/lumen-api`, createdAt: demoNativeAt(6), updatedAt: demoNativeAt(5), bytes: 2_300_000, referencedBy: [], running: false },
    { id: '019a1b2c-3d4e-7f50-8a6b-7c8d9e0f1a2c', title: '给支付回调加幂等', cwd: `${fixtures.DEMO_ROOT}/lumen-api`, createdAt: demoNativeAt(2), updatedAt: demoNativeAt(1), bytes: 760_000, referencedBy: ['demo-conversation-3'], running: false },
  ],
  'grok-build': [],
  devin: [
    { id: 'brisk-otter', title: '梳理部署脚本', cwd: `${fixtures.DEMO_ROOT}/infra-scripts`, createdAt: demoNativeAt(9), updatedAt: demoNativeAt(8), bytes: null, referencedBy: [], running: false },
    { id: 'quiet-heron', title: '补充 README', cwd: `${fixtures.DEMO_ROOT}/design-tokens`, createdAt: demoNativeAt(30), updatedAt: demoNativeAt(29), bytes: null, referencedBy: [], running: false },
  ],
};
const DEMO_NATIVE_ROOTS: Record<string, string> = {
  'claude-code': '/home/demo/.claude/projects',
  pi: '/home/demo/.pi/agent/sessions',
  codex: '/home/demo/.codex/sessions',
  'grok-build': '/home/demo/.grok/sessions',
  devin: '/home/demo/.local/share/devin/cli/sessions.db',
};
const demoNativePolicies: Record<string, typeof cleanupPolicy> = {
  'claude-code': { enabled: false, maxAgeDays: null, maxTotalBytes: null },
  pi: { enabled: false, maxAgeDays: null, maxTotalBytes: null },
  codex: { enabled: false, maxAgeDays: null, maxTotalBytes: null },
  'grok-build': { enabled: false, maxAgeDays: null, maxTotalBytes: null },
  devin: { enabled: false, maxAgeDays: null, maxTotalBytes: null },
};
let demoClaudeRetention: number | null = 30;

function demoNativeList(provider: string) {
  const sessions = demoNativeSessions[provider] ?? [];
  const totalBytes = provider === 'devin' ? 18_400_000 : sessions.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
  return { provider, root: DEMO_NATIVE_ROOTS[provider] ?? null, totalBytes, count: sessions.length, measuredAt: new Date().toISOString(), sessions };
}

function demoNativePolicy(provider: string) {
  const policy = demoNativePolicies[provider];
  return { policy, lastRun: null, nextRunAt: policy.enabled ? nextDailyCleanupIso() : null };
}

function demoNativeDelete(provider: string, ids: string[]) {
  const sessions = demoNativeSessions[provider] ?? [];
  const deleted: string[] = [];
  const skipped: Array<{ conversationId: string; code: string; message: string }> = [];
  let freedBytes = 0;
  for (const id of ids) {
    const index = sessions.findIndex((item) => item.id === id);
    if (index < 0) continue;
    const item = sessions[index];
    if (item.running || item.referencedBy.length > 0) {
      skipped.push({ conversationId: id, code: 'CONFLICT', message: 'session is in use' });
      continue;
    }
    freedBytes += item.bytes ?? 0;
    sessions.splice(index, 1);
    deleted.push(id);
  }
  return { deleted, skipped, freedBytes };
}

function demoDelete(ids: string[]) {
  const deleted: string[] = [];
  let freedBytes = 0;
  for (const id of ids) {
    const journal = journals.get(id);
    if (!journal) continue;
    freedBytes += demoConversationBytes(journal);
    journals.delete(id);
    deleted.push(id);
  }
  return { deleted, skipped: [], freedBytes };
}
let agentDesktop = { ...fixtures.demoAgentDesktop };
/** `/v2/ssh/agent-approval`: on and per host, the daemon's default. */
let agentSshApproval: { enabled: boolean; scope: 'host' | 'command' } = { enabled: true, scope: 'host' };
/** `/v2/ssh/settings`: the daemon's defaults. */
let sshConnectionSettings: {
  serverAliveEnabled: boolean;
  serverAliveInterval: number;
  serverAliveCountMax: number;
  acceptNewHostKeys: boolean;
  pqKexPolicy: SshPqKexPolicy;
} = {
  serverAliveEnabled: false,
  serverAliveInterval: 15,
  serverAliveCountMax: 3,
  acceptNewHostKeys: true,
  pqKexPolicy: 'prefer',
};
const demoSshCapabilities: SshCapabilities = {
  openSshVersion: 'OpenSSH_10.6p1, OpenSSL 3.4.0',
  postQuantumKexAlgorithms: [
    'mlkem768x25519-sha256',
    'mlkem768nistp256-sha256',
    'sntrup761x25519-sha512',
    'sntrup761x25519-sha512@openssh.com',
  ],
  postQuantumKexSupported: true,
  supportedKeyAlgorithms: ['ed25519', 'rsa', 'ecdsa', 'mldsa44-ed25519'],
  postQuantumKeySupported: true,
};

// Agent Calling: settings as the daemon reports them; listener changes only
// take effect "after a restart", so they leave `listening`/`baseUrl` alone.
const demoListenerRunning = { enabled: true, port: 7346 };
// `?agent-calling=off` starts with the MCP entry turned off.
const demoCallingOn = typeof location === 'undefined' || new URLSearchParams(location.search).get('agent-calling') !== 'off';
let agentCalling: AgentCallingSettings = {
  scope: { agents: null, models: {} },
  mcp: { enabled: demoCallingOn, approval: 'ask', childPermission: 'full-access', injected: demoCallingOn },
  apiListener: { enabled: true, host: '127.0.0.1', port: 7346, listening: true, baseUrl: 'http://127.0.0.1:7346/api/v1', pendingRestart: false },
  limits: { maxConcurrentCalls: 4, maxWaitSecs: 1200, defaultWaitSecs: 300 },
};
let apiKeys: ApiKeySummary[] = [
  { id: '3f9c2a7d1b6e4c08', name: 'CI 脚本', prefix: 'tdx_3f9c2a7d1b6e4c08', status: 'active', scopes: { agents: ['codex'], workspaces: [fixtures.DEMO_ROOT] },
    approval: 'auto-approve', createdAt: Date.now() - 12 * 86_400_000, expiresAt: Date.now() + 78 * 86_400_000, lastUsedAt: Date.now() - 3_600_000, revokedAt: null },
  { id: '8a01d55e2f3b9c47', name: '旧笔记本', prefix: 'tdx_8a01d55e2f3b9c47', status: 'revoked', scopes: {},
    approval: 'ask', createdAt: Date.now() - 90 * 86_400_000, expiresAt: null, lastUsedAt: Date.now() - 40 * 86_400_000, revokedAt: Date.now() - 30 * 86_400_000 },
];

function demoAgentCallingUpdate(body: Record<string, unknown>): SecureResponse {
  const scope = body.scope as AgentCallingSettings['scope'] | undefined;
  if (scope && Object.values(scope.models ?? {}).some((models) => !Array.isArray(models) || !models.length)) {
    return json({ error: { code: 'INVALID_REQUEST', message: 'scope.models lists must not be empty' } }, 400);
  }
  const mcpUpdate = (body.mcp ?? {}) as Partial<AgentCallingSettings['mcp']>;
  const nextScope = scope ?? agentCalling.scope;
  const mcpEnabled = typeof mcpUpdate.enabled === 'boolean' ? mcpUpdate.enabled : agentCalling.mcp.enabled;
  agentCalling = {
    ...agentCalling,
    scope: nextScope,
    mcp: {
      enabled: mcpEnabled,
      approval: mcpUpdate.approval ?? agentCalling.mcp.approval,
      childPermission: mcpUpdate.childPermission ?? agentCalling.mcp.childPermission,
      injected: mcpEnabled && (nextScope.agents === null || nextScope.agents.length > 0),
    },
  };
  return json(agentCalling);
}

function demoApiListenerUpdate(body: Record<string, unknown>): SecureResponse {
  const port = typeof body.port === 'number' ? body.port : agentCalling.apiListener.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 7345) {
    return json({ error: { code: 'INVALID_REQUEST', message: 'port must be 1-65535 and differ from the main listener' } }, 400);
  }
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : agentCalling.apiListener.enabled;
  agentCalling = {
    ...agentCalling,
    apiListener: { ...agentCalling.apiListener, enabled, port,
      pendingRestart: enabled !== demoListenerRunning.enabled || port !== demoListenerRunning.port },
  };
  return json(agentCalling);
}

// Agent presets: `?agent-presets=empty` starts with none (the empty state).
let agentPresets: AgentPreset[] = typeof location !== 'undefined' && new URLSearchParams(location.search).get('agent-presets') === 'empty' ? [] : [
  { id: 'ap-designer', name: '设计师', description: '界面与交互设计：出稿、改样式、检查设计系统用法时调用。',
    systemPrompt: '你是资深产品设计师。遵循项目的设计系统，只用语义 token，先给方案再改代码。',
    agent: 'claude-code', model: 'opus', reasoningEffort: 'high',
    avatar: { ...FOLD_CONFIG, foldShape: 'diamond', hue: 259, saturation: 75, eyes: 'curious', seed: 71 },
    revision: 2, updatedAt: Date.now() - 2 * 86_400_000 },
  { id: 'ap-reviewer', name: '代码审查', description: '提交前审查改动，找出正确性问题和遗漏的测试。',
    systemPrompt: '你是严格的代码审查者。只报告确有把握的问题，按严重程度排序，并给出修改建议。',
    agent: null, model: null, reasoningEffort: null, avatar: null, revision: 1, updatedAt: Date.now() - 5 * 86_400_000 },
];

// Voice input: `?voice=off` starts without a speech service.
const demoVoiceOff = typeof location !== 'undefined' && new URLSearchParams(location.search).get('voice') === 'off';
let transcription: TranscriptionSettingsInput = {
  provider: demoVoiceOff ? null : 'openai',
  language: '',
  openai: { apiKey: demoVoiceOff ? '' : TRANSCRIPTION_MASKED_KEY, baseUrl: '', model: '' },
  gemini: { apiKey: '', baseUrl: '', model: '' },
  deepseek: { apiKey: '', baseUrl: '', model: '' },
};

/** `/v2/transcription/settings` and `/v2/transcriptions`. */
function demoTranscriptionRoute(method: string, path: string, request: SecureRequest): SecureResponse | null {
  if (path === '/v2/transcriptions' && method === 'POST') {
    const clip = typeof request.body === 'string' ? request.body : decoder.decode(request.body?.slice(0, 16));
    if (!clip.startsWith('RIFF')) return json({ code: 'INVALID_REQUEST', message: 'the audio must be 16-bit PCM WAV' }, 400);
    return json({ text: '把结账页的错误提示改成行内显示', provider: transcription.provider, durationMs: 1000 });
  }
  if (path !== '/v2/transcription/settings') return null;
  if (method === 'PUT') {
    transcription = { ...transcription, ...readBody(request) };
    for (const id of TRANSCRIPTION_PROVIDERS) {
      if (transcription[id].apiKey) transcription = { ...transcription, [id]: { ...transcription[id], apiKey: TRANSCRIPTION_MASKED_KEY } };
    }
  }
  const { provider } = transcription;
  return json({ ...transcription, ready: provider !== null && transcription[provider].apiKey !== '', maxDurationMs: provider === 'deepseek' ? 120_000 : 240_000 });
}

/** `/v2/agent-presets`, validated like the daemon. */
function demoAgentPresetsRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | null {
  const invalid = (message: string) => json({ error: { code: 'INVALID_REQUEST', message } }, 400);
  const validate = (id: string | null): { input: Omit<AgentPreset, 'id' | 'revision' | 'updatedAt'> } | { error: SecureResponse } => {
    const name = String(body.name ?? '').trim();
    const description = String(body.description ?? '');
    const systemPrompt = String(body.systemPrompt ?? '');
    const agent = typeof body.agent === 'string' && body.agent ? body.agent as ProviderKind : null;
    const model = typeof body.model === 'string' && body.model ? body.model : null;
    const reasoningEffort = typeof body.reasoningEffort === 'string' && body.reasoningEffort ? body.reasoningEffort : null;
    if (!name || name.length > 80) return { error: invalid('name must be 1-80 characters') };
    if (agentPresets.some((item) => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) return { error: json({ error: { code: 'CONFLICT', message: `an agent preset named "${name}" already exists` } }, 409) };
    if (description.length > 500) return { error: invalid('description must be at most 500 characters') };
    if (!systemPrompt.trim() || encoder.encode(systemPrompt).length > 64 * 1024) return { error: invalid('systemPrompt must be 1 byte to 64 KiB') };
    if (model && !agent) return { error: invalid('model requires agent') };
    if (reasoningEffort && !model) return { error: invalid('reasoningEffort requires model') };
    const avatar = body.avatar ?? null;
    if (avatar !== null && (typeof avatar !== 'object' || Array.isArray(avatar))) return { error: invalid('avatar must be an object') };
    if (avatar && encoder.encode(JSON.stringify(avatar)).length > 4096) return { error: invalid('avatar is limited to 4 KiB') };
    return { input: { name, description, systemPrompt, agent, model, reasoningEffort, avatar: avatar as AgentPreset['avatar'] } };
  };
  if (path === '/v2/agent-presets') {
    if (method === 'GET') return json({ presets: agentPresets });
    if (method !== 'POST') return null;
    if (agentPresets.length >= 50) return invalid('at most 50 agent presets');
    const checked = validate(null);
    if ('error' in checked) return checked.error;
    const preset: AgentPreset = { id: `ap-${Date.now().toString(36)}`, ...checked.input, revision: 1, updatedAt: Date.now() };
    agentPresets = [...agentPresets, preset];
    return json(preset, 201);
  }
  const match = path.match(/^\/v2\/agent-presets\/([^/]+)$/);
  if (!match || (method !== 'PUT' && method !== 'DELETE')) return null;
  const preset = agentPresets.find((item) => item.id === decodeURIComponent(match[1]));
  if (!preset) return json({ error: { code: 'NOT_FOUND', message: 'agent preset not found' } }, 404);
  if (method === 'DELETE') {
    agentPresets = agentPresets.filter((item) => item !== preset);
    return { status: 204, headers: {}, body: new Uint8Array() };
  }
  if (body.revision !== preset.revision) return json({ error: { code: 'CONFLICT', message: 'agent preset changed meanwhile' } }, 409);
  const checked = validate(preset.id);
  if ('error' in checked) return checked.error;
  const next: AgentPreset = { ...preset, ...checked.input, revision: preset.revision + 1, updatedAt: Date.now() };
  agentPresets = agentPresets.map((item) => (item === preset ? next : item));
  return json(next);
}

function demoApiKeysRoute(method: string, path: string, body: Record<string, unknown>): SecureResponse | null {
  if (path === '/v2/api-keys' && method === 'POST') {
    const id = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const secret = [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 43);
    const key: ApiKeySummary = {
      id, name: String(body.name ?? '').trim() || 'key', prefix: `tdx_${id}`, status: 'active',
      scopes: (body.scopes ?? {}) as ApiKeySummary['scopes'], approval: (body.approval ?? 'ask') as ApiKeySummary['approval'],
      createdAt: Date.now(), expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : null, lastUsedAt: null, revokedAt: null,
    };
    apiKeys = [key, ...apiKeys];
    return json({ ...key, key: `tdx_${id}_${secret}` }, 201);
  }
  const match = path.match(/^\/v2\/api-keys\/([^/]+)$/);
  const key = match ? apiKeys.find((item) => item.id === decodeURIComponent(match[1])) : undefined;
  if (!match || (method !== 'PATCH' && method !== 'DELETE')) return null;
  if (!key) return json({ error: { code: 'NOT_FOUND', message: 'api key not found' } }, 404);
  if (method === 'DELETE') {
    apiKeys = apiKeys.map((item) => (item.id === key.id ? { ...item, status: 'revoked', revokedAt: Date.now() } : item));
    return json({ id: key.id, revoked: key.status !== 'revoked' });
  }
  const next: ApiKeySummary = {
    ...key,
    ...(typeof body.name === 'string' ? { name: body.name.trim() } : {}),
    ...(body.scopes ? { scopes: body.scopes as ApiKeySummary['scopes'] } : {}),
    ...(typeof body.approval === 'string' ? { approval: body.approval as ApiKeySummary['approval'] } : {}),
    ...('expiresAt' in body ? { expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : null } : {}),
  };
  next.status = next.revokedAt ? 'revoked' : next.expiresAt && next.expiresAt <= Date.now() ? 'expired' : 'active';
  apiKeys = apiKeys.map((item) => (item.id === key.id ? next : item));
  return json(next);
}
/** Deploys succeed in the preview; nothing is saved. */
function demoSshKeyDeploy(name: string, body: Record<string, unknown>): SecureResponse {
  const key = fixtures.demoSshKeys.keys.find((item) => item.name === name);
  const host = fixtures.demoSshHosts.hosts.find((item) => item.alias === body.alias)?.managed;
  if (!key || !host) return json({ error: { code: 'NOT_FOUND', message: `ssh key ${name} or host not found` } }, 404);
  return json({
    ok: true,
    durationMs: 820,
    alreadyInstalled: false,
    verified: true,
    host: { ...host, authMethod: undefined, identityFile: key.privateKeyPath },
    ...(body.disablePasswordLogin === true ? { passwordLogin: { status: 'disabled' } } : {}),
  });
}

const sockets = new Set<DemoSocket>();
const demoTerminals = new Map<string, { rows: number; cols: number; cwd: string }>();
const DEMO_TERMINAL_OUTPUT = [
  '\x1b[32m✓\x1b[0m 3 modules transformed.',
  'out/preload/index.cjs   2.16 kB',
  '',
  '\x1b[32m✓ built in 4ms\x1b[0m',
  '\x1b[36mvite v8.4.0 building client environment for production...\x1b[0m',
  '\x1b[32m✓\x1b[0m 2072 modules transformed.',
  'out/renderer/index.html                 0.55 kB',
  'out/renderer/assets/index-Cx35D7d-.css  203.09 kB',
  'out/renderer/assets/index-CG6VJKM9.js   3,081.58 kB',
  '',
  '\x1b[32m✓ built in 205ms\x1b[0m',
  ...Array.from({ length: 48 }, (_, index) => {
    const step = String(index + 1).padStart(2, '0');
    return `  \x1b[34m•\x1b[0m check step ${step}  \x1b[32mok\x1b[0m  src/checkout/step-${step}.ts`;
  }),
  'demo@lumen lumen-web % ',
].join('\r\n');

function json(value: unknown, status = 200): SecureResponse {
  return { status, headers: { 'content-type': 'application/json' }, body: encoder.encode(JSON.stringify(value)) };
}

function notFound(method: string, path: string): SecureResponse {
  console.info(`[demo] ${method} ${path} is not part of the preview`);
  return json({ error: { code: 'NOT_FOUND', message: `${path} is not available in the demo preview` } }, 404);
}

function readBody(request: SecureRequest): Record<string, unknown> {
  if (!request.body) return {};
  try {
    const text = typeof request.body === 'string' ? request.body : decoder.decode(request.body);
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function readQuery(request: SecureRequest, url: URL): URLSearchParams {
  const { query } = request;
  if (!query) return url.searchParams;
  if (typeof query === 'string') return new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  return new URLSearchParams(query);
}

function replay(journal: Journal, query: URLSearchParams) {
  const limit = Number(query.get('limit')) || 200;
  const before = query.get('beforeSequence');
  if (before !== null) {
    const events = journal.events.filter((event) => event.sequence <= Number(before)).slice(-limit);
    const first = events[0]?.sequence ?? Number(before) + 1;
    return { conversationId: journal.manifest.id, fromSequence: first, nextSequence: (events.at(-1)?.sequence ?? Number(before)) + 1, hasMore: first > 1, events };
  }
  const after = Number(query.get('afterSequence')) || 0;
  const events = journal.events.filter((event) => event.sequence > after).slice(0, limit);
  // An empty page leaves the cursor where it was; it is not a gap.
  const last = events.at(-1)?.sequence ?? after;
  return { conversationId: journal.manifest.id, fromSequence: after + 1, nextSequence: last + 1, hasMore: last < journal.events.length, events };
}

/** `GET /v2/conversations/{id}/turns`, as the daemon pages it. */
/** Conversations whose finished turns have workspace checkpoints in the
 * demo: just the design-tokens sync, so other replies keep their actions. */
const DEMO_CHECKPOINTED = new Set(['2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a']);

function demoCheckpoints(journal: Journal) {
  if (!DEMO_CHECKPOINTED.has(journal.manifest.id)) return [];
  return journal.events
    .filter((event) => event.type === 'turn.completed')
    .map((event) => {
      const turnId = String((event.payload as Record<string, unknown>).turnId ?? '');
      return { checkpointId: turnId, kind: 'turn', turnId, createdAt: event.time, terminal: 'turn.completed', skippedCount: 1 };
    });
}

function demoCheckpointPreview(checkpointId: string) {
  return {
    checkpointId,
    changes: [
      { path: 'packages/tokens/dist/tokens.css', change: 'modify' },
      { path: 'packages/tokens/src/dark.css', change: 'modify' },
      { path: 'reports/contrast.md', change: 'delete' },
    ],
    totalChanges: 3,
    skipped: [{ path: 'design/export.fig', reason: 'tooLarge' }],
    skippedCount: 1,
  };
}

function turns(journal: Journal, query: URLSearchParams) {
  const prompts = journal.events.filter((event) => event.type === 'message.created'
    && ['user', 'human'].includes(String((event.payload as Record<string, unknown>).role)));
  const limit = Math.min(Number(query.get('limit')) || 100, 200);
  const after = Number(query.get('afterSequence')) || 0;
  const before = query.get('beforeSequence') === null ? Infinity : Number(query.get('beforeSequence'));
  const range = prompts.filter((event) => event.sequence > after && event.sequence <= before);
  const events = range.slice(-limit);
  const hasMore = range.length > events.length;
  return {
    conversationId: journal.manifest.id, sequences: prompts.map((event) => event.sequence), events, hasMore,
    beforeSequence: hasMore ? events[0].sequence - 1 : 0,
  };
}

type DemoCatalog = {
  skills: SkillCatalog;
  mcp: McpCatalog;
  contents: Map<string, string>;
  configs: Map<string, unknown>;
};

// Per-provider copies so created, edited and deleted items stick for the tab.
const catalogs = new Map<ProviderKind, DemoCatalog>();

function demoCatalog(provider: ProviderKind): DemoCatalog {
  let catalog = catalogs.get(provider);
  if (!catalog) {
    const skills = fixtures.demoSkills(provider);
    const mcp = fixtures.demoMcp(provider);
    catalog = {
      skills: { ...skills, editable: true, creatableSources: ['shared-user', 'provider-user', 'shared-project', 'provider-project'] },
      mcp: { ...mcp, editable: true, creatableScopes: ['user', 'project'] },
      contents: new Map(skills.skills.map((skill) => [skill.resourceId, `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n# ${skill.name}\n\n演示数据，不会发送到任何后端。\n`])),
      configs: new Map(mcp.servers.map((server) => [server.resourceId, server.transport === 'http'
        ? { type: 'http', url: `https://mcp.example.com/${server.name}` }
        : { command: 'npx', args: ['-y', `${server.name}-mcp`] }])),
    };
    catalogs.set(provider, catalog);
  }
  return catalog;
}

function catalogRoute(method: string, path: string, provider: ProviderKind, body: Record<string, unknown>): SecureResponse {
  const catalog = demoCatalog(provider);
  const mcpConfig = (server: McpServerCatalogDescriptor) => ({
    descriptor: server,
    path: server.scope === 'user' ? '~/.claude.json' : '.mcp.json',
    format: 'json',
    config: catalog.configs.get(server.resourceId) ?? {},
  });
  const descriptionOf = (content: string) => /^description:[ \t]*(.*)$/m.exec(content)?.[1]?.trim() ?? '';
  if (path === '/v2/catalog/skills') {
    if (method === 'GET') return json(catalog.skills);
    const name = String(body.name ?? '');
    const content = String(body.content ?? '');
    const source = String(body.source ?? 'provider-project');
    const skill: SkillCatalogDescriptor = {
      resourceId: `${provider}:skill:${name}:${Date.now()}`,
      name,
      description: descriptionOf(content),
      scope: source.endsWith('user') ? 'user' : 'project',
      source,
      active: true,
      valid: true,
    };
    catalog.skills = { ...catalog.skills, skills: [...catalog.skills.skills, skill] };
    catalog.contents.set(skill.resourceId, content);
    return json(skill);
  }
  if (path === '/v2/catalog/mcp') {
    if (method === 'GET') return json(catalog.mcp);
    const name = String(body.name ?? '');
    const config = body.config as Record<string, unknown> | undefined;
    const server: McpServerCatalogDescriptor = {
      resourceId: `${provider}:mcp:${name}:${Date.now()}`,
      name,
      provider,
      scope: body.scope === 'user' ? 'user' : 'project',
      source: body.scope === 'user' ? 'claude-user' : 'claude-project',
      transport: config && 'url' in config ? 'http' : 'stdio',
      enabled: true,
      active: true,
    };
    catalog.mcp = { ...catalog.mcp, servers: [...catalog.mcp.servers, server] };
    catalog.configs.set(server.resourceId, config ?? {});
    return json(mcpConfig(server));
  }
  const skillMatch = path.match(/^\/v2\/catalog\/skills\/(.+)$/);
  const skill = skillMatch && catalog.skills.skills.find((item) => item.resourceId === decodeURIComponent(skillMatch[1]));
  if (skill) {
    if (method === 'GET') return json({ resourceId: skill.resourceId, content: catalog.contents.get(skill.resourceId) ?? '' });
    if (method === 'DELETE') {
      catalog.skills = { ...catalog.skills, skills: catalog.skills.skills.filter((item) => item !== skill) };
      return json({ resourceId: skill.resourceId, name: skill.name, path: skill.source });
    }
    const content = String(body.content ?? '');
    const updated = { ...skill, description: descriptionOf(content) };
    catalog.skills = { ...catalog.skills, skills: catalog.skills.skills.map((item) => item === skill ? updated : item) };
    catalog.contents.set(skill.resourceId, content);
    return json(updated);
  }
  const mcpMatch = path.match(/^\/v2\/catalog\/mcp\/(.+)$/);
  const server = mcpMatch && catalog.mcp.servers.find((item) => item.resourceId === decodeURIComponent(mcpMatch[1]));
  if (server) {
    if (method === 'GET') return json(mcpConfig(server));
    if (method === 'DELETE') {
      catalog.mcp = { ...catalog.mcp, servers: catalog.mcp.servers.filter((item) => item !== server) };
      return json({ resourceId: server.resourceId, name: server.name, path: mcpConfig(server).path });
    }
    const config = body.config as Record<string, unknown> | undefined;
    const updated = { ...server, name: String(body.name ?? server.name), transport: config && 'url' in config ? 'http' as const : 'stdio' as const };
    catalog.mcp = { ...catalog.mcp, servers: catalog.mcp.servers.map((item) => item === server ? updated : item) };
    catalog.configs.set(server.resourceId, config ?? {});
    return json(mcpConfig(updated));
  }
  return notFound(method, path);
}

let demoBrowserHosts = ['192.168.8.1', 'docs.example.com'];

function route(request: SecureRequest): SecureResponse {
  const method = request.method.toUpperCase();
  const url = new URL(request.path, fixtures.DEMO_SERVER_URL);
  const path = url.pathname;
  const query = readQuery(request, url);
  const provider = (query.get('provider') ?? 'claude-code') as ProviderKind;
  const now = new Date().toISOString();

  if (path.startsWith('/v2/catalog/')) return catalogRoute(method, path, provider, readBody(request));
  const exportAgent = path.match(/^\/v2\/agent-providers\/([^/]+)\/export$/)?.[1];
  if (exportAgent && method === 'GET') return demoProviderExport(decodeURIComponent(exportAgent));
  const settingsFile = demoCliSettings[path.match(/^\/v2\/providers\/([^/]+)\/settings$/)?.[1] ?? ''];
  if (settingsFile && method === 'GET') return json(demoCliSettingsDocument(settingsFile));
  const instructionsResponse = demoInstructionsRoute(method, path, readBody(request));
  if (instructionsResponse) return instructionsResponse;
  const transcriptionResponse = demoTranscriptionRoute(method, path, request);
  if (transcriptionResponse) return transcriptionResponse;
  const agentPresetResponse = demoAgentPresetsRoute(method, path, readBody(request));
  if (agentPresetResponse) return agentPresetResponse;
  const piPluginsResponse = demoPiPluginsRoute(method, path, readBody(request));
  if (piPluginsResponse) return piPluginsResponse;
  const dshPluginsResponse = demoDshPluginsRoute(method, path, readBody(request));
  if (dshPluginsResponse) return dshPluginsResponse;

  // Sites the agent browser may always open: a public one and the router.
  if (path === '/v2/agent-browser/hosts' && method === 'GET') return json({ hosts: demoBrowserHosts });
  const removedHost = path.match(/^\/v2\/agent-browser\/hosts\/(.+)$/)?.[1];
  if (removedHost && method === 'DELETE') {
    demoBrowserHosts = demoBrowserHosts.filter(host => host !== decodeURIComponent(removedHost));
    return json({ hosts: demoBrowserHosts });
  }

  // The agent camera: settings previews, the card's preview and the
  // recording view all show the same stand-in picture.
  if (path === '/v2/agent-desktop/camera/preview' && method === 'GET') {
    const deviceId = query.get('deviceId') ?? '';
    return json({ mimeType: 'image/svg+xml', dataUrl: demoCameraPicture(deviceId), deviceId });
  }
  const cameraFrame = path.match(/^\/v2\/conversations\/([^/]+)\/agent-desktop\/camera$/);
  if (cameraFrame && method === 'GET') {
    const session = demoCameraSessions.get(decodeURIComponent(cameraFrame[1]));
    const deviceId = session?.deviceId ?? query.get('deviceId') ?? 'demo-cam-builtin';
    if (!session && !demoCameraCards.has(decodeURIComponent(cameraFrame[1]))) {
      return json({ error: { code: 'NOT_FOUND', message: 'no camera for this conversation' } }, 404);
    }
    return json({
      mimeType: 'image/svg+xml', dataUrl: demoCameraPicture(deviceId), deviceId,
      ...(session ? { session: {
        sessionId: session.sessionId, deviceName: session.deviceName, capture: session.capture, maxSeconds: 600, maxFrames: 600,
        progress: { frames: 23, elapsedMs: 41_000, changeKbps: 6.4, rateFps: 1.6 },
      } } : {}),
    });
  }
  const revoked = path.match(/^\/v2\/conversations\/([^/]+)\/agent-desktop$/);
  if (revoked && method === 'DELETE') {
    const conversationId = decodeURIComponent(revoked[1]);
    const session = demoCameraSessions.get(conversationId);
    const journal = journals.get(conversationId);
    const capability = query.get('capability');
    if (session && journal && (!capability || capability === 'camera')) {
      demoCameraSessions.delete(conversationId);
      appendDemoEvent(journal, `${conversationId}-camera`, 'desktop.camera.session', {
        status: 'ended', sessionId: session.sessionId, reason: 'user', frames: 23, durationMs: 41_000, directory: '/tmp/todex/file/demo',
      });
    }
    return json({ conversationId, revoked: Boolean(session) });
  }
  const liveFrame = path.match(/^\/v2\/conversations\/[^/]+\/agent-desktop\/frame$/);
  if (liveFrame && method === 'GET') {
    if (DEMO_LIVE !== 'computer') return json({ error: { code: 'NOT_FOUND', message: 'no screen session' } }, 404);
    return json({ mimeType: 'image/svg+xml', dataUrl: demoScreen('computer') });
  }
  const agentShot = path.match(/^\/v2\/conversations\/[^/]+\/agent-shots\/([^/]+)$/);
  if (agentShot && method === 'GET') {
    const shotId = decodeURIComponent(agentShot[1]);
    return json({ shotId, mimeType: 'image/svg+xml', dataUrl: demoScreen(shotId) });
  }
  if (method === 'GET') {
    switch (path) {
      case '/health':
        return json({ status: 'ok' });
      case '/v2/transport-policy':
        return json({ requiredProtocol: 'none' });
      case '/v2/version':
        return json({ name: 'todex-agentd', version: demoBackendVersion, data_dir: '/home/demo/.todex-agent', workspace_root: fixtures.DEMO_ROOT, scratch_workspace_root: '/home/demo/.todex-agent/workspace', mesh: 1, meshHub: true, checkpoints: 1, transcription: 1 });
      case '/v2/providers':
        if (demoContainerPrepare()) {
          return json({ providers: fixtures.demoProviders.map(provider => provider.id === 'claude-code'
            ? { ...provider, available: false, unavailableReason: 'claude is not installed' }
            : provider) });
        }
        return json({ providers: demoClaudeRegionMode() === 'legacy'
          ? fixtures.demoProviders.map(provider => provider.id === 'claude-code'
            ? { ...provider, capabilities: { ...provider.capabilities, claudeRegionPreflight: undefined } }
            : provider)
          : fixtures.demoProviders });
      case '/v2/providers/claude-code/quota':
        if (demoClaudeRegionMode() === 'quota') {
          return json({ code: 'CLAUDE_REGION_UNVERIFIED', message: 'Claude region could not be verified' }, 503);
        }
        return json(fixtures.demoQuota.providers['claude-code']);
      case '/v2/providers/models': {
        if (provider === 'claude-code' && demoClaudeThirdParty()) {
          const includeMore = query.get('includeMore') === 'true';
          return json({
            provider,
            models: includeMore
              ? [...fixtures.demoClaudeThirdPartyPinnedModels, ...fixtures.demoClaudeThirdPartyExtraModels]
              : fixtures.demoClaudeThirdPartyPinnedModels,
            ...(includeMore ? {} : { hasMoreModels: true }),
            source: 'demo',
            fetchedAt: now,
          });
        }
        return json({ provider, models: fixtures.demoModels[provider] ?? [], source: 'demo', fetchedAt: now });
      }
      case '/v2/providers/image-input':
        return json({ provider, imageInput: true, source: 'demo' });
      case '/v2/providers/commands':
        return json({
          provider,
          source: 'demo',
          fetchedAt: now,
          commands: [
            { name: 'review', description: '审查当前改动', source: 'builtin', invocation: '/review' },
            { name: 'compact', description: '压缩上下文', source: 'builtin', invocation: '/compact' },
          ],
        });
      case '/v2/providers/quota':
        return json(fixtures.demoQuota);
      case '/v2/providers/versions':
        if (demoContainerPrepare()) {
          return json({ ...fixtures.demoCliVersions, clis: fixtures.demoCliVersions.clis.map(cli => cli.id === 'claude-code'
            ? { ...cli, installed: false, currentVersion: undefined, status: 'notInstalled' }
            : cli) });
        }
        return json(fixtures.demoCliVersions);
      case '/v2/agent-providers': {
        if (!demoProviderDrift()) return json(fixtures.demoAgentProviders);
        const claude = fixtures.demoAgentProviders.agents['claude-code'];
        return json({
          ...fixtures.demoAgentProviders,
          agents: {
            ...fixtures.demoAgentProviders.agents,
            'claude-code': claude && claude.live.kind === 'exclusive'
              ? { ...claude, live: { ...claude.live, matchesCurrent: false } }
              : claude,
          },
        });
      }
      case '/v2/workspaces':
        return json({ workspaces, workspaceTree });
      case '/v2/conversations':
        // Agent Calling children are listed only on request, like the daemon.
        return json({ conversations: [...journals.values()].map((journal) => journal.manifest)
          .filter((manifest) => query.get('includeChildren') === 'true' || !manifest.parentConversationId) });
      case '/v2/agent-calling':
        return json(agentCalling);
      case '/v2/api-keys':
        return json({ keys: apiKeys });
      case '/v2/kanban/tasks':
        return json({ tasks: kanbanTasks, timeZone: DEMO_TIME_ZONE });
      case '/v2/history/storage': {
        // Private conversations are not stored history.
        const conversations = [...journals.values()].filter((journal) => !journal.manifest.ephemeral)
          .map((journal) => ({ ...journal.manifest, bytes: demoConversationBytes(journal) }));
        return json({ totalBytes: conversations.reduce((sum, entry) => sum + entry.bytes, 0), count: conversations.length, measuredAt: now, conversations });
      }
      case '/v2/history/cleanup-policy':
        return json(demoCleanupPolicy());
      case '/v2/native-history/providers':
        return json({ providers: (['claude-code', 'pi', 'codex', 'grok-build', 'devin'] as const).map((id) => {
          const list = demoNativeList(id);
          return {
            provider: id, available: id !== 'grok-build', root: list.root, sessionCount: list.count, totalBytes: list.totalBytes, measuredAt: list.measuredAt,
            capabilities: { view: id !== 'devin', sizes: id !== 'devin' },
            native: id === 'claude-code' ? { cleanupPeriodDays: demoClaudeRetention, settingsPath: '/home/demo/.claude/settings.json' } : null,
          };
        }) });
      case '/v2/native-history/claude-code/native-retention':
        return json({ cleanupPeriodDays: demoClaudeRetention, settingsPath: '/home/demo/.claude/settings.json' });
      case '/v2/agent-desktop':
        return json(agentDesktop);
      case '/v2/ssh/hosts':
        return json(fixtures.demoSshHosts);
      case '/v2/ssh/keys':
        return json(fixtures.demoSshKeys);
      case '/v2/ssh/agent-approval':
        return json(agentSshApproval);
      case '/v2/ssh/settings':
        return json(sshConnectionSettings);
      case '/v2/ssh/capabilities':
        return json(demoSshCapabilities);
      case '/v2/agent-browser/profiles':
        return json({ profiles: [{ id: 'default', name: '默认资料', createdAt: Date.now() }], workspaces: {} });
      case '/v2/git/workspace':
        return json(fixtures.demoGitWorkspace(query.get('workspacePath') ?? ''));
      case '/v2/git/status':
        return json(fixtures.demoGitStatus(query.get('workspacePath') ?? ''));
      case '/v2/workspace/entries':
        return json(fixtures.demoWorkspaceEntries(query.get('cwd') ?? ''));
      case '/v2/workspace/file':
        return json(fixtures.demoWorkspaceFile(query.get('path') ?? ''));
      case '/v2/git/log':
        return json(fixtures.demoGitLog(query.get('workspacePath') ?? '', Number(query.get('skip') ?? 0), Number(query.get('limit') ?? 0)));
      case '/v2/git/pull-request':
        return json(fixtures.demoGitPullRequest(query.get('workspacePath') ?? ''));
      case '/v2/git/pull-requests':
      case '/v2/git/issues':
      case '/v2/git/runs':
        return json(fixtures.demoGitHubList(path.slice('/v2/git/'.length), query.get('workspacePath') ?? '', query));
      case '/v2/git/scan':
        return json(fixtures.demoGitScan(query.get('workspacePath') ?? ''));
      case '/v2/git/diff':
        return json(fixtures.demoGitDiff(query.get('workspacePath') ?? ''));
      default:
        break;
    }
    const checkpoints = path.match(/^\/v2\/conversations\/([^/]+)\/checkpoints(?:\/([^/]+)\/preview)?$/);
    if (checkpoints) {
      const id = decodeURIComponent(checkpoints[1]);
      const target = journals.get(id);
      if (!target) return json({ code: 'NOT_FOUND', message: 'conversation not found' }, 404);
      return json(checkpoints[2] ? demoCheckpointPreview(decodeURIComponent(checkpoints[2])) : { conversationId: id, checkpoints: demoCheckpoints(target) });
    }
    const conversation = path.match(/^\/v2\/conversations\/([^/]+)(\/events|\/turns)?$/);
    const journal = conversation ? journals.get(decodeURIComponent(conversation[1])) : undefined;
    if (journal) {
      if (conversation?.[2] === '/turns') return json(turns(journal, query));
      return json(conversation?.[2] ? replay(journal, query) : journal.manifest);
    }
    const nativeList = path.match(/^\/v2\/native-history\/(claude-code|pi|codex|grok-build|devin)\/(sessions|policy)$/);
    if (nativeList) return json(nativeList[2] === 'sessions' ? demoNativeList(nativeList[1]) : demoNativePolicy(nativeList[1]));
    const nativeTranscript = path.match(/^\/v2\/native-history\/(claude-code|pi|codex|grok-build|devin)\/sessions\/([^/]+)\/transcript$/);
    if (nativeTranscript) {
      const item = demoNativeSessions[nativeTranscript[1]]?.find((entry) => entry.id === decodeURIComponent(nativeTranscript[2]));
      if (!item) return notFound(method, path);
      return json({
        provider: nativeTranscript[1], id: item.id, title: item.title, cwd: item.cwd, totalMessages: 214, truncated: true,
        messages: [
          { role: 'user', text: item.title ?? '看一下这个目录', at: item.createdAt },
          { role: 'assistant', text: '我先看看相关文件的结构，再给出修改方案。', at: item.createdAt },
          { role: 'tool', text: 'Read: {"file_path":"src/checkout/schema.ts"}', at: item.createdAt },
          { role: 'assistant', text: '改好了：\n- 字段错误改用语义 token\n- 文案集中到 messages.ts', at: item.updatedAt },
        ],
      });
    }
    const live = path.match(/^\/v2\/agent-providers\/([^/]+)\/live$/);
    if (live) {
      const bucket = fixtures.demoAgentProviders.agents[live[1] as keyof typeof fixtures.demoAgentProviders.agents];
      return bucket ? json(bucket.live) : notFound(method, path);
    }
    return notFound(method, path);
  }

  // Prompt attachments: the demo keeps no bytes, only reports a stored path.
  if (path === '/v2/uploads' && method === 'PUT') {
    const bytes = request.body instanceof Uint8Array ? request.body.length : String(request.body ?? '').length;
    const uploadId = query.get('uploadId') || `demo-upload-${++demoUploadSeq}`;
    const name = (query.get('name') ?? '').split(/[\\/]/).pop()?.trim() || 'file';
    return json({ uploadId, path: `/tmp/todex/file/${uploadId}/${name}`, name, mimeType: /\.md$/i.test(name) ? 'text/markdown' : 'application/octet-stream', sizeBytes: Number(query.get('offset') ?? 0) + bytes });
  }
  const body = readBody(request);
  if (method === 'POST' && /^\/v2\/agent-providers\/claude-code\/[^/]+\/models$/.test(path)) {
    return json({
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat' },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
        { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      ],
    });
  }
  if (method === 'POST' && /^\/v2\/agent-providers\/[^/]+\/restart-idle$/.test(path)) {
    return json({ restarted: false, stoppedCount: 0, skippedBusy: false });
  }
  if (path === '/v2/workspaces' && method === 'PUT') {
    if (Array.isArray(body.workspaces)) workspaces = body.workspaces as typeof workspaces;
    if (body.workspaceTree !== undefined) workspaceTree = body.workspaceTree;
    return json({ workspaces, workspaceTree });
  }
  if (path === '/v2/kanban/tasks' && method === 'PUT') {
    if (Array.isArray(body.tasks)) kanbanTasks = body.tasks as typeof kanbanTasks;
    return json({ tasks: kanbanTasks, timeZone: DEMO_TIME_ZONE });
  }
  if (settingsFile && (method === 'PATCH' || method === 'PUT')) {
    const current = demoCliSettingsDocument(settingsFile);
    if (body.revision !== current.revision) return json({ error: { code: 'CONFLICT', message: 'settings changed on disk' } }, 409);
    if (method === 'PUT') {
      settingsFile.text = String(body.text);
      // The demo does not parse TOML; the form keeps the last patched values.
      if (settingsFile.format === 'json') settingsFile.settings = JSON.parse(settingsFile.text) as SettingsObject;
    } else if (settingsFile.format !== 'yaml') {
      Object.assign(settingsFile, demoSettingsFile(settingsFile.path, settingsFile.format, applyMergePatch(settingsFile.settings ?? {}, body.patch as SettingsObject)));
    }
    return json(demoCliSettingsDocument(settingsFile));
  }
  const nativeAction = path.match(/^\/v2\/native-history\/(claude-code|pi|codex|grok-build|devin)\/(cleanup|policy|policy\/run|native-retention)$/);
  if (nativeAction) {
    const [, nativeProvider, action] = nativeAction;
    if (action === 'cleanup') return json(demoNativeDelete(nativeProvider, Array.isArray(body.sessionIds) ? body.sessionIds.map(String) : []));
    if (action === 'native-retention') {
      demoClaudeRetention = typeof body.cleanupPeriodDays === 'number' ? body.cleanupPeriodDays : null;
      return json({ cleanupPeriodDays: demoClaudeRetention, settingsPath: '/home/demo/.claude/settings.json' });
    }
    if (action === 'policy') {
      demoNativePolicies[nativeProvider] = {
        enabled: body.enabled === true,
        maxAgeDays: typeof body.maxAgeDays === 'number' ? body.maxAgeDays : null,
        maxTotalBytes: typeof body.maxTotalBytes === 'number' ? body.maxTotalBytes : null,
      };
      return json(demoNativePolicy(nativeProvider));
    }
    const maxAge = demoNativePolicies[nativeProvider].maxAgeDays;
    const expired = (demoNativeSessions[nativeProvider] ?? []).filter((item) => maxAge != null && Date.parse(item.updatedAt) < Date.now() - maxAge * DAY);
    const result = demoNativeDelete(nativeProvider, expired.map((item) => item.id));
    return json({ ...result, lastRun: { at: now, trigger: 'manual', deleted: result.deleted.length, freedBytes: result.freedBytes, error: null } });
  }
  if (path === '/v2/history/cleanup' && method === 'POST') {
    return json(demoDelete(Array.isArray(body.conversationIds) ? body.conversationIds.map(String) : []));
  }
  if (path === '/v2/history/cleanup-policy' && method === 'PUT') {
    cleanupPolicy = {
      enabled: body.enabled === true,
      maxAgeDays: typeof body.maxAgeDays === 'number' ? body.maxAgeDays : null,
      maxTotalBytes: typeof body.maxTotalBytes === 'number' ? body.maxTotalBytes : null,
    };
    return json(demoCleanupPolicy());
  }
  if (path === '/v2/history/cleanup-policy/run' && method === 'POST') {
    const cutoff = cleanupPolicy.maxAgeDays == null ? null : Date.now() - cleanupPolicy.maxAgeDays * 86_400_000;
    const expired = [...journals.values()].filter((journal) => cutoff != null && Date.parse(journal.manifest.updatedAt) < cutoff);
    const result = demoDelete(expired.map((journal) => journal.manifest.id));
    return json({ ...result, lastRun: { at: now, trigger: 'manual', deleted: result.deleted.length, freedBytes: result.freedBytes, error: null } });
  }
  if (path === '/v2/conversations' && method === 'POST') {
    const id = crypto.randomUUID();
    const manifest: ConversationManifest = {
      schemaVersion: 2,
      id,
      provider: (typeof body.provider === 'string' ? body.provider : 'claude-code') as ProviderKind,
      ownerId: 'local',
      workspace: body.scratchWorkspace === true
        ? `/home/demo/.todex-agent/workspace/${id}`
        : typeof body.workspace === 'string' ? body.workspace : fixtures.demoWorkspaces[0].path,
      ...(body.scratchWorkspace === true ? { scratchWorkspace: true } : {}),
      ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
      // Private conversations: the daemon echoes the flag it honoured.
      ...(body.ephemeral === true ? { ephemeral: true } : {}),
      title: typeof body.title === 'string' ? body.title : '新对话',
      status: 'idle',
      lastSequence: 0,
      createdAt: now,
      updatedAt: now,
    };
    journals.set(id, { manifest, events: [] });
    return json(manifest);
  }
  const conversation = path.match(/^\/v2\/conversations\/([^/]+)$/);
  const journal = conversation ? journals.get(decodeURIComponent(conversation[1])) : undefined;
  if (journal && method === 'PATCH') {
    if (typeof body.title === 'string') journal.manifest.title = body.title;
    if (body.archived === true) journal.manifest.archivedAt = now;
    if (body.archived === false) delete journal.manifest.archivedAt;
    return json(journal.manifest);
  }
  if (journal && method === 'DELETE') {
    journals.delete(journal.manifest.id);
    return json({ deleted: true });
  }
  if (path === '/v2/agent-calling' && method === 'PUT') return demoAgentCallingUpdate(body);
  const keyDeploy = path.match(/^\/v2\/ssh\/keys\/([^/]+)\/deploy$/);
  if (keyDeploy && method === 'POST') return demoSshKeyDeploy(decodeURIComponent(keyDeploy[1]), body);
  if (path === '/v2/agent-calling/api-listener' && method === 'PUT') return demoApiListenerUpdate(body);
  const apiKeyResponse = demoApiKeysRoute(method, path, body);
  if (apiKeyResponse) return apiKeyResponse;
  const cancel = path.match(/^\/v2\/conversations\/([^/]+)\/cancel$/);
  if (cancel && method === 'POST') {
    const target = journals.get(decodeURIComponent(cancel[1]));
    if (!target) return notFound(method, path);
    return json({ conversationId: target.manifest.id, cancelled: cancelDemoTurn(target, typeof body.turnId === 'string' ? body.turnId : undefined), turnId: body.turnId ?? null });
  }
  if (path === '/v2/ssh/settings' && method === 'PUT') {
    sshConnectionSettings = {
      ...sshConnectionSettings,
      ...(typeof body.serverAliveEnabled === 'boolean' ? { serverAliveEnabled: body.serverAliveEnabled } : {}),
      ...(typeof body.serverAliveInterval === 'number' ? { serverAliveInterval: body.serverAliveInterval } : {}),
      ...(typeof body.serverAliveCountMax === 'number' ? { serverAliveCountMax: body.serverAliveCountMax } : {}),
      acceptNewHostKeys: body.acceptNewHostKeys !== false,
      ...(isSshPqKexPolicy(body.pqKexPolicy) ? { pqKexPolicy: body.pqKexPolicy } : {}),
    };
    return json(sshConnectionSettings);
  }
  const testSshHost = path.match(/^\/v2\/ssh\/hosts\/([^/]+)\/test$/);
  if (testSshHost && method === 'POST') {
    const alias = decodeURIComponent(testSshHost[1]);
    const host = fixtures.demoSshHosts.hosts.find((entry) => entry.alias === alias);
    if (!host) return notFound(method, path);
    return json({
      ok: true,
      durationMs: 42,
      kexAlgorithm: 'mlkem768x25519-sha256',
      postQuantumKex: true,
    });
  }
  if (path === '/v2/ssh/agent-approval' && method === 'PUT') {
    if (typeof body.enabled !== 'boolean' || (body.scope !== 'host' && body.scope !== 'command')) {
      return json({ error: { code: 'INVALID_REQUEST', message: 'invalid agent SSH approval' } }, 400);
    }
    agentSshApproval = { enabled: body.enabled, scope: body.scope };
    return json(agentSshApproval);
  }
  const forgetHostKey = path.match(/^\/v2\/ssh\/hosts\/([^/]+)\/forget-host-key$/);
  if (forgetHostKey && method === 'POST') {
    const alias = decodeURIComponent(forgetHostKey[1]);
    const host = fixtures.demoSshHosts.hosts.find((entry) => entry.alias === alias);
    if (!host) return notFound(method, path);
    const hostName = host.resolved?.hostName ?? alias;
    const port = host.resolved?.port;
    const target = port && port !== 22 ? `[${hostName}]:${port}` : hostName;
    return json({ removed: true, removedCount: 1, targets: [target] });
  }
  if (path === '/v2/agent-desktop/camera' && method === 'PUT' && agentDesktop.camera) {
    let camera = agentDesktop.camera;
    if (Array.isArray(body.allowed)) {
      const allowed = new Set(body.allowed.map(String));
      camera = { ...camera, devices: camera.devices.map(device => ({ ...device, allowed: allowed.has(device.id) })) };
      if (camera.defaultDevice && !allowed.has(camera.defaultDevice)) camera = { ...camera, defaultDevice: [...allowed][0] ?? null };
    }
    if (typeof body.defaultDevice === 'string' || body.defaultDevice === null) camera = { ...camera, defaultDevice: body.defaultDevice };
    if (body.capture && typeof body.capture === 'object') camera = { ...camera, capture: body.capture as typeof camera.capture };
    if (typeof body.maxSeconds === 'number') camera = { ...camera, maxSeconds: body.maxSeconds };
    if (typeof body.maxFrames === 'number') camera = { ...camera, maxFrames: body.maxFrames };
    agentDesktop = { ...agentDesktop, camera, ...(typeof body.enabled === 'boolean' ? { cameraEnabled: body.enabled } : {}) };
    return json(agentDesktop);
  }
  // The demo host shows macOS's prompt and nobody answers it.
  if (path === '/v2/agent-desktop/camera/permission' && method === 'POST' && agentDesktop.camera) {
    agentDesktop = { ...agentDesktop, camera: { ...agentDesktop.camera, permissionRequest: true } };
    return json(agentDesktop);
  }
  if (path.startsWith('/v2/agent-desktop') && (method === 'PUT' || method === 'POST' || method === 'PATCH')) {
    if (typeof body.enabled === 'boolean') agentDesktop = { ...agentDesktop, enabled: body.enabled };
    if (typeof body.computerEnabled === 'boolean') agentDesktop = { ...agentDesktop, computerEnabled: body.computerEnabled };
    // The demo host shows its permission guide and nobody answers it.
    if (path === '/v2/agent-desktop/computer/permissions' && agentDesktop.computer) {
      const { screen, accessibility } = agentDesktop.computer.permissions;
      const asked = body.permission === 'accessibility' && !accessibility ? 'accessibility' : !screen ? 'screen' : !accessibility ? 'accessibility' : undefined;
      agentDesktop = { ...agentDesktop, computer: { ...agentDesktop.computer, permissionRequest: asked } };
    }
    if ((body.browserHostApproval === 'ask' || body.browserHostApproval === 'auto') && agentDesktop.browser) {
      agentDesktop = { ...agentDesktop, browser: { ...agentDesktop.browser, hostApproval: body.browserHostApproval } };
    }
    // The demo backend "installs" Kitesurf at once, too.
    if ((body.browserEngine === 'chromium' || body.browserEngine === 'kitesurf') && agentDesktop.browser) {
      const kitesurf = agentDesktop.browser.engines?.kitesurf;
      const installed = body.browserEngine === 'kitesurf' || kitesurf?.installed === true;
      agentDesktop = {
        ...agentDesktop,
        browser: {
          ...agentDesktop.browser,
          engine: body.browserEngine,
          available: true,
          engines: { kitesurf: { version: '2026.11.13-4a29038', installed, downloading: false, overridden: false, supported: true, available: installed, ...(installed ? {} : { reason: 'Kitesurf is not installed yet.' }) } },
        },
      };
    }
    // The demo backend "installs" agent-desktop at once.
    if (body.computerEngine === 'native' || body.computerEngine === 'agentDesktop') {
      const installed = body.computerEngine === 'agentDesktop' || agentDesktop.computerEngines?.agentDesktop.installed === true;
      agentDesktop = {
        ...agentDesktop,
        computerEngine: body.computerEngine,
        computerEngines: { agentDesktop: { version: '1.0.2', installed, downloading: false, overridden: false, available: installed, ...(installed ? {} : { reason: 'agent-desktop is not installed yet.' }) } },
      };
    }
    return json(agentDesktop);
  }
  if (demoContainerPrepare() && /^\/v2\/providers\/upgrades\/[^/]+$/.test(path)) {
    return json({ id: path.split('/').pop(), provider: 'claude-code', action: 'install', status: 'running', startedAt: now });
  }
  const cli = path.match(/^\/v2\/providers\/([^/]+)\/(upgrade|install)$/);
  if (cli && demoContainerPrepare()) {
    return json({ id: 'op-demo-install', provider: cli[1], action: cli[2], status: 'running', startedAt: now });
  }
  if (cli) {
    return json({ id: `op-${Date.now()}`, provider: cli[1], action: cli[2], status: 'succeeded', startedAt: now, finishedAt: now });
  }
  return notFound(method, path);
}

// --- Socket -------------------------------------------------------------------

class DemoSocket implements SecureSocket {
  readonly encrypted = false;
  ready = true;
  closed = false;

  constructor(private readonly handlers: SecureSocketOptions) {
    sockets.add(this);
    // The session only accepts onOpen once openSocket has returned.
    setTimeout(() => {
      if (!this.closed) this.handlers.onOpen?.();
    }, 50);
  }

  send(text: string): void {
    let message: { id?: string; type?: string; payload?: Record<string, unknown> };
    try {
      message = JSON.parse(text) as typeof message;
    } catch {
      return;
    }
    const payload = message.payload ?? {};
    let result: Record<string, unknown> = {};
    if (message.type === 'conversation.subscribe') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        const backfill = replay(journal, new URLSearchParams({ afterSequence: String(payload.afterSequence ?? 0), limit: String(payload.limit ?? 200) }));
        for (const event of backfill.events) this.emit({ type: 'conversation.event', payload: event });
        result = { conversationId: journal.manifest.id, nextSequence: backfill.nextSequence, hasMore: backfill.hasMore };
        startDemoLiveTool(journal);
      }
    } else if (message.type === 'conversation.prompt') {
      const journal = journals.get(String(payload.conversationId));
      if (journal?.manifest.provider === 'claude-code') {
        const mode = demoClaudeRegionMode();
        if (mode === 'prompt') {
          this.emit({ type: 'server.error', id: message.id, payload: {
            code: 'CLAUDE_REGION_UNSUPPORTED', message: 'Claude Code is not available in the detected region (XX)',
          } });
          return;
        }
        if (mode === 'turn') {
          const turnId = crypto.randomUUID();
          const clientRequestId = payload.clientRequestId;
          appendDemoEvent(journal, turnId, 'turn.started', { clientRequestId });
          this.emit({ type: 'server.result', id: message.id, payload: { conversationId: journal.manifest.id, turnId } });
          setTimeout(() => appendDemoEvent(journal, turnId, 'turn.failed', {
            clientRequestId, code: 'CLAUDE_REGION_UNVERIFIED', message: 'Claude region could not be verified',
          }), 200);
          return;
        }
      }
      if (journal) result = { conversationId: journal.manifest.id, turnId: playCannedTurn(journal, String(payload.text ?? ''), smartRun(payload), typeof payload.clientRequestId === 'string' ? payload.clientRequestId : undefined) };
    } else if (message.type === 'conversation.permission.respond') {
      const answer = demoPermissions.get(String(payload.permissionId ?? ''));
      const decision = (payload.decision ?? {}) as { outcome?: unknown; data?: unknown };
      const data = decision.data && typeof decision.data === 'object' ? decision.data as Record<string, unknown> : undefined;
      if (answer) answer(typeof decision.outcome === 'string' ? decision.outcome : 'reject_once', data);
      result = { conversationId: String(payload.conversationId ?? ''), permissionId: String(payload.permissionId ?? ''), resolved: Boolean(answer) };
    } else if (message.type === 'conversation.backgroundTasks.stop') {
      // Stops what the newest `background_tasks_pending` notice still awaits.
      const journal = journals.get(String(payload.conversationId));
      type Notice = { turnId?: string; providerMethod?: string; metadata?: { taskIds?: string[] } };
      const notice = [...(journal?.events ?? [])].reverse()
        .map(event => (event.type === 'provider.event' ? event.payload as Notice : null))
        .find(item => item?.providerMethod === 'background_tasks_pending' || item?.providerMethod === 'background_tasks_ended');
      const taskIds = notice?.providerMethod === 'background_tasks_pending' ? notice.metadata?.taskIds ?? [] : [];
      if (journal && taskIds.length > 0) {
        appendDemoEvent(journal, String(notice?.turnId ?? ''), 'provider.event', {
          providerMethod: 'background_tasks_ended', metadata: { taskIds, reason: 'user_stopped' },
        });
      }
      result = { conversationId: String(payload.conversationId ?? ''), stoppedTaskIds: taskIds };
    } else if (message.type === 'mesh.state.get' || message.type === 'mesh.node.get') {
      // `?mesh=1` (or `local`): the demo backend is the node of the demo group.
      const mesh = demoMesh(fixtures.DEMO_SERVER_URL);
      const inGroup = demoInMeshGroup();
      result = message.type === 'mesh.node.get'
        ? { nodeId: mesh.nodeId, nodePublicKey: '', nodeInfo: mesh.nodeInfo, groups: inGroup ? [mesh.group.groupId] : [] }
        : { nodeId: mesh.nodeId, nodeInfo: mesh.nodeInfo, groups: inGroup ? [{ groupId: mesh.group.groupId, chain: mesh.group.chain, nodeInfos: [] }] : [] };
    } else if (message.type === 'mesh.presence.get') {
      // This device is connected; the iPhone left two hours ago.
      const mesh = demoMesh(fixtures.DEMO_SERVER_URL);
      const phone = mesh.group.chain.length ? mesh.phoneId : '';
      result = { nodeId: mesh.nodeId, connected: [{ deviceId: mesh.group.deviceId, connections: 1, connectedAt: Date.now() - 600_000 }], lastSeen: phone ? { [phone]: Date.now() - 7_200_000 } : {} };
    } else if (message.type === 'mesh.join.list') {
      result = { requests: demoInMeshGroup() ? [demoMesh(fixtures.DEMO_SERVER_URL).joinRequest] : [] };
    } else if (message.type === 'conversation.schedule') {
      // Holds the conversation's queue until `at`, like the daemon (null cancels).
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        if (typeof payload.at === 'string') journal.manifest.schedule = { at: payload.at };
        else delete journal.manifest.schedule;
        result = { conversationId: journal.manifest.id, queue: demoQueueSnapshot(journal), schedule: journal.manifest.schedule ?? null };
      }
    } else if (message.type === 'conversation.queue.add') {
      // A scheduled conversation holds the message; any other starts it now.
      const journal = journals.get(String(payload.conversationId));
      if (journal?.manifest.schedule) {
        const items = demoQueues.get(journal.manifest.id) ?? [];
        const content = Array.isArray(payload.content)
          ? payload.content.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
          : [];
        const skills = Array.isArray(payload.skills)
          ? payload.skills.flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const item = entry as Record<string, unknown>;
            const resourceId = typeof item.resourceId === 'string' ? item.resourceId : '';
            const name = typeof item.name === 'string' && item.name ? item.name : resourceId;
            return resourceId ? [{ resourceId, name }] : [];
          })
          : [];
        const item: DemoQueuedItem = {
          id: String(payload.itemId ?? crypto.randomUUID()),
          text: String(payload.text ?? ''),
          status: 'queued',
          queuedAt: new Date().toISOString(),
          content,
          skills,
        };
        const nextItems = payload.front === true ? [item, ...items] : [...items, item];
        demoQueues.set(journal.manifest.id, nextItems);
        const queue = demoQueueSnapshot(journal);
        appendDemoEvent(journal, '', 'followups.updated', queue);
        result = { conversationId: journal.manifest.id, status: 'queued', queue };
      } else if (journal) {
        playCannedTurn(journal, String(payload.text ?? ''), smartRun(payload));
        result = { conversationId: journal.manifest.id, status: 'started' };
      }
    } else if (message.type === 'conversation.queue.list') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) result = { conversationId: journal.manifest.id, queue: demoQueueSnapshot(journal) };
    } else if (message.type === 'conversation.queue.remove') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        const itemId = String(payload.itemId ?? '');
        demoQueues.set(journal.manifest.id, (demoQueues.get(journal.manifest.id) ?? []).filter((item) => item.id !== itemId));
        const queue = demoQueueSnapshot(journal);
        appendDemoEvent(journal, '', 'followups.updated', queue);
        result = { conversationId: journal.manifest.id, queue };
      }
    } else if (message.type === 'conversation.queue.take') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        const itemId = String(payload.itemId ?? '');
        const items = demoQueues.get(journal.manifest.id) ?? [];
        const taken = items.find((item) => item.id === itemId);
        if (taken) {
          demoQueues.set(journal.manifest.id, items.filter((item) => item.id !== itemId));
          const queue = demoQueueSnapshot(journal);
          appendDemoEvent(journal, '', 'followups.updated', queue);
          result = {
            conversationId: journal.manifest.id,
            itemId: taken.id,
            item: { id: taken.id, text: taken.text, content: taken.content, skills: taken.skills },
            queue,
          };
        }
      }
    } else if (message.type === 'conversation.queue.clear') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        demoQueues.delete(journal.manifest.id);
        const queue = demoQueueSnapshot(journal);
        appendDemoEvent(journal, '', 'followups.updated', queue);
        result = { conversationId: journal.manifest.id, queue };
      }
    } else if (message.type === 'conversation.queue.resume') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        delete journal.manifest.schedule;
        const items = demoQueues.get(journal.manifest.id) ?? [];
        demoQueues.delete(journal.manifest.id);
        const queue = demoQueueSnapshot(journal);
        appendDemoEvent(journal, '', 'followups.updated', queue);
        if (items[0]?.text) playCannedTurn(journal, items[0].text, {});
        result = { conversationId: journal.manifest.id, queue };
      }
    } else if (message.type === 'conversation.rollback') {
      const journal = journals.get(String(payload.conversationId));
      if (journal) {
        const checkpointId = String(payload.checkpointId ?? '');
        const mode = payload.mode === 'fork' ? 'fork' : 'filesOnly';
        const changedFiles = demoCheckpointPreview(checkpointId).totalChanges;
        // The demo keeps the conversation (no fork) and only notes the rollback.
        appendDemoEvent(journal, checkpointId, 'checkpoint.restored', { checkpointId, mode: 'filesOnly', undoCheckpointId: 'undo_demo', changedFiles });
        result = { conversationId: journal.manifest.id, mode, checkpointId, undoCheckpointId: 'undo_demo', changedFiles };
      }
    } else if (message.type === 'conversation.cancel') {
      // Like `POST /v2/conversations/{id}/cancel`.
      const journal = journals.get(String(payload.conversationId));
      const turnId = typeof payload.turnId === 'string' ? payload.turnId : undefined;
      result = journal
        ? { conversationId: journal.manifest.id, accepted: true, ...(turnId ? { turnId, cancelled: cancelDemoTurn(journal, turnId) } : (cancelDemoTurn(journal), {})) }
        : { conversationId: String(payload.conversationId ?? ''), accepted: false };
    } else if (message.type === 'conversation.warm') {
      // The demo has no agent processes to start.
      result = { conversationId: String(payload.conversationId ?? ''), warmed: false, reason: 'demo' };
    } else if (message.type === 'terminal.attach') {
      const terminalId = String(payload.terminalId ?? '');
      const existing = demoTerminals.get(terminalId);
      if (existing) {
        this.emit({ type: 'terminal.attached', payload: { terminalId, running: true, rows: existing.rows, cols: existing.cols, cwd: existing.cwd, shell: '/bin/zsh', reset: true, seq: 1, data: DEMO_TERMINAL_OUTPUT } });
      } else {
        this.emit({ type: 'terminal.attached', payload: { terminalId, running: false } });
      }
      result = { terminalId, attached: Boolean(existing) };
    } else if (message.type === 'terminal.start') {
      const terminalId = String(payload.terminalId ?? '');
      const rows = typeof payload.rows === 'number' && payload.rows > 0 ? payload.rows : 24;
      const cols = typeof payload.cols === 'number' && payload.cols > 0 ? payload.cols : 80;
      const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : `${fixtures.DEMO_ROOT}/lumen-web`;
      demoTerminals.set(terminalId, { rows, cols, cwd });
      this.emit({ type: 'terminal.started', payload: { terminalId, rows, cols, cwd, shell: '/bin/zsh', pid: 4821 } });
      this.emit({ type: 'terminal.output', payload: { terminalId, seq: 1, data: DEMO_TERMINAL_OUTPUT } });
      result = { terminalId, started: true };
    } else if (message.type === 'terminal.resize') {
      const terminalId = String(payload.terminalId ?? '');
      const existing = demoTerminals.get(terminalId);
      if (existing) {
        if (typeof payload.rows === 'number' && payload.rows > 0) existing.rows = payload.rows;
        if (typeof payload.cols === 'number' && payload.cols > 0) existing.cols = payload.cols;
      }
      result = { terminalId, resized: Boolean(existing) };
    } else if (message.type === 'terminal.status') {
      const terminalId = String(payload.terminalId ?? '');
      const existing = terminalId ? demoTerminals.get(terminalId) : undefined;
      this.emit({ type: 'terminal.status', payload: { terminalId, terminals: existing ? [{ terminalId, status: 'running', rows: existing.rows, cols: existing.cols, cwd: existing.cwd }] : [] } });
      result = { terminalId };
    } else if (message.type === 'terminal.stop') {
      const terminalId = String(payload.terminalId ?? '');
      demoTerminals.delete(terminalId);
      this.emit({ type: 'terminal.exited', payload: { terminalId, exitCode: 0, stoppedByRequest: true } });
      result = { terminalId, stopped: true };
    }
    if (message.id) this.emit({ type: 'server.result', id: message.id, payload: result });
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    sockets.delete(this);
    setTimeout(() => this.handlers.onClose?.({ code, reason }), 0);
  }

  emit(message: unknown): void {
    if (!this.closed) this.handlers.onMessage?.(JSON.stringify(message));
  }
}

function broadcast(event: ConversationEvent) {
  for (const socket of sockets) socket.emit({ type: 'conversation.event', payload: event });
}

/** One streamed event: delay from the prompt (ms), event type, payload. */
export type DemoTurnStep = [number, string, Record<string, unknown>];
/** A step whose function payload is read when it fires (null skips it). */
type DemoStep = [number, string, Record<string, unknown> | (() => Record<string, unknown> | null)];

/** Runs `callback` after `ms`; returns a function that cancels it. */
export type DemoTimer = (callback: () => void, ms: number) => () => void;

const realTimer: DemoTimer = (callback, ms) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};

// Web only: the site's autoplay answers its own prompt with a richer scripted
// turn; anything else typed in the preview gets the canned one below. The
// autoplay may also pass its own (pausable) clock, which every scripted turn
// then runs on, so the docs player can hold a turn mid-stream.
let turnScript: ((text: string, turnId: string) => DemoTurnStep[] | null) | null = null;
let demoTimer: DemoTimer = realTimer;

export function setDemoTurnScript(script: typeof turnScript, timer: DemoTimer = realTimer): void {
  turnScript = script;
  demoTimer = timer;
}

// `?live=computer` / `?live=browser`: once the active conversation is
// opened, its agent starts using the backend's computer or browser, so the
// live views (side panel or above the composer) have something to show.
const DEMO_LIVE = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('live') : null;
let demoLiveStarted = false;

function startDemoLiveTool(journal: Journal): void {
  if (demoLiveStarted || journal.manifest.id !== fixtures.demoActiveConversationId || (DEMO_LIVE !== 'computer' && DEMO_LIVE !== 'browser' && DEMO_LIVE !== 'camera')) return;
  demoLiveStarted = true;
  const turnId = `${journal.manifest.id}-live`;
  // After the subscription's backfill, so it arrives as something new.
  setTimeout(() => {
    if (DEMO_LIVE === 'camera') {
      startDemoCameraSession(journal, turnId, 'demo-cam-builtin', { mode: 'dynamic', fps: 1, sensitivity: 50 });
    } else if (DEMO_LIVE === 'computer') {
      appendDemoEvent(journal, turnId, 'desktop.computer.session', { status: 'started', deviceId: 'host', deviceName: 'lumen-devbox' });
      appendDemoEvent(journal, turnId, 'desktop.computer.action', { actionId: 'demo-computer-1', tool: 'computer_act', ok: true, summary: '点击“保存”', app: 'TextEdit', path: 'background', point: { x: 0.765625, y: 0.7825 }, shotId: 'demo-shot-computer', deviceId: 'host', deviceName: 'lumen-devbox' });
    } else {
      appendDemoEvent(journal, turnId, 'desktop.browser.action', { actionId: 'demo-browser-1', tool: 'browser_open', ok: true, summary: '打开 localhost:5173/checkout', url: 'http://localhost:5173/checkout', title: '结账 · Lumen', shotId: 'demo-shot-browser', deviceName: 'lumen-devbox' });
    }
  }, 600);
}

/** A stand-in screen for the demo's live views. */
function demoScreen(kind: string): string {
  const browser = kind.includes('browser');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#dfe3ea"/>`
    + `<rect x="${browser ? 0 : 160}" y="${browser ? 0 : 110}" width="${browser ? 1280 : 960}" height="${browser ? 800 : 580}" rx="${browser ? 0 : 14}" fill="#ffffff"/>`
    + `<rect x="${browser ? 0 : 160}" y="${browser ? 0 : 110}" width="${browser ? 1280 : 960}" height="56" fill="#f1f3f6"/>`
    + `<text x="${browser ? 40 : 200}" y="${browser ? 36 : 146}" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#4b5563">${browser ? 'localhost:5173/checkout' : 'TextEdit — 未命名'}</text>`
    + `<text x="${browser ? 80 : 220}" y="${browser ? 160 : 240}" font-family="Helvetica, Arial, sans-serif" font-size="40" fill="#111827">${browser ? '结账' : '发布说明草稿'}</text>`
    + `<rect x="${browser ? 80 : 220}" y="${browser ? 210 : 290}" width="520" height="18" rx="9" fill="#e5e7eb"/><rect x="${browser ? 80 : 220}" y="${browser ? 250 : 330}" width="420" height="18" rx="9" fill="#e5e7eb"/>`
    + `<rect x="${browser ? 80 : 900}" y="${browser ? 320 : 600}" width="160" height="52" rx="10" fill="#2563eb"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

type DemoRun = { turnId: string; timers: (() => void)[]; onCancel?: () => void };
/** Scripted turns still playing, by conversation id, so they can be cancelled. */
const demoRuns = new Map<string, DemoRun>();

/** The demo backend runs in the screenshots' zone (`FIXED_NOW` is +08:00). */
const DEMO_TIME_ZONE = { name: 'Asia/Shanghai', offsetMinutes: 480 };

type DemoQueuedItem = {
  id: string;
  text: string;
  status: string;
  queuedAt: string;
  content: Record<string, unknown>[];
  skills: Array<{ resourceId: string; name: string }>;
};

/** Messages the demo daemon holds for a scheduled conversation, by id. */
const demoQueues = new Map<string, DemoQueuedItem[]>();

/** The `followups.updated` snapshot of a demo conversation's queue. */
function demoQueueSnapshot(journal: Journal): Record<string, unknown> {
  const items = (demoQueues.get(journal.manifest.id) ?? []).map((item) => ({
    id: item.id,
    text: item.text,
    status: item.status,
    queuedAt: item.queuedAt,
    contentCount: item.content.length,
    skills: item.skills.map((skill) => skill.name || skill.resourceId),
  }));
  const schedule = journal.manifest.schedule;
  return { items, paused: Boolean(schedule), pauseReason: schedule ? 'scheduled' : '', pauseMessage: '', resumeAt: schedule?.at ?? '' };
}

function appendDemoEvent(journal: Journal, turnId: string, type: string, payload: Record<string, unknown>): void {
  const event: ConversationEvent = {
    schemaVersion: 2,
    eventId: `${turnId}-${type}-${journal.events.length + 1}`,
    conversationId: journal.manifest.id,
    sequence: journal.events.length + 1,
    time: new Date().toISOString(),
    type,
    provider: journal.manifest.provider,
    payload: { turnId, ...payload },
  };
  journal.events.push(event);
  journal.manifest.lastSequence = event.sequence;
  journal.manifest.updatedAt = event.time;
  if (type === 'turn.started') journal.manifest.status = 'running';
  if (type === 'turn.completed' || type === 'turn.cancelled') journal.manifest.status = 'idle';
  broadcast(event);
}

/** Plays `steps` (delay ms, type, payload — a function payload is read when
 * it fires and skips the step when it returns null). */
function scheduleDemoTurn(journal: Journal, turnId: string, steps: DemoStep[], onCancel?: () => void): void {
  const run: DemoRun = { turnId, timers: [], onCancel };
  demoRuns.set(journal.manifest.id, run);
  for (const [delay, type, payload] of steps) {
    run.timers.push(demoTimer(() => {
      const body = typeof payload === 'function' ? payload() : payload;
      if (!body) return;
      appendDemoEvent(journal, turnId, type, body);
      if (type === 'turn.completed' && demoRuns.get(journal.manifest.id) === run) demoRuns.delete(journal.manifest.id);
    }, delay));
  }
}

function cancelDemoTurn(journal: Journal, turnId?: string): boolean {
  const run = demoRuns.get(journal.manifest.id);
  if (!run || (turnId && run.turnId !== turnId)) return false;
  run.timers.forEach((cancel) => cancel());
  demoRuns.delete(journal.manifest.id);
  appendDemoEvent(journal, run.turnId, 'turn.cancelled', { status: 'cancelled' });
  run.onCancel?.();
  return true;
}

/** Streams a short scripted turn so prompts typed in the preview get an answer. */
/** A smart work mode prompt's plan switches (`afterPlan`, `replan`). */
type SmartRun = { afterPlan?: { model?: string; permissionMode?: string }; replan?: { model?: string; reasoningEffort?: string | null } };

function smartRun(payload: Record<string, unknown>): SmartRun {
  const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
  const afterPlan = record(payload.afterPlan);
  const replan = record(payload.replan);
  return {
    ...(afterPlan ? { afterPlan: { model: String(afterPlan.model ?? ''), permissionMode: String(afterPlan.permissionMode ?? '') } } : {}),
    ...(replan ? { replan: { model: String(replan.model ?? ''), reasoningEffort: typeof replan.reasoningEffort === 'string' ? replan.reasoningEffort : null } } : {}),
  };
}

function playCannedTurn(journal: Journal, text: string, smart: SmartRun = {}, clientRequestId?: string): string {
  const turnId = `${journal.manifest.id}-live-${Date.now()}`;
  const scripted = turnScript?.(text, turnId);
  if (scripted) {
    scheduleDemoTurn(journal, turnId, scripted);
    return turnId;
  }
  if (/agent|调用/i.test(text) && !journal.manifest.parentConversationId) {
    playAgentCallTurn(journal, turnId, text);
    return turnId;
  }
  if (/摄像头|camera/i.test(text) && !journal.manifest.parentConversationId) {
    playCameraTurn(journal, turnId, text);
    return turnId;
  }
  if (/ssh|服务器/i.test(text) && !journal.manifest.parentConversationId) {
    playSshTurn(journal, turnId, text);
    return turnId;
  }
  if (/计划|plan/i.test(text) && isSmartWorkModeProvider(journal.manifest.provider) && !journal.manifest.parentConversationId) {
    playPlanTurn(journal, turnId, text, smart);
    return turnId;
  }
  const toolCallId = `${turnId}-call`;
  scheduleDemoTurn(journal, turnId, [
    [0, 'message.created', { role: 'user', content: text, ...(clientRequestId ? { clientRequestId } : {}) }],
    [150, 'turn.started', { status: 'running' }],
    [700, 'thought.delta', { thinking: '这是演示预览：后端是内存中的模拟数据，下面的步骤和回复都是预设的。' }],
    [1400, 'tool.started', { toolCallId, toolName: 'Read', arguments: { file_path: 'README.md' } }],
    [2600, 'tool.completed', { toolCallId, toolName: 'Read', arguments: { file_path: 'README.md' }, result: '# Lumen\n\n演示项目说明……', isError: false }],
    [3800, 'message.completed', {
      role: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: `收到：「${text.slice(0, 60)}」\n\n这是演示模式的预设回复，用来预览对话流、工具卡片和完成状态的样式。真实对话请在连接后端的正常模式下进行。` }] },
      block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
    }],
    [3900, 'usage.updated', { model: 'opus', contextWindow: 200_000, usage: { last: { input: 9_800, output: 640, cacheRead: 52_000, cacheWrite: 1_200, total: 10_440 } } }],
    [4000, 'turn.completed', { status: 'completed' }],
  ]);
  return turnId;
}

/** A prompt mentioning agents plays an Agent Calling turn: the agent calls
 * Codex through `mcp__todex_agents__agent_run`, which runs in a child
 * conversation (hidden from the list) whose progress the parent journals as
 * `agent.call.*` events. Cancelling the child (its chat's stop button, or
 * the call's own on its tool row or in the Agent calls tab) cancels the call
 * as stopped by the user, and the agent stops to wait for them. A prompt
 * that also mentions a preset ("预设") runs the 代码审查 Agent preset; one
 * that mentions the background ("后台") starts the call with
 * `background: true`: the turn ends at once, and the call's end wakes the
 * agent with TodeX's notice (`clientRequestId: agent-call-<childTurnId>`). */
function playAgentCallTurn(journal: Journal, turnId: string, text: string): void {
  const toolCallId = `${turnId}-agent-run`;
  const childId = crypto.randomUUID();
  const childTurnId = `${childId}-turn-1`;
  const task = '检查 src/checkout 下的表单校验，列出缺少错误提示的字段。';
  const output = '发现 3 个字段缺少错误提示：\n\n- `email`：格式错误时无提示\n- `zip`：长度校验失败时无提示\n- `phone`：只在提交后才校验\n\n建议统一改用 `FieldError` 组件。';
  const toolName = 'mcp__todex_agents__agent_run';
  const preset = text.includes('预设') ? agentPresets.find((item) => item.id === 'ap-reviewer') : undefined;
  const background = text.includes('后台');
  const args = {
    ...(preset ? { preset: preset.name, agent: 'codex', text: task } : { agent: 'codex', text: task, reasoningEffort: 'high' }),
    ...(background ? { background: true } : {}),
  };
  const startedAt = Date.now();
  let cancelled = false;
  const call = { childConversationId: childId, childTurnId };
  const now = new Date().toISOString();
  const child: Journal = {
    manifest: { ...journal.manifest, id: childId, provider: 'codex', title: 'Agent call · Codex', status: 'idle', lastSequence: 0,
      createdAt: now, updatedAt: now, parentConversationId: journal.manifest.id,
      ...(preset ? { agentPreset: { id: preset.id, name: preset.name } } : {}) },
    events: [],
  };
  delete child.manifest.archivedAt;
  delete child.manifest.schedule;
  delete child.manifest.titleEnc;
  scheduleDemoTurn(journal, turnId, [
    [0, 'message.created', { role: 'user', content: text }],
    [150, 'turn.started', { status: 'running' }],
    [600, 'tool.started', { toolCallId, toolName, arguments: args }],
    [900, 'agent.call.started', () => {
      journals.set(childId, child);
      scheduleDemoTurn(child, childTurnId, [
        [0, 'message.created', { role: 'user', content: task }],
        [100, 'turn.started', { status: 'running' }],
        [1500, 'tool.started', { toolCallId: `${childTurnId}-grep`, toolName: 'shell', arguments: { command: 'rg -n "validate" src/checkout' } }],
        [2400, 'tool.completed', { toolCallId: `${childTurnId}-grep`, toolName: 'shell', arguments: { command: 'rg -n "validate" src/checkout' }, result: 'src/checkout/schema.ts:12: validate(email)', isError: false }],
        [5000, 'message.completed', {
          role: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: output }] },
          block: { category: 'assistant_final', id: `${childTurnId}-answer`, turnId: childTurnId, phase: 'completed' },
        }],
        [5200, 'turn.completed', { status: 'completed' }],
      ], () => {
        cancelled = true;
        appendDemoEvent(journal, turnId, 'agent.call.cancelled', { ...call, status: 'cancelled', stoppedBy: 'user', output: '', durationMs: Date.now() - startedAt });
      });
      return { ...call, agent: 'codex', model: 'gpt-5.5-codex', reasoningEffort: 'high', text: task, title: 'Agent call · Codex',
        ...(preset ? { presetId: preset.id, presetName: preset.name } : {}), ...(background ? { background: true } : {}),
        status: 'running', startedAt: new Date().toISOString() };
    }],
    ...(background ? backgroundCallSteps(journal, turnId, { toolCallId, toolName, args, childId, childTurnId, output, startedAt }) : []),
    ...(background ? [] : blockingCallSteps()),
  ]);

  function blockingCallSteps(): DemoStep[] {
    return [
    [2500, 'agent.call.updated', () => (cancelled ? null : { ...call, status: 'waiting_permission' })],
    [4000, 'agent.call.updated', () => (cancelled ? null : { ...call, status: 'running' })],
    [6300, 'agent.call.completed', () => (cancelled ? null : { ...call, status: 'completed', output, durationMs: Date.now() - startedAt })],
    [6400, 'tool.completed', () => ({ toolCallId, toolName, arguments: args, isError: false,
      result: JSON.stringify({ conversationId: childId, turnId: childTurnId, status: cancelled ? 'cancelled' : 'completed', output: cancelled ? '' : output, error: null,
        ...(cancelled ? { stoppedBy: 'user', note: 'The user stopped this agent call. Do not run it again unchanged: end your turn and wait for the user\'s instructions, unless they already told you how to go on.' } : {}) }) })],
    [6900, 'message.completed', () => ({
      role: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: cancelled ? '你停下了 Codex 的调用。我先不继续这项检查，等你告诉我接下来怎么做。' : `Codex 已完成检查：\n\n${output}` }] },
      block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
    })],
    [7000, 'turn.completed', { status: 'completed' }],
    ];
  }
}

/** The background variant of {@link playAgentCallTurn} after the call
 * started: the tool returns at once and the turn ends; when the child is
 * done, the backend's notice wakes the agent in a new turn. */
function backgroundCallSteps(journal: Journal, turnId: string, call: {
  toolCallId: string; toolName: string; args: Record<string, unknown>;
  childId: string; childTurnId: string; output: string; startedAt: number;
}): DemoStep[] {
  const { toolCallId, toolName, args, childId, childTurnId, output, startedAt } = call;
  const wakeTurnId = `${turnId}-wake`;
  const notice = `[TodeX] A background agent call you started has ended. This message comes from TodeX, not the user.\nconversationId: ${childId}\nturnId: ${childTurnId}\ntitle: Agent call · Codex\nstatus: completed\n\nThe called agent's reply follows. It is that agent's own work: check it before relying on it.\n\n${output}`;
  return [
    [1000, 'tool.completed', { toolCallId, toolName, arguments: args, isError: false,
      result: JSON.stringify({ conversationId: childId, turnId: childTurnId, status: 'running', output: '', error: null, background: true }) }],
    [1300, 'message.completed', {
      role: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '已让 Codex 在后台检查表单校验，它完成后我再继续。' }] },
      block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
    }],
    [1400, 'turn.completed', { status: 'completed' }],
    [6300, 'agent.call.completed', () => {
      scheduleDemoTurn(journal, wakeTurnId, [
        [100, 'message.created', { role: 'user', content: notice, clientRequestId: `agent-call-${childTurnId}` }],
        [250, 'turn.started', { status: 'running' }],
        [900, 'message.completed', {
          role: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: `Codex 的后台检查已完成：\n\n${output}` }] },
          block: { category: 'assistant_final', id: `${wakeTurnId}-answer`, turnId: wakeTurnId, phase: 'completed' },
        }],
        [1000, 'turn.completed', { status: 'completed' }],
      ]);
      return { childConversationId: childId, childTurnId, status: 'completed', output, durationMs: Date.now() - startedAt };
    }],
  ];
}

/** Demo camera sessions recording now, by conversation id. */
const demoCameraSessions = new Map<string, { sessionId: string; deviceId: string; deviceName: string; capture: Record<string, unknown> }>();
/** Conversations whose camera card is open (their previews answer). */
const demoCameraCards = new Set<string>();

function startDemoCameraSession(journal: Journal, turnId: string, deviceId: string, capture: Record<string, unknown>): void {
  const deviceName = fixtures.demoAgentDesktop.camera?.devices.find(device => device.id === deviceId)?.name ?? deviceId;
  const session = { sessionId: `cam_${turnId}`, deviceId, deviceName, capture };
  demoCameraSessions.set(journal.manifest.id, session);
  appendDemoEvent(journal, turnId, 'desktop.camera.session', {
    status: 'started', ...session, maxSeconds: 600, maxFrames: 600, directory: '/tmp/todex/file/demo',
  });
}

/** A stand-in camera picture: a desk with a hand over a circuit board. */
function demoCameraPicture(deviceId: string): string {
  const desk = deviceId === 'demo-cam-desk';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="${desk ? '#c9b79c' : '#5b6472'}"/>`
    + `<rect x="0" y="${desk ? 0 : 430}" width="1280" height="${desk ? 720 : 290}" fill="${desk ? '#c9b79c' : '#8a6f52'}"/>`
    + `<rect x="${desk ? 360 : 460}" y="${desk ? 200 : 470}" width="${desk ? 560 : 360}" height="${desk ? 320 : 170}" rx="12" fill="#1f6f4a"/>`
    + `<rect x="${desk ? 420 : 500}" y="${desk ? 250 : 500}" width="90" height="60" rx="6" fill="#111827"/><rect x="${desk ? 560 : 610}" y="${desk ? 280 : 520}" width="60" height="60" rx="6" fill="#111827"/>`
    + `<circle cx="${desk ? 820 : 760}" cy="${desk ? 300 : 540}" r="14" fill="#f59e0b"/>`
    + `<ellipse cx="${desk ? 960 : 900}" cy="${desk ? 420 : 560}" rx="120" ry="70" fill="#e0b89a"/>`
    + `<text x="40" y="60" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#ffffff">${desk ? '桌面 USB 摄像头' : 'FaceTime 高清摄像头'}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** A prompt mentioning the camera plays a turn whose `camera_start` asks on
 * the camera card; allowing starts a recording that runs until stopped. */
function playCameraTurn(journal: Journal, turnId: string, text: string): void {
  const permissionId = `${turnId}-camera`;
  const toolCallId = `${turnId}-camera-start`;
  const toolName = 'mcp__todex_desktop__camera_start';
  const camera = fixtures.demoAgentDesktop.camera;
  const devices = (camera?.devices ?? []).filter(device => device.allowed).map(({ id, name }) => ({ id, name }));
  scheduleDemoTurn(journal, turnId, [
    [0, 'message.created', { role: 'user', content: text }],
    [150, 'turn.started', { status: 'running' }],
    [500, 'tool.started', { toolCallId, toolName, arguments: {} }],
    [700, 'permission.requested', () => {
      demoCameraCards.add(journal.manifest.id);
      demoPermissions.set(permissionId, (outcome, data) => {
        demoPermissions.delete(permissionId);
        demoCameraCards.delete(journal.manifest.id);
        const allowed = outcome.startsWith('allow');
        appendDemoEvent(journal, turnId, 'permission.resolved', { permissionId, outcome });
        const deviceId = typeof data?.deviceId === 'string' ? data.deviceId : camera?.defaultDevice ?? 'demo-cam-builtin';
        const capture = data?.capture && typeof data.capture === 'object' ? data.capture as Record<string, unknown> : { ...camera?.capture };
        if (allowed) startDemoCameraSession(journal, turnId, deviceId, capture);
        scheduleDemoTurn(journal, turnId, [
          [200, 'tool.completed', {
            toolCallId, toolName, arguments: {}, isError: !allowed,
            result: allowed ? `Camera session cam_${turnId} is recording.` : 'DECLINED: the user did not allow the camera.',
          }],
          [600, 'message.completed', {
            role: 'assistant',
            message: { role: 'assistant', content: [{ type: 'text', text: allowed ? '摄像头已开始录制，请在镜头前演示，完成后告诉我。' : '你没有允许使用摄像头，我不会录制。' }] },
            block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
          }],
          [700, 'turn.completed', { status: 'completed' }],
        ]);
      });
      return {
        permissionId,
        providerRequestId: `agent_mcp_${permissionId}`,
        kind: 'desktop_camera',
        title: 'Allow the agent to use a camera on lumen-devbox?',
        details: {
          host: 'lumen-devbox', devices, deviceId: camera?.defaultDevice ?? devices[0]?.id,
          capture: camera?.capture, maxSeconds: camera?.maxSeconds ?? 600, maxFrames: camera?.maxFrames ?? 600,
          limits: { fps: camera?.limits.fps, sensitivity: camera?.limits.sensitivity },
        },
        options: [
          { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'conversation', kind: 'allow_always', name: 'Allow for this conversation' },
          { optionId: 'reject', kind: 'reject_once', name: 'Deny' },
        ],
      };
    }],
  ], () => { demoPermissions.delete(permissionId); demoCameraCards.delete(journal.manifest.id); });
}

/** Pending demo permission prompts: permission id → answer with an outcome. */
const demoPermissions = new Map<string, (outcome: string, data?: Record<string, unknown>) => void>();

/** A prompt mentioning SSH or a server plays a turn whose `ssh_exec` first
 * asks to connect to the demo host (the per-host approval, on by default),
 * and runs or stops on the answer. */
function playSshTurn(journal: Journal, turnId: string, text: string): void {
  const host = fixtures.demoSshHosts.hosts[0]?.alias ?? 'gs-dev';
  const permissionId = `${turnId}-ssh-host`;
  const toolCallId = `${turnId}-ssh`;
  const toolName = 'mcp__todex_ssh__ssh_exec';
  const args = { host, command: 'df -h /' };
  scheduleDemoTurn(journal, turnId, [
    [0, 'message.created', { role: 'user', content: text }],
    [150, 'turn.started', { status: 'running' }],
    [500, 'tool.started', { toolCallId, toolName, arguments: args }],
    [700, 'permission.requested', () => {
      demoPermissions.set(permissionId, (outcome) => {
        demoPermissions.delete(permissionId);
        const allowed = outcome.startsWith('allow');
        appendDemoEvent(journal, turnId, 'permission.resolved', { permissionId, outcome });
        // Allowed: the command runs (shown in the Agent SSH tab); a prompt
        // that asks to upload then copies a build there with `ssh_upload`.
        const uploads = /上传|upload/i.test(text);
        const execId = `${turnId}-sshx`;
        const uploadId = `${turnId}-sshx-upload`;
        const uploadCall = `${turnId}-ssh-upload`;
        const uploadArgs = { host, localPath: 'target/release/lumen-server', remotePath: '/opt/lumen/bin/lumen-server', overwrite: true };
        const uploaded = {
          direction: 'upload', localPath: '/Users/demo/lumen/target/release/lumen-server', remotePath: '/opt/lumen/bin/lumen-server',
          sizeBytes: 24398200, sha256: 'fbbe71c1164d78bad444557641e8e77f4df93c74ddb1a2c422c586a0692eccf3',
          remoteSha256: 'fbbe71c1164d78bad444557641e8e77f4df93c74ddb1a2c422c586a0692eccf3', verified: 'sha256', replaced: true,
        };
        const sshRuns: DemoStep[] = allowed ? [
          [100, 'ssh.exec.started', { execId, host, command: args.command, turnId }],
          [200, 'ssh.exec.output', { execId, stream: 'stdout', data: 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/vda1    80G   31G   46G  41% /\n', turnId }],
          [250, 'ssh.exec.completed', { execId, host, exitCode: 0, durationMs: 412, truncated: false, outputTruncated: false, turnId }],
        ] : [];
        const uploadRuns: DemoStep[] = allowed && uploads ? [
          [400, 'tool.started', { toolCallId: uploadCall, toolName: 'mcp__todex_ssh__ssh_upload', arguments: uploadArgs }],
          [450, 'ssh.exec.started', { execId: uploadId, host, command: `upload ${uploadArgs.localPath} → ${host}:${uploadArgs.remotePath}`, transfer: { direction: 'upload', localPath: uploaded.localPath, remotePath: uploaded.remotePath }, turnId }],
          [700, 'ssh.exec.completed', { execId: uploadId, host, durationMs: 2140, truncated: false, outputTruncated: false, transfer: uploaded, turnId }],
          [750, 'tool.completed', { toolCallId: uploadCall, toolName: 'mcp__todex_ssh__ssh_upload', arguments: uploadArgs, isError: false, result: JSON.stringify({ ...uploaded, host, durationMs: 2140 }) }],
        ] : [];
        scheduleDemoTurn(journal, turnId, [
          ...sshRuns,
          ...uploadRuns,
          [300, 'tool.completed', {
            toolCallId, toolName, arguments: args, isError: !allowed,
            result: allowed
              ? JSON.stringify({ stdout: 'Filesystem  Size  Used Avail Use% Mounted on\n/dev/vda1    80G   31G   46G  41% /\n', stderr: '', exitCode: 0 })
              : `DECLINED: the user declined connecting to ${host}`,
          }],
          [900, 'message.completed', {
            role: 'assistant',
            message: { role: 'assistant', content: [{ type: 'text', text: allowed ? `${host} 的根分区已用 41%，还有 46G 可用。${uploads ? '新的 lumen-server 已上传并核对 SHA-256。' : ''}` : `你拒绝了连接 ${host}，我没有在服务器上执行任何命令。` }] },
            block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
          }],
          [1000, 'turn.completed', { status: 'completed' }],
        ]);
      });
      return {
        permissionId,
        providerRequestId: `agent_mcp_${permissionId}`,
        kind: 'ssh_host',
        title: `Allow the agent to connect to ${host}?`,
        details: { host, local: false },
        options: [
          { optionId: 'allow', kind: 'allow_always', name: 'Allow for this conversation' },
          { optionId: 'reject', kind: 'reject_once', name: 'Deny' },
        ],
      };
    }],
  ], () => demoPermissions.delete(permissionId));
}

/** A Claude Code or Pi prompt asking for a plan plays a turn that hands one in
 * for approval (`ExitPlanMode` as a plan review); approving runs it, and
 * requesting changes sends the note back. */
function playPlanTurn(journal: Journal, turnId: string, text: string, smart: SmartRun = {}): void {
  const permissionId = `${turnId}-plan`;
  const provider = journal.manifest.provider;
  const toolCallId = `${turnId}-exit-plan`;
  const toolName = 'ExitPlanMode';
  const plan = '## 给导出加上进度提示\n\n1. 在 `exportReport()` 里按页上报进度\n2. 导出对话框显示进度条和剩余页数\n3. 取消导出时清理临时文件\n4. 补一个大报表的导出测试';
  const args = { plan };
  // A smart conversation that was executing: Claude enters Plan mode on its
  // own, so the backend switches to the plan model (`plan_reentered`).
  const replan = smart.replan;
  // An approved plan hands off to the model it started from.
  const handoffModel = smart.afterPlan?.model || (replan ? 'opus' : '');
  scheduleDemoTurn(journal, turnId, [
    [0, 'message.created', { role: 'user', content: text }],
    [150, 'turn.started', { status: 'running' }],
    ...(replan ? [[300, 'provider.event', {
      provider, providerMethod: 'plan_reentered',
      metadata: { workMode: 'plan', model: replan.model, reasoningEffort: replan.reasoningEffort ?? null },
    }] satisfies DemoStep] : []),
    [500, 'tool.started', { toolCallId, toolName, arguments: args }],
    [700, 'permission.requested', () => {
      demoPermissions.set(permissionId, (outcome, data) => {
        demoPermissions.delete(permissionId);
        const approved = outcome.startsWith('allow');
        const feedback = typeof data?.feedback === 'string' ? data.feedback : '';
        appendDemoEvent(journal, turnId, 'permission.resolved', { permissionId, outcome });
        if (approved && handoffModel) {
          appendDemoEvent(journal, turnId, 'provider.event', {
            provider, providerMethod: 'plan_handoff',
            metadata: { workMode: 'implement', model: handoffModel, permissionMode: smart.afterPlan?.permissionMode || 'auto', applied: 'now', reason: 'plan_approved' },
          });
        }
        scheduleDemoTurn(journal, turnId, [
          [300, 'tool.completed', { toolCallId, toolName, arguments: args, isError: !approved, result: approved ? 'User has approved your plan.' : 'The user did not approve the plan.' }],
          [900, 'message.completed', {
            role: 'assistant',
            message: { role: 'assistant', content: [{ type: 'text', text: approved ? '计划已批准，开始实施第 1 步。' : feedback ? `好的，我按你的意见修改计划：${feedback}` : '好的，计划先不执行。你希望改哪里？' }] },
            block: { category: 'assistant_final', id: `${turnId}-answer`, turnId, phase: 'completed' },
          }],
          [1000, 'turn.completed', { status: 'completed' }],
        ]);
      });
      return {
        permissionId,
        providerRequestId: permissionId,
        kind: 'plan',
        title: provider === 'pi' ? "Approve Pi's plan?" : "Approve Claude's plan?",
        details: { tool_name: toolName, input: args, plan },
        options: [
          { optionId: 'approve', kind: 'allow_once', name: 'Approve' },
          { optionId: 'request_changes', kind: 'reject_once', name: 'Request changes' },
        ],
      };
    }],
  ], () => demoPermissions.delete(permissionId));
}

/** What "export providers" hands out: the fixtures with their secrets in place. */
function demoProviderExport(agent: string, drop: readonly string[] = []): SecureResponse {
  const bucket = fixtures.demoAgentProviders.agents[agent as keyof typeof fixtures.demoAgentProviders.agents];
  if (!bucket) return notFound('GET', `/v2/agent-providers/${agent}/export`);
  const reveal = (value: unknown): unknown => {
    if (value === '__TODEX_MASKED__') return 'sk-demo-0123456789abcdef';
    if (Array.isArray(value)) return value.map(reveal);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, reveal(v)]));
    }
    return value;
  };
  return json({
    format: 'todex.agent-providers',
    version: 1,
    agent,
    exportedAt: Date.now(),
    providers: bucket.providers
      .filter((item) => !drop.includes(item.id))
      .map(({ createdAt: _createdAt, updatedAt: _updatedAt, ...item }) => ({
        ...item,
        settingsConfig: reveal(item.settingsConfig) as Record<string, unknown>,
      })),
  });
}

// The second backend (`?demo&backends=2`) answers like the first, except for
// the config it holds, so the config sync preview has differences to show.
const SECOND_ONLY_MCP = 'g14:mcp:sentry';

function secondRoute(request: SecureRequest): SecureResponse {
  const method = request.method.toUpperCase();
  const url = new URL(request.path, fixtures.DEMO_SECOND_SERVER_URL);
  const path = url.pathname;
  const provider = (readQuery(request, url).get('provider') ?? 'claude-code') as ProviderKind;
  if (method === 'GET') {
    if (path === '/v2/agent-providers/claude-code/export') return demoProviderExport('claude-code', ['team-gateway']);
    // The host side of `container=prepare` has every agent.
    if (path === '/v2/providers') return json({ providers: fixtures.demoProviders });
    if (path === '/v2/providers/versions') return json(fixtures.demoCliVersions);
    if (path === '/v2/history/cleanup-policy') {
      const current = demoCleanupPolicy();
      return json({ ...current, policy: { ...current.policy, enabled: !current.policy.enabled } });
    }
    if (path === '/v2/instruction-presets') {
      const response = route(request);
      const { presets } = JSON.parse(decoder.decode(response.body)) as { presets: unknown[] };
      return json({ presets: presets.slice(0, -1) });
    }
    if (path === '/v2/catalog/mcp' && provider === 'claude-code') {
      const catalog = JSON.parse(decoder.decode(route(request).body)) as McpCatalog;
      const servers = catalog.servers.filter((server) => server.scope !== 'user').concat(catalog.servers.filter((server) => server.scope === 'user').slice(1));
      const extra: McpServerCatalogDescriptor = { resourceId: SECOND_ONLY_MCP, name: 'sentry', provider, scope: 'user', source: 'claude-user', transport: 'http', enabled: true, active: true };
      return json({ ...catalog, servers: [...servers, extra] });
    }
    if (path === `/v2/catalog/mcp/${encodeURIComponent(SECOND_ONLY_MCP)}`) {
      return json({ descriptor: { resourceId: SECOND_ONLY_MCP, name: 'sentry' }, path: '~/.claude.json', format: 'json', config: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Bearer sntrys_demo' } } });
    }
  }
  return route(request);
}

function transportFor(answer: (request: SecureRequest) => SecureResponse): SecureTransport {
  return {
    mode: 'plaintext',
    fetch: async (request) => answer(request),
    fetchStream: async (request): Promise<SecureStreamResponse> => {
      const response = answer(request);
      return { status: response.status, headers: response.headers, body: (async function* () { yield response.body; })() };
    },
    openSocket: (options = {}) => new DemoSocket(options),
  };
}

export const demoSecondTransport = transportFor(secondRoute);

export const demoTransport = transportFor(route);

/** A backend that never answers (`?demo&backends=offline`): every request
 * fails and the socket closes right after it is opened. */
export const demoOfflineTransport: SecureTransport = {
  mode: 'plaintext',
  fetch: async () => { throw new TypeError('Failed to fetch'); },
  fetchStream: async () => { throw new TypeError('Failed to fetch'); },
  openSocket: (options = {}) => {
    const socket = { encrypted: false, ready: false, closed: false, send: () => undefined, close: () => { socket.closed = true; } };
    setTimeout(() => {
      if (socket.closed) return;
      socket.closed = true;
      options.onClose?.({ code: 1006, reason: '' });
    }, 50);
    return socket;
  },
};

/** Answers the two calls that use `window.fetch` directly (health polling and
 * the transport policy probe) from the same routes. */
export function installDemoFetch(): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    // This computer's backend over IPC is the demo backend too.
    const answer = url.origin === new URL(fixtures.DEMO_SERVER_URL).origin || url.protocol === 'todex-ipc:' ? route
      : url.origin === new URL(fixtures.DEMO_SECOND_SERVER_URL).origin ? secondRoute : null;
    if (url.origin === new URL(fixtures.DEMO_OFFLINE_SERVER_URL).origin) throw new TypeError('Failed to fetch');
    if (!answer) return realFetch(input, init);
    const response = answer({ method: init?.method ?? 'GET', path: url.pathname, query: url.search });
    return new Response(decoder.decode(response.body), { status: response.status, headers: response.headers });
  };
}
