import type {
  ConfigSyncBackend,
  ConfigSyncBaseline,
  ConfigSyncCategory,
  ConfigSyncEntry,
  ConfigSyncResult,
  ConfigSyncScope,
  ConfigSyncSnapshot,
} from '@todex/protocol/configSync';
import type { CliUpgradeOperation, CliVersionInfo, ManagedCliProvider, ProviderKind, V2ApiClient } from '@todex/protocol/v2';

/**
 * Gets a TodeX container ready for a conversation's first send: installs the
 * conversation's agent CLI when the container lacks it, then copies that
 * agent's config (accounts, CLI settings and instructions, presets, user MCP
 * servers and skills) from the host backend with the config sync engine,
 * narrowed to the agent. Same semantics as the manual sync page: nothing is
 * deleted, items edited in the container are left alone, and the per-pair
 * baseline is shared with that page.
 */

/** What a container is doing before the first send; shown above the composer. */
export type ContainerPrepareStage = 'install' | 'sync';
export type ContainerPrepareProgress = { stage: ContainerPrepareStage; done?: number; total?: number };

/** The categories "agent config" covers; SSH hosts stay out (the container holds no private keys). */
export const PREPARE_CATEGORIES: readonly ConfigSyncCategory[] = ['accounts', 'settings', 'mcp', 'skills'];

/** The engine functions used, injected so the flow can be tested without a backend. */
export type ContainerPrepareEngine = {
  collect: (backend: ConfigSyncBackend, categories: readonly ConfigSyncCategory[], scope?: ConfigSyncScope) => Promise<ConfigSyncSnapshot>;
  plan: (source: ConfigSyncSnapshot, target: ConfigSyncSnapshot, baseline?: ConfigSyncBaseline) => ConfigSyncEntry[];
  apply: (target: ConfigSyncBackend, entries: readonly ConfigSyncEntry[], onProgress?: (done: number, total: number) => void) => Promise<ConfigSyncResult[]>;
  nextBaseline: (previous: ConfigSyncBaseline, entries: readonly ConfigSyncEntry[], results: readonly ConfigSyncResult[], after: ConfigSyncSnapshot) => ConfigSyncBaseline;
};

export type ContainerCliApi = Pick<V2ApiClient, 'listCliVersions' | 'installCli' | 'getCliUpgrade'>;

export type ContainerPrepareInput = {
  provider: ProviderKind;
  target: { id: string; backend: ConfigSyncBackend; cli: ContainerCliApi };
  /** The host backend config is copied from; null installs only. */
  source: { id: string; backend: ConfigSyncBackend } | null;
  /** Skip the config sync (it ran recently, or automatic sync is off). */
  skipSync?: boolean;
  engine: ContainerPrepareEngine;
  loadBaseline: (pair: string) => Promise<ConfigSyncBaseline>;
  saveBaseline: (pair: string, baseline: ConfigSyncBaseline) => Promise<void>;
  onProgress: (progress: ContainerPrepareProgress) => void;
  sleep?: (ms: number) => Promise<void>;
};

export type ContainerPrepareOutcome = {
  /** The CLI was installed now: the backend's agent list is stale. */
  installed: boolean;
  /** Whether the config sync ran. */
  synced: boolean;
  written: number;
  /** Writes that failed without blocking the send (MCP, skills, settings). */
  failed: ConfigSyncResult[];
  /** Items edited in the container since the last sync, left alone. */
  skipped: ConfigSyncEntry[];
  /** Written items that name a host home path, which may not exist in the container. */
  homePaths: string[];
  /** Categories that could not be read on either side. */
  readErrors: string[];
};

/** Thrown when the send must not go ahead; the message is user-facing detail. */
export class ContainerPrepareError extends Error {
  readonly stage: ContainerPrepareStage;
  constructor(stage: ContainerPrepareStage, message: string) {
    super(message);
    this.stage = stage;
    this.name = 'ContainerPrepareError';
  }
}

/** Baseline key shared with the config sync page. */
export function configSyncPairKey(sourceId: string, targetId: string): string {
  return `${sourceId}->${targetId}`;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const INSTALL_POLL_MS = 1500;

function managedCli(clis: CliVersionInfo[], provider: ProviderKind): Extract<CliVersionInfo, { kind: 'managed' }> | undefined {
  return clis.find((cli): cli is Extract<CliVersionInfo, { kind: 'managed' }> => cli.kind === 'managed' && cli.id === provider);
}

/** Installs `provider`'s CLI when the container lacks it and can install it; true when it did. */
async function ensureInstalled(input: ContainerPrepareInput): Promise<boolean> {
  const { cli } = input.target;
  const sleep = input.sleep ?? defaultSleep;
  const { clis } = await cli.listCliVersions();
  const entry = managedCli(clis, input.provider);
  // Not a managed CLI, already there, or not installable: the send's own
  // availability check reports whatever is still missing.
  if (!entry || entry.installed || entry.installSupported !== true) return false;
  input.onProgress({ stage: 'install' });
  let operation: CliUpgradeOperation;
  try {
    operation = await cli.installCli(entry.id as ManagedCliProvider);
    while (operation.status === 'running') {
      await sleep(INSTALL_POLL_MS);
      operation = await cli.getCliUpgrade(operation.id);
    }
  } catch (error) {
    throw new ContainerPrepareError('install', errorText(error));
  }
  if (operation.status === 'failed') throw new ContainerPrepareError('install', operation.error || entry.name);
  return true;
}

/** Runs the install and the agent-scoped sync; throws ContainerPrepareError when the send must wait. */
export async function prepareContainerAgent(input: ContainerPrepareInput): Promise<ContainerPrepareOutcome> {
  const outcome: ContainerPrepareOutcome = { installed: false, synced: false, written: 0, failed: [], skipped: [], homePaths: [], readErrors: [] };
  outcome.installed = await ensureInstalled(input);
  const { source } = input;
  if (!source || input.skipSync) return outcome;

  const { engine } = input;
  const target = input.target.backend;
  const scope: ConfigSyncScope = { agents: [input.provider] };
  input.onProgress({ stage: 'sync' });
  let from: ConfigSyncSnapshot;
  let to: ConfigSyncSnapshot;
  try {
    [from, to] = await Promise.all([
      engine.collect(source.backend, PREPARE_CATEGORIES, scope),
      engine.collect(target, PREPARE_CATEGORIES, scope),
    ]);
  } catch (error) {
    throw new ContainerPrepareError('sync', errorText(error));
  }
  // Without the accounts the agent cannot sign in, so their read must succeed.
  const accountErrors = [...from.errors, ...to.errors].filter((error) => error.category === 'accounts');
  if (accountErrors.length) throw new ContainerPrepareError('sync', accountErrors.map((error) => error.message).join('\n'));
  outcome.readErrors = [...from.errors, ...to.errors].map((error) => `${error.scope}: ${error.message}`);

  const pair = configSyncPairKey(source.id, input.target.id);
  const baseline = await input.loadBaseline(pair);
  const entries = engine.plan(from, to, baseline);
  const chosen = entries.filter((entry) => entry.selected);
  outcome.skipped = entries.filter((entry) => entry.status === 'targetChanged' || entry.status === 'conflict');
  const results = chosen.length
    ? await engine.apply(target, chosen, (done, total) => input.onProgress({ stage: 'sync', done, total }))
    : [];
  outcome.synced = true;
  const ok = new Set(results.filter((result) => result.ok).map((result) => result.key));
  outcome.written = ok.size;
  outcome.homePaths = chosen.filter((entry) => ok.has(entry.key) && entry.warnings.includes('absolutePath')).map((entry) => entry.label);
  const failed = results.filter((result) => !result.ok);
  const kindOf = new Map(chosen.map((entry) => [entry.key, entry.kind]));
  const accountFailures = failed.filter((result) => kindOf.get(result.key) === 'agentProvider');
  outcome.failed = failed.filter((result) => kindOf.get(result.key) !== 'agentProvider');

  // Record what is now equal, even when the send is refused below.
  if (results.length || entries.some((entry) => entry.status === 'same')) {
    const after = results.length ? await engine.collect(target, PREPARE_CATEGORIES, scope).catch(() => null) : to;
    if (after) await input.saveBaseline(pair, engine.nextBaseline(baseline, entries, results, after));
  }
  if (accountFailures.length) {
    throw new ContainerPrepareError('sync', accountFailures.map((result) => result.error ?? result.key).join('\n'));
  }
  return outcome;
}

/** Agents a container can install on first send: managed, missing and installable there. */
export function installableAgents(clis: CliVersionInfo[]): ProviderKind[] {
  return clis
    .filter((cli): cli is Extract<CliVersionInfo, { kind: 'managed' }> => cli.kind === 'managed' && !cli.installed && cli.installSupported === true)
    .map((cli) => cli.id as ProviderKind);
}

type SourceProfile = { id: string; serverUrl: string; deviceSecret?: string; disabled?: boolean };

/**
 * The host backend a container copies agent config from: this computer's own
 * backend (`nativeUrl`, the desktop's IPC profile) when it is paired and
 * connected, else the connected, paired non-container backend opened most
 * recently. Null when none is connected.
 */
export function pickPrepareSource<P extends SourceProfile>(
  profiles: readonly P[],
  targetId: string,
  { isContainer, openedAt, nativeUrl }: {
    isContainer: (profile: P) => boolean;
    /** When the backend's link opened; undefined while it is not connected. */
    openedAt: (profileId: string) => number | undefined;
    nativeUrl: string;
  },
): P | null {
  const candidates = profiles.filter((profile) => (
    profile.id !== targetId && profile.deviceSecret && !profile.disabled && !isContainer(profile) && openedAt(profile.id) !== undefined
  ));
  const native = candidates.find((profile) => profile.serverUrl === nativeUrl);
  if (native) return native;
  return candidates.reduce<P | null>((best, profile) => (
    !best || (openedAt(profile.id) ?? 0) > (openedAt(best.id) ?? 0) ? profile : best
  ), null);
}
